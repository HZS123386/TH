"""Save Tarot reports for checkout and customer support."""

import asyncio
from contextlib import nullcontext
from hashlib import sha256
import hmac
import json
import secrets
from time import monotonic, time
from typing import Literal
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import Field

from .life_card_payments import (
    FATE_CHECKOUT_WALLETS, PAYMENT_REPORT, TAROT_RECONCILIATION_WINDOW, TAROT_TRUEMONEY, TAROT_WALLET_SWITCH_TIMEOUT,
    elapsed_ms, payment_db_call, sunlands_device_type,
)
from .meta_conversions import meta_opted_out, meta_user_data
from .mira_chat import LEGACY_PAID_TURNS, PAID_TURNS, MiraQuestion, free_chat, paid_chat
from .schemas import Input
from .tarot_readings import (
    TAROT_REFUND_REVIEW, TAROT_REPLACEMENT_CONSENT, TAROT_REPLACEMENT_SAVED, SelectedCard, TarotDrawReference,
    MIRA_THREE, TarotOverviewRequest, TarotRequest, ordered_draws, paid_card_progress,
)
from .tarot_analytics import log_tarot_timing, mira_order_visit

RECEIPT_PATH = "/api/tarot/receipts"
PAYMENT_PATH = "/api/tarot/payment"
TAROT_QUOTE_TTL = 5 * 60
CLAIM_CODE_FORMAT = r"T(?:[1-9][0-9]{4}|-(?:[0-9A-HJKMNP-TV-Z]{12}|[1-9][0-9]{5,17}))"


class TarotReportKey(Input):
    request_key: str = Field(pattern=r"^(?:[a-f0-9]{32}|restore-[a-f0-9]{64})$")
    report_id: str = Field(max_length=48, pattern=r"^MIRA-[A-Z0-9-]+$")


class TarotWalletHandoff(TarotReportKey):
    order_reference: str = Field(pattern=r"^[0-9]{12}$")
    method: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"]


class TarotDrawRecovery(Input):
    draw_reference: TarotDrawReference


class TarotPaymentReturn(Input):
    report_id: str = Field(max_length=48, pattern=r"^MIRA-[A-Z0-9-]+$")
    return_token: str = Field(pattern=r"^[a-f0-9]{64}$")


class MiraChatRequest(Input):
    proof: TarotReportKey | TarotPaymentReturn
    message: MiraQuestion | None = None


class MiraFreeChatRequest(Input):
    draw_reference: TarotDrawReference
    message: MiraQuestion


class TarotReceiptInput(TarotOverviewRequest, TarotReportKey):
    pass


class TarotFirstPick(TarotReportKey):
    draw_reference: TarotDrawReference
    first_card: SelectedCard
    language: Literal["zh", "th"]


class TarotPaymentInput(TarotReceiptInput):
    method: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"] | None = None
    prefetch: bool = Field(default=False, strict=True)
    recover_prepared_reference: str | None = Field(default=None, pattern=r"^[0-9]{12}$")
    # Open pages may still send the displayed price. Only the server order determines the charge.
    expected_amount: int | None = Field(default=None, gt=0, strict=True)
    reading_language: Literal["zh", "th"] | None = None


TarotReceiptSite = Literal["t32", "t59", "line", "mira"]


class TarotReceiptLookup(Input):
    site: TarotReceiptSite | None = None
    code: str = Field(pattern=rf"^(?:{CLAIM_CODE_FORMAT}|[0-9]{{12}})$")
    check_payment: bool = False


class TarotReceiptAction(Input):
    site: TarotReceiptSite | None = None
    code: str = Field(pattern=rf"^{CLAIM_CODE_FORMAT}$")
    action: Literal["accept", "mark_sent", "replacement_consent", "refund_review", "resume_frozen", "frozen_review"]
    note: str = Field(default="", max_length=240)


