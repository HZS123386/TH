"""Mira follow-ups share a writer, with separate draw and paid entitlements."""

import asyncio
import json
import re
from time import time
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import HTTPException
from psycopg.types.json import Jsonb
from pydantic import Field

from .bazi_reports import InvalidBaziReport, report_usage_context
from .life_card_payments import payment_db_call
from .schemas import Input
from .tarot_readings import MIRA_THREE, POSITIONS, DrawnCard, card_facts, mira_labels, saved_opening


FREE_TURNS = 2
PAID_TURNS = 5
LEGACY_PAID_TURNS = 10
LINE_INVITATION = {
    "zh": "之后还想接着聊的话，可以点下方的「加 LINE 好友」。打个招呼，说是从米拉这儿来的就好。",
    "th": "ถ้าอยากคุยเรื่องนี้ต่อ แตะ «เพิ่มเพื่อน LINE» ด้านล่าง แล้วทักมาว่ามาจากแชตกับมิราได้นะคะ",
}
# An early invitation also needs a continuation cue in the current message, not a first request for company.
MORE_CHAT = re.compile(
    r"继续|接着|深入|深聊|细聊|聊深|聊透|[聊说]下去|[聊说]不够|没[聊说][够完]|意犹未尽|"
    r"(?:还想|再|多)(?:跟你|和你|陪我|再|多)?[聊说谈]|"
    r"คุย.{0,24}(?:ต่อ|อีก)|ต่ออีก|ลึก|ไม่จุใจ|ไม่พอ|ยังไม่จบ|"
    r"\b(?:keep (?:talking|chatting)|continue|go deeper|talk more|not done)\b", re.I,
)


class FreeTurn(Input):
    question: str = Field(min_length=1, max_length=120, pattern=r"^[^\x00]+$")
    answer: str = Field(min_length=1, max_length=1200, pattern=r"^[^\x00]+$")


class MiraQuestion(Input):
    index: int = Field(strict=True, ge=0, le=max(PAID_TURNS, LEGACY_PAID_TURNS))
    question: str = Field(min_length=1, max_length=120, pattern=r"^[^\x00]+$")
    language: Literal["zh", "th"]
    free_context: list[FreeTurn] = Field(default_factory=list, max_length=2)


def load_chat(store, key, message, lease, limit):
    with store.connect() as db:
        if message is None:
            row = db.execute("SELECT turns FROM mira_chats WHERE request_hash=%s", (key,)).fetchone()
            return (row["turns"] if row else []), None, None
        db.execute("INSERT INTO mira_chats(request_hash) VALUES (%s) ON CONFLICT DO NOTHING", (key,))
        row = db.execute("SELECT * FROM mira_chats WHERE request_hash=%s FOR UPDATE", (key,)).fetchone()
        turns = row["turns"]
        # Replaying a saved turn (including after a lost HTTP response) only reads history.
        if message.index < len(turns):
            return turns, None, None
        if message.index != len(turns) or len(turns) >= limit:
            raise HTTPException(409, "mira_chat_limit" if len(turns) >= limit else "mira_chat_changed")
        if row["lease_until"] > time():
            raise HTTPException(409, "mira_chat_busy")
        db.execute("UPDATE mira_chats SET lease=%s, lease_until=%s WHERE request_hash=%s",
                   (lease, time() + 60, key))
        context = row["free_context"] if turns else [item.model_dump() for item in message.free_context]
        draw = db.execute("""
            SELECT d.question_plan->'positions' AS positions FROM tarot_receipts t
            JOIN tarot_draw_drafts d ON d.report_id=t.report_id WHERE t.request_hash=%s
        """, (key,)).fetchone()
        return turns, context, draw and draw["positions"]


