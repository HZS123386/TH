"""Save Tarot reports for checkout and customer support."""

import json
import secrets
from typing import Literal
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Request
from psycopg.types.json import Jsonb
from pydantic import Field

from .schemas import Input
from .tarot_readings import TarotRequest

RECEIPT_PATH = "/api/tarot/receipts"
PAYMENT_PATH = "/api/tarot/payment"
CLAIM_CODE_FORMAT = r"T(?:[1-9][0-9]{4}|-(?:[0-9A-HJKMNP-TV-Z]{12}|[1-9][0-9]{5,17}))"


class TarotReportKey(Input):
    request_key: str = Field(pattern=r"^[a-f0-9]{32}$")
    report_id: str = Field(max_length=48, pattern=r"^MIRA-[A-Z0-9-]+$")


class TarotReceiptInput(TarotRequest, TarotReportKey):
    pass


class TarotPaymentInput(TarotReceiptInput):
    method: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"]


class TarotReceiptLookup(Input):
    code: str = Field(pattern=rf"^(?:{CLAIM_CODE_FORMAT}|[0-9]{{12}})$")


class TarotReceiptAction(Input):
    code: str = Field(pattern=rf"^{CLAIM_CODE_FORMAT}$")
    action: Literal["accept", "mark_sent"]


def tarot_receipt_router(readings, payments):
    router = APIRouter(tags=["Tarot"])
    settings = readings.settings
    store = readings.store

    def same_origin(request):
        page_origin = f"{request.url.scheme}://{request.url.netloc}"
        origin = request.headers.get("origin")
        if settings.app_env == "production" and request.url.scheme != "https":
            raise HTTPException(403, "tarot_https_required")
        if (request.headers.get("sec-fetch-site") == "cross-site"
                or (origin and origin != page_origin)):
            raise HTTPException(403, "tarot_origin_rejected")
        return page_origin

    def receipt_for(body, request_hash, *, checkout=False):
        saved = body.model_dump(exclude={"request_key"})
        cards = Jsonb(saved["cards"])
        with store.connect() as db:
            # Retries keep their existing code, and a code collision draws a different number.
            for _ in range(10):
                code = f"T{10000 + secrets.randbelow(90000)}"
                row = db.execute(
                    """
                    INSERT INTO tarot_receipts(request_hash, claim_code, report_id, question, topic, spread_id,
                                               language, cards, checkout_requested)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING RETURNING claim_code, paid_reading
                    """,
                    (request_hash, code, body.report_id, body.question, body.topic, body.spread_id, body.language, cards, checkout),
                ).fetchone()
                if row is None:
                    row = db.execute(
                        """SELECT claim_code, report_id, question, topic, spread_id, language, cards,
                                  paid_reading, checkout_requested
                           FROM tarot_receipts WHERE request_hash=%s""", (request_hash,),
                    ).fetchone()
                    if row is not None and (row["checkout_requested"] != checkout
                                            or any(row[field] != value for field, value in saved.items())):
                        raise HTTPException(409, "tarot_receipt_conflict")
                    if row is None and checkout and db.execute(
                            "SELECT 1 FROM tarot_receipts WHERE report_id=%s AND checkout_requested", (body.report_id,),
                    ).fetchone():
                        raise HTTPException(409, "tarot_receipt_conflict")
                if row is not None:
                    return row
        raise HTTPException(503, "busy")

    def paid_result(receipt, order, request_hash, *, retry=False):
        result = {"claim_code": receipt["claim_code"], "amount": order["amount"], "order_reference": order["reference"]}
        if receipt["paid_reading"] is not None:
            return {**result, "state": "paid", "reading": receipt["paid_reading"]}
        # A confirmed buyer can start a missing job without waiting for the recovery loop.
        if retry or not readings.checkout_failed(request_hash):
            readings.queue_checkout(request_hash)
        state = "paid_report_failed" if readings.checkout_failed(request_hash) else "paid_generating"
        return {**result, "state": state}

    @router.post(RECEIPT_PATH)
    def register_receipt(body: TarotReceiptInput, request: Request):
        same_origin(request)
        if settings.tarot_checkout_enabled:
            raise HTTPException(403, "tarot_payment_required")
        receipt = receipt_for(body, store.hash(body.request_key))
        return {"claim_code": receipt["claim_code"]}

    @router.get(PAYMENT_PATH)
    def payment_options(request: Request):
        origin = same_origin(request)
        if not settings.tarot_checkout_enabled:
            return {"enabled": False, "amount": 0}
        if origin not in payments.tarot_return_pages:
            return {"enabled": False, "amount": payments.tarot_amount, "reason": "return_origin_mismatch"}
        return {"enabled": True, "amount": payments.tarot_amount}

    async def checkout(body: TarotReceiptInput, request: Request, *, method=None):
        origin = same_origin(request)
        if not settings.tarot_checkout_enabled:
            raise HTTPException(404, "tarot_checkout_unavailable")
        return_page = payments.tarot_return_pages.get(origin)
        if not return_page:
            raise HTTPException(409, "life_checkout_return_unavailable")
        query = urlencode({"id": body.report_id, "lang": body.language, "payment_return": "1"})
        request_hash = store.hash(body.request_key)
        receipt = receipt_for(body, request_hash, checkout=True)
        order = payments.order_for(None, tarot_receipt_hash=request_hash)
        if order and order["provider_order"] is not None:
            return paid_result(receipt, order, request_hash, retry=method is not None)
        if receipt["paid_reading"] is None and not readings.enabled:
            raise HTTPException(503, "tarot_checkout_reading_unavailable")
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        language = "th-TH" if body.language == "th" else "zh-CN"
        platform = request.headers.get("sec-ch-ua-platform", "").strip(' "').lower()
        agent = request.headers.get("user-agent", "").lower()
        if platform in {"ios", "ipados"} or any(device in agent for device in ("iphone", "ipad", "ipod")):
            device_type = "iOS"
        elif platform == "android" or "android" in agent:
            device_type = "Android"
        else:
            device_type = "other"
        async with payments.sunlands_gateway() as gateway:
            order = await payments.create_sunlands(None, network, return_url=f"{return_page}?{query}",
                                                    tarot_receipt_hash=request_hash, gateway=gateway,
                                                    prepare_only=method is None)
            result = {"amount": order["amount"], "order_reference": order["reference"]}
            if method is None:
                await payments.prepare_tarot_checkout(order, language, device_type, gateway=gateway)
                return {**result, "state": "prepared"}
            if receipt["paid_reading"] is None:
                readings.queue_checkout(request_hash)
            launch = await payments.start_sunlands_payment(
                None, method, language, tarot_receipt_hash=request_hash, device_type=device_type, gateway=gateway,
            )
        return {**result, "state": "pending", "redirect_url": launch["redirect_url"]}

    @router.post(f"{PAYMENT_PATH}/prepare")
    async def prepare_payment(body: TarotReceiptInput, request: Request):
        return await checkout(body, request)

    @router.post(PAYMENT_PATH)
    async def create_payment(body: TarotPaymentInput, request: Request):
        receipt = TarotReceiptInput.model_validate(body.model_dump(exclude={"method"}))
        return await checkout(receipt, request, method=body.method)

    @router.post(f"{PAYMENT_PATH}/status")
    async def payment_status(body: TarotReportKey, request: Request, check: bool = False, retry_report: bool = False):
        same_origin(request)
        request_hash = store.hash(body.request_key)
        with store.connect() as db:
            receipt = db.execute("SELECT claim_code, paid_reading FROM tarot_receipts WHERE request_hash=%s AND report_id=%s",
                                 (request_hash, body.report_id)).fetchone()
        order = payments.order_for(None, tarot_receipt_hash=request_hash) if receipt else None
        if not order:
            return {"state": "none"}
        if order["provider_order"] is not None or (check and await payments.confirm_sunlands(order)):
            return paid_result(receipt, order, request_hash, retry=retry_report)
        details = json.loads(order["sunlands_order"])
        state = "prepared" if details.get("state") == "CREATED" and details.get("tarotPreparationOnly") else "pending"
        return {"state": state, "amount": order["amount"], "order_reference": order["reference"]}

    return router
