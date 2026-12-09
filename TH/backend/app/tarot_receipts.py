"""Save Tarot reports for checkout and customer support."""

from contextlib import asynccontextmanager
import hmac
import json
import secrets
from time import monotonic, time
from typing import Literal
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from psycopg.types.json import Jsonb
from pydantic import Field

from .life_card_payments import TAROT_RECONCILIATION_WINDOW, sunlands_device_type
from .meta_conversions import meta_opted_out, meta_user_data
from .schemas import Input
from .tarot_readings import TarotDrawReference, TarotRequest
from .tarot_analytics import log_tarot_timing

RECEIPT_PATH = "/api/tarot/receipts"
PAYMENT_PATH = "/api/tarot/payment"
CLAIM_CODE_FORMAT = r"T(?:[1-9][0-9]{4}|-(?:[0-9A-HJKMNP-TV-Z]{12}|[1-9][0-9]{5,17}))"


class TarotReportKey(Input):
    request_key: str = Field(pattern=r"^[a-f0-9]{32}$")
    report_id: str = Field(max_length=48, pattern=r"^MIRA-[A-Z0-9-]+$")


class TarotPaymentReturn(Input):
    report_id: str = Field(max_length=48, pattern=r"^MIRA-[A-Z0-9-]+$")
    return_token: str = Field(pattern=r"^[a-f0-9]{64}$")


class TarotReceiptInput(TarotRequest, TarotReportKey):
    draw_reference: TarotDrawReference | None = None


class TarotPaymentInput(TarotReceiptInput):
    method: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"]


class TarotReceiptLookup(Input):
    code: str = Field(pattern=rf"^(?:{CLAIM_CODE_FORMAT}|[0-9]{{12}})$")
    check_payment: bool = False


class TarotReceiptAction(Input):
    code: str = Field(pattern=rf"^{CLAIM_CODE_FORMAT}$")
    action: Literal["accept", "mark_sent", "resume_frozen", "frozen_review"]
    note: str = Field(default="", max_length=240)


