"""Collect Tarot H5 activity and deliver conversion events to Meta."""

import json
import logging
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal, get_args
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Request, Response
from psycopg.types.json import Jsonb
from pydantic import Field, field_validator, model_validator

from .landing_features import device_from_headers
from .meta_conversions import meta_opted_out, meta_user_data, send_meta_event
from .schemas import Input
from .storage import Storage

ACTIVITY_PATH = "/api/tarot/activity"
PAYMENT_ACTIVITY = ("button:payment_open", "payment_click_audit")
META_REVEAL_PATH = "/api/tarot/pixel/reveal"
VISITOR_HEADER = "X-Tarot-Visitor"
VISIT_TOTAL_HEADER = "X-Tarot-Visit-Total"
VISITOR_PATTERN = r"^[a-f0-9]{32}$"
META_MAX_EVENT_AGE = 7 * 24 * 60 * 60
PAID_HOSTS = {"fatehoro.top": "t32", "www.fatehoro.top": "t32",
              "fatecard.top": "t59", "www.fatecard.top": "t59"}

TarotPage = Literal["home", "spread", "draw", "reflection", "report_loading", "report", "report_full",
                    "report_error", "archive", "line_receipt", "chat", "guide", "privacy", "checkout", "wallet_return"]
TarotAction = Literal[
    "reading_start", "draw_first_started", "draw_first_resumed", "card_selected",
    "draw_first_question_confirmed", "draw_resumed", "question_confirmed", "spread_matched",
    "clarification_shown", "question_clarified", "spread_changed", "spread_confirmed",
    "free_report_generated", "line_message_copied", "line_open_clicked", "report_export",
    "app_handoff", "companion_message", "plan_checked", "suggestion_refresh",
    "consultation_example_selected", "consultation_cta",
    "question_submit", "reveal",
]
TAROT_PAGES = get_args(TarotPage)
TAROT_ACTIONS = get_args(TarotAction)
TAROT_BUTTONS = json.loads(Path(__file__).with_name("tarot_button_events.json").read_text(encoding="utf-8"))
TAROT_BUTTON_EVENTS = frozenset(f"button:{button['id']}" for button in TAROT_BUTTONS)


class PageObservation(Input):
    id: UUID
    event: TarotPage
    visible_ms: int = Field(strict=True, ge=0, le=2_147_483_647)
    active: bool | None = Field(default=None, strict=True)


class ActionObservation(Input):
    id: UUID
    event: TarotAction | Literal["visit"]


class ButtonObservation(Input):
    id: UUID
    event: str = Field(pattern=r"^button:[a-z0-9_-]{1,64}$")

    @field_validator("event")
    @classmethod
    def known_button(cls, value):
        if value not in TAROT_BUTTON_EVENTS:
            raise ValueError("unknown_tarot_button")
        return value


class RenderObservation(Input):
    id: UUID
    event: Literal["preview_visible", "full_visible"]
    report_id: str = Field(pattern=r"^MIRA-[A-Z0-9-]{1,43}$")
    duration_ms: int = Field(strict=True, ge=0, le=600_000)