def finish_chat(store, key, lease, context, turn, limit):
    with store.connect() as db:
        if turn is None:
            db.execute("UPDATE mira_chats SET lease=NULL, lease_until=0 WHERE request_hash=%s AND lease=%s",
                       (key, lease))
            return
        row = db.execute("""
            UPDATE mira_chats SET turns=turns || %s, free_context=%s, lease=NULL, lease_until=0
            WHERE request_hash=%s AND lease=%s AND jsonb_array_length(turns)<%s RETURNING turns
        """, (Jsonb([turn]), Jsonb(context), key, lease, limit)).fetchone()
        if not row:
            raise HTTPException(409, "mira_chat_changed")
        return row["turns"]


def chat_input(receipt, message, context, turns, positions, *, preview=None):
    lang, spread = message.language, receipt["spread_id"]
    cards = []
    for index, (item, role) in enumerate(zip(receipt["cards"], POSITIONS[spread], strict=True)):
        card = DrawnCard.model_validate(item)
        if positions and len(positions) == len(receipt["cards"]):
            role = positions[index]["name"][lang]
        facts = card_facts(card, getattr(card.focus, lang) if card.focus else role, lang)
        facts.update(mira_labels(facts, lang), slot=index + 1)
        cards.append(facts)
    report = receipt.get("paid_reading") or {}
    if preview is not None:
        report = {"headline": preview["summary"], "cards": [
            {"interpretation": text} for text in preview["card_previews"]
        ]}
    if report.get("language") != lang and report.get("translation"):
        report = report["translation"]
    for card, detail in zip(cards, report.get("cards", [])):
        card["interpretation"] = detail["interpretation"]
    return {
        "reading": "tarot", "stage": "mira_chat", "language": lang,
        "original_question": receipt["question"], "spread": spread, "cards": cards,
        "reading_context": {k: report[k] for k in ("headline", "summary", "synthesis", "next_step", "guidance") if k in report},
        "free_conversation": context, "conversation": turns, "follow_up": message.question,
    }


def answered_turn(message, answer, line_context, turns, limit):
    turn = {"question": message.question, "language": message.language, "answer": answer}
    remaining = limit - len(turns) - 1
    invite = (remaining == 1 and line_context in ("neutral", "continue")) or (
        line_context == "continue" and MORE_CHAT.search(message.question)
    )
    # Persist the invitation with the completed answer so retries and language changes share one decision.
    if invite and not any(previous.get("line_invited") for previous in turns):
        combined = answer + "\n\n" + LINE_INVITATION[message.language]
        if len(combined) <= 1200:
            turn.update(answer=combined, line_invited=True)
    return turn


async def write_answer(readings, report_id, bundle, *, free=False):
    token = report_usage_context.set((report_id, "mira_free_chat" if free else "mira_chat"))
    try:
        async with asyncio.timeout(40), readings.model_slots:
            return await readings.mira_writer.write(bundle)
    except (TimeoutError, httpx.HTTPError, InvalidBaziReport):
        raise HTTPException(503, "mira_chat_failed") from None
    finally:
        report_usage_context.reset(token)


