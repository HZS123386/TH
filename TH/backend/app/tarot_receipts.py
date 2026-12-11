"""Save Tarot reports for checkout and customer support."""

import asyncio
from contextlib import nullcontext
import hmac
import json
import secrets
from time import monotonic, time
from typing import Literal
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request
from psycopg.types.json import Jsonb
from pydantic import Field

from .life_card_payments import (
    FATE_CHECKOUT_WALLETS, PAYMENT_REPORT, TAROT_RECONCILIATION_WINDOW, TAROT_WALLET_SWITCH_TIMEOUT,
    elapsed_ms, payment_db_call, sunlands_device_type,
)
from .meta_conversions import meta_opted_out, meta_user_data
from .schemas import Input
from .tarot_readings import (
    TAROT_REFUND_REVIEW, TAROT_REPLACEMENT_CONSENT, TAROT_REPLACEMENT_SAVED, TarotOverviewRequest, TarotRequest, ordered_draws,
)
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


class TarotReceiptInput(TarotOverviewRequest, TarotReportKey):
    pass


class TarotPaymentInput(TarotReceiptInput):
    method: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"] | None = None
    expected_amount: int | None = Field(gt=0, strict=True)
    reading_language: Literal["zh", "th"] | None = None


class TarotReceiptLookup(Input):
    code: str = Field(pattern=rf"^(?:{CLAIM_CODE_FORMAT}|[0-9]{{12}})$")
    check_payment: bool = False


class TarotReceiptAction(Input):
    code: str = Field(pattern=rf"^{CLAIM_CODE_FORMAT}$")
    action: Literal["accept", "mark_sent", "replacement_consent", "refund_review", "resume_frozen", "frozen_review"]
    note: str = Field(default="", max_length=240)