class TarotVisitAttribution(Input):
    source: str = Field(default="", max_length=80, pattern=r"^[^\x00-\x1f\x7f]*$")
    medium: str = Field(default="", max_length=80, pattern=r"^[^\x00-\x1f\x7f]*$")
    campaign: str = Field(default="", max_length=100, pattern=r"^[^\x00-\x1f\x7f]*$")
    ad_set: str = Field(default="", max_length=100, pattern=r"^[^\x00-\x1f\x7f]*$")
    creative: str = Field(default="", max_length=100, pattern=r"^[^\x00-\x1f\x7f]*$")
    term: str = Field(default="", max_length=100, pattern=r"^[^\x00-\x1f\x7f]*$")
    content: str = Field(default="", max_length=100, pattern=r"^[^\x00-\x1f\x7f]*$")
    campaign_id: str = Field(default="", max_length=80, pattern=r"^[A-Za-z0-9_.~-]*$")
    referrer_origin: str | None = Field(default=None, max_length=256, pattern=r"^(https?://[A-Za-z0-9.\[\]:-]+)?$")
    click_tag: Literal["gclid", "gbraid", "wbraid", "msclkid", "fbclid"] | None = None
    entry: Literal["ad", "direct", "other"] | None = None

    @field_validator("referrer_origin", mode="before")
    @classmethod
    def usable_referrer(cls, value):
        # An optional referrer must not invalidate the visit or its campaign tags.
        if isinstance(value, str) and len(value) <= 256 and re.fullmatch(r"(?:https?://[A-Za-z0-9.\[\]:-]+)?", value):
            return value
        return None

    def for_visit(self, origin: str):
        labels = self.model_dump(exclude_none=True)
        medium = self.medium.lower().replace("-", "_").replace(" ", "_")
        if medium in {"paid", "paid_social", "paid_search", "paid_display", "cpc", "cpm", "ads", "ppc", "display"}:
            labels["entry"] = "ad"
        elif medium in {"organic", "organic_search", "organic_social", "social", "referral", "share", "email"}:
            labels["entry"] = "organic"
        elif self.click_tag in {"gclid", "gbraid", "wbraid", "msclkid"} or (self.creative and (self.ad_set or self.campaign_id)):
            labels["entry"] = "ad"
        elif self.referrer_origin is None:
            labels["entry"] = self.entry or "unknown"
        elif self.referrer_origin and self.referrer_origin != origin:
            labels["entry"] = "organic"
        elif medium in {"direct", "none"} or not any((self.source, self.medium, self.campaign, self.term,
                self.content, self.ad_set, self.creative, self.campaign_id, self.click_tag, self.referrer_origin)):
            labels["entry"] = "direct"
        else:
            labels["entry"] = "unknown"
        return labels


class TarotEventContext(Input):
    timestamp_ms: int = Field(strict=True, ge=0, le=4102444800000)
    click_trigger: Literal["browser", "script"] | None = None
    meta_event_ids: list[Annotated[str, Field(pattern=r"^[A-Za-z0-9_.:-]{1,128}$")]] | None = Field(default=None, max_length=5)
    checkpoint_ms: int | None = Field(default=None, strict=True, ge=0, le=4102444800000)
    measurement_id: UUID | None = None
    report_id: str | None = Field(default=None, pattern=r"^MIRA-[A-Z0-9-]{1,43}$")
    page: TarotPage | None = None


class TarotObservedCard(Input):
    id: int = Field(strict=True, ge=0, le=21)
    reversed: bool


class JourneyObservation(Input):
    id: UUID
    event: Literal["measurement_start", "question_submitted", "question_skipped", "draw_start", "draw_complete",
                   "draw_save_error", "report_requested", "report_retry", "report_client_error", "report_depth", "preview_received",
                   "wallet_link_ready", "wallet_navigation", "wallet_returned", "wallet_error"]
    path: Literal["draw_first", "question_first"] | None = None
    question: str | None = Field(default=None, max_length=180)
    topic: Literal["love", "career", "wealth", "other"] | None = None
    cards: list[TarotObservedCard] | None = Field(default=None, min_length=3, max_length=6)
    depth: Literal[25, 50, 75, 100] | None = None
    code: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_.:-]+$")
    duration_ms: int | None = Field(default=None, strict=True, ge=0, le=600_000)
    channel: Literal["FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"] | None = None


def log_tarot_timing(event, **measurements):
    logging.getLogger("uvicorn.error.tarot_timing").info(
        "tarot_timing %s", json.dumps({"event": event, **measurements}, separators=(",", ":")),
    )


def activity_timestamp(scope, now):
    value = scope.timestamp_ms / 1000 if scope else None
    return datetime.fromtimestamp(value, timezone.utc) if value and now - 86400 <= value <= now + 30 else None


class PaymentClickAudit(Input):
    """Cumulative delivery counters for one payment_open, never a purchase or another click."""
    id: UUID
    event: Literal["payment_click_audit"]
    click_id: UUID
    attempts: int = Field(strict=True, ge=1, le=100_000)
    failures: int = Field(strict=True, ge=0, le=100_000)
    last_error: int | None = Field(default=None, strict=True, ge=0, le=599)

    @model_validator(mode="after")
    def valid_attempts(self):
        if self.id == self.click_id or self.failures > self.attempts:
            raise ValueError("invalid_click_audit")
        if bool(self.failures) != (self.last_error is not None):
            raise ValueError("missing_or_unexpected_click_error")
        return self