def tarot_receipt_router(readings, payments):
    settings = readings.settings
    store = readings.store

    @asynccontextmanager
    async def lifespan(_app):
        if not settings.tarot_checkout_enabled:
            yield
            return
        async with payments.sunlands_gateway() as gateway:
            yield {"tarot_sunlands_gateway": gateway}

    router = APIRouter(tags=["Tarot"], lifespan=lifespan)

    def payment_return_token(report_id, request_hash):
        message = f"tarot-payment-return:{report_id}:{request_hash}".encode()
        return hmac.digest(settings.sunlands_app_secret.encode(), message, "sha256").hex()

    def same_origin(request):
        page_origin = f"{request.url.scheme}://{request.url.netloc}"
        origin = request.headers.get("origin")
        if settings.app_env == "production" and request.url.scheme != "https":
            raise HTTPException(403, "tarot_https_required")
        if (request.headers.get("sec-fetch-site") == "cross-site"
                or (origin and origin != page_origin)):
            raise HTTPException(403, "tarot_origin_rejected")
        return page_origin

    def receipt_for(body, request_hash, *, checkout=False, staged_draft_hash=None):
        saved = body.model_dump(exclude={"request_key", "draw_reference"})
        cards = Jsonb(saved["cards"])
        with store.connect() as db:
            # Retries keep their existing code, and a code collision draws a different number.
            for _ in range(10):
                code = f"T{10000 + secrets.randbelow(90000)}"
                row = db.execute(
                    """
                    INSERT INTO tarot_receipts(request_hash, claim_code, report_id, question, topic, spread_id,
                                               language, cards, checkout_requested, staged_draft_hash)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING RETURNING claim_code, paid_reading
                    """,
                    (request_hash, code, body.report_id, body.question, body.topic, body.spread_id, body.language, cards,
                     checkout, staged_draft_hash),
                ).fetchone()
                if row is None:
                    row = db.execute(
                        """SELECT claim_code, report_id, question, topic, spread_id, language, cards,
                                  paid_reading, checkout_requested, staged_draft_hash
                           FROM tarot_receipts WHERE request_hash=%s""", (request_hash,),
                    ).fetchone()
                    if row is not None and (row["checkout_requested"] != checkout or row["staged_draft_hash"] != staged_draft_hash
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
        if readings.staged_enabled and not payments.verified_sunlands_order(order):
            return order_status(order)
        result = {"claim_code": receipt["claim_code"], "amount": order["amount"], "order_reference": order["reference"]}
        if purchase := payments.tarot_purchase_event(order):
            result["purchase_event"] = purchase
        if receipt["paid_reading"] is not None:
            return {**result, "state": "paid", "reading": receipt["paid_reading"]}
        if readings.staged_enabled:
            staged = readings.staged_payment_result(request_hash, retry=retry)
            if staged:
                if staged["staged_reading"] is not None:
                    return {**result, "state": "paid", "reading": staged["staged_reading"]}
                if not staged["staged_failed"]:
                    readings.queue_checkout(staged["report_id"], staged=True)
                return {**result, "state": "paid_report_failed" if staged["staged_failed"] else "paid_generating"}
        # A confirmed buyer can start a missing job without waiting for the recovery loop.
        if retry or not readings.checkout_failed(request_hash):
            readings.queue_checkout(request_hash)
        state = "paid_report_failed" if readings.checkout_failed(request_hash) else "paid_generating"
        return {**result, "state": state}

    def order_status(order):
        return {"state": payments.tarot_order_state(order), "amount": order["amount"],
                "order_reference": order["reference"], **payments.tarot_wallet_status(order)}

    @router.post(RECEIPT_PATH)
    def register_receipt(body: TarotReceiptInput, request: Request, line_claim: bool = False):
        same_origin(request)
        if line_claim:
            if not settings.tarot_line_claim_enabled:
                raise HTTPException(404, "tarot_line_claim_unavailable")
        elif settings.tarot_checkout_enabled:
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
        request_hash = store.hash(body.request_key)
        query = urlencode({"id": body.report_id, "lang": body.language, "payment_return": "1"})
        return_token = payment_return_token(body.report_id, request_hash)
        staged_draft_hash = readings.staged_checkout_reference(body) if readings.staged_enabled else None
        receipt = receipt_for(body, request_hash, checkout=True, staged_draft_hash=staged_draft_hash)
        order = payments.order_for(None, tarot_receipt_hash=request_hash)
        if order and order["provider_order"] is not None:
            return paid_result(receipt, order, request_hash, retry=method is not None)
        if (order and json.loads(order["sunlands_order"]).get("state") == "CREATED"
                and payments.tarot_order_state(order) == "review"):
            return order_status(order)
        wallet = payments.tarot_wallet_status(order)
        if method is None and wallet:
            return order_status(order)
        if receipt["paid_reading"] is None and not readings.enabled:
            raise HTTPException(503, "tarot_checkout_reading_unavailable")
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        language = "th-TH" if body.language == "th" else "zh-CN"
        device_type = sunlands_device_type(request.headers)
        gateway = getattr(request.state, "tarot_sunlands_gateway", None)
        try:
            # The browser fragment keeps the recovery credential out of HTTP requests and access logs.
            order = await payments.create_sunlands(None, network, return_url=f"{return_page}?{query}#payment-return={return_token}",
                                                    tarot_receipt_hash=request_hash, gateway=gateway, prepare_only=method is None)
        except HTTPException as error:
            if error.detail not in {"life_order_needs_review", "life_checkout_start_busy", "tarot_order_not_sent"}:
                raise
            saved = payments.order_for(None, tarot_receipt_hash=request_hash)
            if not saved:
                raise
            if error.detail != "life_order_needs_review":
                return order_status(saved)
            try:
                saved = await payments.recheck_tarot_order(saved, source="checkout_recovery")
            except HTTPException:
                return order_status(payments.order_for(None, tarot_receipt_hash=request_hash))
            if payments.verified_sunlands_order(saved):
                return paid_result(receipt, saved, request_hash)
            if payments.tarot_order_state(saved) not in {"pending", "prepared"}:
                return order_status(saved)
            order = payments.existing_sunlands(None, tarot_receipt_hash=request_hash)
        result = {"amount": order["amount"], "order_reference": order["reference"]}
        if method is None:
            await payments.prepare_tarot_checkout(order, language, device_type, gateway=gateway)
            return {**result, "state": "prepared"}
        if receipt["paid_reading"] is None:
            if not staged_draft_hash:
                readings.queue_checkout(request_hash)
        meta_purchase = None
        if not meta_opted_out(request):
            meta_purchase = {}
            if settings.tarot_unlock_meta_capi_access_token:
                user_data = meta_user_data(request)
                if user_data["client_user_agent"]:
                    meta_purchase = {"sourceUrl": return_page, "userData": user_data}
        try:
            launch = await payments.start_sunlands_payment(
                None, method, language, tarot_receipt_hash=request_hash, device_type=device_type, gateway=gateway,
                meta_purchase=meta_purchase,
            )
        except HTTPException as error:
            if error.detail not in {"life_checkout_start_failed", "life_checkout_channel_link_missing"}:
                raise
            launch = {"redirect_url": None}
        current = payments.order_for(None, tarot_receipt_hash=request_hash)
        if current["provider_order"] is not None:
            return paid_result(receipt, current, request_hash)
        status = order_status(current)
        return {**status, "redirect_url": launch["redirect_url"] if status["state"] != "review" else None}

    @router.post(f"{PAYMENT_PATH}/prepare")
    async def prepare_payment(body: TarotReceiptInput, request: Request):
        return await checkout(body, request)

    @router.post(PAYMENT_PATH)
    async def create_payment(body: TarotPaymentInput, request: Request):
        receipt = TarotReceiptInput.model_validate(body.model_dump(exclude={"method"}))
        return await checkout(receipt, request, method=body.method)

    @router.post(f"{PAYMENT_PATH}/status")
    async def payment_status(body: TarotReportKey | TarotPaymentReturn, request: Request,
                             check: bool = False, retry_report: bool = False):
        arrived = monotonic()
        same_origin(request)
        trace_id = uuid4().hex

        def observed(result):
            log_tarot_timing("checkout_response", report_id=body.report_id, trace_id=trace_id,
                             status=result["state"], duration_ms=round((monotonic() - arrived) * 1000, 2))
            return result

        if isinstance(body, TarotPaymentReturn):
            with store.connect() as db:
                receipt = db.execute("""
                    SELECT request_hash, claim_code, paid_reading, question, topic, spread_id, language, cards
                    FROM tarot_receipts WHERE report_id=%s AND checkout_requested
                """, (body.report_id,)).fetchone()
            if not receipt or not hmac.compare_digest(
                    body.return_token, payment_return_token(body.report_id, receipt["request_hash"])):
                return {"state": "none"}
            order = payments.order_for(None, tarot_receipt_hash=receipt["request_hash"])
            if not order or json.loads(order["sunlands_order"]).get("createdAt", 0) < time() - TAROT_RECONCILIATION_WINDOW:
                return {"state": "none"}
            if check:
                try:
                    order = await payments.recheck_tarot_order(order)
                except HTTPException:
                    order = payments.order_for(None, tarot_receipt_hash=receipt["request_hash"])
            if not payments.verified_sunlands_order(order):
                return order_status(order) if payments.tarot_order_state(order) == "review" else {"state": "pending"}
            result = paid_result(receipt, order, receipt["request_hash"], retry=retry_report)
            if result["state"] == "paid":
                result["report"] = {name: receipt[name] for name in ("question", "topic", "spread_id", "language", "cards")}
                result["report"]["created_at"] = json.loads(order["sunlands_order"])["createdAt"]
            return observed(result)
        request_hash = store.hash(body.request_key)
        with store.connect() as db:
            receipt = db.execute("SELECT claim_code, paid_reading FROM tarot_receipts WHERE request_hash=%s AND report_id=%s",
                                 (request_hash, body.report_id)).fetchone()
        order = payments.order_for(None, tarot_receipt_hash=request_hash) if receipt else None
        if not order:
            return {"state": "none"}
        if check:
            order = await payments.recheck_tarot_order(order)
        if order["provider_order"] is not None:
            return observed(paid_result(receipt, order, request_hash, retry=retry_report))
        return order_status(order)

    return router