def tarot_receipt_router(readings, payments):
    settings = readings.settings
    store = readings.store

    def checkout_methods():
        return FATE_CHECKOUT_WALLETS if settings.tarot_line_pay_enabled else FATE_CHECKOUT_WALLETS[:1]

    def prepare_enabled(report_id):
        return bool(report_id and settings.tarot_prepare_enabled
                    and int(store.hash(report_id)[:8], 16) % 100 < settings.tarot_prepare_percent)

    router = APIRouter(tags=["Tarot"])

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

    def receipt_for(body, request_hash, *, checkout=False, staged_draft_hash=None, preview_input_hash=None):
        saved = body.model_dump(exclude={"request_key", "draw_reference", "background"})
        cards = Jsonb(saved["cards"])
        with store.connect() as db:
            if staged_draft_hash:
                draft = db.execute("SELECT staged_preview FROM tarot_draw_drafts WHERE draft_hash=%s FOR UPDATE",
                                   (staged_draft_hash,)).fetchone()
                preview = draft["staged_preview"] if draft else None
                if draft is None or (preview and any(preview[name] != saved[name] for name in ("language", "topic"))):
                    raise HTTPException(409, "tarot_draw_plan_conflict")
            # Retries keep their existing code, and a code collision draws a different number.
            for _ in range(10):
                code = f"T{10000 + secrets.randbelow(90000)}"
                row = db.execute(
                    """
                    INSERT INTO tarot_receipts(request_hash, claim_code, report_id, question, topic, spread_id,
                                               language, cards, checkout_requested, staged_draft_hash, preview_input_hash)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING RETURNING claim_code, paid_reading, staged_draft_hash
                    """,
                    (request_hash, code, body.report_id, body.question, body.topic, body.spread_id, body.language, cards,
                      checkout, staged_draft_hash, preview_input_hash),
                ).fetchone()
                if row is None:
                    row = db.execute(
                        """SELECT claim_code, report_id, question, topic, spread_id, language, cards,
                                  paid_reading, checkout_requested, staged_draft_hash, preview_input_hash
                           FROM tarot_receipts WHERE request_hash=%s FOR UPDATE""", (request_hash,),
                    ).fetchone()
                    if row is not None and (row["checkout_requested"] != checkout
                                            or (staged_draft_hash and row["staged_draft_hash"] != staged_draft_hash)
                                            or (preview_input_hash and row["preview_input_hash"] not in (None, preview_input_hash))
                                            or any(row[field] != value for field, value in saved.items())):
                        raise HTTPException(409, "tarot_receipt_conflict")
                    if row is not None and preview_input_hash and row["preview_input_hash"] is None:
                        db.execute("UPDATE tarot_receipts SET preview_input_hash=%s WHERE request_hash=%s",
                                   (preview_input_hash, request_hash))
                    if row is None and checkout and db.execute(
                            "SELECT 1 FROM tarot_receipts WHERE report_id=%s AND checkout_requested", (body.report_id,),
                    ).fetchone():
                        raise HTTPException(409, "tarot_receipt_conflict")
                if row is not None:
                    return row
        raise HTTPException(503, "busy")

    def paid_result(receipt, order, request_hash, *, retry=False):
        if not payments.verified_sunlands_order(order):
            return order_status(order)
        staged_receipt = receipt["staged_draft_hash"] is not None
        result = {"claim_code": receipt["claim_code"], "amount": order["amount"], "order_reference": order["reference"]}
        if not settings.tarot_local_payment_isolated and (purchase := payments.tarot_purchase_event(order)):
            result["purchase_event"] = purchase
        if receipt["paid_reading"] is not None:
            with store.connect() as db:
                action = readings.report_review_action(db, receipt["claim_code"])
            if action == TAROT_REPLACEMENT_SAVED:
                result["report_resolution"] = "replacement"
            return {**result, "state": "paid", "reading": receipt["paid_reading"]}
        if staged_receipt:
            staged = readings.staged_payment_result(request_hash, retry=retry)
            if staged:
                if staged["staged_reading"] is not None:
                    return {**result, "state": "paid", "reading": staged["staged_reading"]}
                if not staged["staged_failed"] and staged["plan_ready"]:
                    readings.queue_checkout(staged["report_id"], staged=True)
                failed = staged["staged_failed"] or staged["plan_stalled"]
                return {**result, "state": "paid_report_failed" if failed else "paid_generating"}
        formal = readings.formal_for_receipt(request_hash)
        if formal and formal["reading"] is not None:
            return {**result, "state": "paid", "reading": readings.unlock_formal(request_hash, formal["reading"])}
        if reason := readings.formal_review_reason(formal):
            with store.connect() as db:
                action = readings.report_review_action(db, receipt["claim_code"])
            if action == TAROT_REPLACEMENT_CONSENT and reason == "tarot_report_source_missing":
                if retry or not readings.checkout_failed(request_hash):
                    readings.queue_checkout(request_hash)
                failed = readings.checkout_failed(request_hash)
                return {**result, "state": "paid_report_failed" if failed else "paid_generating",
                        "report_resolution": "replacement_failed" if failed else "replacement_pending"}
            return {**result, "state": "paid_report_failed", "report_error": reason,
                    "report_resolution": "refund_review" if action == TAROT_REFUND_REVIEW else "manual_review"}
        if formal.get("recovery_pending"):
            return {**result, "state": "paid_generating"}
        # A confirmed buyer can resume a known historical report without waiting for the recovery loop.
        if retry or not readings.checkout_failed(request_hash):
            readings.queue_checkout(request_hash)
        state = "paid_report_failed" if readings.checkout_failed(request_hash) else "paid_generating"
        return {**result, "state": state}

    def order_status(order):
        state = payments.tarot_order_state(order)
        result = {"state": state, "amount": order["amount"], "order_reference": order["reference"],
                  **payments.sunlands_wallet_status(order)}
        if state == "creating" and json.loads(order["sunlands_order"]).get("tarotPreparationOnly"):
            result["preparation_only"] = True
        return result

    @router.post(RECEIPT_PATH)
    def register_receipt(body: TarotReceiptInput, request: Request):
        origin = same_origin(request)
        if payments.tarot_conversion_mode(origin) != "line_friend":
            raise HTTPException(403, "tarot_payment_required")
        receipt = receipt_for(body, store.hash(body.request_key))
        return {"claim_code": receipt["claim_code"]}

    @router.get(PAYMENT_PATH)
    def payment_options(request: Request, report_id: str | None = Query(default=None, pattern=r"^MIRA-[A-Z0-9-]{1,43}$")):
        origin = same_origin(request)
        mode = payments.tarot_conversion_mode(origin)
        if mode == "line_friend":
            return {"enabled": False, "amount": 0}
        if not settings.tarot_checkout_enabled:
            return {"enabled": False, "amount": payments.tarot_amount, "reason": "checkout_disabled"}
        if origin not in payments.tarot_return_pages:
            return {"enabled": False, "amount": payments.tarot_amount, "reason": "return_origin_mismatch"}
        result = {"enabled": True, "amount": payments.tarot_amount, "methods": checkout_methods()}
        if settings.tarot_payment_test_mode:
            result["test_mode"] = True
        elif settings.tarot_local_payment_live:
            result["local_live_mode"] = True
        if prepare_enabled(report_id):
            result["prepare_enabled"] = True
        return result

    def prepared_receipt(db, body, request_hash, preview_input, input_hash):
        # Verify the same immutable receipt, frozen draw and persisted preview together.
        receipt = db.execute("""
            SELECT r.claim_code, r.paid_reading, r.staged_draft_hash, r.checkout_requested,
                   r.report_id, r.question, r.spread_id, r.language, r.topic, r.cards, r.preview_input_hash,
                   d.draft_hash, d.revision, d.spread_id AS draw_spread, d.reading_question,
                   d.drawn_cards, d.question_plan IS NOT NULL AS has_plan,
                   p.payload IS NOT NULL AND p.failure_code IS NULL AS has_preview, p.report_context
            FROM tarot_receipts r
            LEFT JOIN tarot_draw_drafts d ON d.report_id=r.report_id
            LEFT JOIN tarot_report_previews p ON p.report_id=r.report_id AND p.input_hash=r.preview_input_hash
            WHERE r.request_hash=%s
        """, (request_hash,)).fetchone()
        if not receipt or receipt["staged_draft_hash"] or not receipt["preview_input_hash"]:
            return None
        context = preview_input.model_dump(include=set(TarotRequest.model_fields))
        ref = body.draw_reference
        if not ref and not receipt["draft_hash"]:
            return None  # Keep historical receipts on the original recovery path.
        if ref and receipt["draft_hash"] and (
                receipt["draft_hash"] != store.hash(ref.request_key) or receipt["revision"] != ref.revision
                or receipt["draw_spread"] != body.spread_id or receipt["reading_question"] != body.question
                or (receipt["drawn_cards"] is not None and receipt["drawn_cards"] != ordered_draws(body.cards))):
            raise HTTPException(409, "tarot_draw_plan_conflict")
        if (not receipt["checkout_requested"] or receipt["report_id"] != body.report_id
                or any(receipt[name] != value for name, value in context.items())
                or receipt["preview_input_hash"] != input_hash
                or (receipt["report_context"] is not None and receipt["report_context"] != context)):
            raise HTTPException(409, "tarot_receipt_conflict")
        if (ref and receipt["draft_hash"] and receipt["has_plan"] and receipt["drawn_cards"] is not None
                and receipt["has_preview"] and receipt["report_context"] is not None and receipt["paid_reading"] is None):
            return receipt
        return None

    def bind_checkout_receipt(body, request_hash, network, order, already_paid, preview_input, input_hash):
        staged_draft_hash = readings.staged_checkout_reference(body) if readings.staged_enabled and not already_paid else None
        if staged_draft_hash or already_paid:
            input_hash = None
        else:
            formal_key = (body.report_id, input_hash)
            if body.draw_reference is not None:
                readings.bind_draw_plan(body, body.report_id, body.draw_reference, require_plan=False)
                formal = readings.formal_report(formal_key, body=preview_input, recovery_network="tarot:" + network)
                if not order and formal["failure_code"] == "tarot_report_source_missing":
                    raise HTTPException(409, "tarot_report_source_missing")
            else:
                # Older links have no draw credential and must still prove their original report or order exists.
                formal = readings.formal_report(formal_key)
                if not order and (not formal or formal["payload"] is None):
                    raise HTTPException(409, formal["failure_code"] if formal and formal["failure_code"] else "tarot_preview_pending")
                if not formal:
                    input_hash = None
        return receipt_for(body, request_hash, checkout=True, staged_draft_hash=staged_draft_hash,
                           preview_input_hash=input_hash)

    async def checkout(body: TarotReceiptInput, request: Request, *, start=False, method=None, expected_amount=None,
                       reading_language=None, started=None, profile=None):
        started = started if started is not None else monotonic()
        origin = same_origin(request)
        if not settings.tarot_checkout_enabled or payments.tarot_conversion_mode(origin) == "line_friend":
            raise HTTPException(404, "tarot_checkout_unavailable")
        return_page = payments.tarot_return_pages.get(origin)
        if not return_page:
            raise HTTPException(409, "life_checkout_return_unavailable")
        request_hash = store.hash(body.request_key)
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        if body.draw_reference and body.draw_reference.report_id != body.report_id:
            raise HTTPException(409, "tarot_draw_plan_conflict")
        enrolled = prepare_enabled(body.report_id)
        lock = payments.tarot_checkout_lock(request_hash) if enrolled else nullcontext()
        lock_started = monotonic()
        async with lock as db:
            if profile is not None:
                profile["lock_ms"] = elapsed_ms(lock_started)

            async def current_order():
                return await payment_db_call(payments.order_for, None, tarot_receipt_hash=request_hash, db=db)

            binding = monotonic()
            order = await current_order()
            already_paid = order and order["provider_order"] is not None
            methods = checkout_methods()
            if start and not already_paid and method is None and len(methods) != 1:
                raise HTTPException(409, "tarot_payment_method_required")
            preview_input = TarotOverviewRequest.model_validate(body.model_dump(exclude={"report_id", "request_key"}))
            input_hash = readings.preview_input_hash(preview_input)
            receipt = None
            prepared_order = payments.prepared_tarot_order(order) if start and db is not None and not readings.staged_enabled else None
            if prepared_order is not None:
                receipt = await payment_db_call(prepared_receipt, db, body, request_hash, preview_input, input_hash)
            if receipt is None:
                prepared_order = None
                receipt = await payment_db_call(bind_checkout_receipt, body, request_hash, network, order,
                                                already_paid, preview_input, input_hash)
                if enrolled:
                    order = await current_order()
            if profile is not None:
                profile.update(binding_ms=elapsed_ms(binding), fast_path=prepared_order is not None)
            wallet = payments.sunlands_wallet_status(order)
            if order and order["provider_order"] is not None:
                return paid_result(receipt, order, request_hash, retry=start)
            if not start and order and payments.tarot_order_state(order) != "prepared":
                return order_status(order)
            resume_only = False
            if start:
                actual_amount = order["amount"] if order else payments.tarot_amount
                if expected_amount != actual_amount:
                    return {**(order_status(order) if order else {"state": "none"}), "amount": actual_amount,
                            "amount_confirmation_required": True}
                if method is None:
                    method = wallet["wallet_method"] if wallet.get("wallet_state") == "resume" else methods[0]
                resume_only = method not in methods
                if resume_only and (wallet.get("wallet_state") != "resume" or wallet.get("wallet_method") != method):
                    raise HTTPException(409, "life_checkout_method_unavailable")
            if start and wallet.get("wallet_state") == "check_only" and wallet.get("wallet_method") == method:
                try:
                    async with asyncio.timeout(TAROT_WALLET_SWITCH_TIMEOUT):
                        order = await payments.recheck_tarot_order(order, source="checkout_recovery")
                except (HTTPException, TimeoutError):
                    order = await current_order()
                if payments.verified_sunlands_order(order):
                    return paid_result(receipt, order, request_hash)
                wallet = payments.sunlands_wallet_status(order)
            if (order and json.loads(order["sunlands_order"]).get("state") == "CREATED"
                    and payments.tarot_order_state(order) == "review" and (method is None or not wallet)):
                return order_status(order)
            language = "th-TH" if body.language == "th" else "zh-CN"
            device_type = sunlands_device_type(request.headers)
            try:
                # The browser fragment keeps the recovery credential out of HTTP requests and access logs.
                if prepared_order is not None:
                    order = prepared_order
                else:
                    query = urlencode({"id": body.report_id, "lang": body.language, "payment_return": "1"})
                    return_token = payment_return_token(body.report_id, request_hash)
                    order = await payments.create_sunlands(
                        None, network, return_url=f"{return_page}?{query}#payment-return={return_token}",
                        tarot_receipt_hash=request_hash, prepare_only=method is None,
                    )
            except HTTPException as error:
                if error.detail not in {"life_order_needs_review", "life_checkout_start_busy", "tarot_order_not_sent"}:
                    raise
                saved = await current_order()
                if not saved:
                    raise
                if error.detail != "life_order_needs_review":
                    return order_status(saved)
                try:
                    saved = await payments.recheck_tarot_order(saved, source="checkout_recovery")
                except HTTPException:
                    return order_status(await current_order())
                if payments.verified_sunlands_order(saved):
                    return paid_result(receipt, saved, request_hash)
                if payments.tarot_order_state(saved) not in {"pending", "prepared"}:
                    return order_status(saved)
                order = await payment_db_call(payments.existing_sunlands, None, tarot_receipt_hash=request_hash,
                                              for_checkout=method is None)
            result = {"amount": order["amount"], "order_reference": order["reference"]}
            if method is None:
                prepared = await payments.prepare_sunlands_checkout(order, language, device_type, require_payable=True)
                if prepared is None:
                    saved = await current_order()
                    saved = await payments.recheck_tarot_order(saved, source="checkout_quote")
                    if payments.verified_sunlands_order(saved):
                        return paid_result(receipt, saved, request_hash)
                    raise HTTPException(409, "life_payment_required")
                if not prepared:
                    raise HTTPException(409, "life_checkout_method_unavailable")
                log_tarot_timing("wallet_prepare_ready", report_id=body.report_id,
                                 duration_ms=round((monotonic() - started) * 1000, 2))
                return {**result, "state": "prepared",
                        "quote_expires_in": payments.sunlands_quote_expires_in(order, language, device_type)}
            if expected_amount != order["amount"]:
                # Another request can create a persistent order before this request reaches the gateway.
                current = await current_order()
                return {**order_status(current), "amount_confirmation_required": True}
            meta_purchase = None
            if not settings.tarot_local_payment_isolated and not meta_opted_out(request):
                meta_purchase = {}
                if settings.tarot_unlock_meta_capi_access_token:
                    user_data = meta_user_data(request)
                    if user_data["client_user_agent"]:
                        meta_purchase = {"sourceUrl": return_page, "userData": user_data}
            try:
                launch = await payments.start_sunlands_payment(
                    None, method, language, tarot_receipt_hash=request_hash, device_type=device_type,
                    meta_purchase=meta_purchase, resume_only=resume_only, expected_amount=expected_amount,
                    reading_language=reading_language if body.draw_reference and reading_language != body.language else None,
                    profile=profile, request_started=started,
                )
            except HTTPException as error:
                if error.detail in {"tarot_switch_status_unknown", "tarot_switch_old_trade_open", "tarot_switch_method_unavailable"}:
                    launch = {"redirect_url": None, "switch_block_reason": error.detail}
                elif error.detail in {"life_checkout_start_failed", "life_checkout_channel_link_missing"}:
                    launch = {"redirect_url": None}
                else:
                    raise
            # A callback can settle after the link transaction commits. Read its latest state
            # on the checkout lock connection before returning a redirect or unlocking a report.
            refreshing = monotonic()
            current = await current_order()
            if profile is not None:
                profile["final_read_ms"] = elapsed_ms(refreshing)
            if launch.get("amount_confirmation_required"):
                return {**order_status(current), "amount_confirmation_required": True}
            if current["provider_order"] is not None:
                return paid_result(receipt, current, request_hash)
            status = order_status(current)
            status["redirect_url"] = launch["redirect_url"] if status["state"] != "review" or launch.get("resumed_wallet") else None
            if status["redirect_url"]:
                log_tarot_timing("wallet_link_response", report_id=body.report_id, channel=method,
                                 duration_ms=round((monotonic() - started) * 1000, 2))
            if launch.get("switch_block_reason"):
                status["switch_block_reason"] = launch["switch_block_reason"]
            elif wallet and not status["redirect_url"] and (method != wallet.get("wallet_method") or wallet["wallet_state"] == "retry"):
                status["switch_block_reason"] = "tarot_switch_launch_unconfirmed"
            return status

    @router.post(f"{PAYMENT_PATH}/prepare")
    async def prepare_payment(body: TarotReceiptInput, request: Request):
        if not prepare_enabled(body.report_id):
            raise HTTPException(404, "tarot_prepare_unavailable")
        return await checkout(body, request)

    @router.post(PAYMENT_PATH)
    async def create_payment(body: TarotPaymentInput, request: Request):
        started = monotonic()
        profile = {"fast_path": False}
        token = PAYMENT_REPORT.set(body.report_id)
        try:
            receipt = TarotReceiptInput.model_validate(body.model_dump(exclude={"method", "expected_amount", "reading_language"}))
            return await checkout(receipt, request, start=True, method=body.method, expected_amount=body.expected_amount,
                                  reading_language=body.reading_language, started=started, profile=profile)
        finally:
            log_tarot_timing("wallet_start_profile", report_id=body.report_id, duration_ms=elapsed_ms(started), **profile)
            PAYMENT_REPORT.reset(token)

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
                    SELECT request_hash, claim_code, paid_reading, staged_draft_hash, question, topic, spread_id, language, cards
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
                details = json.loads(order["sunlands_order"])
                reading_language = (details.get("tarotWallet") or {}).get("readingLanguage")
                if reading_language and result["reading"].get("language") == reading_language:
                    result["report"]["language"] = reading_language
                result["report"]["created_at"] = details["createdAt"]
            return observed(result)
        request_hash = store.hash(body.request_key)
        with store.connect() as db:
            receipt = db.execute("SELECT claim_code, paid_reading, staged_draft_hash FROM tarot_receipts WHERE request_hash=%s AND report_id=%s",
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
