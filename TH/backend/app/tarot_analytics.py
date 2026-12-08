"""Collect Tarot H5 activity and deliver conversion events to Meta."""

import json
import logging
import time
from pathlib import Path
from typing import Literal, get_args
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Request, Response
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


def log_tarot_timing(event, **measurements):
    logging.getLogger("uvicorn.error.tarot_timing").info(
        "tarot_timing %s", json.dumps({"event": event, **measurements}, separators=(",", ":")),
    )


class TarotActivity(Input):
    observations: list[PageObservation | ActionObservation | ButtonObservation | RenderObservation] = Field(min_length=1, max_length=40)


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


def tarot_activity_router(store: Storage, *, require_https: bool, pixel_id: str, meta_access_token: str):
    router = APIRouter(tags=["Tarot"])

    @router.post(ACTIVITY_PATH, status_code=204, response_class=Response)
    def record_activity(
        body: TarotActivity,
        request: Request,
        response: Response,
        visitor: str = Header(alias=VISITOR_HEADER, pattern=VISITOR_PATTERN),
    ):
        tarot_origin(request, require_https=require_https)

        visitor_hash = store.hash(visitor)
        device_type = device_from_headers(request.headers, distinguish_tablets=True) or "unknown"
        entries = sorted(body.observations, key=lambda entry: entry.id)
        for entry in entries:
            if isinstance(entry, RenderObservation):
                log_tarot_timing(entry.event, report_id=entry.report_id, duration_ms=entry.duration_ms, observation_id=entry.id.hex)
        visit_ids = [entry.id for entry in entries if entry.event == "visit"]
        rows = [
            (entry.id, visitor_hash, entry.event,
             entry.visible_ms if isinstance(entry, PageObservation) else None)
            for entry in entries if entry.event != "visit" and not isinstance(entry, RenderObservation)
        ]
        if not rows and not visit_ids:
            return
        with store.connect() as db, db.cursor() as cursor:
            # Keep one row per observation even when the browser retries or sends older checkpoints late.
            cursor.executemany("""
                INSERT INTO tarot_activity (id, visitor_hash, event, visible_ms)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (id) DO UPDATE SET visible_ms=EXCLUDED.visible_ms
                WHERE tarot_activity.visitor_hash=EXCLUDED.visitor_hash
                  AND tarot_activity.event=EXCLUDED.event
                  AND EXCLUDED.visible_ms>tarot_activity.visible_ms
            """, rows)
            if visit_ids:
                # Only a newly stored visit can increment the total, even on concurrent retries.
                result = db.execute("""
                    WITH new_visits AS (
                        INSERT INTO tarot_activity (id, visitor_hash, event, device_type)
                        SELECT id, %s, 'visit', %s FROM unnest(%s::uuid[]) AS visits(id) ORDER BY id
                        ON CONFLICT (id) DO NOTHING RETURNING id
                    )
                    UPDATE tarot_visit_total
                    SET total = total + (SELECT COUNT(*) FROM new_visits)
                    WHERE singleton RETURNING total
                """, (visitor_hash, device_type, visit_ids)).fetchone()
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