def load_free_chat(readings, ref, message, key, lease, network):
    store = readings.store
    with store.connect() as db:
        # Bind both languages to one draw. Only read the public preview, never the paid reading.
        row = db.execute("""
            SELECT d.question_plan->'positions' AS positions, v.report_context, v.payload
            FROM tarot_draw_drafts d JOIN tarot_report_previews v USING (report_id)
            WHERE d.draft_hash=%s AND d.report_id=%s AND d.revision=%s
              AND d.question_plan->>'report_style'=%s AND d.question_plan->>'ai_preview' IS NOT NULL
              AND v.payload->>'language'=%s AND d.drawn_cards IS NOT NULL
        """, (store.hash(ref.request_key), ref.report_id, ref.revision, MIRA_THREE, message.language)).fetchone()
        if not row or not row["report_context"] or not saved_opening(row["payload"]):
            raise HTTPException(403, "mira_preview_required")
        now = time()
        # Match the Mira cache lifetime, starting at the follow-up, not at the original draw.
        expires = now + 86400
        saved = db.execute("""
            INSERT INTO bazi_reports(cache_key, payload, expires, pending_until)
            VALUES (%s, '[]', %s, %s) ON CONFLICT (cache_key) DO UPDATE
            SET expires=excluded.expires, pending_until=excluded.pending_until
            RETURNING payload,lease,retry_after
        """, (key, expires, expires)).fetchone()
        turns = json.loads(saved["payload"])
        if message.index < len(turns):
            return turns, None
        if len(turns) >= FREE_TURNS or message.index >= FREE_TURNS:
            raise HTTPException(409, "mira_chat_limit")
        if saved["lease"] and saved["retry_after"] > now:
            raise HTTPException(409, "mira_chat_busy")
        # An older tab can retain its first answer beyond the server cache lifetime.
        if not turns and message.index == 1 and len(message.free_context) == 1:
            turns = [dict(message.free_context[0].model_dump(), language=message.language)]
        if message.index != len(turns):
            raise HTTPException(409, "mira_chat_changed")
        if not store.reserve_roxy(["mira:free:" + store.hash(network)], readings.settings.life_requests_per_minute,
                                  readings.settings.fortune_network_per_day, db=db):
            raise HTTPException(429, "too_many_requests")
        bundle = chat_input(row["report_context"], message, [], turns, row["positions"], preview=row["payload"])
        db.execute("UPDATE bazi_reports SET lease=%s,retry_after=%s WHERE cache_key=%s", (lease, now + 60, key))
        return turns, bundle


def finish_free_chat(store, key, lease, turns):
    with store.connect() as db:
        updated = db.execute("""
            UPDATE bazi_reports SET payload=COALESCE(%s,payload),lease='',retry_after=0
            WHERE cache_key=%s AND lease=%s RETURNING 1
        """, (json.dumps(turns, ensure_ascii=False) if turns is not None else None, key, lease)).fetchone()
        if not updated and turns is not None:
            raise HTTPException(409, "mira_chat_changed")


async def free_chat(readings, ref, message, network):
    key = "mira-free-chat:" + readings.store.hash(ref.request_key)
    lease = uuid4().hex
    turns, bundle = await asyncio.to_thread(load_free_chat, readings, ref, message, key, lease, network)
    if bundle is not None:
        try:
            if not readings.mira_writer.enabled:
                raise HTTPException(503, "provider_unconfigured")
            async with asyncio.timeout(43), readings.mira_free_slots:
                answer, _ = await write_answer(readings, ref.report_id, bundle, free=True)
            turns = [*turns, {"question": message.question, "language": message.language, "answer": answer}]
            await asyncio.to_thread(finish_free_chat, readings.store, key, lease, turns)
        except BaseException as error:
            await asyncio.to_thread(finish_free_chat, readings.store, key, lease, None)
            if isinstance(error, TimeoutError):
                raise HTTPException(503, "mira_chat_busy") from None
            raise
    return {"turns": turns, "limit": FREE_TURNS, "enabled": readings.mira_writer.enabled}


async def paid_chat(readings, receipt, report_id, message, *, limit):
    writer, store = readings.mira_writer, readings.store
    if message and not writer.enabled:
        raise HTTPException(503, "provider_unconfigured")
    key, lease = receipt["tarot_receipt_hash"], uuid4().hex
    turns, context, positions = await payment_db_call(load_chat, store, key, message, lease, limit)
    if context is not None:
        try:
            answer, line_context = await write_answer(
                readings, report_id, chat_input(receipt, message, context, turns, positions))
            turn = answered_turn(message, answer, line_context, turns, limit)
            turns = await payment_db_call(finish_chat, store, key, lease, context, turn, limit)
        except BaseException:
            await payment_db_call(finish_chat, store, key, lease, context, None, limit)
            raise
    return {"turns": turns, "limit": limit, "enabled": writer.enabled}
