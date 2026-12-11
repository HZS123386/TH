"""Collect Tarot H5 activity and deliver conversion events to Meta."""

import json
import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, get_args
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Request, Response
from psycopg.types.json import Jsonb
from pydantic import Field, field_validator

from .landing_features import device_from_headers
from .meta_conversions import meta_opted_out, meta_user_data, send_meta_event
from .schemas import Input
from .storage import Storage

ACTIVITY_PATH = "/api/tarot/activity"
META_REVEAL_PATH = "/api/tarot/pixel/reveal"
VISITOR_HEADER = "X-Tarot-Visitor"
VISIT_TOTAL_HEADER = "X-Tarot-Visit-Total"
VISITOR_PATTERN = r"^[a-f0-9]{32}$"
META_MAX_EVENT_AGE = 7 * 24 * 60 * 60

TarotPage = Literal["home", "spread", "draw", "reflection", "report_loading", "report", "archive", "line_receipt", "chat"]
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

    def for_visit(self, origin: str):
        labels = self.model_dump(exclude_none=True)
        medium = self.medium.lower().replace("-", "_").replace(" ", "_")
        if medium in {"paid", "paid_social", "paid_search", "paid_display", "cpc", "cpm", "ads", "ppc", "display"}:
            labels["entry"] = "ad"
        elif medium in {"organic", "organic_search", "organic_social", "social", "referral", "share", "email"}:
            labels["entry"] = "organic"
        elif self.referrer_origin is None:
            labels["entry"] = self.entry or "unknown"
        elif self.click_tag in {"gclid", "gbraid", "wbraid", "msclkid"} or (self.creative and (self.ad_set or self.campaign_id)):
            labels["entry"] = "ad"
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
                   "report_requested", "report_retry", "report_client_error", "report_depth", "preview_received",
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


class TarotActivity(Input):
    observations: list[PageObservation | ActionObservation | ButtonObservation | RenderObservation | JourneyObservation] = Field(min_length=1, max_length=40)
    session_id: UUID | None = None
    event_context: dict[UUID, TarotEventContext] = Field(default_factory=dict, max_length=40)
    attribution: TarotVisitAttribution | None = None


class TarotMetaReveal(Input):
    pixel_id: str = Field(pattern=r"^[0-9]{5,25}$")
    event_id: UUID
    event_time: int | None = Field(default=None, strict=True, gt=0)
    source_path: Literal["/", "/tarot/"]


def tarot_origin(request: Request, *, require_https: bool) -> str:
    origin = f"{request.url.scheme}://{request.url.netloc}"
    supplied_origin = request.headers.get("origin")
    if require_https and request.url.scheme != "https":
        raise HTTPException(403, "tarot_https_required")
    if (request.headers.get("sec-fetch-site") not in (None, "same-origin")
            or (supplied_origin and supplied_origin != origin)):
        raise HTTPException(403, "tarot_origin_rejected")
    return origin