class TarotActivity(Input):
    observations: list[PageObservation | ActionObservation | ButtonObservation | RenderObservation |
                       JourneyObservation | PaymentClickAudit] = Field(min_length=1, max_length=40)
    session_id: UUID | None = None
    event_context: dict[UUID, TarotEventContext] = Field(default_factory=dict, max_length=40)
    attribution: TarotVisitAttribution | None = None


class MiraObservation(Input):
    id: UUID
    sequence: int = Field(strict=True, ge=1, le=1_000_000)
    timestamp_ms: int = Field(strict=True, ge=1, le=4102444800000)
    event: Literal["page_open", "first_pick", "draw_complete", "question_submitted", "preview_visible",
                   "preview_error", "preview_retry", "free_question", "free_reply", "payment_open", "payment_submit",
                   "wallet_navigation", "wallet_return", "full_visible", "paid_question", "chat_error",
                   "free_chat_error", "paid_chat_error", "payment_refresh_check_success", "report_restored",
                   "line_open", "line_link", "payment_error", "payment_check", "payment_check_error",
                   "payment_auto_check_error", "button_missing", "delivery_rejected"]
    report_id: str | None = Field(default=None, pattern=r"^MIRA-[A-Z0-9-]{1,43}$")
    button: Literal["line-direct", "line-support", "line", "closeout-line", "checkout", "cards",
                    "closeout-buy", "purchase-offer", "pay", "check-payment", "retry-preview"] | None = None
    reason: Literal["rate_limit", "provider_missing", "model_limit", "upstream", "validation",
                    "network", "timeout", "draw", "other"] | None = None

    @model_validator(mode="after")
    def require_report(self):
        if self.reason and self.event != "preview_error":
            raise ValueError("mira_reason_invalid")
        if self.event == "button_missing":
            if not self.button:
                raise ValueError("mira_button_required")
            return self
        if self.button and (self.event != "line_link" or self.button not in ("line-direct", "line-support")):
            raise ValueError("mira_button_invalid")
        if self.event not in ("page_open", "first_pick", "delivery_rejected") and not self.report_id:
            raise ValueError("mira_report_required")
        return self


class MiraActivity(Input):
    entry: Literal["mira"]
    session_id: UUID
    page_id: UUID
    opened_ms: int = Field(strict=True, ge=1, le=4102444800000)
    sent_ms: int = Field(strict=True, ge=1, le=4102444800000)
    attribution: TarotVisitAttribution
    observations: list[MiraObservation] = Field(min_length=1, max_length=40)


def mira_order_visit(request, store, settings):
    """Keep checkout attribution on the internal order, independent of event delivery."""
    visitor = request.headers.get(VISITOR_HEADER, "")
    visitor_hash = store.hash(visitor) if re.fullmatch(VISITOR_PATTERN, visitor) else None
    session = request.headers.get("X-Mira-Visit", "")
    return {"id": session if re.fullmatch(VISITOR_PATTERN, session) else None, "visitor": visitor_hash,
            "test": settings.app_env != "production" or visitor_hash in settings.tarot_internal_visitor_hashes}


def record_mira_activity(store, body, visitor_hash, device, origin, is_test):
    now = time.time()
    # Keep the original event day during offline delivery. Correct a skewed device clock using send time.
    skew = now - body.sent_ms / 1000
    correction = skew if abs(skew) > 30 else 0

    def stamp(ms):
        value = ms / 1000 + correction
        if not now - 8 * 86400 <= value <= now + 30:
            raise HTTPException(422, "mira_timestamp_invalid")
        return datetime.fromtimestamp(value, timezone.utc)

    # Every batch carries the opening, even when it reaches the server before the first batch.
    rows = [(body.session_id, "mira:visit", stamp(body.opened_ms), None,
             {"test": is_test, "attribution": body.attribution.for_visit(origin)})]
    for item in body.observations:
        context = {"page": body.page_id.hex, "seq": item.sequence, "clock_corrected": bool(correction)}
        if item.button:
            context["button"] = item.button
        if item.reason:
            context["reason"] = item.reason
        rows.append((item.id, "mira:" + item.event, stamp(item.timestamp_ms), item.report_id, context))
    if len({row[0] for row in rows}) != len(rows):
        raise HTTPException(422, "mira_duplicate_id")
    with store.connect() as db, db.cursor() as cursor:
        cursor.executemany("""
            INSERT INTO tarot_activity(id,visitor_hash,event,session_id,device_type,occurred_at,report_id,context)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING
        """, [(key, visitor_hash, name, body.session_id, device, at, report, Jsonb(context))
              for key, name, at, report, context in sorted(rows)])
        if cursor.rowcount != len(rows):
            existing = db.execute("""
                SELECT id,event,report_id,context->>'page' AS page,context->>'seq' AS seq,context->>'button' AS button,
                       context->>'reason' AS reason
                FROM tarot_activity WHERE session_id=%s AND visitor_hash=%s AND id=ANY(%s::uuid[])
            """, (body.session_id, visitor_hash, [row[0] for row in rows])).fetchall()
            if {(r["id"], r["event"], r["report_id"], r["page"], r["seq"], r["button"], r["reason"]) for r in existing} != {
                (key, name, report, ctx.get("page"), str(ctx["seq"]) if "seq" in ctx else None, ctx.get("button"), ctx.get("reason"))
                for key, name, _, report, ctx in rows
            }:
                raise HTTPException(409, "mira_event_conflict")