def tarot_receipt_router(readings, payments):
    settings = readings.settings
    store = readings.store

    def checkout_methods(*, mira=False):
        enabled = (settings.mira_line_pay_enabled if mira or settings.tarot_site == "mira"
                   else settings.tarot_line_pay_enabled)
        return FATE_CHECKOUT_WALLETS if enabled else (TAROT_TRUEMONEY,)

    def needs_three_paragraph_writer(report_id):
        with store.tarot_checkout_connection() as db:
            return db.execute("""
                SELECT 1 FROM tarot_draw_drafts WHERE report_id=%s AND question_plan->>'report_style'=%s
            """, (report_id, MIRA_THREE)).fetchone() is not None

    def prepare_enabled(report_id):
        return bool(report_id and settings.tarot_prepare_enabled
                    and int(store.hash(report_id)[:8], 16) % 100 < settings.tarot_prepare_percent)

    def can_prefetch_wallet(*, mira=False):
        # Keep the existing host-wide guard. Mira's second wallet can only narrow early-link access.
        if mira and settings.mira_line_pay_enabled:
            return False
        # A live preview can request a real wallet link before the first tap only with explicit opt-in.
        return checkout_methods() == (TAROT_TRUEMONEY,) and (
            not settings.tarot_local_payment_live or settings.tarot_local_live_wallet_links
        )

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

    def require_checkout_site(mira: bool):
        if settings.tarot_site and (settings.tarot_site == "mira") != mira:
            raise HTTPException(404, "tarot_checkout_unavailable")

    def pending_draw_hash(ref):
        return store.hash(f"{ref.request_key}:{ref.revision}")

    def recovery_key(report_id, request_hash):
        message = f"tarot-checkout-recovery:{report_id}:{request_hash}".encode()
        return "restore-" + hmac.digest(settings.sunlands_app_secret.encode(), message, "sha256").hex()

    def recover_preparation(ref):
        # An unfinished draw and a bound receipt have different proofs of ownership.
        with store.tarot_checkout_connection() as db:
            row = db.execute("""
                SELECT t.request_hash, t.pending_draw_hash, t.checkout_requested, t.language, t.question,
                       t.spread_id, t.topic, t.cards, t.preview_input_hash, t.staged_draft_hash,
                       d.draft_hash, d.revision
                FROM tarot_receipts t
                JOIN life_card_payments p ON p.tarot_receipt_hash=t.request_hash
                LEFT JOIN tarot_draw_drafts d ON d.report_id=t.report_id
                WHERE t.report_id=%s AND (t.checkout_requested OR t.pending_draw_hash IS NOT NULL)
                  AND p.provider_order IS NULL AND p.sunlands_order::jsonb->>'tarotPreparationOnly'='true'
                  AND p.sunlands_order::jsonb->>'tarotWallet' IS NULL
            """, (ref.report_id,)).fetchone()
        if not row:
            return {"state": "none"}
        if (row["pending_draw_hash"] is not None
                and not hmac.compare_digest(row["pending_draw_hash"], pending_draw_hash(ref))):
            raise HTTPException(409, "tarot_draw_plan_conflict")
        if row["checkout_requested"] or row["draft_hash"] is not None:
            if (row["revision"] != ref.revision or not row["draft_hash"]
                    or not hmac.compare_digest(row["draft_hash"], store.hash(ref.request_key))):
                raise HTTPException(409, "tarot_draw_plan_conflict")
        result = {"state": "prepared", "recovery_key": recovery_key(ref.report_id, row["request_hash"])}
        if row["checkout_requested"]:
            # A legacy receipt must not become recoverable by attaching an unrelated draft to its ID.
            if row["staged_draft_hash"] is not None:
                if row["staged_draft_hash"] != row["draft_hash"]:
                    raise HTTPException(409, "tarot_draw_plan_conflict")
            else:
                overview = TarotOverviewRequest(draw_reference=ref, **{
                    name: row[name] for name in ("question", "spread_id", "topic", "language", "cards")
                })
                if readings.preview_input_hash(overview) != row["preview_input_hash"]:
                    raise HTTPException(409, "tarot_draw_plan_conflict")
            result["language"] = row["language"]
        return result

    def resolve_recovery(body, locked_db=None):
        with store.tarot_checkout_connection() if locked_db is None else nullcontext(locked_db) as db:
            row = db.execute("""
                SELECT request_hash FROM tarot_receipts
                WHERE report_id=%s AND (checkout_requested OR pending_draw_hash IS NOT NULL)
            """, (body.report_id,)).fetchone()
        if (not row or not settings.sunlands_app_secret or not hmac.compare_digest(
                body.request_key, recovery_key(body.report_id, row["request_hash"]))):
            raise HTTPException(409, "tarot_receipt_conflict")
        return row["request_hash"]

    def validate_first_pick(db, body, request_hash, order):
        ref = body.draw_reference
        binding = pending_draw_hash(ref)
        draft_hash = store.hash(ref.request_key)
        # Cards-first draws have no persisted question or plan until reflection.
        rows = db.execute("""
            SELECT draft_hash, revision, report_id, question_plan, drawn_cards FROM tarot_draw_drafts
            WHERE report_id=%s OR draft_hash=%s
        """, (body.report_id, draft_hash)).fetchall()
        for row in rows:
            if (row["draft_hash"] != draft_hash or row["revision"] != ref.revision
                    or row["report_id"] not in (None, body.report_id)):
                raise HTTPException(409, "tarot_draw_plan_conflict")
            if ((row["question_plan"] or {}).get("source") == "library" and row["drawn_cards"]
                    and row["drawn_cards"][:1] != ordered_draws([body.first_card])):
                raise HTTPException(409, "tarot_draw_plan_conflict")
        if order and not db.execute("""
            SELECT 1 FROM tarot_receipts WHERE request_hash=%s AND report_id=%s AND pending_draw_hash=%s
        """, (request_hash, body.report_id, binding)).fetchone():
            raise HTTPException(409, "tarot_receipt_conflict")
        return body.report_id, binding, body.language

    def receipt_for(body, request_hash, *, checkout=False, staged_draft_hash=None, preview_input_hash=None, line_reading=None):
        saved = body.model_dump(exclude={"request_key", "draw_reference", "background"})
        cards = Jsonb(saved["cards"])
        with store.tarot_checkout_connection() if checkout else store.connect() as db:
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
                                               language, cards, checkout_requested, staged_draft_hash, preview_input_hash, paid_reading)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING RETURNING claim_code, paid_reading, staged_draft_hash
                    """,
                    (request_hash, code, body.report_id, body.question, body.topic, body.spread_id, body.language, cards,
                     checkout, staged_draft_hash, preview_input_hash, Jsonb(line_reading) if line_reading else None),
                ).fetchone()
                if row is None:
                    row = db.execute(
                        """SELECT claim_code, report_id, question, topic, spread_id, language, cards,
                                  paid_reading, checkout_requested, staged_draft_hash, preview_input_hash, pending_draw_hash
                           FROM tarot_receipts WHERE request_hash=%s FOR UPDATE""", (request_hash,),
                    ).fetchone()
                    if row is not None and row["pending_draw_hash"] is not None:
                        if (not checkout or row["report_id"] != body.report_id or not body.draw_reference
                                or row["pending_draw_hash"] != pending_draw_hash(body.draw_reference)
                                or not (staged_draft_hash or preview_input_hash)):
                            raise HTTPException(409, "tarot_receipt_conflict")
                        # Only the complete, verified draw may consume a reservation and issue its claim code.
                        try:
                            with db.transaction():
                                return db.execute("""
                                    UPDATE tarot_receipts SET pending_draw_hash=NULL, checkout_requested=TRUE,
                                        claim_code=%s, question=%s, topic=%s, spread_id=%s, language=%s, cards=%s,
                                        staged_draft_hash=%s, preview_input_hash=%s
                                    WHERE request_hash=%s RETURNING claim_code, paid_reading, staged_draft_hash
                                """, (code, body.question, body.topic, body.spread_id, body.language, cards,
                                      staged_draft_hash, preview_input_hash, request_hash)).fetchone()
                        except UniqueViolation:
                            continue
                    if row is not None and (row["checkout_requested"] != checkout
                                            or (staged_draft_hash and row["staged_draft_hash"] != staged_draft_hash)
                                            or (preview_input_hash and row["preview_input_hash"] not in (None, preview_input_hash))
                                            or any(row[field] != value for field, value in saved.items())):
                        raise HTTPException(409, "tarot_receipt_conflict")
                    if row is not None and preview_input_hash and row["preview_input_hash"] is None:
                        db.execute("UPDATE tarot_receipts SET preview_input_hash=%s WHERE request_hash=%s",
                                   (preview_input_hash, request_hash))
                    if row is None and checkout and db.execute(
                            "SELECT 1 FROM tarot_receipts WHERE report_id=%s AND (checkout_requested OR pending_draw_hash IS NOT NULL)",
                            (body.report_id,),
                    ).fetchone():
                        raise HTTPException(409, "tarot_receipt_conflict")
                if row is not None:
                    return row
        raise HTTPException(503, "busy")

    def saved_report_action(claim_code):
        with store.tarot_status_connection() as db:
            return readings.report_review_action(db, claim_code)

    async def paid_result(receipt, order, *, retry=False):
        if not payments.verified_sunlands_order(order):
            return None
        if receipt is None:
            raise HTTPException(409, "tarot_receipt_conflict")
        request_hash = order["tarot_receipt_hash"]
        staged_receipt = receipt["staged_draft_hash"] is not None
        result = {"claim_code": receipt["claim_code"], "amount": order["amount"], "order_reference": order["reference"]}
        if not settings.tarot_local_payment_isolated and (purchase := payments.tarot_purchase_event(order)):
            result["purchase_event"] = purchase
        if receipt["paid_reading"] is not None:
            action = await payment_db_call(saved_report_action, receipt["claim_code"])
            if action == TAROT_REPLACEMENT_SAVED:
                result["report_resolution"] = "replacement"
            return {**result, "state": "paid", "reading": receipt["paid_reading"]}
        if staged_receipt:
            staged = await payment_db_call(readings.staged_payment_result, request_hash, retry=retry)
            if staged:
                if staged["staged_reading"] is not None:
                    return {**result, "state": "paid", "reading": staged["staged_reading"]}
                if not staged["staged_failed"] and staged["plan_ready"]:
                    readings.queue_checkout(staged["report_id"], staged=True)
                failed = staged["staged_failed"] or staged["plan_stalled"]
                return {**result, "state": "paid_report_failed" if failed else "paid_generating"}
        formal, action, failed = await payment_db_call(readings.checkout_progress, request_hash, receipt["claim_code"])
        if formal and formal["reading"] is not None:
            return {**result, "state": "paid", "reading": formal["reading"]}
        if progress := paid_card_progress(formal):
            result["card_progress"] = progress
        reason = readings.formal_review_reason(formal)
        replacement = action == TAROT_REPLACEMENT_CONSENT and reason == "tarot_report_source_missing"
        if reason and not replacement:
            return {**result, "state": "paid_report_failed", "report_error": reason,
                    "report_resolution": "refund_review" if action == TAROT_REFUND_REVIEW else "manual_review"}
        # Isolated wallets have no recovery loop. A verified poll can join or restart their saved task.
        if not replacement and formal.get("recovery_delayed"):
            return {**result, "state": "paid_generating", "report_resolution": "delayed"}
        if not replacement and formal.get("recovery_pending") and not settings.tarot_local_payment_isolated:
            return {**result, "state": "paid_generating"}
        # Queue only on the event loop, after returning the database connection.
        if retry or not failed:
            readings.queue_checkout(request_hash)
        failed = not readings.enabled or (failed and request_hash not in readings.checkout_tasks)
        if replacement:
            result["report_resolution"] = "replacement_failed" if failed else "replacement_pending"
        return {**result, "state": "paid_report_failed" if failed else "paid_generating"}

    def order_status(order):
        state = payments.tarot_order_state(order)
        result = {"state": state, "amount": order["amount"], "order_reference": order["reference"],
                  **payments.sunlands_wallet_status(order)}
        if state == "creating" and json.loads(order["sunlands_order"]).get("tarotPreparationOnly"):
            result["preparation_only"] = True
        return result

    @router.post(RECEIPT_PATH)
    def register_receipt(body: TarotReceiptInput, request: Request, line_claim: bool = False):
        origin = same_origin(request)
        if (settings.tarot_site and settings.tarot_site != "line") or payments.tarot_conversion_mode(origin) != "line_friend":
            raise HTTPException(403, "tarot_payment_required")
        if body.request_key.startswith("restore-"):
            raise HTTPException(409, "tarot_receipt_conflict")
        reading = None
        if line_claim:
            with store.connect() as db:
                draft = db.execute("""
                    SELECT question_plan->>'source' AS source FROM tarot_draw_drafts WHERE report_id=%s
                """, (body.report_id,)).fetchone()
                if draft and draft["source"] == "library":
                    if not body.draw_reference or body.draw_reference.report_id != body.report_id:
                        raise HTTPException(409, "tarot_draw_plan_conflict")
                    readings.bind_draw_plan(body, body.report_id, body.draw_reference, db=db, library_only=True)
                    overview = TarotOverviewRequest.model_validate(body.model_dump(include=set(TarotOverviewRequest.model_fields)))
                    row = readings.formal_report((body.report_id, readings.preview_input_hash(overview)), db=db)
                    if not row or not row["payload"]:
                        raise HTTPException(409, "tarot_preview_pending")
                    reading = row["reading"]
        receipt = receipt_for(body, store.hash(body.request_key), line_reading=reading)
        return {"claim_code": receipt["claim_code"]}

    @router.get(PAYMENT_PATH)
    def payment_options(request: Request, report_id: str | None = Query(default=None, pattern=r"^MIRA-[A-Z0-9-]{1,43}$"),
                        entry: Literal["mira"] | None = None):
        origin = same_origin(request)
        require_checkout_site(entry == "mira")
        mode = payments.tarot_conversion_mode(origin)
        if mode == "line_friend":
            return {"enabled": False, "amount": 0}
        if not settings.tarot_checkout_enabled:
            return {"enabled": False, "amount": payments.tarot_amount, "reason": "checkout_disabled"}
        if origin not in payments.tarot_return_pages:
            return {"enabled": False, "amount": payments.tarot_amount, "reason": "return_origin_mismatch"}
        result = {"enabled": True, "amount": payments.tarot_amount, "methods": checkout_methods(mira=entry == "mira")}
        if report_id and not readings.enabled and needs_three_paragraph_writer(report_id):
            result.update(enabled=False, reason="provider_unconfigured")
        if entry == "mira":
            if not settings.tarot_web_copy:
                result["amount"] = payments.merchant_tarot_product[3]
            if settings.mira_line_pay_enabled:
                result["mira_line_pay_enabled"] = True
            result["ai_enabled"] = readings.enabled
            if readings.mira_writer.enabled:
                result["chat_limit"] = PAID_TURNS
            elif not settings.tarot_payment_test_mode:
                result.update(enabled=False, reason="provider_unconfigured")
        if settings.tarot_payment_test_mode:
            result["test_mode"] = True
        elif settings.tarot_local_payment_live:
            result["local_live_mode"] = True
        prefetch = can_prefetch_wallet(mira=entry == "mira")
        if report_id and prefetch:
            result["wallet_resume_enabled"] = True
        if prepare_enabled(report_id) and not (entry == "mira" and settings.mira_line_pay_enabled):
            result["prepare_enabled"] = True
            if prefetch:
                result["wallet_prefetch_enabled"] = True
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

    def bind_checkout_receipt(body, request_hash, network, order, already_paid, preview_input, input_hash, mira):
        if order:
            with store.tarot_checkout_connection() as db:
                pending = db.execute("""
                    SELECT pending_draw_hash, report_id FROM tarot_receipts
                    WHERE request_hash=%s AND pending_draw_hash IS NOT NULL
                """, (request_hash,)).fetchone()
            if pending:
                if (already_paid or not body.draw_reference or body.report_id != pending["report_id"]
                        or pending_draw_hash(body.draw_reference) != pending["pending_draw_hash"]):
                    raise HTTPException(409, "tarot_receipt_conflict")
                # An early order is not evidence that a valid report exists.
                order = None
        staged_draft_hash = readings.staged_checkout_reference(body) if readings.staged_enabled and not already_paid else None
        if staged_draft_hash or already_paid:
            input_hash = None
        else:
            formal_key = (body.report_id, input_hash)
            if body.draw_reference is not None:
                with store.tarot_checkout_connection() as db:
                    bound = readings.bind_draw_plan(body, body.report_id, body.draw_reference, require_plan=False, db=db)
                # A pending AI opening belongs to the verified checkout worker, never to order preparation.
                ai_preview = (bound["question_plan"] or {}).get("ai_preview")
                with store.tarot_checkout_connection() as db:
                    formal = readings.formal_report(formal_key, body=preview_input, db=db,
                                                    recovery_network=None if ai_preview else "tarot:" + network)
                if not order and formal["failure_code"] == "tarot_report_source_missing":
                    raise HTTPException(409, "tarot_report_source_missing")
                if mira and not order and not readings.enabled and (
                        formal["reading"] is None or not settings.tarot_payment_test_mode):
                    raise HTTPException(409, "provider_unconfigured")
            else:
                # Older links have no draw credential and must still prove their original report or order exists.
                with store.tarot_checkout_connection() as db:
                    formal = readings.formal_report(formal_key, db=db)
                if not order and (not formal or formal["payload"] is None):
                    raise HTTPException(409, formal["failure_code"] if formal and formal["failure_code"] else "tarot_preview_pending")
                if not formal:
                    input_hash = None
        return receipt_for(body, request_hash, checkout=True, staged_draft_hash=staged_draft_hash,
                           preview_input_hash=input_hash)

    async def checkout(body: TarotReceiptInput | TarotFirstPick, request: Request, *, start=False, method=None,
                       reading_language=None, started=None, profile=None, prefetch=False, mira=False,
                       recover_prepared_reference=None):
        started = started if started is not None else monotonic()
        origin = same_origin(request)
        require_checkout_site(mira)
        if not settings.tarot_checkout_enabled or payments.tarot_conversion_mode(origin) == "line_friend":
            raise HTTPException(404, "tarot_checkout_unavailable")
        return_page = payments.tarot_return_pages.get(origin)
        if not return_page:
            raise HTTPException(409, "life_checkout_return_unavailable")
        methods = checkout_methods(mira=mira)
        if mira:
            if method is not None and method not in methods:
                raise HTTPException(409, "life_checkout_method_unavailable")
            if start and len(methods) == 1:
                method = methods[0]
            if not readings.library_enabled or not body.draw_reference:
                raise HTTPException(409, "tarot_draw_plan_conflict")
            # The return origin and /tarot/ prefix are validated by the existing checkout configuration.
            return_page += "mira/"
        request_hash = (await payment_db_call(resolve_recovery, body) if body.request_key.startswith("restore-")
                        else store.hash(body.request_key))
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        if body.draw_reference and body.draw_reference.report_id != body.report_id:
            raise HTTPException(409, "tarot_draw_plan_conflict")
        enrolled = prepare_enabled(body.report_id)
        if recover_prepared_reference and prefetch:
            raise HTTPException(409, "tarot_prepare_unavailable")
        if (prefetch or recover_prepared_reference) and (
                not enrolled or not can_prefetch_wallet(mira=mira)
                or not body.draw_reference or method != TAROT_TRUEMONEY):
            raise HTTPException(409, "tarot_prepare_unavailable")
        lock = payments.tarot_checkout_lock(request_hash) if enrolled else nullcontext()
        lock_started = monotonic()
        async with lock as db:
            if profile is not None:
                profile["lock_ms"] = elapsed_ms(lock_started)

            async def current_order():
                return await payment_db_call(payments.order_for, None, tarot_receipt_hash=request_hash, db=db)

            binding = monotonic()
            order = await current_order()
            if order and order["provider_order"] is None:
                details = json.loads(order["sunlands_order"])
                # Keep the original product, return page and chat entitlement when binding an early order.
                if ("miraChatLimit" in details and not mira
                        or "tarotProduct" in details and (mira or details["tarotProduct"] != payments.tarot_product)):
                    raise HTTPException(409, "tarot_receipt_conflict")
            if mira and (not start or prefetch or recover_prepared_reference) and (
                    not readings.mira_writer.enabled and not settings.tarot_payment_test_mode):
                raise HTTPException(409, "provider_unconfigured")
            if recover_prepared_reference and (not order or order["reference"] != recover_prepared_reference):
                raise HTTPException(409, "tarot_receipt_conflict")
            if prefetch and not payments.prepared_tarot_order(order):
                # A preview may only start from the initial preparation.
                raise HTTPException(409, "tarot_prepare_unavailable")
            already_paid = order and order["provider_order"] is not None
            if recover_prepared_reference and not already_paid and not payments.prepared_tarot_order(order):
                raise HTTPException(409, "tarot_prepare_unavailable")
            # Never launch a new wallet for an AI-only draw without a writer. Existing payments can still be checked.
            if (not readings.enabled and not already_paid and (not order or payments.prepared_tarot_order(order))
                    and await payment_db_call(needs_three_paragraph_writer, body.report_id)):
                raise HTTPException(409, "provider_unconfigured")
            if start and not already_paid and method is None and len(methods) != 1:
                raise HTTPException(409, "tarot_payment_method_required")
            receipt = None
            prepared_order = None
            pending_draw = None
            if isinstance(body, TarotFirstPick):
                if start or already_paid or not enrolled:
                    raise HTTPException(409, "tarot_receipt_conflict")
                pending_draw = await payment_db_call(validate_first_pick, db, body, request_hash, order)
            else:
                preview_input = TarotOverviewRequest.model_validate(body.model_dump(exclude={"report_id", "request_key"}))
                input_hash = readings.preview_input_hash(preview_input)
                if start and db is not None and not readings.staged_enabled:
                    prepared_order = payments.prepared_tarot_order(order)
                    if prepared_order is not None:
                        receipt = await payment_db_call(prepared_receipt, db, body, request_hash, preview_input, input_hash)
                if receipt is None:
                    prepared_order = None
                    receipt = await payment_db_call(bind_checkout_receipt, body, request_hash, network, order,
                                                    already_paid, preview_input, input_hash, mira)
                    if enrolled:
                        order = await current_order()
            if profile is not None:
                profile.update(binding_ms=elapsed_ms(binding), fast_path=prepared_order is not None)
            wallet = payments.sunlands_wallet_status(order)
            if order and order["provider_order"] is not None:
                return await paid_result(receipt, order, retry=start) or order_status(order)
            if not start and order and payments.tarot_order_state(order) != "prepared":
                return order_status(order)
            resume_only = False
            if start:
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
                if result := await paid_result(receipt, order):
                    return result
                wallet = payments.sunlands_wallet_status(order)
            if (order and json.loads(order["sunlands_order"]).get("state") == "CREATED"
                    and payments.tarot_order_state(order) == "review" and (method is None or not wallet)):
                return order_status(order)
            language = "th-TH" if body.language == "th" else "zh-CN"
            device_type = sunlands_device_type(request.headers)
            try:
                # The browser fragment keeps the recovery credential out of HTTP requests and access logs.
                if recover_prepared_reference:
                    # Binding the final draw may finish a first-pick reservation, but must never create a new order.
                    prepared_order = payments.prepared_tarot_order(order)
                    if not prepared_order or prepared_order["reference"] != recover_prepared_reference:
                        raise HTTPException(409, "tarot_prepare_unavailable")
                    order = prepared_order
                elif prepared_order is not None:
                    order = prepared_order
                else:
                    query = urlencode({"id": body.report_id, "lang": body.language, "payment_return": "1"})
                    return_token = payment_return_token(body.report_id, request_hash)
                    order = await payments.create_sunlands(
                        None, network, return_url=f"{return_page}?{query}#payment-return={return_token}",
                        tarot_receipt_hash=request_hash, prepare_only=method is None, pending_draw=pending_draw,
                        mira_chat_limit=PAID_TURNS if mira else None,
                        mira_visit=mira_order_visit(request, store, settings) if mira else None,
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
                if result := await paid_result(receipt, saved):
                    return result
                if payments.tarot_order_state(saved) not in {"pending", "prepared"}:
                    return order_status(saved)
                order = await payment_db_call(payments.existing_sunlands, None, tarot_receipt_hash=request_hash,
                                              for_checkout=method is None)
            result = {"amount": order["amount"], "order_reference": order["reference"]}
            if method is None:
                prepared = await payments.prepare_sunlands_checkout(
                    order, language, device_type, require_payable=True, quote_ttl=TAROT_QUOTE_TTL,
                )
                if prepared is None:
                    saved = await current_order()
                    saved = await payments.recheck_tarot_order(saved, source="checkout_quote")
                    if result := await paid_result(receipt, saved):
                        return result
                    raise HTTPException(409, "life_payment_required")
                if not prepared:
                    raise HTTPException(409, "life_checkout_method_unavailable")
                log_tarot_timing("wallet_prepare_ready", report_id=body.report_id,
                                 duration_ms=round((monotonic() - started) * 1000, 2))
                return {**result, "state": "prepared",
                        "quote_expires_in": payments.sunlands_quote_expires_in(order, language, device_type)}
            meta_purchase = None
            if not settings.tarot_web_copy and not settings.tarot_local_payment_isolated and not meta_opted_out(request):
                meta_purchase = {}
                if settings.tarot_unlock_meta_capi_access_token:
                    user_data = meta_user_data(request)
                    if user_data["client_user_agent"]:
                        meta_purchase = {"sourceUrl": return_page, "userData": user_data}
            try:
                launch = await payments.start_sunlands_payment(
                    None, method, language, tarot_receipt_hash=request_hash, device_type=device_type,
                    meta_purchase=meta_purchase, resume_only=resume_only,
                    checkout="tarot_prepared" if recover_prepared_reference else None,
                    prefetch=prefetch, checkout_db=db,
                    reading_language=reading_language if body.draw_reference and reading_language != body.language else None,
                    profile=profile, request_started=started,
                )
                if launch.get("missing_link") and can_prefetch_wallet(mira=mira):
                    # Recover inside the original request so the browser receives only the final link.
                    try:
                        launch = await payments.start_sunlands_payment(
                            None, method, language, tarot_receipt_hash=request_hash, device_type=device_type,
                            checkout="tarot_missing_link", checkout_db=db,
                        )
                    except HTTPException:
                        launch = {"redirect_url": None}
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
            if current["provider_order"] is not None:
                return await paid_result(receipt, current) or order_status(current)
            status = order_status(current)
            status["redirect_url"] = launch["redirect_url"] if status["state"] != "review" or launch.get("resumed_wallet") else None
            if status["redirect_url"] and status.get("wallet_method") == TAROT_TRUEMONEY:
                if status.get("wallet_state") != "resume":
                    status["redirect_url"] = None
                elif prefetch:
                    status["wallet_expires_in"] = payments.tarot_link_remaining(current)
            if status["redirect_url"]:
                log_tarot_timing("wallet_prefetched" if prefetch else "wallet_link_response", report_id=body.report_id, channel=method,
                                 duration_ms=round((monotonic() - started) * 1000, 2))
            if launch.get("switch_block_reason"):
                status["switch_block_reason"] = launch["switch_block_reason"]
            elif wallet and not status["redirect_url"] and (method != wallet.get("wallet_method") or wallet["wallet_state"] == "retry"):
                status["switch_block_reason"] = "tarot_switch_launch_unconfirmed"
            return status

    @router.post(f"{PAYMENT_PATH}/prepare")
    async def prepare_payment(body: TarotReceiptInput | TarotFirstPick, request: Request,
                              entry: Literal["mira"] | None = None):
        if not prepare_enabled(body.report_id) or (entry == "mira" and settings.mira_line_pay_enabled):
            raise HTTPException(404, "tarot_prepare_unavailable")
        return await checkout(body, request, mira=entry == "mira")

    @router.post(PAYMENT_PATH)
    async def create_payment(body: TarotPaymentInput, request: Request, entry: Literal["mira"] | None = None):
        started = monotonic()
        profile = {"fast_path": False}
        token = PAYMENT_REPORT.set(body.report_id)
        try:
            receipt = TarotReceiptInput.model_validate(body.model_dump(include=set(TarotReceiptInput.model_fields)))
            return await checkout(receipt, request, start=True, method=body.method,
                                  reading_language=body.reading_language, started=started, profile=profile,
                                  prefetch=body.prefetch, mira=entry == "mira",
                                  recover_prepared_reference=body.recover_prepared_reference)
        finally:
            log_tarot_timing("wallet_prefetch_profile" if body.prefetch else "wallet_start_profile",
                             report_id=body.report_id, duration_ms=elapsed_ms(started), **profile)
            PAYMENT_REPORT.reset(token)

    def status_record(body, *, locked_db=None):
        returning = isinstance(body, TarotPaymentReturn)
        request_hash = None
        if not returning:
            request_hash = (resolve_recovery(body, locked_db) if body.request_key.startswith("restore-")
                            else store.hash(body.request_key))
        # The order and the report it unlocks share one immutable checkout key.
        query = """
            SELECT p.*, t.claim_code, t.paid_reading, t.staged_draft_hash,
                   t.question, t.topic, t.spread_id, t.language, t.cards
            FROM tarot_receipts t JOIN life_card_payments p ON p.tarot_receipt_hash=t.request_hash
            WHERE t.report_id=%s AND t.checkout_requested AND (%s OR t.request_hash=%s)
        """
        with store.tarot_status_connection() if locked_db is None else nullcontext(locked_db) as db:
            if locked_db is not None:
                query += " FOR UPDATE OF p"
            record = db.execute(query, (body.report_id, returning, request_hash)).fetchone()
        if returning and record:
            if not hmac.compare_digest(body.return_token, payment_return_token(body.report_id, record["tarot_receipt_hash"])):
                return None
            if json.loads(record["sunlands_order"]).get("createdAt", 0) < time() - TAROT_RECONCILIATION_WINDOW:
                return None
        return record

    @router.post("/api/tarot/mira/chat")
    async def mira_chat(body: MiraChatRequest | MiraFreeChatRequest, request: Request):
        origin = same_origin(request)
        require_checkout_site(True)
        if isinstance(body, MiraFreeChatRequest):
            if not readings.library_enabled or (
                payments.tarot_conversion_mode(origin) == "line_friend" and not settings.tarot_full_report_test
            ):
                raise HTTPException(404, "tarot_chat_unavailable")
            return await free_chat(readings, body.draw_reference, body.message,
                                   request.client.host if request.client else "unknown")
        page = payments.tarot_return_pages.get(origin)
        if (not page or not settings.tarot_checkout_enabled or not settings.sunlands_app_secret
                or payments.tarot_conversion_mode(origin) == "line_friend"):
            raise HTTPException(404, "tarot_checkout_unavailable")
        receipt = await payment_db_call(status_record, body.proof)
        if not payments.verified_sunlands_order(receipt):
            raise HTTPException(403, "mira_paid_receipt_required")
        # Only the backend-selected return path distinguishes Mira from regular Tarot orders.
        order = json.loads(receipt["sunlands_order"])
        summary = order.get("requestSummary") or {}
        if (summary.get("returnUrl") or "").partition("?")[0] != page + "mira/":
            raise HTTPException(403, "mira_paid_receipt_required")
        # Mira orders created before limits were recorded included ten paid turns.
        limit = order.get("miraChatLimit", LEGACY_PAID_TURNS)
        if type(limit) is not int or limit not in (PAID_TURNS, LEGACY_PAID_TURNS):
            raise HTTPException(403, "mira_paid_receipt_required")
        return await paid_chat(readings, receipt, body.proof.report_id, body.message, limit=limit)

    def record_wallet_handoff(body):
        with store.tarot_checkout_connection() as db:
            receipt = status_record(body, locked_db=db)
            if (not receipt or receipt["reference"] != body.order_reference or receipt["provider_order"] is not None
                    or receipt["paid_reading"] is not None or payments.tarot_order_state(receipt) != "pending"):
                return None
            details = json.loads(receipt["sunlands_order"])
            wallet = payments.sunlands_wallet_status(receipt, details)
            if (wallet.get("wallet_state") != "resume" or wallet.get("wallet_method") != body.method
                    or details.get("createdAt", 0) < time() - TAROT_RECONCILIATION_WINDOW):
                return None
            # Persist intent separately from payment status, even when the report must wait for verification.
            if "tarotHandoffAt" not in details:
                db.execute("""
                    UPDATE life_card_payments SET sunlands_order=jsonb_set(
                        sunlands_order::jsonb, '{tarotHandoffAt}', to_jsonb(%s::double precision)
                    )::text WHERE reference=%s AND provider_order IS NULL
                """, (time(), receipt["reference"]))
            return receipt

    @router.post(f"{PAYMENT_PATH}/handoff", status_code=204)
    async def wallet_handoff(body: TarotWalletHandoff, request: Request):
        origin = same_origin(request)
        if (not settings.tarot_checkout_enabled or origin not in payments.tarot_return_pages
                or payments.tarot_conversion_mode(origin) == "line_friend"):
            raise HTTPException(404, "tarot_checkout_unavailable")
        receipt = await payment_db_call(record_wallet_handoff, body)
        if not receipt or not readings.enabled or receipt["staged_draft_hash"] is not None:
            return
        details = json.loads(receipt["sunlands_order"])
        # The wallet fixes the language. No client-supplied text, cards or payment status are accepted here.
        job = await payment_db_call(readings.enqueue_wallet_report, receipt["tarot_receipt_hash"],
                                    body.report_id, details["tarotWallet"].get("readingLanguage"), receipt["network"])
        if job:
            log_tarot_timing("wallet_report_queued", report_id=body.report_id, channel=body.method, timestamp=time())
            await readings.dispatch_formal_jobs(only=job)

    @router.post(f"{PAYMENT_PATH}/resume")
    async def resume_wallet(body: TarotReportKey, request: Request):
        origin = same_origin(request)
        if (not settings.tarot_checkout_enabled or not can_prefetch_wallet()
                or payments.tarot_conversion_mode(origin) == "line_friend" or origin not in payments.tarot_return_pages):
            raise HTTPException(404, "tarot_checkout_unavailable")
        receipt = await payment_db_call(status_record, body)
        if not receipt:
            return {"state": "none"}
        if settings.mira_line_pay_enabled:
            # Shared hosts also accept old Mira orders without an explicit chat limit.
            details = json.loads(receipt["sunlands_order"])
            return_url = (details.get("requestSummary") or {}).get("returnUrl") or ""
            if "miraChatLimit" in details or return_url.partition("?")[0] == payments.tarot_return_pages[origin] + "mira/":
                raise HTTPException(404, "tarot_checkout_unavailable")
        request_hash = receipt["tarot_receipt_hash"]
        # Join a concurrent checkout, then verify the current wallet under the payment lock.
        async with payments.tarot_checkout_lock(request_hash) as db:
            launch = await payments.start_sunlands_payment(
                None, TAROT_TRUEMONEY, "th-TH" if receipt["language"] == "th" else "zh-CN",
                tarot_receipt_hash=request_hash, checkout="tarot_resume", checkout_db=db,
                device_type=sunlands_device_type(request.headers),
            )
            current = await payment_db_call(payments.order_for, None, tarot_receipt_hash=request_hash, db=db)
            if paid := await paid_result(receipt, current):
                return paid
            status = order_status(current)
            url = launch.get("redirect_url")
            if (url and status["state"] == "pending" and status.get("wallet_state") == "resume"
                    and status.get("wallet_method") == TAROT_TRUEMONEY
                    and json.loads(current["sunlands_order"])["tarotWallet"].get("redirectUrl") == url):
                status.update(redirect_url=url, wallet_expires_in=payments.tarot_link_remaining(current))
            return status

    @router.post(f"{PAYMENT_PATH}/status")
    async def payment_status(body: TarotReportKey | TarotPaymentReturn | TarotDrawRecovery, request: Request,
                             check: bool = False, retry_report: bool = False, resume_wallet: bool = False,
                             restore_draw: bool = False):
        arrived = monotonic()
        origin = same_origin(request)
        if isinstance(body, TarotDrawRecovery):
            if (not settings.tarot_checkout_enabled or not settings.sunlands_app_secret
                    or payments.tarot_conversion_mode(origin) == "line_friend" or origin not in payments.tarot_return_pages):
                raise HTTPException(404, "tarot_checkout_unavailable")
            return await payment_db_call(recover_preparation, body.draw_reference)
        trace_id = uuid4().hex

        def observed(result):
            log_tarot_timing("checkout_response", report_id=body.report_id, trace_id=trace_id,
                             status=result["state"], duration_ms=round((monotonic() - arrived) * 1000, 2))
            return result

        returning = isinstance(body, TarotPaymentReturn)
        receipt = await payment_db_call(status_record, body)
        if not receipt:
            return {"state": "none"}
        order = receipt
        # Only an authenticated, already paid passive poll can join an existing job.
        if (not request.url.query and request.headers.get("Prefer") == "wait=2"
                and receipt["paid_reading"] is None and payments.verified_sunlands_order(receipt)
                and await readings.wait_for_checkout(receipt["tarot_receipt_hash"], body.report_id,
                                                     staged=receipt["staged_draft_hash"] is not None)):
            receipt = await payment_db_call(status_record, body)
            if not receipt:
                return {"state": "none"}
            order = receipt
        if check:
            try:
                order = await payments.recheck_tarot_order(order)
            except HTTPException:
                if not returning:
                    raise
                order = await payment_db_call(payments.order_for, None, tarot_receipt_hash=receipt["tarot_receipt_hash"])
        if not order:
            return {"state": "none"}
        result = await paid_result(receipt, order, retry=retry_report)
        if result is None:
            if returning and payments.tarot_order_state(order) != "review":
                return {"state": "pending"}
            status = order_status(order)
            if (check and resume_wallet and not returning and status["state"] == "pending"
                    and status.get("wallet_state") == "resume"):
                # Bind a retry to the exact checked link without exposing a payment URL on the status endpoint.
                details = json.loads(order["sunlands_order"])
                if details.get("paymentStatus") == "PENDING":
                    url = details["tarotWallet"]["redirectUrl"]
                    status["wallet_link_hash"] = sha256(url.encode()).hexdigest()
                    if status["wallet_method"] == TAROT_TRUEMONEY:
                        status["wallet_expires_in"] = payments.tarot_link_remaining(order)
            return status
        if (returning or restore_draw) and (result["state"] == "paid" or "card_progress" in result):
            result["report"] = {name: receipt[name] for name in ("question", "topic", "spread_id", "language", "cards")}
            details = json.loads(order["sunlands_order"])
            reading_language = (details.get("tarotWallet") or {}).get("readingLanguage")
            if reading_language and (result.get("reading") or result["card_progress"]).get("language") == reading_language:
                result["report"]["language"] = reading_language
            result["report"]["created_at"] = details["createdAt"]
            if restore_draw and "miraChatLimit" in details:
                # A wallet can return before the browser receives the saved, public opening.
                formal = await payment_db_call(readings.formal_for_receipt, receipt["tarot_receipt_hash"])
                public = formal and formal["payload"]
                if public and public.get("ai_preview") is True:
                    result["preview"] = {field: public.get(field) for field in (
                        "language", "source", "summary", "card_previews", "base_meanings",
                    )}
        return observed(result)

    return router