def tarot_activity_router(store: Storage, *, require_https: bool, pixel_id: str, meta_access_token: str,
                          mode_for_origin=None, internal_visitors=frozenset()):
    router = APIRouter(tags=["Tarot"])

    @router.post(ACTIVITY_PATH, status_code=204, response_class=Response)
    def record_activity(
        body: TarotActivity,
        request: Request,
        response: Response,
        visitor: str = Header(alias=VISITOR_HEADER, pattern=VISITOR_PATTERN),
    ):
        origin = tarot_origin(request, require_https=require_https)

        visitor_hash = store.hash(visitor)
        device_type = device_from_headers(request.headers, distinguish_tablets=True) or "unknown"
        entries = sorted(body.observations, key=lambda entry: entry.id)
        for entry in entries:
            if isinstance(entry, RenderObservation):
                log_tarot_timing(entry.event, report_id=entry.report_id, duration_ms=entry.duration_ms, observation_id=entry.id.hex)
        visit_ids = [entry.id for entry in entries if entry.event == "visit"]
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
            if scope and scope.page:
                context["page"] = scope.page
            if isinstance(entry, PageObservation) and scope and scope.checkpoint_ms is not None:
                if now - 86400 <= scope.checkpoint_ms / 1000 <= now + 30:
                    context["checkpoint_ms"] = scope.checkpoint_ms
            report = entry.report_id if isinstance(entry, RenderObservation) else scope.report_id if scope else None
            rows.append((entry.id, visitor_hash, entry.event, getattr(entry, "visible_ms", None), body.session_id,
                         scope.measurement_id if scope else None, report, occurred, Jsonb(context) if context else None))
        if not rows and not visit_ids:
            return
        with store.connect() as db, db.cursor() as cursor:
            if body.session_id and visit_ids:
                agent = request.headers.get("user-agent", "").lower()
                browser = next((name for marker, name in (("edg", "Edge"), ("samsungbrowser", "Samsung Internet"),
                    ("firefox", "Firefox"), ("crios", "Chrome"), ("chrome", "Chrome"), ("safari", "Safari")) if marker in agent), None)
                system = next((name for marker, name in (("android", "Android"), ("iphone", "iOS"),
                    ("ipad", "iPadOS"), ("windows", "Windows"), ("macintosh", "macOS"), ("linux", "Linux")) if marker in agent), None)
                country = request.headers.get("cf-ipcountry", "")
                region = request.headers.get("cf-region-code", "")
                info = {"attribution": body.attribution.for_visit(origin) if body.attribution else None,
                        "browser": browser, "system": system, "test": not require_https or visitor_hash in internal_visitors,
                        "country": country if len(country) == 2 and country.isascii() and country.isupper() and country.isalpha()
                        and country not in {"XX", "T1"} else None,
                        "region": region if len(region) <= 8 and region.replace("-", "").isascii()
                        and region.replace("-", "").isalnum() else None}
                mode = mode_for_origin(origin) if mode_for_origin else None
                db.execute("""
                    INSERT INTO tarot_activity (id,visitor_hash,event,session_id,device_type,conversion_mode,context,occurred_at)
                    VALUES (%s,%s,'session_opened',%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING
                """, (body.session_id, visitor_hash, body.session_id, device_type, mode, Jsonb(info),
                      min((stamp for visit_id in visit_ids if (stamp := activity_timestamp(body.event_context.get(visit_id), now))), default=None)))
            # Keep one row per observation even when the browser retries or sends older checkpoints late.
            cursor.executemany("""
                INSERT INTO tarot_activity (id, visitor_hash, event, visible_ms, session_id, measurement_id,
                                            report_id, occurred_at, context)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO UPDATE SET
                    visible_ms=GREATEST(tarot_activity.visible_ms, EXCLUDED.visible_ms),
                    context=CASE WHEN COALESCE((EXCLUDED.context->>'checkpoint_ms')::bigint,0)
                        > COALESCE((tarot_activity.context->>'checkpoint_ms')::bigint,0)
                        THEN EXCLUDED.context ELSE tarot_activity.context END
                WHERE tarot_activity.visitor_hash=EXCLUDED.visitor_hash
                  AND tarot_activity.event=EXCLUDED.event
                  AND tarot_activity.session_id IS NOT DISTINCT FROM EXCLUDED.session_id
                  AND EXCLUDED.visible_ms IS NOT NULL
                  AND (EXCLUDED.visible_ms>tarot_activity.visible_ms OR COALESCE((EXCLUDED.context->>'checkpoint_ms')::bigint,0)
                        > COALESCE((tarot_activity.context->>'checkpoint_ms')::bigint,0))
            """, rows)
            if visit_ids:
                # Only a newly stored visit can increment the total, even on concurrent retries.
                result = db.execute("""
                    WITH new_visits AS (
                        INSERT INTO tarot_activity (id, visitor_hash, event, device_type, session_id)
                        SELECT id, %s, 'visit', %s, %s FROM unnest(%s::uuid[]) AS visits(id) ORDER BY id
                        ON CONFLICT (id) DO NOTHING RETURNING id
                    )
                    UPDATE tarot_visit_total
                    SET total = total + (SELECT COUNT(*) FROM new_visits)
                    WHERE singleton RETURNING total
                """, (visitor_hash, device_type, body.session_id, visit_ids)).fetchone()
                response.headers[VISIT_TOTAL_HEADER] = str(result["total"])

    @router.post(META_REVEAL_PATH, status_code=204, response_class=Response)
    def record_meta_reveal(body: TarotMetaReveal, request: Request):
        origin = tarot_origin(request, require_https=require_https)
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