class TarotMetaReveal(Input):
    pixel_id: str = Field(pattern=r"^[0-9]{5,25}$")
    event_id: UUID
    event_time: int | None = Field(default=None, strict=True, gt=0)
    source_path: Literal["/", "/tarot/"]


def tarot_browser(agent: str) -> str:
    # In-app browsers also advertise Chrome or Safari. Only use the request's own markers.
    agent = agent.lower()
    if re.search(r"\binstagram\b", agent):
        return "Instagram 内置浏览器"
    if any(marker in agent for marker in ("messenger", "fban/orca", "fb_iab/orca")):
        return "其他内置浏览器"
    if re.search(r"\b(?:fb_iab/|fban/(?:fb4a|fbios|fblite)\b|fbav/)", agent):
        return "Facebook 内置浏览器"
    if re.search(r"\b(?:wv\b|line/)", agent):
        return "其他内置浏览器"
    for marker, name in (("edg/", "Edge"), ("edgios/", "Edge"), ("edga/", "Edge"), ("edge/", "Edge"),
                         ("samsungbrowser/", "Samsung Internet"),
                         ("firefox/", "Firefox"), ("fxios/", "Firefox"), ("opr/", "Opera"),
                         ("crios/", "Chrome"), ("chrome/", "Chrome"), ("safari/", "Safari")):
        if marker in agent:
            return name
    return "未识别"


def tarot_origin(request: Request, *, require_https: bool) -> str:
    origin = f"{request.url.scheme}://{request.url.netloc}"
    supplied_origin = request.headers.get("origin")
    if require_https and request.url.scheme != "https":
        raise HTTPException(403, "tarot_https_required")
    if (request.headers.get("sec-fetch-site") not in (None, "same-origin")
            or (supplied_origin and supplied_origin != origin)):
        raise HTTPException(403, "tarot_origin_rejected")
    return origin


def tarot_activity_router(store: Storage, *, require_https: bool, pixel_id: str, meta_access_token: str, paid_product: str,
                          mode_for_origin=None, internal_visitors=frozenset()):
    router = APIRouter(tags=["Tarot"])

    @router.post(ACTIVITY_PATH, status_code=204, response_class=Response)
    def record_activity(
        body: TarotActivity | MiraActivity,
        request: Request,
        response: Response,
        visitor: str = Header(alias=VISITOR_HEADER, pattern=VISITOR_PATTERN),
    ):
        origin = tarot_origin(request, require_https=require_https)
        host_product = PAID_HOSTS.get(request.url.hostname)
        if host_product and host_product != paid_product:
            raise HTTPException(403, "tarot_origin_rejected")

        visitor_hash = store.hash(visitor)
        device_type = device_from_headers(request.headers, distinguish_tablets=True) or "unknown"
        is_test = not require_https or visitor_hash in internal_visitors
        if isinstance(body, MiraActivity):
            return record_mira_activity(store, body, visitor_hash, device_type, origin, is_test)
        entries = sorted(body.observations, key=lambda entry: entry.id)
        for entry in entries:
            if isinstance(entry, RenderObservation):
                log_tarot_timing(entry.event, report_id=entry.report_id, duration_ms=entry.duration_ms, observation_id=entry.id.hex)
        visit_ids = [entry.id for entry in entries if entry.event == "visit"]
        # A timed page can arrive before the first batch. Never fabricate a visit counter increment.
        opening_ids = visit_ids or [entry.id for entry in entries if isinstance(entry, PageObservation)
                                    and entry.id in body.event_context and entry.active is not None]
        agent = request.headers.get("user-agent", "")
        browser = tarot_browser(agent) if opening_ids or any(e.event == "button:payment_open" for e in entries) else None
        mode = mode_for_origin(origin) if mode_for_origin else None
        product = {"product": host_product or paid_product} if mode == "h5_payment" else {}
        now = time.time()
        rows = []
        for entry in entries:
            if entry.event == "visit" or (isinstance(entry, RenderObservation) and body.session_id is None):
                continue
            if isinstance(entry, JourneyObservation) and body.session_id is None:
                continue
            scope = body.event_context.get(entry.id) if body.session_id else None
            occurred = activity_timestamp(scope, now)
            context = entry.model_dump(mode="json", exclude_none=True, exclude={"id", "event", "report_id", "visible_ms"})
            context.update(product)
            delivery = entry.event in PAYMENT_ACTIVITY
            if delivery:
                context["test"] = is_test
                if scope and scope.click_trigger:
                    context["click_trigger"] = scope.click_trigger
                if paid_product != "t59" and scope and scope.meta_event_ids:
                    context["meta_event_ids"] = list(dict.fromkeys(scope.meta_event_ids))
            if scope and scope.page:
                context["page"] = scope.page
            if entry.event == "button:payment_open":
                context["browser"] = browser
            if isinstance(entry, PageObservation) and scope and scope.checkpoint_ms is not None:
                if now - 86400 <= scope.checkpoint_ms / 1000 <= now + 30:
                    context["checkpoint_ms"] = scope.checkpoint_ms
            report = entry.report_id if isinstance(entry, RenderObservation) else scope.report_id if scope else None
            rows.append((entry.id, visitor_hash, entry.event, getattr(entry, "visible_ms", None), body.session_id,
                         scope.measurement_id if scope else None, report, occurred, Jsonb(context) if context else None,
                         mode if delivery else None, device_type if delivery else None))
        if not rows and not visit_ids:
            return
        with store.connect() as db, db.cursor() as cursor:
            if body.session_id and opening_ids:
                agent = agent.lower()
                system = next((name for marker, name in (("android", "Android"), ("iphone", "iOS"),
                    ("ipad", "iPadOS"), ("windows", "Windows"), ("macintosh", "macOS"), ("linux", "Linux")) if marker in agent), None)
                country = request.headers.get("cf-ipcountry", "")
                region = request.headers.get("cf-region-code", "")
                info = {**product, "attribution": body.attribution.for_visit(origin) if body.attribution else None,
                        "browser": browser, "browser_rules": 2, "system": system,
                        "test": is_test,
                        "country": country if len(country) == 2 and country.isascii() and country.isupper() and country.isalpha()
                        and country not in {"XX", "T1"} else None,
                        "region": region if len(region) <= 8 and region.replace("-", "").isascii()
                        and region.replace("-", "").isalnum() else None}
                if product:
                    info["site_origin"] = origin
                db.execute("""
                    INSERT INTO tarot_activity (id,visitor_hash,event,session_id,device_type,conversion_mode,context,occurred_at)
                    VALUES (%s,%s,'session_opened',%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING
                """, (body.session_id, visitor_hash, body.session_id, device_type, mode, Jsonb(info),
                      min((stamp for visit_id in opening_ids if (stamp := activity_timestamp(body.event_context.get(visit_id), now))), default=None)))
            # Keep one row per observation even when the browser retries or sends older checkpoints late.
            cursor.executemany("""
                INSERT INTO tarot_activity (id, visitor_hash, event, visible_ms, session_id, measurement_id,
                                            report_id, occurred_at, context, conversion_mode, device_type)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO UPDATE SET
                    visible_ms=GREATEST(tarot_activity.visible_ms, EXCLUDED.visible_ms),
                    context=CASE WHEN EXCLUDED.event='payment_click_audit'
                        OR COALESCE((EXCLUDED.context->>'checkpoint_ms')::bigint,0)
                        > COALESCE((tarot_activity.context->>'checkpoint_ms')::bigint,0)
                        THEN EXCLUDED.context ELSE tarot_activity.context END
                WHERE tarot_activity.visitor_hash=EXCLUDED.visitor_hash
                  AND tarot_activity.event=EXCLUDED.event
                  AND tarot_activity.session_id IS NOT DISTINCT FROM EXCLUDED.session_id
                  AND (
                    (EXCLUDED.visible_ms IS NOT NULL AND
                      (EXCLUDED.visible_ms>tarot_activity.visible_ms OR COALESCE((EXCLUDED.context->>'checkpoint_ms')::bigint,0)
                        > COALESCE((tarot_activity.context->>'checkpoint_ms')::bigint,0)))
                    OR (EXCLUDED.event='payment_click_audit'
                        AND EXCLUDED.context->>'click_id'=tarot_activity.context->>'click_id'
                        AND ((EXCLUDED.context->>'attempts')::int, (EXCLUDED.context->>'failures')::int)
                          > ((tarot_activity.context->>'attempts')::int, (tarot_activity.context->>'failures')::int))
                  )
            """, rows)
            if visit_ids:
                # Only a newly stored visit can increment the total, even on concurrent retries.
                result = db.execute("""
                    WITH new_visits AS (
                        INSERT INTO tarot_activity (id, visitor_hash, event, device_type, session_id, context)
                        SELECT id, %s, 'visit', %s, %s, %s::jsonb FROM unnest(%s::uuid[]) AS visits(id) ORDER BY id
                        ON CONFLICT (id) DO NOTHING RETURNING id
                    )
                    UPDATE tarot_visit_total
                    SET total = total + (SELECT COUNT(*) FROM new_visits)
                    WHERE singleton RETURNING total
                """, (visitor_hash, device_type, body.session_id, Jsonb(product) if product else None, visit_ids)).fetchone()
                response.headers[VISIT_TOTAL_HEADER] = str(result["total"])

    @router.post(META_REVEAL_PATH, status_code=204, response_class=Response)
    def record_meta_reveal(body: TarotMetaReveal, request: Request):
        origin = tarot_origin(request, require_https=require_https)
        if paid_product == "t59" or PAID_HOSTS.get(request.url.hostname) == "t59":
            raise HTTPException(410, "tarot_meta_disabled")
        if meta_opted_out(request):
            raise HTTPException(403, "tarot_meta_opted_out")
        if body.pixel_id != pixel_id or not meta_access_token:
            raise HTTPException(503, "tarot_meta_unavailable")
        user_data = meta_user_data(request)
        if not user_data["client_user_agent"]:
            raise HTTPException(422, "tarot_meta_user_agent_required")

        now = int(time.time())
        key = (pixel_id, body.event_id)
        with store.connect() as db:
            db.execute("""
                INSERT INTO tarot_meta_reveals (pixel_id, event_id, event_time, source_path)
                VALUES (%s, %s, %s, %s) ON CONFLICT (pixel_id, event_id) DO NOTHING
            """, (*key, min(body.event_time or now, now), body.source_path))
            db.commit()
            # Concurrent retries share one stored event and a single active Meta request.
            row = db.execute("""
                SELECT event_time, source_path, confirmed_at FROM tarot_meta_reveals
                WHERE pixel_id=%s AND event_id=%s FOR UPDATE SKIP LOCKED
            """, key).fetchone()
            if row is None:
                raise HTTPException(503, "tarot_meta_pending")
            if row["confirmed_at"] is not None:
                return
            if row["event_time"] <= now - META_MAX_EVENT_AGE:
                raise HTTPException(410, "tarot_meta_expired")
            if not send_meta_event(pixel_id, meta_access_token, {
                "event_name": "TarotReveal",
                "event_id": body.event_id.hex,
                "event_time": row["event_time"],
                "event_source_url": origin + row["source_path"],
                "action_source": "website",
                "user_data": user_data,
            }):
                raise HTTPException(502, "tarot_meta_retry")
            db.execute("""
                UPDATE tarot_meta_reveals SET confirmed_at=CURRENT_TIMESTAMP WHERE pixel_id=%s AND event_id=%s
            """, key)

    return router
