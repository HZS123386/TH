"""Persisted life-report snapshots, access, and generation."""
import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import logging
import secrets
import time
from typing import Annotated, Literal
from urllib.parse import parse_qs
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
import psycopg
from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from pydantic import Field, model_validator

from . import deepseek_natal, gemini_natal, marriage_report, openai_natal, pyephem_natal, relationship_book, swiss_natal, thai
from .astrology import (
    CHAPTERS as WESTERN_CHAPTERS, FORECAST_VERSION, NATAL_REPORT_COPY, NATAL_REPORT_FORMAT, NATAL_REPORT_KEYS,
    NATAL_REPORT_VERSION, NATAL_TEXT_VERSION, QUESTIONS as WESTERN_QUESTIONS, TITLES as WESTERN_TITLES, VERSION as WESTERN_VERSION,
    RoxyAstrology, natal_report, western,
)
from .bazi_reports import preview_review_deadline_context, report_progress_context, report_usage_context
from .roxy import RoxyError
from .landing_features import VisitInput, device_from_headers, record_submission, record_visit
from .life_card_payments import (
    CARD_AMOUNT, FATE_CHECKOUT_WALLETS, PAYMENT_LOG, PAYMENT_REPORT, SIMULATED_AMOUNT, SIMULATED_MERCHANT, SUNLANDS_AMOUNT,
    LifeCardPayments, elapsed_ms, payment_db_call, sunlands_device_type,
)
from .life_report_content import (
    CAREER_COPY, CAREER_VERSION, CHAPTERS, FORTUNE_CHAPTERS, FORTUNE_TOPICS, FORTUNE_VERSION,
    PERSONAL_LOVE_FIELDS, PERSONAL_WRITING_VERSION, QUESTIONS, RELATIONSHIP_COPY, RELATIONSHIP_KEYS,
    RELATIONSHIP_WRITING_VERSION, TITLES, TRAIT_HOUSES, VERSION,
    LifeWriter, career_report_content, preview_writing_progress, writing_progress,
)
from .schemas import Input, ProfileInput, ThaiReadingInput
from .report_languages import REGIONAL_LANGUAGES
from .thai_readings import HOUSES, copy_for, grounding

logger = logging.getLogger(__name__)
RETRYABLE_CHART_SOURCES = ["pyephem_local", "roxy_chart"]
READABLE_LOCAL_NATAL_SOURCES = ["swiss_local", "pyephem_local"]
LOCAL_NATAL_SOURCES = [*READABLE_LOCAL_NATAL_SOURCES, "roxy_chart"]
PERSONAL_CATALOG = {
    "zh": ("天赋与发展方向", "机会节点一", "机会节点二", "机会节点三"),
    "th": ("พรสวรรค์และแนวทางพัฒนา", "จังหวะโอกาสที่หนึ่ง", "จังหวะโอกาสที่สอง", "จังหวะโอกาสที่สาม"),
    "en": ("Talents and directions", "Opportunity one", "Opportunity two", "Opportunity three"),
    "vi": ("Năng khiếu và hướng phát triển", "Cơ hội thứ nhất", "Cơ hội thứ hai", "Cơ hội thứ ba"),
    "my": ("စွမ်းရည်နှင့် ဖွံ့ဖြိုးရေးလမ်းကြောင်း", "အခွင့်အလမ်းတစ်", "အခွင့်အလမ်းနှစ်", "အခွင့်အလမ်းသုံး"),
    "km": ("ទេពកោសល្យ និងទិសដៅអភិវឌ្ឍ", "ឱកាសទីមួយ", "ឱកាសទីពីរ", "ឱកាសទីបី"),
    "lo": ("ພອນສະຫວັນ ແລະແນວທາງພັດທະນາ", "ໂອກາດທີໜຶ່ງ", "ໂອກາດທີສອງ", "ໂອກາດທີສາມ"),
    "ms": ("Bakat dan arah perkembangan", "Peluang pertama", "Peluang kedua", "Peluang ketiga"),
    "id": ("Bakat dan arah pengembangan", "Peluang pertama", "Peluang kedua", "Peluang ketiga"),
}
PERSONAL_ACTION_TITLES = {"zh": "行动建议", "th": "คำแนะนำที่นำไปใช้ได้", "en": "Actionable advice",
    "vi": "Gợi ý hành động", "my": "လက်တွေ့လုပ်ဆောင်ရန် အကြံပြုချက်များ", "km": "ការណែនាំសម្រាប់អនុវត្ត",
    "lo": "ຄຳແນະນຳທີ່ນຳໄປໃຊ້ໄດ້", "ms": "Cadangan tindakan", "id": "Saran tindakan"}


def personal_chart(chart):
    return western(chart) and chart.get("presentation") in ("western-personal", "western-relationship")


def relationship_chart(chart):
    return chart.get("presentation") == "western-relationship"


class ReportLeaseLost(Exception):
    pass


class CareerInput(Input):
    stage: Literal["unspecified", "considering", "searching", "offer"]
    start: date
    focus: Literal["decision", "stay", "move", "next"] | None = None

    @model_validator(mode="after")
    def supported_start(self):
        if not date(1901, 1, 1) <= self.start <= datetime.now(ZoneInfo("Asia/Bangkok")).date():
            raise ValueError("career_start_invalid")
        return self


class LifeProfile(ProfileInput):
    language: Literal["zh", "th", "en", "vi", "my", "km", "lo", "ms", "id"] = "zh"


class RelationshipInput(Input):
    status: Literal["unspecified", "single", "dating", "partnered", "separated", "other"] = "unspecified"
    roles: str | None = Field(default=None, min_length=1, max_length=120, pattern=r"^[^\x00-\x1f\x7f]+$")
    event: str | None = Field(default=None, min_length=1, max_length=900, pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$")
    source: Literal["unspecified", "direct", "told", "reported", "guess"] = "unspecified"


class LifeInput(Input):
    profile: LifeProfile
    year: int = Field(ge=1901, le=2100)
    report_kind: Literal["life", "fortune", "marriage"] = "life"
    focus: Literal["general", "relationship", "career", "wealth"] | None = None
    career: CareerInput | None = None
    career_question: CareerInput | None = None
    user_question: str | None = Field(default=None, min_length=1, max_length=120, pattern=r"^[^\x00-\x1f\x7f]+$")
    relationship: RelationshipInput | None = None
    landing_visit: VisitInput | None = Field(default=None, exclude=True)

    @model_validator(mode="after")
    def supported_input(self):
        # The separate legacy transit-decision flow retains its original languages.
        if (self.career or self.career_question) and self.profile.language not in ("zh", "th"):
            raise ValueError("language_invalid")
        if sum(value is not None for value in (self.career, self.career_question, self.user_question)) > 1:
            raise ValueError("career_input_conflict")
        if (self.career and self.report_kind == "fortune") or (self.relationship and (self.career or self.career_question)):
            raise ValueError("career_input_conflict")
        if self.report_kind == "marriage" and (self.career or self.career_question or self.user_question or self.relationship):
            raise ValueError("marriage_input_conflict")
        career = self.career_question or self.career
        if career and career.start.year != self.year:
            raise ValueError("career_year_mismatch")
        return self


class Feedback(Input):
    rating: Literal["close", "partly", "different"]


class SimulatedPayment(Input):
    reference: str = Field(pattern=r"^[0-9]{12}$")


class SunlandsPayment(Input):
    method: str = Field(max_length=64, pattern=r"^FM_[A-Z0-9_]+$")
    checkout: Literal["pay", "resume"] | None = None


class PaymentContact(Input):
    mobile: str = Field(default="", max_length=32)
    nationCode: str = Field(default="", max_length=4)


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def stamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def explain(identifier, fact, language):
    if fact.get("provider") == "roxy":
        return {"id": identifier, "title": fact["title"], "detail": fact["detail"]}
    labels = copy_for(language)
    planets = labels["planets"]
    def planet(key):
        return planets.get(key, key)
    def sign(index):
        return labels["signs"][index % 12]
    zh = language == "zh"
    if language in REGIONAL_LANGUAGES:
        copy = REGIONAL_LANGUAGES[language]
        def house(number):
            return copy["house"].replace("{number}", str(number))
        if fact["type"] == "house":
            title = house(fact["number"])
            detail = " · ".join([sign(fact["sign"]), planet(fact["ruler"]), house(fact["ruler_house"]), *(planet(key) for key in fact["occupants"])])
        elif fact["type"] == "planet":
            title, detail = planet(fact["key"]), f"{sign(fact['sign'])} · {house(fact['house'])}"
        elif fact["type"] == "ascendant":
            title, detail = planet("ascendant"), sign(fact["sign"])
        else:
            key, states = next(iter(fact["states"].items()))
            title = f"{fact['month']}/{fact['year']} · {planet(key)}"
            detail = "; ".join(f"{sign(row['sign'])} · {house(row['house'])}" for row in states)
        if fact.get("time_estimated"):
            detail += " (" + copy["estimated"] + ")"
        return {"id": identifier, "title": title, "detail": detail}
    if language in ("en", "vi"):
        def house(number):
            return f"House {number}" if language == "en" else f"Nhà {number}"
        if fact["type"] == "house":
            title = house(fact["number"])
            occupants = ", ".join(planet(key) for key in fact["occupants"])
            empty = "No recorded occupants" if language == "en" else "Không ghi nhận hành tinh trong nhà"
            ruler = "Ruler" if language == "en" else "Hành tinh chủ quản"
            detail = f"{sign(fact['sign'])} · {ruler}: {planet(fact['ruler'])} · {house(fact['ruler_house'])} · {occupants or empty}"
        elif fact["type"] == "planet":
            title = planet(fact["key"])
            detail = f"{sign(fact['sign'])} · {house(fact['house'])}"
        elif fact["type"] == "ascendant":
            title = "Ascendant" if language == "en" else "Cung Mọc"
            detail = sign(fact["sign"])
        elif fact["type"] == "career_window":
            period = fact["start"] if fact["start"] == fact["end"] else f"{fact['start']} – {fact['end']}"
            title = f"{period} · {planet(fact['key'])}"
            detail = f"{sign(fact['sign'])} · {house(fact['house'])}"
        else:
            key, states = next(iter(fact["states"].items()))
            title = f"{fact['month']}/{fact['year']} · {planet(key)}"
            detail = "; ".join(f"{sign(row['sign'])} · {house(row['house'])} · {row['samples']} " + ("days" if language == "en" else "ngày") for row in states)
        if fact.get("time_estimated"):
            detail += " (estimated local 12:00)" if language == "en" else " (ước tính 12:00 địa phương)"
        return {"id": identifier, "title": title, "detail": detail}
    if fact["type"] == "house":
        title = f"第{fact['number']}宫" if zh else f"เรือนที่ {fact['number']}"
        occupants = "、".join(planet(key) for key in fact["occupants"]) or ("未记录宫内星体" if zh else "ไม่มีดาวอยู่ในเรือนนี้")
        detail = (f"{sign(fact['sign'])}；宫主星{planet(fact['ruler'])}落第{fact['ruler_house']}宫；{occupants}" if zh
                  else f"{sign(fact['sign'])} ดาวเจ้าเรือน{planet(fact['ruler'])}อยู่เรือนที่ {fact['ruler_house']} ดาวในเรือน {occupants}")
    elif fact["type"] == "planet":
        title = planet(fact["key"])
        detail = f"{sign(fact['sign'])} · 第{fact['house']}宫" if zh else f"{sign(fact['sign'])} · เรือนที่ {fact['house']}"
    elif fact["type"] == "ascendant":
        title = "本命上升" if zh else "ลัคนากำเนิด"
        detail = sign(fact["sign"])
    elif fact["type"] == "career_window":
        period = fact["start"] if fact["start"] == fact["end"] else f"{fact['start']} – {fact['end']}"
        title = f"{period} · {planet(fact['key'])}"
        detail = (f"{sign(fact['sign'])} · 本命第{fact['house']}宫 · 曼谷当地每日正午取样"
                  if zh else f"{sign(fact['sign'])} · เรือนกำเนิดที่ {fact['house']} · คำนวณจากเวลาเที่ยงวันกรุงเทพฯ")
    else:
        key, states = next(iter(fact["states"].items()))
        title = f"{fact['year']}年{fact['month']}月 · {planet(key)}" if zh else f"{fact['month']}/{fact['year']} · {planet(key)}"
        detail = "；".join((f"{sign(row['sign'])}，本命第{row['house']}宫，采样{row['samples']}天" if zh
                           else f"{sign(row['sign'])} เรือนกำเนิดที่ {row['house']} พบ {row['samples']} วัน") for row in states)
    if fact.get("time_estimated"):
        detail += "（出生时间未知，按当地12:00估算）" if zh else " (ไม่ทราบเวลาเกิด ประมาณจากเวลา 12:00 ท้องถิ่น)"
    return {"id": identifier, "title": title, "detail": detail}


def public_point(row, facts, language):
    identifiers = row["evidence_ids"]
    month = next((facts[key] for key in identifiers if facts[key]["type"] == "month"), None)
    transit = next((facts[key] for key in identifiers if facts[key]["type"] == "transit"), None)
    return {**{key: value for key, value in row.items() if key != "evidence_ids"},
            **({"window": {key: transit[key] for key in ("start", "end", "event_date", "timezone")}} if transit else {}),
            "period": {"year": month["year"], "month": month["month"]} if month else None,
            "evidence": [explain(key, facts[key], language) for key in identifiers]}


class LifeReports:
    chapter_concurrency = 3
    full_concurrency = 10
    lease_seconds = 180
    marriage_preview_timeout = 45
    marriage_preview_review_seconds = 15
    heartbeat_seconds = 30

    def __init__(self, store, settings, model_slots, calculation_slots, *, dispatch_jobs=True):
        self.store, self.calculation_slots = store, calculation_slots
        self.dispatch_jobs = dispatch_jobs
        self.development = settings.app_env == "development"
        self.settings = settings
        if settings.life_astrology_provider not in ("thai", "roxy"):
            raise ValueError("invalid LIFE_ASTROLOGY_PROVIDER")
        if settings.h5_natal_provider not in ("", "pyephem-deepseek", "roxy-openai"):
            raise ValueError("invalid H5_NATAL_PROVIDER")
        # Domain adapters own calculations/evidence; report access and generation remain here.
        self.adapters = {"astrology": RoxyAstrology(settings, store)}
        self.gemini = gemini_natal.GeminiNatalWriter(store, settings, model_slots)
        self.deepseek = deepseek_natal.DeepSeekNatalWriter(store, settings, model_slots)
        self.openai = openai_natal.OpenAINatalWriter(store, settings, model_slots)
        self.writer = LifeWriter(store, settings, model_slots)
        self.fast_preview_writer = self.writer
        primary = settings.providers.get(settings.fortune_provider)
        if (settings.life_astrology_provider == "roxy" and settings.fortune_provider == "openai"
                and settings.life_preview_openai_model and primary):
            preview_config = replace(
                primary, model=settings.life_preview_openai_model,
                reasoning_effort=settings.life_preview_openai_reasoning_effort or primary.reasoning_effort,
            )
            if preview_config != primary:
                preview_settings = replace(settings, providers={**settings.providers, "openai": preview_config})
                self.fast_preview_writer = LifeWriter(store, preview_settings, model_slots)
        self.parts_writer = LifeWriter(store, settings, model_slots, charge=False, availability=self.writer.availability)
        # Reserve one shared model slot for a free preview when parallelism permits.
        self.parts_writer.request_slots = asyncio.Semaphore(max(1, settings.life_generation_concurrency - 1))
        if self.parts_writer.fallback_writer:
            self.parts_writer.fallback_writer.request_slots = self.parts_writer.request_slots
        self.tasks = {}
        self.preview_tasks = {}
        self.dispatcher = None
        self.queue_wakeup = asyncio.Event()
        self.queue_closing = False
        self.chart_slots = asyncio.Semaphore(settings.life_chart_concurrency)
        self.card_payments = LifeCardPayments(store, settings)

    def row(self, report_id, owner):
        with self.store.connect() as db:
            result = db.execute("SELECT * FROM life_reports WHERE id=%s AND owner=%s", (report_id, owner)).fetchone()
            if result and not result["preview"]:
                chart = json.loads(result["chart"])
                if chart.get("provider") == "pyephem" and chart.get("status") == "ready":
                    # Older jobs saved their chart without a preview. Keep any concurrent model result.
                    preview = deepseek_natal.local_preview(chart, LifeInput.model_validate_json(result["input"]))
                    result = db.execute("UPDATE life_reports SET preview=COALESCE(preview,%s) "
                                        "WHERE id=%s AND owner=%s RETURNING *", (encoded(preview), report_id, owner)).fetchone()
        if not result:
            raise HTTPException(404, "life_report_not_found")
        return dict(result)

    def update(self, report_id, *, expected_lease=None, **values):
        allowed = {"chart", "preview", "preview_state", "chapters", "plan", "unlocked", "full_state", "lease", "lease_until", "feedback", "generation_progress"}
        if not values or not set(values) <= allowed:
            raise ValueError("invalid report update")
        with self.store.connect() as db:
            condition = " AND lease=%s" if expected_lease is not None else ""
            cursor = db.execute("UPDATE life_reports SET " + ",".join(f"{key}=%s" for key in values) + " WHERE id=%s" + condition,
                                [*values.values(), report_id, *([expected_lease] if expected_lease is not None else [])])
            if expected_lease is not None and not cursor.rowcount:
                raise ReportLeaseLost()

    def bundle(self, body, chart, reading, months=None):
        if western(chart):
            return self.adapters["astrology"].bundle(body, chart, reading)
        topic = FORTUNE_TOPICS.get(reading) if body.report_kind == "fortune" else None
        result = grounding(ThaiReadingInput(profile=body.profile, year=body.year, reading="overview" if topic else reading),
                           chart, months or [], houses=topic["houses"] if topic else None)
        result["reading"] = reading
        if body.report_kind == "fortune":
            result["report_kind"] = "fortune"
        if not body.profile.birth_time:
            result["birth_time_basis"] = {"mode": "estimated", "assumed_local_time": "12:00"}
            for fact in result["evidence"].values():
                fact["time_estimated"] = True
        result["citation_rules"] = {
            "topic_ids": result["topic_evidence"],
            "supporting_natal_ids": [key for key, item in result["evidence"].items() if item["type"] in ("planet", "ascendant")],
        }
        if reading == "annual":
            result["citation_rules"]["required_month_groups"] = {"beginning": [1, 2, 3, 4], "middle": [5, 6, 7, 8], "end": [9, 10, 11, 12]}
        return result

    def personal_availability(self, chart):
        if relationship_chart(chart):
            return {"full_report": True, "reason": "ready"}
        reason = ("time_unknown" if not chart.get("time_known") else
                  "not_started" if "forecast" not in chart else
                  "unavailable" if chart.get("forecast", {}).get("state") != "ready" else
                  "insufficient_periods" if len(self.adapters["astrology"].personal_events(chart)) != 3 else "ready")
        return {"full_report": reason in ("not_started", "ready"), "reason": reason}

    def require_personal_full(self, row):
        chart = json.loads(row["chart"])
        if personal_chart(chart):
            availability = self.personal_availability(chart)
            if availability["reason"] != "ready":
                raise HTTPException(422 if availability["reason"] == "time_unknown" else 409,
                                    "life_personal_time_required" if availability["reason"] == "time_unknown" else "life_personal_periods_unavailable")

    async def prepare_personal_full(self, row, owner, network, *, lease=None):
        chart = json.loads(row["chart"])
        if not personal_chart(chart) or relationship_chart(chart):
            return row
        if not chart.get("time_known"):
            self.require_personal_full(row)
        if self.personal_availability(chart)["reason"] != "ready":
            # Serialize forecast calculation and read the saved snapshot again after waiting.
            async with self.calculation_slots:
                row = self.row(row["id"], owner)
                chart = json.loads(row["chart"])
                if self.personal_availability(chart)["reason"] != "ready":
                    profile = LifeInput.model_validate_json(row["input"]).profile
                    chart["forecast"] = await self.adapters["astrology"].forecast(
                        profile, owner, network, **({"refresh": True} if "forecast" in chart else {}))
                    self.update(row["id"], expected_lease=lease, chart=encoded(chart))
                    row = self.row(row["id"], owner)
        self.require_personal_full(row)
        return row

    def preview_writer_for(self, language):
        languages = self.settings.life_preview_openai_languages
        return self.fast_preview_writer if not languages or language in languages else self.writer

    @staticmethod
    def lock_submission(db, owner, submission_id):
        # Use the same lock for accepting a report and recording an overlapping lookup miss.
        identity = f"{owner}:{submission_id}"
        db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,20261126))", (identity,))
        return hashlib.sha256(identity.encode()).digest()

    @staticmethod
    def submitted_row(db, owner, submission_id):
        return db.execute("""
            SELECT r.* FROM life_report_submissions s
            JOIN life_reports r ON r.id=s.report_id AND r.owner=s.owner
            WHERE s.owner=%s AND s.submission_id=%s
        """, (owner, submission_id)).fetchone()

    def get_submission(self, owner, submission_id):
        with self.store.connect() as db:
            row = self.submitted_row(db, owner, submission_id)
        if not row:
            raise HTTPException(404, "life_submission_not_found")
        return self.public(row) if row["preview"] else self.get(row["id"], owner)

    async def create(self, body, owner, network, *, wait=True, submission_id=None, visit_device=None):
        snapshot = body.model_dump(mode="json", exclude=None if body.career else {"career"})
        if body.report_kind == "life":
            snapshot.pop("report_kind")
        if body.career_question is None:
            snapshot.pop("career_question")
        if body.user_question is None:
            snapshot.pop("user_question")
        if body.relationship is None:
            snapshot.pop("relationship")
        if body.focus is None:
            snapshot.pop("focus")
        if body.career and body.career.focus is None:
            snapshot["career"].pop("focus")
        roxy_selected = self.settings.life_astrology_provider == "roxy"
        pyephem_selected = self.settings.h5_natal_provider == "pyephem-deepseek"
        openai_selected = self.settings.h5_natal_provider == "roxy-openai"
        is_natal = ((pyephem_selected or openai_selected or roxy_selected or bool(self.settings.h5_gemini_api_key)) and body.report_kind in ("marriage", "fortune")
                    and not (body.career or body.career_question or body.relationship or body.user_question))
        use_pyephem = is_natal and pyephem_selected
        use_openai = is_natal and openai_selected
        use_gemini = is_natal and not (roxy_selected or use_pyephem or use_openai)
        is_marriage = body.report_kind == "marriage" and not is_natal
        use_roxy = use_openai or roxy_selected and not (body.career or is_marriage or use_pyephem)
        marriage_date = datetime.now(ZoneInfo("Asia/Bangkok")).date().isoformat() if is_marriage else None
        if body.relationship and not use_roxy:
            raise HTTPException(503, "life_astrology_unavailable")
        # New writing settings create a fresh report; saved report IDs retain their original content.
        writing = RELATIONSHIP_WRITING_VERSION if body.relationship else PERSONAL_WRITING_VERSION
        version = (pyephem_natal.VERSION if use_pyephem else swiss_natal.VERSION if use_gemini else NATAL_REPORT_VERSION if is_natal else marriage_report.PREVIEW_VERSION if is_marriage
                   else f"{WESTERN_VERSION}:{writing}" if use_roxy
                   else CAREER_VERSION if body.career else FORTUNE_VERSION if body.report_kind == "fortune" else VERSION)
        if use_pyephem and (body.focus == "relationship" or not body.focus and body.report_kind == "marriage"):
            version = deepseek_natal.RELATIONSHIP_VERSION
        if use_openai:
            new_roxy_chart = openai_natal.queued_chart(body, self.openai.config.model if self.openai.config else "")
            version = new_roxy_chart["version"]
        identity = [version, snapshot]
        if version in (deepseek_natal.RELATIONSHIP_VERSION, openai_natal.RELATIONSHIP_VERSION):
            identity.append(relationship_book.EDITION)
        if use_openai:
            identity.append(new_roxy_chart["model"])
        if use_gemini or use_pyephem:
            reference_date = datetime.now(timezone.utc).date().isoformat()
            model = self.settings.h5_gemini_model
            if use_pyephem:
                model = self.deepseek.config.model if self.deepseek.config else ""
            identity.extend([reference_date, model])
        if is_marriage:
            identity.extend([thai.ENGINE_VERSION, marriage_date])
        if use_roxy and not is_natal:
            identity.append(["forecast", FORECAST_VERSION, datetime.now(timezone.utc).date().isoformat()])
        if not body.career and not is_natal:
            writer = self.preview_writer_for(body.profile.language) if use_roxy or is_marriage else self.writer
            config = writer.config
            identity.append([writer.provider, config.base_url if config else None, config.model if config else None,
                             config.reasoning_effort if config else None])
            if writer.fallback_writer:
                fallback = writer.fallback_writer
                config = fallback.config
                identity.append([fallback.provider, config.base_url if config else None, config.model if config else None,
                                 config.reasoning_effort if config else None])
        fingerprint = hashlib.sha256(encoded(identity).encode()).hexdigest()
        local_error = None
        if use_gemini or use_pyephem:
            # Finish local calculation before taking the submission lock; a simultaneous retry can wait on it.
            try:
                engine = pyephem_natal if use_pyephem else swiss_natal
                async with self.calculation_slots:
                    local_chart = await asyncio.to_thread(engine.calculate, body.profile, date.fromisoformat(reference_date))
                local_chart["model"] = model
                if use_pyephem:
                    local_chart["version"] = version
                    local_reading = deepseek_natal.local_preview(local_chart, body)
                else:
                    focus = body.focus or ("relationship" if body.report_kind == "marriage" else "career")
                    local_reading = {"source": "swiss_local", "sections": gemini_natal.local_preview(local_chart, body.profile, focus)}
            except ValueError as error:
                if str(error) not in ("birth_time_invalid", "natal_birthplace_invalid"):
                    raise
                local_error = str(error)
        saved = None
        with self.store.connect() as db:
            if submission_id is not None:
                # Serialize this submission across workers, even when the daily report fingerprint changes.
                recovery_key = self.lock_submission(db, owner, submission_id)
                saved = self.submitted_row(db, owner, submission_id)
                if saved and json.loads(saved["input"]) != snapshot:
                    raise HTTPException(409, "life_submission_input_changed")
            if not saved:
                if body.focus and not is_natal:
                    raise HTTPException(503, "natal_reading_unconfigured")
                existing = db.execute("SELECT id FROM life_reports WHERE owner=%s AND fingerprint=%s", (owner, fingerprint)).fetchone()
                visit_id, attribution = None, {}
                if body.landing_visit is not None:
                    try:
                        with db.transaction():
                            record_visit(db, body.landing_visit, owner, device_type=visit_device)
                            if not existing:
                                attribution = db.execute("""
                                    SELECT visitor_number,first_source,first_campaign,region_code
                                    FROM landing_visitors WHERE owner=%s
                                """, (owner,)).fetchone() or {}
                        visit_id = str(body.landing_visit.id)
                    except (psycopg.Error, HTTPException):
                        logger.warning("H5 attribution was unavailable during report creation")
                if existing:
                    report_id = existing["id"]
                else:
                    # The on-device-facing preview uses only local ephemeris and place data.
                    initial_preview = None
                    chart = {"status": "queued", "provider": "roxy" if use_roxy else "thai",
                             "domain": "astrology", "version": version}
                    if is_natal:
                        chart["presentation"] = NATAL_REPORT_FORMAT
                        if use_openai:
                            chart = new_roxy_chart
                        elif use_pyephem or use_gemini:
                            if local_error:
                                raise HTTPException(422, local_error)
                            chart = local_chart
                            initial_preview = encoded(local_reading)
                    elif is_marriage:
                        chart["reference_date"] = marriage_date
                    # Reuse concurrent submissions and retry a colliding claim code.
                    for _ in range(8):
                        report_id = secrets.token_hex(16)
                        inserted = db.execute("""
                            INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview_state,preview,preview_network,
                                                     landing_visitor_number,landing_source,landing_campaign,landing_region)
                            VALUES (%s,%s,%s,%s,%s,%s,'queued',%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING id
                        """, (report_id, owner, fingerprint, encoded(snapshot), encoded(chart), time.time(), initial_preview, network,
                              attribution.get("visitor_number"), attribution.get("first_source"),
                              attribution.get("first_campaign"), attribution.get("region_code"))).fetchone()
                        if inserted:
                            break
                        existing = db.execute("SELECT id FROM life_reports WHERE owner=%s AND fingerprint=%s",
                                              (owner, fingerprint)).fetchone()
                        if existing:
                            report_id = existing["id"]
                            break
                    else:
                        raise HTTPException(503, "life_report_create_unavailable")
                if submission_id is not None:
                    db.execute("INSERT INTO life_report_submissions(owner,submission_id,report_id) VALUES (%s,%s,%s)",
                               (owner, submission_id, report_id))
                if visit_id is not None:
                    try:
                        with db.transaction():
                            record_submission(db, visit_id, report_id, owner)
                    except psycopg.Error:
                        logger.warning("H5 submission tracking was unavailable during report creation")
            if submission_id is not None:
                try:
                    with db.transaction():
                        db.execute("""UPDATE h5_request_failures SET report_id=%s
                                      WHERE recovery_key=%s AND report_id IS NULL""",
                                   (saved["id"] if saved else report_id, recovery_key))
                except psycopg.Error:
                    logger.warning("H5 recovery statistics were unavailable during report creation")
        if saved:
            return await self.preview_result(saved, owner, wait=wait)
        row = self.row(report_id, owner)
        if row["preview"]:
            if row["preview_state"] == "queued":
                self.wake_dispatcher()
            return await self.preview_result(row, owner, wait=wait)
        return await self.start_preview_generation(row, body, owner, network, wait=wait)

    async def start_preview_generation(self, row, body, owner, network, *, wait=False):
        # Retries reuse the persisted input/chart and cannot duplicate an active job.
        with self.store.connect() as db:
            db.execute("UPDATE life_reports SET preview_state='queued',preview_network=%s,lease='',lease_until=0,generation_progress='{}' "
                       "WHERE id=%s AND preview_state=%s AND (preview IS NULL OR preview::jsonb->>'source'=ANY(%s)) AND lease_until<%s AND "
                       "full_state NOT IN ('pending','queued','generating') AND "
                       "(preview_state NOT IN ('queued','generating') OR "
                       "(preview_state='generating' AND preview_network=''))",
                       (network, row["id"], row["preview_state"], RETRYABLE_CHART_SOURCES, time.time()))
        self.wake_dispatcher()
        return await self.preview_result(self.row(row["id"], owner), owner, wait=wait)

    @staticmethod
    def can_retry_preview(row, chart):
        return (row["preview_state"] == "unavailable"
                and (not row["preview"] or json.loads(row["preview"]).get("source") in RETRYABLE_CHART_SOURCES)
                and (chart.get("version") in openai_natal.VERSIONS
                     or chart.get("provider") == "pyephem" and chart.get("status") == "ready"))

    async def retry_preview(self, report_id, owner, network):
        row = self.row(report_id, owner)
        if self.can_retry_preview(row, json.loads(row["chart"])):
            body = LifeInput.model_validate_json(row["input"])
            return await self.start_preview_generation(row, body, owner, network)
        return self.public(row)

    async def preview_result(self, current, owner, *, wait):
        if wait:
            deadline = time.monotonic() + 15
            while current["preview_state"] in ("queued", "generating"):
                if current["preview"] and (json.loads(current["preview"]).get("source") not in RETRYABLE_CHART_SOURCES or time.monotonic() >= deadline):
                    break
                await asyncio.sleep(0.05)
                current = self.row(current["id"], owner)
            completed_chart = json.loads(current["chart"])
            if completed_chart.get("status") == "invalid":
                raise HTTPException(422, "thai_reading_details_required")
            if error := completed_chart.get("calculation_error"):
                if "roxy" in error:
                    raise RoxyError(error["roxy"])
                raise HTTPException(error["status"], error["code"])
        return self.public(current)

    def start(self):
        if not self.dispatch_jobs:
            return
        if self.dispatcher is None or self.dispatcher.done():
            self.queue_closing = False
            self.dispatcher = asyncio.create_task(self.dispatch_generation())

    def wake_dispatcher(self):
        if not self.dispatch_jobs:
            return
        self.start()
        self.queue_wakeup.set()

    def job_finished(self, jobs, report_id, task):
        if jobs.get(report_id) is task:
            jobs.pop(report_id)
        if not task.cancelled() and task.exception():
            logger.error("Report worker failed: %s", report_id, exc_info=task.exception())
        self.queue_wakeup.set()

    async def dispatch_generation(self):
        while not self.queue_closing:
            self.queue_wakeup.clear()
            for dispatch in (self.dispatch_full_reports, self.dispatch_previews):
                if self.queue_closing:
                    return
                try:
                    await dispatch()
                except psycopg.OperationalError:
                    logger.warning("Report queue database unavailable: %s", dispatch.__name__)
                    break
                except Exception:
                    logger.exception("Report queue dispatch failed: %s", dispatch.__name__)
            try:
                await asyncio.wait_for(self.queue_wakeup.wait(), timeout=1)
            except TimeoutError:
                pass

    async def dispatch_previews(self):
        active = list(self.preview_tasks)
        available = max(0, self.settings.life_generation_concurrency - len(active))
        claims = await asyncio.to_thread(self.claim_previews, active, available)
        if self.queue_closing and claims:
            await asyncio.to_thread(self.release_unstarted_claims, [(row["id"], lease) for row, _, lease in claims], is_preview=True)
            return
        for row, body, lease in claims:
            task = asyncio.create_task(self.generate_preview(row, body, row["owner"], row["preview_network"], lease))
            self.preview_tasks[row["id"]] = task
            task.add_done_callback(lambda done, report_id=row["id"]: self.job_finished(self.preview_tasks, report_id, done))

    def claim_previews(self, active, available):
        now = time.time()
        claims = []
        with self.store.connect() as db:
            # Expired leases recover after a crash; old failed reports remain available for manual retry.
            db.execute("UPDATE life_reports SET preview_state='queued',lease='',lease_until=0,generation_progress='{}' "
                       "WHERE preview_state='generating' AND lease_until<%s "
                       "AND (preview IS NULL OR preview::jsonb->>'source'=ANY(%s)) "
                       "AND preview_network<>'' AND id<>ALL(%s)", (now, LOCAL_NATAL_SOURCES, active))
            rows = db.execute("SELECT * FROM life_reports WHERE preview_state='queued' "
                              "AND (preview IS NULL OR preview::jsonb->>'source'=ANY(%s)) "
                              "AND lease_until<%s AND id<>ALL(%s) ORDER BY created,id LIMIT %s FOR UPDATE SKIP LOCKED",
                              (LOCAL_NATAL_SOURCES, now, active, available)).fetchall()
            for row in rows:
                body = LifeInput.model_validate_json(row["input"])
                lease = secrets.token_hex(16)
                db.execute("UPDATE life_reports SET preview_state='generating',lease=%s,lease_until=%s WHERE id=%s",
                           (lease, time.time() + self.lease_seconds, row["id"]))
                claims.append((row, body, lease))
        return claims

    async def dispatch_full_reports(self):
        active = list(self.tasks)
        available = self.full_concurrency - len(active)
        if available <= 0:
            return
        claims = await asyncio.to_thread(self.claim_full_reports, active, available)
        if self.queue_closing and claims:
            await asyncio.to_thread(self.release_unstarted_claims, [(row["id"], lease) for row, lease in claims], is_preview=False)
            return
        for row, lease in claims:
            report_id = row["id"]
            task = asyncio.create_task(self.complete(report_id, row["owner"], row["network"], lease))
            self.tasks[report_id] = task
            task.add_done_callback(lambda done, report_id=report_id: self.job_finished(self.tasks, report_id, done))

    def claim_full_reports(self, active, available):
        now = time.time()
        claimed = []
        with self.store.connect() as db:
            # A pending report has already consumed its generation admission.
            db.execute("UPDATE life_reports SET full_state='pending',lease='',lease_until=0 "
                       "WHERE (unlocked=1 OR line_confirmed_at IS NOT NULL) AND preview IS NOT NULL AND full_state='generating' "
                       "AND lease_until<%s AND id<>ALL(%s)", (now, active))
            rows = db.execute("""
                SELECT r.id,r.owner,r.input,r.chart,r.full_state,r.generation_progress,
                       COALESCE(p.network,NULLIF(r.preview_network,''),r.owner) network
                FROM life_reports r LEFT JOIN life_card_payments p ON p.report_id=r.id
                WHERE (r.unlocked=1 OR r.line_confirmed_at IS NOT NULL)
                  AND (r.preview_state NOT IN ('queued','generating') OR COALESCE(r.preview::jsonb->>'source','')<>ALL(%s))
                  AND r.preview IS NOT NULL AND r.lease_until<%s AND r.id<>ALL(%s)
                  AND (r.full_state IN ('queued','pending') OR (
                    r.full_state='not_started' AND p.provider_order IS NOT NULL
                    AND (NOT starts_with(p.merchant,'sunlands:') OR (
                        p.sunlands_order::jsonb ->> 'paymentStatus'='PAID'
                        AND p.provider_order=p.sunlands_gateway||'/'||p.sunlands_order_number
                    ))
                  ))
                ORDER BY r.created,r.id LIMIT %s FOR UPDATE OF r SKIP LOCKED
            """, (LOCAL_NATAL_SOURCES, now, active, available)).fetchall()
            for row in rows:
                if row["full_state"] != "pending" and not self.admit_full(db, row, row["network"]):
                    db.execute("UPDATE life_reports SET full_state='limited',lease='',lease_until=0 WHERE id=%s", (row["id"],))
                    continue
                lease = secrets.token_hex(16)
                marks = json.loads(row["generation_progress"])
                marks.pop("marriage-full", None)
                db.execute("UPDATE life_reports SET full_state='generating',lease=%s,lease_until=%s,generation_progress=%s WHERE id=%s",
                           (lease, time.time() + self.lease_seconds, encoded(marks), row["id"]))
                claimed.append((row, lease))
        return claimed

    def release_unstarted_claims(self, claims, *, is_preview):
        # A shutdown can overlap a claim, but a report whose worker never started needs no retry delay.
        field, state = ("preview_state", "queued") if is_preview else ("full_state", "pending")
        with self.store.connect() as db, db.cursor() as cursor:
            cursor.executemany(f"UPDATE life_reports SET {field}=%s,lease='',lease_until=0 WHERE id=%s AND lease=%s",
                               [(state, report_id, lease) for report_id, lease in claims])

    async def generate_preview(self, row, body, owner, network, lease):
        heartbeat = asyncio.create_task(self.keep_lease(row["id"], lease))
        usage_token = report_usage_context.set((row["id"], "preview"))
        chart = json.loads(row["chart"])
        # Recalculate an unfinished legacy preview on retry, retaining its readable chart until Roxy succeeds.
        switch_chart = (self.settings.h5_natal_provider == "roxy-openai" and chart.get("provider") == "pyephem"
                        and row["preview"] and json.loads(row["preview"]).get("source") == "pyephem_local"
                        and not row["unlocked"] and row["full_state"] == "not_started" and not json.loads(row["chapters"]))
        if switch_chart:
            chart = openai_natal.queued_chart(body, self.openai.config.model if self.openai.config else "")
        four_questions = western(chart)
        is_natal = natal_report(chart)
        is_marriage = body.report_kind == "marriage" and not is_natal
        last_progress = 0
        review_deadline = None
        if is_marriage:
            queued = max(0, time.time() - row["created"]) if chart.get("status") == "queued" else 0
            review_deadline = asyncio.get_running_loop().time() + max(0, self.marriage_preview_review_seconds - queued)
        review_token = preview_review_deadline_context.set(review_deadline)

        def record_preview(raw):
            nonlocal last_progress
            if chart.get("version") in openai_natal.VERSIONS:
                changes = openai_natal.progress(raw)
                total = sum(changes.values())
                if total <= last_progress:
                    return
                last_progress = total
            elif chart.get("provider") in ("swiss", "pyephem"):
                if row["preview"] and chart["provider"] != "pyephem":
                    return
                changes = (deepseek_natal.progress(raw) if chart["provider"] == "pyephem" else gemini_natal.preview_progress(raw))
                total = sum(changes.values())
                if total <= last_progress:
                    return
                last_progress = total
            elif is_marriage or personal_chart(chart):
                stage = ("marriage_preview" if is_marriage else
                         "relationship_preview" if relationship_chart(chart) else "personal_preview")
                percent = writing_progress(raw, stage)
                if is_marriage and percent <= last_progress:
                    return
                last_progress = percent
                changes = {key: percent for key in ("preview_summary", "preview_strength", "preview_decisions", "preview_relationships")}
            else:
                changes = preview_writing_progress(raw, body.profile.language, four_questions=four_questions)
            self.record_progress(row["id"], lease, changes)
        progress_token = report_progress_context.set(record_preview)
        try:
            if chart.get("status") != "ready":
                profile = body.profile.model_dump(mode="json")
                use_roxy = chart.get("provider") == "roxy"
                async with self.chart_slots if use_roxy else self.calculation_slots:
                    if chart.get("provider") in ("swiss", "pyephem"):
                        model, writing_version = chart["model"], chart["version"]
                        engine = pyephem_natal if chart["provider"] == "pyephem" else swiss_natal
                        try:
                            chart = await asyncio.to_thread(engine.calculate, body.profile, date.fromisoformat(chart["reference_date"]))
                        except ValueError as error:
                            if str(error) not in ("birth_time_invalid", "natal_birthplace_invalid"):
                                raise
                            raise HTTPException(422, str(error)) from None
                        chart["model"] = model
                        chart["version"] = writing_version
                    elif is_natal:
                        requested = chart
                        chart = await self.adapters["astrology"].calculate(
                            body.profile, owner, network, native_report=True,
                        )
                        if requested["version"] in openai_natal.VERSIONS:
                            chart.update(version=requested["version"], model=requested["model"], engine="RoxyAPI Western Astrology",
                                         house_system=chart["raw"]["houseSystem"], engine_version="v2")
                    elif is_marriage:
                        reference = date.fromisoformat(chart["reference_date"])
                        chart = await asyncio.to_thread(thai.marriage_preview_chart, profile, reference)
                    else:
                        chart = (await self.adapters["astrology"].calculate(body.profile, owner, network) if use_roxy else
                                 await asyncio.to_thread(thai.natal, {**profile, "birth_time": profile["birth_time"] or "12:00"}))
                if chart["status"] != "ready":
                    if not use_roxy:
                        incomplete = {"status": "invalid", "provider": "thai", "version": chart.get("version", VERSION)}
                        if is_marriage:
                            incomplete["reference_date"] = reference.isoformat()
                        self.update(row["id"], expected_lease=lease, chart=encoded(incomplete),
                                    preview_state="unavailable", lease="", lease_until=0)
                        return
                    raise ValueError("chart_unavailable")
                if is_natal:
                    chart["presentation"] = NATAL_REPORT_FORMAT
                    if chart["provider"] == "roxy" and chart["version"] not in openai_natal.VERSIONS:
                        chart["version"] = NATAL_REPORT_VERSION
                elif use_roxy:
                    chart["presentation"] = "western-relationship" if body.relationship else "western-personal"
                if not profile["birth_time"] and not (use_roxy or is_marriage or is_natal):
                    chart["time_known"] = False
                    chart["calculation_input"]["time_precision"] = "estimated-noon"
                row["chart"] = encoded(chart)
                values = {"chart": row["chart"]}
                if chart.get("provider") == "pyephem" and not row["preview"]:
                    row["preview"] = values["preview"] = encoded(deepseek_natal.local_preview(chart, body))
                elif chart.get("version") in openai_natal.VERSIONS:
                    factual = self.adapters["astrology"].natal_report_sections(chart, body.profile.language)
                    row["preview"] = values["preview"] = encoded({"source": "roxy_chart", "sections": factual})
                self.update(row["id"], expected_lease=lease, **values)
            await self.write_preview(row, body, owner, network, lease)
        except ReportLeaseLost:
            pass
        except (HTTPException, RoxyError) as error:
            # Preserve the calculation error for synchronous callers. Queued
            # callers keep the report ID and can retry without resubmitting.
            if chart.get("status") != "ready" and not switch_chart:
                chart["status"] = "unavailable"
                chart["calculation_error"] = ({"roxy": error.code} if isinstance(error, RoxyError)
                                              else {"status": error.status_code, "code": str(error.detail)})
                if isinstance(error, RoxyError) and error.reason:
                    chart["calculation_error"]["reason"] = error.reason
                    logger.warning("Roxy chart failed for report %s: %s (%s)", row["id"], error.code, error.reason)
                self.update(row["id"], expected_lease=lease, chart=encoded(chart),
                            preview_state="unavailable", lease="", lease_until=0)
            else:
                self.fail_preview(row["id"], lease)
        except asyncio.CancelledError:
            self.update(row["id"], expected_lease=lease, preview_state="queued", lease="", lease_until=time.time() + 21,
                        generation_progress="{}")
            raise
        except Exception:
            logger.exception("Life preview generation failed: %s", row["id"])
            self.fail_preview(row["id"], lease)
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
            preview_review_deadline_context.reset(review_token)
            report_progress_context.reset(progress_token)
            report_usage_context.reset(usage_token)

    async def career_preview(self, question, chart, profile, *, direct_question=False):
        async with self.calculation_slots:
            windows = await asyncio.to_thread(thai.career_window, question.start.isoformat(),
                                              chart["chart"]["points"]["ascendant"]["sign"])
        content = career_report_content(question.stage, windows, profile.language,
                                        estimated=not profile.birth_time, focus=question.focus, direct_question=direct_question)
        return {**content, "windows": windows}

    async def deepseek_reading(self, chart, body):
        focus = body.focus or ("relationship" if body.report_kind == "marriage" else "general")
        bundle = deepseek_natal.bundle_for(chart, body.profile, focus)
        return await self.deepseek.reading(bundle, chart["model"])

    async def write_preview(self, row, body, owner, network, lease):
        chart = json.loads(row["chart"])
        if chart.get("version") in openai_natal.VERSIONS:
            if not self.openai.enabled or not chart.get("model"):
                self.update(row["id"], expected_lease=lease, preview_state="unconfigured", lease="", lease_until=0)
                return
            if not self.openai.reserve_run(owner, network):
                self.update(row["id"], expected_lease=lease, preview_state="limited", lease="", lease_until=0)
                return
            free = await self.openai.reading(openai_natal.bundle_for(chart, body), chart["model"])
            self.update(row["id"], expected_lease=lease, preview=encoded({"source": "openai", "sections": free}),
                        preview_state="ready", lease="", lease_until=0)
            return
        if chart.get("provider") == "pyephem":
            if not self.deepseek.enabled or not chart["model"]:
                self.update(row["id"], expected_lease=lease, preview_state="unconfigured", lease="", lease_until=0)
                return
            if not self.deepseek.reserve_run(owner, network):
                self.update(row["id"], expected_lease=lease, preview_state="limited", lease="", lease_until=0)
                return
            free, full = await self.deepseek_reading(chart, body)
            if chart.get("version") == deepseek_natal.RELATIONSHIP_VERSION:
                # This writer refines the free reading. The longer book is written only on full admission.
                self.update(row["id"], expected_lease=lease, preview=encoded({"source": "deepseek", "sections": free}),
                            preview_state="ready", lease="", lease_until=0)
                return
            self.update(row["id"], expected_lease=lease, preview=encoded({"source": "deepseek", "sections": free}),
                        chapters=encoded({"natal": full}), preview_state="ready", lease="", lease_until=0)
            return
        if chart.get("provider") == "swiss":
            if not self.gemini.reserve_run(owner, network):
                self.update(row["id"], expected_lease=lease, preview_state="ready" if row["preview"] else "limited", lease="", lease_until=0)
                return
            free, full = await self.swiss_reading(chart, body)
            self.update(row["id"], expected_lease=lease, preview=encoded({"source": "gemini", "sections": free}),
                        chapters=encoded({"natal": full}), preview_state="ready", lease="", lease_until=0)
            return
        if natal_report(chart):
            sections = self.adapters["astrology"].natal_report_sections(chart, body.profile.language)
            self.update(row["id"], expected_lease=lease, preview=encoded({"sections": sections, "text_version": NATAL_TEXT_VERSION}),
                        preview_state="ready", lease="", lease_until=0)
            return
        if body.career:
            preview = await self.career_preview(body.career, chart, body.profile)
            # Save calculated windows with the preview so a later unlock uses the same dates.
            self.update(row["id"], expected_lease=lease, preview=encoded(preview),
                        preview_state="ready", lease="", lease_until=0)
            return
        if body.report_kind == "marriage":
            bundle = marriage_report.bundle(body, chart)
            try:
                async with asyncio.timeout(self.marriage_preview_timeout) as budget:
                    result = await self.preview_writer_for(body.profile.language).generate(
                        bundle, owner, network, deadline=budget.when(),
                    )
            except TimeoutError:
                logger.warning("Marriage preview exceeded its writing deadline")
                self.fail_preview(row["id"], lease)
                return
            values = {"preview_state": result["state"], "lease": "", "lease_until": 0}
            if result["state"] == "pending":
                values.update(preview_state="queued", lease_until=time.time() + 2)
            if result.get("story"):
                values["preview"] = encoded({
                    "version": bundle["writing_version"], "story": result["story"], "evidence": bundle["evidence"],
                })
            self.update(row["id"], expected_lease=lease, **values)
            return
        if personal_chart(chart):
            bundle = self.adapters["astrology"].personal_bundle(body, chart)
            if body.user_question:
                bundle["user_question"] = body.user_question
            if relationship_chart(chart):
                bundle.update(stage="relationship_preview", reading="relationship-preview",
                              relationship_context=body.relationship.model_dump(mode="json"))
                bundle["citation_rules"]["topic_ids"] = bundle["citation_rules"]["relationship_ids"]
            generated = await self.preview_writer_for(body.profile.language).generate(bundle, owner, network)
            values = {"preview_state": generated["state"], "lease": "", "lease_until": 0}
            if generated["state"] == "ready" and generated.get("story"):
                values["preview"] = encoded({"presentation": chart["presentation"],
                                             "version": RELATIONSHIP_WRITING_VERSION if relationship_chart(chart) else PERSONAL_WRITING_VERSION,
                                             "story": generated["story"], "evidence": bundle["evidence"],
                                             "relationship_aspect_label": bundle["relationship_aspect_label"]})
            elif generated["state"] == "ready":
                values["preview_state"] = "unavailable"
            self.update(row["id"], expected_lease=lease, **values)
            return
        if western(chart) and "forecast" not in chart:
            chart["forecast"] = await self.adapters["astrology"].forecast(body.profile, owner, network)
            self.update(row["id"], expected_lease=lease, chart=encoded(chart))
        bundle = self.bundle(body, chart, "overview")
        if western(chart):
            sample = self.bundle(body, chart, "career")
            timing = sample["citation_rules"]["timing_ids"][:1]
            # Share the career factors and one paid calculation window with the free excerpt.
            # Keep other career windows out of the free writer's context entirely.
            bundle["evidence"] = {key: fact for key, fact in bundle["evidence"].items() if fact["type"] != "transit"}
            bundle["evidence"].update({key: fact for key, fact in sample["evidence"].items() if fact["type"] != "transit" or key in timing})
            identifiers = list(dict.fromkeys([*bundle["topic_evidence"], *sample["topic_evidence"]]))
            bundle["topic_evidence"] = [key for key in identifiers if key in bundle["evidence"]]
            bundle["citation_rules"].update(topic_ids=bundle["topic_evidence"], timing_ids=timing,
                sample_ids=[key for key in sample["topic_evidence"] if key in bundle["evidence"] and bundle["evidence"][key]["type"] != "transit"])
            bundle["preview_topic"] = "career"
        if not western(chart):
            topics = ("love", "work", "money") if body.user_question else ("love",)
            for topic in topics:
                related = self.bundle(body, chart, topic)
                bundle["evidence"].update(related["evidence"])
                bundle["topic_evidence"] = list(dict.fromkeys([*bundle["topic_evidence"], *related["topic_evidence"]]))
            bundle["citation_rules"] = {"trait_house_ids": TRAIT_HOUSES,
                                        "summary_house_ids": bundle["topic_evidence"],
                                        "supporting_natal_ids": [key for key, item in bundle["evidence"].items() if item["type"] in ("planet", "ascendant")]}
        bundle.update(stage="preview", reading="life-preview")
        if western(chart):
            bundle["preview_layout"] = "four-questions"
        if body.user_question:
            bundle["user_question"] = body.user_question
        elif body.career_question and western(chart):
            bundle["user_question"] = {"subject": "career decision", **body.career_question.model_dump(mode="json")}
        result = await self.writer.generate(bundle, owner, network)
        values = {"preview_state": result["state"], "lease": "", "lease_until": 0}
        if result["state"] == "pending":
            values.update(preview_state="queued", lease_until=time.time() + 2)
        if result.get("story"):
            preview = {"story": result["story"], "evidence": bundle["evidence"]}
            if bundle.get("preview_topic"):
                preview["sample_topic"] = bundle["preview_topic"]
                preview["free_excerpt_origin"] = {"version": 1, "topic": bundle["preview_topic"]}
            if body.career_question and not western(chart):
                answer = await self.career_preview(body.career_question, chart, body.profile,
                                                   direct_question=body.career_question.focus is None)
                preview["career_answer"] = answer["story"]["summary"]
                preview["evidence"].update(answer["evidence"])
            values["preview"] = encoded(preview)
        self.update(row["id"], expected_lease=lease, **values)

    def record_progress(self, report_id, lease, updates):
        with self.store.connect() as db:
            row = db.execute("SELECT generation_progress FROM life_reports WHERE id=%s AND lease=%s", (report_id, lease)).fetchone()
            if not row:
                return
            marks = json.loads(row["generation_progress"])
            changes = {key: percent for key, percent in updates.items() if percent > marks.get(key, 0)}
            if not changes:
                return
            marks.update(changes)
            db.execute("UPDATE life_reports SET generation_progress=%s WHERE id=%s AND lease=%s", (encoded(marks), report_id, lease))

    async def swiss_reading(self, chart, body):
        focus = body.focus or ("relationship" if body.report_kind == "marriage" else "career")
        bundle = gemini_natal.contract(chart, body.profile.language, focus)
        return await self.gemini.reading(bundle, chart["model"], body.profile)

    async def write_part(self, report_id, lease, bundle, owner, network):
        key = "personal_full" if bundle["stage"] in ("personal_full", "relationship_full") else "plan" if bundle["stage"] == "plan" else bundle["reading"]
        last_progress = 0

        def progress(raw):
            nonlocal last_progress
            percent = writing_progress(raw, bundle["stage"], compact=bundle.get("format") == WESTERN_VERSION)
            # Stream fragments only hit the database when visible progress advances.
            if percent >= last_progress + 5:
                self.record_progress(report_id, lease, {key: percent})
                last_progress = percent

        token = report_progress_context.set(progress)
        try:
            result = await self.parts_writer.generate(bundle, owner, network)
            if (result.get("story") and bundle.get("free_excerpt")
                    and bundle.get("format") == WESTERN_VERSION and bundle["stage"] == "chapter" and bundle["reading"] == "career"):
                # Frozen, already grounded preview text is reused even when this stage hits its cache.
                story = deepcopy(result["story"])
                excerpt = bundle["free_excerpt"]
                for source, target in (("favorable", story["insights"][0]), ("unfavorable", story["watchpoints"][0])):
                    target.update(deepcopy(excerpt[source]))
                if excerpt.get("recent"):
                    story["summary"] = deepcopy(excerpt["recent"])
                result = {**result, "story": self.parts_writer.validate(encoded(story), bundle)}
            return result
        finally:
            report_progress_context.reset(token)

    @staticmethod
    def relationship_sections(story, evidence, language):
        if "judgments" in story:
            judgments = [item["text"] for item in story["judgments"]]
            factors = [(item["evidence_id"], item["text"]) for item in story["basis"]]
        elif "people" in story:
            # Reuse the grounded parts of saved complete reports.
            judgments = [f"{person['role']} · “{person['event_excerpt']}”\n{person['explanation']}"
                         for person in story["people"]]
            if not judgments:
                portrait = story.get("portrait")
                judgments = [portrait["text"] if portrait else story["uncertainty"]]
            judgments.extend([story["impact"], story["assessment"]])
            factors = [(item["evidence_id"], f"{item['symbolism']}\n{item['behavior']}") for item in story["patterns"]]
        else:
            love = story["relationship"]
            judgments = [love["text"]]
            factors = [(key, "") for key in love["evidence_ids"]]
        basis = []
        for identifier, interpretation in factors:
            fact = explain(identifier, evidence[identifier], language)
            label = f"{fact['title']} · {fact['detail']}"
            basis.append(f"{label}\n{interpretation}" if interpretation else label)
        return {"judgment": judgments, "basis": basis}

    def chart_view(self, chart, time_known, language="zh"):
        """Reuse this report's calculated positions for JY's native chart view."""
        if western(chart):
            return self.adapters["astrology"].chart_view(chart, language)
        source = chart.get("chart") or {}
        points = source.get("points") or {}
        return {
            "precision": "exact" if time_known else "estimated",
            "engine": "Thai Suriyayatra", "relationship_model": "sign-based",
            "planets": [{"id": key, "label": point["nameThai"], "sign_index": point["sign"],
                         "sign_name": point["signName"], "longitude": point["longitudeDegrees"],
                         "degree": point["degrees"] + point["minutes"] / 60,
                         "house": point["house"] if time_known else None}
                        for key, point in points.items() if time_known or key != "ascendant"],
            "houses": [{"number": house["number"], "longitude": house["sign"] * 30}
                       for house in source.get("houses", [])] if time_known else [],
            # The local model uses sign relationships, not Western degree-orb aspects.
            "aspects": [],
        }

    @property
    def h5_line_checkout(self):
        return self.card_payments.order_only and (self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required)

    def public(self, row, *, line_delivery=False):
        requires_payment = self.h5_line_checkout
        order = self.card_payments.order_for(row["id"]) if row["preview"] and (requires_payment or row["unlocked"]) else None
        verified_payment = self.card_payments.verified_sunlands_order(order)
        paid_for_line = verified_payment and json.loads(order["sunlands_order"]).get("delivery") == "line"
        legacy_claim = row["line_confirmed_at"] is not None
        full_access = (bool(row["unlocked"]) and (line_delivery or not paid_for_line)) or (
            line_delivery and row["line_confirmed_at"] is not None and row["full_state"] == "ready"
        )
        full_state = row["full_state"] if full_access else "not_started"
        plan_ready = full_access and bool(row["plan"])
        body = json.loads(row["input"])
        language = body["profile"]["language"]
        career = body.get("career")
        fortune = body.get("report_kind") == "fortune"
        labels = CAREER_COPY[language] if career else None
        chart = json.loads(row["chart"])
        is_natal = natal_report(chart)
        is_marriage = body.get("report_kind") == "marriage" and not is_natal
        is_western = western(chart)
        is_personal = personal_chart(chart)
        is_relationship = relationship_chart(chart)
        records = json.loads(row["chapters"]) if full_access else {}
        preview = json.loads(row["preview"]) if row["preview"] else None
        # The Roxy chart is a checkpoint for retries. The free edition is published with the saved ChatGPT text.
        chart_only = bool(is_natal and preview and preview.get("source") == "roxy_chart")
        local_preview = bool(is_natal and preview and preview.get("source") in READABLE_LOCAL_NATAL_SOURCES)
        preview_state = "ready" if local_preview else row["preview_state"]
        title = (REGIONAL_LANGUAGES[language]["report_title" if fortune else "life_title"] if language in REGIONAL_LANGUAGES else ({"zh": "运程解析", "th": "วิเคราะห์ดวงชะตา", "en": "Personal reading", "vi": "Luận giải cá nhân"} if fortune else
                 {"zh": "人生报告", "th": "รายงานชีวิต", "en": "Life report", "vi": "Báo cáo cuộc sống"})[language])
        version = chart["version"] if is_western else FORTUNE_VERSION if fortune else VERSION
        if career:
            title = preview["story"].get("title", labels["title"]) if preview else labels["title"]
            version = preview.get("version", "career-decision-1") if preview else CAREER_VERSION
        marks = json.loads(row.get("generation_progress", "{}"))
        preview_marks = marks if not is_marriage or row["preview_state"] == "generating" else {}
        preview_sections = [{"key": key, "percent": 100 if preview and not chart_only else min(99, preview_marks.get(key, 0))}
                            for key in ("preview_summary", "preview_strength", "preview_decisions", "preview_relationships")]
        chapter_keys = WESTERN_CHAPTERS if is_western else FORTUNE_CHAPTERS if fortune else CHAPTERS
        full_marks = marks if full_access else {}
        parts = {key: 100 if key in records else min(99, full_marks.get(key, 0)) for key in chapter_keys}
        sections = ([{"key": key, "percent": parts[key]} for key in chapter_keys] + [
            {"key": "plan", "percent": 100 if plan_ready else min(99, full_marks.get("plan", 0))},
        ]) if fortune or is_western else [
            {"key": "work", "percent": parts["work"]}, {"key": "money", "percent": parts["money"]},
            {"key": "relationships", "percent": (parts["love"] + parts["family"]) / 2},
            {"key": "annual", "percent": parts["annual"]},
            {"key": "plan", "percent": 100 if plan_ready else min(99, full_marks.get("plan", 0))},
        ]
        completed = (sum(key in records for key in chapter_keys) + plan_ready) if fortune or is_western else (
            sum(key in records for key in ("work", "money", "annual")) + ("love" in records and "family" in records) + plan_ready)
        if career:
            sections = [{"key": "work", "percent": parts["work"]}]
            completed = int("work" in records)
            chapter_keys = ("work",)
        titles = [labels["chapter"]] if labels else TITLES[language]
        questions = [list(labels["paid_titles"])] if labels else QUESTIONS[language]
        if is_western:
            titles = list(WESTERN_TITLES[language][:5])
            questions = [[question] for question in WESTERN_QUESTIONS[language]]
        elif fortune:
            titles = [FORTUNE_TOPICS[key][language]["title"] for key in chapter_keys]
            titles[0] = (REGIONAL_LANGUAGES[language]["annual_title"].replace("{year}", str(body["year"])) if language in REGIONAL_LANGUAGES else {"zh": f"{body['year']}年运程", "th": f"ดวงปี {body['year']}", "en": f"{body['year']} yearly themes", "vi": f"Chủ đề năm {body['year']}"}[language])
            questions = [FORTUNE_TOPICS[key][language]["questions"] for key in chapter_keys]
        if is_natal:
            title, *titles, _ = NATAL_REPORT_COPY[language]
            chapter_keys = NATAL_REPORT_KEYS
            if chart["provider"] == "swiss":
                titles, chapter_keys = gemini_natal.TITLES[language], gemini_natal.LAYERS
            elif chart["provider"] == "pyephem" or chart["version"] in openai_natal.VERSIONS:
                titles, chapter_keys = deepseek_natal.TITLES[language], deepseek_natal.KEYS
            questions = [[] for _ in chapter_keys]
            if chart.get("version") in (deepseek_natal.RELATIONSHIP_VERSION, openai_natal.RELATIONSHIP_VERSION):
                copy = deepseek_natal.RELATIONSHIP_GUIDE[language]
                title, guide = copy["reportTitle"], copy["sections"]
                titles = [titles[0], *(guide[key]["title"] for key in chapter_keys[1:])]
                questions = [[], *(guide[key]["questions"] for key in chapter_keys[1:])]
            ready = full_state == "ready" and ("natal" in records or "relationship_book" in records)
            if ready and (book := records.get("relationship_book")):
                title = book["title"]
                chapter_keys = [item["key"] for item in book["sections"]]
                titles = [item["title"] for item in book["sections"]]
                questions = [[q["question"] for q in item["items"]] for item in book["sections"]]
            completed = len(chapter_keys) if ready else 0
            sections = [{"key": key, "percent": 100 if ready else 0} for key in chapter_keys]
        elif is_marriage:
            copy = marriage_report.COPY[language]
            title = copy["title"]
            version = preview.get("version", "thai-marriage-1") if preview else marriage_report.PREVIEW_VERSION
            chapter_keys, titles = tuple(marriage_report.FULL), copy["full"]
            questions = [[] for _ in chapter_keys]
            ready = full_state == "ready" and "marriage" in records
            completed = len(chapter_keys) if ready else 0
            # The full marriage report is saved as one unit after validation.
            draft_percent = min(99, full_marks.get("marriage-full", 0)) if full_state == "generating" else 0
            sections = [{"key": key, "percent": 100 if ready else draft_percent} for key in chapter_keys]
        if is_personal:
            saved_personal = records.get("personal", {}).get("story", {})
            # Saved four-part reports remain readable; new writing always supplies all six subjects.
            six_themes = not saved_personal or "themes" in saved_personal
            chapter_keys = (*WESTERN_CHAPTERS, "plan") if six_themes else ("talent", "node-1", "node-2", "node-3")
            titles = (*WESTERN_TITLES[language], PERSONAL_ACTION_TITLES[language]) if six_themes else PERSONAL_CATALOG[language]
            if is_relationship:
                copy = RELATIONSHIP_COPY[language]
                chapter_keys = RELATIONSHIP_KEYS
                titles = [copy["sections"][key] for key in chapter_keys]
                title = copy["title"]
            questions = [[] for _ in chapter_keys]
            ready = full_state == "ready" and "personal" in records
            completed = len(chapter_keys) if ready else 0
            sections = [{"key": key, "percent": 100 if ready else min(99, full_marks.get("personal_full", 0))} for key in chapter_keys]
            writing = RELATIONSHIP_WRITING_VERSION if is_relationship else PERSONAL_WRITING_VERSION
            version = preview.get("version", writing) if preview else writing
        percent = int(sum(section["percent"] for section in sections) / len(sections))
        percent = min(percent, 100 if full_state == "ready" else 99)
        simulation = self.can_simulate_payment(career)
        amount = 9900 if career else CARD_AMOUNT
        merchant = None
        if self.card_payments.order_only:
            amount = SUNLANDS_AMOUNT
            merchant = "sunlands:" + self.card_payments.settings.sunlands_app_key
        elif simulation:
            amount, merchant = SIMULATED_AMOUNT, SIMULATED_MERCHANT
        if merchant and preview and not full_access:
            if not (requires_payment or row["unlocked"]):
                order = self.card_payments.order_for(row["id"])
            if order and order["merchant"] == merchant:
                amount = order["amount"]
        result = {
            "id": row["id"], "version": version, "title": title,
            "input": body, "created_at": stamp(row["created"]), "location": chart.get("location"),
            "method": ({"name": "RoxyAPI Western Astrology", "house_system": "placidus", "version": "v2",
                        "zodiac": "tropical", "node_type": "true", "source": chart.get("source")} if is_western else
                       {"name": "Thai Suriyayatra", "house_system": "whole-sign", "version": thai.ENGINE_VERSION}),
            "format": (NATAL_REPORT_FORMAT if is_natal else marriage_report.FORMAT if is_marriage else "western-personal" if is_personal
                       else "western-compact" if is_western else "legacy"),
            "chart": (self.chart_view(chart, bool(body["profile"].get("birth_time")), language)
                      if chart.get("status") == "ready" and (not is_marriage or chart["time_known"]) else None),
            "time_accuracy": {"mode": "exact" if body["profile"]["birth_time"] else "estimated",
                              "assumed_local_time": None if body["profile"]["birth_time"] or is_marriage else "12:00"},
            "price": {"amount": amount, "currency": "THB", "display": f"฿{amount // 100}",
                      "mode": "sunlands_order_only" if self.card_payments.order_only else
                      "payso_test" if self.card_payments.enabled and not career else "direct"},
            "payment_simulation": simulation,
            "checkout_enabled": self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required,
            "payment_contact_required": self.card_payments.order_only and not self.card_payments._shared_contact_ready(),
            "preview_state": preview_state, "access": "full" if full_access else "preview",
            "can_retry_preview": self.can_retry_preview(row, chart),
            "full_state": "queued" if full_state == "pending" else full_state,
            "progress": {"completed": completed, "total": len(sections)},
            "generation_progress": {"percent": percent, "sections": sections},
            "preview_generation_progress": {"percent": int(sum(section["percent"] for section in preview_sections) / 4), "sections": preview_sections},
            "feedback": row["feedback"],
            "catalog": [{"key": key, "title": titles[index], "questions": questions[index],
                         "houses": [] if is_western or is_marriage else FORTUNE_TOPICS[key]["houses"] if fortune else list(HOUSES[key]),
                         "ready": full_state == "ready" if is_natal or is_personal or is_marriage else key in records} for index, key in enumerate(chapter_keys)],
            "preview": {"summary": public_point(preview["story"]["summary"], preview["evidence"], language),
                        "traits": [public_point(item, preview["evidence"], language) for item in preview["story"]["traits"]]}
                       if preview and not (is_natal or is_personal or is_marriage) else None,
            "chapters": [], "plan": None,
        }
        if preview_state == "unavailable" and version in openai_natal.VERSIONS:
            if code := chart.get("calculation_error", {}).get("roxy"):
                result["preview_failure_code"] = code
        if paid_for_line:
            result["line_delivery"] = "paid"
        elif requires_payment:
            result["line_delivery"] = "available" if legacy_claim or verified_payment else "payment_required"
        if not requires_payment or verified_payment or legacy_claim or line_delivery:
            result["claim_code"] = str(row["claim_code"])
        if result["checkout_enabled"] and self.card_payments.order_only:
            result["payment_prepare_enabled"] = bool(
                self.settings.h5_payment_prepare_enabled and preview and not row["unlocked"]
                and not verified_payment and not result["payment_contact_required"]
                and not (self.h5_line_checkout and row["line_confirmed_at"] is not None)
            )
            if checkout_origin := self.card_payments.h5_return_origin:
                result["checkout_origin"] = checkout_origin
            if order and not verified_payment and order["merchant"].startswith("sunlands:"):
                wallet = self.card_payments.sunlands_wallet_status(order)
                if "wallet_state" in wallet:
                    result["checkout_wallet_state"] = wallet["wallet_state"]
        position = 0
        if preview_state == "queued":
            with self.store.connect() as db:
                position = db.execute("SELECT COUNT(*) AS total FROM life_reports WHERE preview_state='queued' "
                                      "AND (created<%s OR (created=%s AND id<=%s))",
                                      (row["created"], row["created"], row["id"])).fetchone()["total"]
        result["generation_queue"] = {"state": "calculating" if preview_state == "generating" and chart.get("status") != "ready"
                                      else preview_state, "position": position}
        if is_natal:
            free_sections = preview["sections"] if preview and not chart_only else None
            full_sections = records.get("natal") if ready else None
            natal = {}
            if ready and (book := records.get("relationship_book")):
                natal["book"] = book
                full_sections = [{"key": s["key"], "title": s["title"],
                                  "paragraphs": [line for q in s["items"] for line in
                                                 (q["question"], q["text"], " / ".join(q["evidence"]))]}
                                 for s in book["sections"]]
            if version in openai_natal.VERSIONS:
                natal["source"] = preview.get("source") if preview else None
                if language == "zh" and free_sections and chart.get("status") == "ready":
                    birth = deepseek_natal.opening_fields(LifeProfile.model_validate(body["profile"]), chart)
                    free_sections = openai_natal.public_chinese_preview(free_sections, birth, result["chart"])
                progress = result["preview_generation_progress"]
                if chart_only:
                    natal["refining"] = row["preview_state"] in ("queued", "generating")
                    natal["refinement_percent"] = progress["percent"]
                elif preview:
                    result["method"].update(writer="ChatGPT", model=chart["model"])
                if natal["source"] != "openai" or preview_state != "ready":
                    if chart.get("status") == "ready":
                        progress["percent"] = 20 + min(79, 80 * progress["percent"] // 100)
                    else:
                        progress["percent"] = 5 if preview_state == "generating" else 0
            elif chart["provider"] == "pyephem":
                if chart.get("version") != deepseek_natal.RELATIONSHIP_VERSION and (free_sections or full_sections):
                    fields = deepseek_natal.opening_fields(LifeProfile.model_validate(body["profile"]), chart)
                    free_sections = deepseek_natal.public_sections(free_sections, language, fields)
                    full_sections = deepseek_natal.public_sections(full_sections, language, fields)
                if preview:
                    natal["source"] = preview["source"]
                    if local_preview:
                        natal["refining"] = row["preview_state"] in ("queued", "generating")
                        natal["refinement_percent"] = sum(marks.get(s["key"], 0) for s in preview_sections) // len(preview_sections)
                result["method"] = {"name": "PyEphem", "version": chart.get("engine_version", ""),
                                    "source": pyephem_natal.SOURCE, "zodiac": "tropical", "ephemeris": "libastro",
                                    "house_system": chart.get("house_system") or "unavailable",
                                    "house_engine": "Swiss Ephemeris" if chart.get("house_system") else None,
                                    "writer": "pyephem_local" if local_preview else "DeepSeek",
                                    "model": None if local_preview else chart["model"]}
            elif chart["provider"] == "swiss":
                if version == "swiss-gemini-natal-2" and free_sections:
                    free_sections = gemini_natal.shorten_saved_opening(free_sections, language)
                if preview:
                    natal["source"] = preview.get("source", "gemini")
                    natal["refining"] = natal["source"] == "swiss_local" and row["preview_state"] in ("queued", "generating")
                result["method"] = {"name": swiss_natal.ENGINE, "version": chart.get("engine_version", ""),
                                    "house_system": chart.get("house_system") or "unavailable", "zodiac": "tropical",
                                    "ephemeris": "Moshier", "source": swiss_natal.SOURCE}
            elif preview and preview.get("text_version", 1) < NATAL_TEXT_VERSION and chart.get("status") == "ready":
                # Earlier previews sometimes saved only labels. Reuse the original chart and the same access gate.
                rendered = self.adapters["astrology"].natal_report_sections(chart, language, full=ready)
                free_sections = rendered[:2]
                full_sections = rendered if ready else None
            result["natal"] = {**natal, "preview": free_sections, "full": full_sections}
            if "book" in natal:
                result["method"].update(writer=book["writer"], model=book["model"])
            return result
        if is_marriage:
            result["marriage"] = {
                "preview": marriage_report.public_sections(preview, chart, body["profile"], explain) if preview else None,
                "full": (marriage_report.public_sections(records["marriage"], chart, body["profile"], explain, full=True)
                         if ready else None),
            }
            return result
        if is_personal:
            signs = self.adapters["astrology"].personal_signs(chart, language)
            record = records.get("personal")
            story = record["story"] if record else {}
            relationship = None
            if preview and not is_relationship and (love := preview["story"].get("relationship")):
                relationship = {"text": love["text"] + preview.get("relationship_aspect_label", ""),
                                "action": love["action"],
                                "evidence": [explain(key, preview["evidence"][key], language) for key in love["evidence_ids"]]}
            result["outlook"] = {"state": chart.get("forecast", {}).get("state", "not_started" if chart.get("time_known") else "time_unknown")}
            result["personal"] = {"free_lines": preview["story"]["free_lines"] if preview and not is_relationship else [],
                "relationship": relationship,
                "traits": preview["story"].get("traits", []) if preview and not is_relationship else [],
                "opportunity_action": preview["story"].get("opportunity_action", "") if preview and not is_relationship else "",
                "sun_sign": signs["sun"]["label"], "ascendant_sign": signs["ascendant"]["label"] if signs["ascendant"] else None,
                "availability": self.personal_availability(chart),
                "talent": story.get("talent"),
                "themes": {key: {"text": "\n\n".join([item["text"], *(item[field] for field in PERSONAL_LOVE_FIELDS if field in item)]),
                    "evidence": [explain(identifier, record["evidence"][identifier], language) for identifier in item["evidence_ids"]]}
                    for key, item in story["themes"].items()} if "themes" in story else None,
                "nodes": [{**{key: item[key] for key in ("month", "theme", "benefit", "caution", "action")},
                           "evidence": [explain(key, record["evidence"][key], language) for key in item["evidence_ids"]]}
                          for item in story.get("nodes", [])]}
            if is_relationship:
                result["personal"]["relationship_preview_sections"] = (
                    self.relationship_sections(preview["story"], preview["evidence"], language) if preview else None)
                result["personal"]["relationship_sections"] = (
                    self.relationship_sections(story, record["evidence"], language) if record and ready else None)
            return result
        if career:
            result["reference_period"] = {"start": career["start"], "end": (date.fromisoformat(career["start"]) + timedelta(days=29)).isoformat()}
        if preview and "career_answer" in preview:
            result["preview"]["career_answer"] = public_point(preview["career_answer"], preview["evidence"], language)
        if is_western:
            forecast = chart.get("forecast", {})
            result["outlook"] = {key: forecast[key] for key in ("state", "start", "end", "timezone") if key in forecast}
            if preview:
                for key in ("environment", "favorable", "unfavorable", "recent", "response"):
                    if preview["story"].get(key):
                        result["preview"][key] = public_point(preview["story"][key], preview["evidence"], language)
                if preview.get("sample_topic"):
                    result["preview"]["sample_topic"] = preview["sample_topic"]
        if full_access:
            for index, key in enumerate(chapter_keys):
                if key not in records:
                    continue
                record = records[key]
                story, facts = record["story"], record["evidence"]
                result["chapters"].append({"key": key, "title": titles[index],
                    "summary": public_point(story["summary"], facts, language),
                    **{kind: [public_point(item, facts, language) for item in story[kind]] for kind in ("insights", "watchpoints", "actions")}})
            if plan_ready:
                plan = json.loads(row["plan"])
                # Resolve stored references from their source records, independently of visible chapter grouping.
                actions = {f"{key}:{index}": {"chapter": key, "index": index, **public_point(action, record["evidence"], language)}
                           for key, record in records.items() for index, action in enumerate(record["story"]["actions"])}
                result["plan"] = {"phases": [{**{key: item[key] for key in ("key", "title", "text")},
                    "actions": [actions[key] for key in item["action_ids"]]} for item in plan["phases"]]}
        return result

    def get(self, report_id, owner):
        row = self.row(report_id, owner)
        if not row.get("preview_network") and row["preview_state"] == "generating" and row["lease_until"] < time.time():
            with self.store.connect() as db:
                db.execute("UPDATE life_reports SET preview_state='unavailable',lease='',lease_until=0 "
                           "WHERE id=%s AND lease=%s AND (preview IS NULL OR preview::jsonb->>'source'=ANY(%s)) "
                           "AND preview_state='generating' AND lease_until<%s",
                           (report_id, row["lease"], RETRYABLE_CHART_SOURCES, time.time()))
            row = self.row(report_id, owner)
        return self.public(row)

    def _history_rows(self, owner, limit, before=None):
        cursor_filter = "AND (r.created,r.id)<(%s,%s)" if before is not None else ""
        params = (READABLE_LOCAL_NATAL_SOURCES, owner, *before, limit) if before is not None else (READABLE_LOCAL_NATAL_SOURCES, owner, limit)
        with self.store.connect() as db:
            return db.execute(
                f"SELECT r.id,r.input,r.created,CASE WHEN r.unlocked=1 AND EXISTS ("
                f"    SELECT 1 FROM life_card_payments p WHERE p.report_id=r.id AND p.provider_order IS NOT NULL "
                f"    AND p.sunlands_order::jsonb->>'delivery'='line'"
                f") THEN 0 ELSE r.unlocked END AS unlocked,CASE WHEN r.preview::jsonb->>'source'=ANY(%s) "
                f"THEN 'ready' ELSE r.preview_state END AS preview_state,r.full_state FROM life_reports r "
                f"WHERE r.owner=%s {cursor_filter} ORDER BY r.created DESC,r.id DESC LIMIT %s", params,
            ).fetchall()

    @staticmethod
    def _history_item(row):
        full_state = row["full_state"] if row["unlocked"] else "not_started"
        return {"id": row["id"], "input": json.loads(row["input"]), "created_at": stamp(row["created"]),
                "access": "full" if row["unlocked"] else "preview", "preview_state": row["preview_state"],
                "full_state": "queued" if full_state == "pending" else full_state}

    def list(self, owner):
        return [self._history_item(row) for row in self._history_rows(owner, 30)]

    def history_page(self, owner, before=None):
        rows = self._history_rows(owner, 31, before)
        page = rows[:30]
        next_cursor = {"created": page[-1]["created"], "id": page[-1]["id"]} if len(rows) > 30 else None
        return {"items": [self._history_item(row) for row in page], "next_cursor": next_cursor}

    def delete(self, report_id, owner):
        # Verify ownership and generation state inside the same write transaction.
        with self.store.connect() as db:
            db.execute("LOCK TABLE life_card_payments IN SHARE ROW EXCLUSIVE MODE")
            row = db.execute("SELECT * FROM life_reports WHERE id=%s AND owner=%s FOR UPDATE", (report_id, owner)).fetchone()
            if row is None:
                raise HTTPException(404, "life_report_not_found")
            payment = db.execute("SELECT merchant FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
            if payment and payment["merchant"].startswith("sunlands:"):
                raise HTTPException(409, "life_order_needs_review")
            active_task = any(task is not None and not task.done()
                              for task in (self.preview_tasks.get(report_id), self.tasks.get(report_id)))
            claimed = (row["preview_state"] in ("pending", "generating") or row["full_state"] == "generating")
            if active_task or row["full_state"] in ("queued", "pending") or (claimed and row["lease_until"] > time.time()):
                raise HTTPException(409, "life_report_generating")
            db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report_id,))
            db.execute("DELETE FROM life_reports WHERE id=%s AND owner=%s", (report_id, owner))

    async def unlock(self, report_id, owner, network):
        row = self.row(report_id, owner)
        if not row["preview"]:
            raise HTTPException(409, "life_preview_required")
        if not row["unlocked"]:
            if not (self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required):
                raise HTTPException(403, "life_line_claim_required")
            body = json.loads(row["input"])
            career = body.get("career")
            if (body.get("report_kind") == "marriage" or self.card_payments.order_only or row["line_confirmed_at"] is not None
                    or self.can_simulate_payment(career) or self.card_payments.order_for(report_id)
                    or (self.card_payments.enabled and not career)):
                raise HTTPException(402, "life_payment_required")
            await self.prepare_personal_full(row, owner, network)
            with self.store.connect() as db:
                updated = db.execute("UPDATE life_reports SET unlocked=1 WHERE id=%s AND owner=%s AND line_confirmed_at IS NULL",
                                     (report_id, owner))
                if not updated.rowcount:
                    raise HTTPException(402, "life_payment_required")
        await self.start_full_generation(report_id, owner, network)
        return self.get(report_id, owner)

    def can_simulate_payment(self, career):
        return not self.card_payments.order_only and self.development and (bool(career) or not self.card_payments.enabled)

    async def create_card_order(self, report_id, owner, network, contact=None, *, visit_id=None, origin=None,
                                prepare=False, device_type=None, gateway=None, defer_visit_attribution=False):
        if not (self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required):
            raise HTTPException(404, "life_payment_unavailable")
        row = self.row(report_id, owner)
        body = json.loads(row["input"])
        if row["unlocked"] or (self.h5_line_checkout and row["line_confirmed_at"] is not None):
            raise HTTPException(409, "life_payment_unavailable")
        if not row["preview"]:
            raise HTTPException(409, "life_preview_required")
        career = body.get("career")
        if not (self.card_payments.order_only or self.can_simulate_payment(career) or self.card_payments.enabled and not career):
            raise HTTPException(409, "life_payment_unavailable")
        return_url = None
        if self.card_payments.order_only:
            return_url = self.card_payments.report_return_url(report_id, body["profile"]["language"], origin)
            if self.card_payments.h5_return_origin and not return_url:
                raise HTTPException(503, "life_checkout_return_unavailable")
        language = "th-TH" if body["profile"]["language"] == "th" else "zh-CN"
        if prepare:
            if not self.settings.h5_payment_prepare_enabled or not self.card_payments.order_only:
                raise HTTPException(404, "life_payment_unavailable")
            saved = self.card_payments.order_for(report_id)
            existing = None
            if saved and not self.card_payments.can_retry_sunlands_creation(saved):
                existing = self.card_payments._existing_sunlands_view(saved)
            if existing:
                ttl = self.card_payments.sunlands_quote_expires_in(existing, language, device_type)
                if existing["paid"] or "wallet_state" in existing:
                    return {**existing, "quote_expires_in": 0}
                if ttl > 0:
                    PAYMENT_LOG.info("H5 payment stage=prepare report=%s cache_hit=true", report_id)
                    return {**existing, "quote_expires_in": ttl}
            if not await asyncio.to_thread(self.store.reserve_roxy, ["life:checkout:prepare:" + network], 15, 60):
                raise HTTPException(429, "life_checkout_prepare_limited")
        forecast_started = time.monotonic()
        try:
            row = await self.prepare_personal_full(row, owner, network)
        finally:
            PAYMENT_LOG.info("H5 payment stage=forecast report=%s elapsed_ms=%.1f", report_id,
                             (time.monotonic() - forecast_started) * 1000)
        if row["unlocked"] or (self.h5_line_checkout and row["line_confirmed_at"] is not None):
            raise HTTPException(409, "life_payment_unavailable")
        if self.card_payments.order_only:
            order = await self.card_payments.create_sunlands(
                report_id, network, contact.mobile if contact else None, contact.nationCode if contact else None,
                visit_id=visit_id, return_url=return_url, prepare_only=prepare, gateway=gateway,
                defer_visit_attribution=prepare or defer_visit_attribution)
            if not prepare:
                return order
            if not order["paid"] and "wallet_state" not in order:
                try:
                    await self.card_payments.prepare_sunlands_checkout(order, language, device_type, gateway=gateway)
                except HTTPException as error:
                    # The saved order remains usable when optional quote preloading fails.
                    PAYMENT_LOG.info("H5 checkout preload unavailable report=%s status=%s", report_id, error.status_code)
            result = self.card_payments.existing_sunlands(report_id)
            return {**result, "quote_expires_in": self.card_payments.sunlands_quote_expires_in(order, language, device_type)}
        if self.can_simulate_payment(career):
            return self.card_payments.create_simulated(report_id, network, visit_id=visit_id)
        return self.card_payments.create(report_id, network, body["profile"]["language"], visit_id=visit_id)

    def sunlands_checkout_state(self, report_id, owner):
        if not (self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required):
            raise HTTPException(404, "life_payment_unavailable")
        with self.store.connect() as db:
            row = db.execute("""
                SELECT r.unlocked, r.line_confirmed_at, r.preview <> '' AS preview,
                       r.input::jsonb #>> '{profile,language}' AS language, to_jsonb(p) AS payment
                FROM life_reports r LEFT JOIN life_card_payments p ON p.report_id=r.id
                WHERE r.id=%s AND r.owner=%s
            """, (report_id, owner)).fetchone()
        if row is None:
            raise HTTPException(404, "life_report_not_found")
        order = row["payment"]
        if not row["preview"]:
            # Older ready charts can materialize their preview through the existing recovery path.
            row = self.row(report_id, owner)
        if not self.card_payments.order_only:
            raise HTTPException(409, "life_payment_unavailable")
        if row["unlocked"] or (self.h5_line_checkout and row["line_confirmed_at"] is not None):
            return None, order
        if not row["preview"]:
            raise HTTPException(409, "life_preview_required")
        language = row["language"] if "language" in row else json.loads(row["input"])["profile"]["language"]
        return ("th-TH" if language == "th" else "zh-CN"), order

    async def simulate_payment(self, report_id, owner, reference):
        if not (self.settings.h5_checkout_enabled or self.settings.sunlands_payment_required):
            raise HTTPException(404, "life_payment_unavailable")
        row = self.row(report_id, owner)
        if not self.can_simulate_payment(json.loads(row["input"]).get("career")):
            raise HTTPException(404, "life_payment_unavailable")
        if not self.card_payments.confirm_simulated(report_id, reference):
            raise HTTPException(409, "life_payment_required")
        self.wake_dispatcher()
        return {"paid": True}

    async def confirm_card_order(self, order, owner, notification=None, *, gateway=None):
        if order and order["tarot_receipt_hash"] is not None:
            return await self.card_payments.confirm_sunlands(order, notification)
        if order:
            self.row(order["report_id"], owner)
        if order and order["merchant"].startswith("sunlands:"):
            paid = await self.card_payments.confirm_sunlands(order, notification, line_delivery=self.h5_line_checkout,
                                                            gateway=gateway)
        else:
            paid = await self.card_payments.confirm(order)
        if not paid:
            return False
        self.wake_dispatcher()
        return True

    def admit_full(self, db, row, network):
        return (natal_report(json.loads(row["chart"])) or bool(json.loads(row["input"]).get("career")) or not self.writer.enabled
                or self.writer.reserve_run(row["owner"], network, db=db))

    def queue_full_generation(self, db, row, network):
        state = row["full_state"]
        if (state == "not_started" and row["preview_state"] in ("queued", "generating")
                and row["preview"] and json.loads(row["preview"]).get("source") in LOCAL_NATAL_SOURCES):
            # A claim/payment can arrive while the model is still refining the free chart reading.
            db.execute("UPDATE life_reports SET full_state='pending' WHERE id=%s", (row["id"],))
            return "pending"
        if state not in ("queued", "pending", "generating", "ready") and row["lease_until"] < time.time():
            state = "pending" if self.admit_full(db, row, network) else "limited"
            db.execute("UPDATE life_reports SET full_state=%s,lease='',lease_until=0 WHERE id=%s", (state, row["id"]))
        return state

    async def start_full_generation(self, report_id, owner, network):
        with self.store.connect() as db:
            row = db.execute("SELECT * FROM life_reports WHERE id=%s AND owner=%s FOR UPDATE", (report_id, owner)).fetchone()
            if not row:
                raise HTTPException(404, "life_report_not_found")
            if not row["unlocked"] or not row["preview"]:
                return
            self.queue_full_generation(db, row, network)
        self.wake_dispatcher()

    def finish_full_attempt(self, report_id, lease, state):
        self.update(report_id, expected_lease=lease, full_state=state, lease="",
                    lease_until=time.time() + 2 if state == "pending" else 0)

    async def complete_relationship_book(self, row, chart, body, owner, network, lease):
        records = json.loads(row["chapters"])
        # Earlier previews could already have a complete natal reading waiting for its first unlock.
        if records.get("relationship_book") or records.get("natal"):
            self.update(row["id"], expected_lease=lease, full_state="ready", lease="", lease_until=0)
            return
        roxy = chart.get("version") == openai_natal.RELATIONSHIP_VERSION
        writer = self.openai if roxy else self.deepseek
        if not writer.enabled or not chart.get("model"):
            self.finish_full_attempt(row["id"], lease, "unconfigured")
            return
        if not writer.reserve_run(owner, network):
            self.finish_full_attempt(row["id"], lease, "limited")
            return
        async with self.calculation_slots:
            sky, facts = await asyncio.to_thread(relationship_book.material, chart, body.profile)
        language = body.profile.language
        pages = records.get("book_draft", {})
        for groups in relationship_book.GROUPS:
            bundle = relationship_book.batch(groups, facts, language)
            if all(key in pages for key in bundle["rows"]):
                continue
            pages.update(await writer.reading(bundle, chart["model"]))
            self.update(row["id"], expected_lease=lease, chapters=encoded({"book_draft": pages}))
        book = relationship_book.assemble(sky, pages, language, chart["model"], writer="ChatGPT" if roxy else "DeepSeek")
        self.update(row["id"], expected_lease=lease, chapters=encoded({"relationship_book": book}),
                    full_state="ready", lease="", lease_until=0)

    async def complete(self, report_id, owner, network, lease):
        usage_token = report_usage_context.set((report_id, "full"))
        heartbeat = asyncio.create_task(self.keep_lease(report_id, lease))
        try:
            row = self.row(report_id, owner)
            body = LifeInput.model_validate_json(row["input"])
            if body.career:
                chapter = career_report_content(body.career.stage, json.loads(row["preview"])["windows"],
                                                body.profile.language, estimated=not body.profile.birth_time, full=True)
                self.update(report_id, expected_lease=lease, chapters=encoded({"work": chapter}),
                            full_state="ready", lease="", lease_until=0)
                return
            chart, preview_record = json.loads(row["chart"]), json.loads(row["preview"])
            if chart.get("version") in openai_natal.VERSIONS and "forecast" not in chart:
                # Request dated evidence at unlock, independently of the free preview's latency.
                chart["forecast"] = await self.adapters["astrology"].forecast(body.profile, owner, network)
                self.update(report_id, expected_lease=lease, chart=encoded(chart))
            if chart.get("version") in (deepseek_natal.RELATIONSHIP_VERSION, openai_natal.RELATIONSHIP_VERSION):
                await self.complete_relationship_book(row, chart, body, owner, network, lease)
                return
            if chart.get("version") == openai_natal.VERSION:
                if not self.openai.enabled or not chart.get("model"):
                    self.finish_full_attempt(report_id, lease, "unconfigured")
                    return
                if not self.openai.reserve_run(owner, network):
                    self.finish_full_attempt(report_id, lease, "limited")
                    return
                free = preview_record["sections"]
                if preview_record.get("source") != "openai":
                    free = await self.openai.reading(openai_natal.bundle_for(chart, body), chart["model"])
                extra = await self.openai.reading(openai_natal.bundle_for(chart, body, full=True), chart["model"])
                self.update(report_id, expected_lease=lease, chapters=encoded({"natal": free + extra}),
                            preview=encoded({"source": "openai", "sections": free}), preview_state="ready",
                            full_state="ready", lease="", lease_until=0)
                return
            if chart.get("provider") in ("swiss", "pyephem"):
                if not json.loads(row["chapters"]).get("natal"):
                    if preview_record.get("source") not in LOCAL_NATAL_SOURCES:
                        raise ValueError("missing_persisted_natal_reading")
                    use_deepseek = chart["provider"] == "pyephem"
                    writer = self.deepseek if use_deepseek else self.gemini
                    if use_deepseek and not (writer.enabled and chart.get("model")):
                        self.finish_full_attempt(report_id, lease, "unconfigured")
                        return
                    if not writer.reserve_run(owner, network):
                        self.finish_full_attempt(report_id, lease, "limited")
                        return
                    if use_deepseek:
                        free, full = await self.deepseek_reading(chart, body)
                    else:
                        free, full = await self.swiss_reading(chart, body)
                    self.update(report_id, expected_lease=lease, preview=encoded({"source": "deepseek" if use_deepseek else "gemini", "sections": free}),
                                chapters=encoded({"natal": full}), preview_state="ready", full_state="ready", lease="", lease_until=0)
                    return
                self.update(report_id, expected_lease=lease, full_state="ready", lease="", lease_until=0)
                return
            if natal_report(chart):
                sections = self.adapters["astrology"].natal_report_sections(chart, body.profile.language, full=True)
                self.update(report_id, expected_lease=lease, chapters=encoded({"natal": sections}),
                            full_state="ready", lease="", lease_until=0)
                return
            if body.report_kind == "marriage":
                if chart["time_known"] and "marriage_future" not in chart:
                    async with self.calculation_slots:
                        chart["marriage_future"] = await asyncio.to_thread(marriage_report.future_windows, chart)
                    self.update(report_id, expected_lease=lease, chart=encoded(chart))
                bundle = marriage_report.bundle(body, chart, full=True, free_story=preview_record["story"])
                result = await self.write_part(report_id, lease, bundle, owner, network)
                if result.get("story"):
                    record = {"version": bundle["writing_version"], "story": result["story"],
                              "evidence": bundle["evidence"], "chart_basis": bundle["chart_basis"]}
                    self.update(report_id, expected_lease=lease, chapters=encoded({"marriage": record}),
                                full_state="ready", lease="", lease_until=0)
                else:
                    self.finish_full_attempt(report_id, lease, result["state"])
                return
            if personal_chart(chart):
                free_story = preview_record["story"]
                if relationship_chart(chart):
                    bundle = self.adapters["astrology"].bundle(body, chart, "love")
                    natal_ids = [key for key in bundle["topic_evidence"] if bundle["evidence"][key]["type"] != "transit"]
                    bundle.update(stage="relationship_full", reading="relationship-full",
                                  relationship_context=body.relationship.model_dump(mode="json"),
                                  evidence={key: bundle["evidence"][key] for key in natal_ids},
                                  citation_rules={"topic_ids": natal_ids},
                                  free_judgment=[item["text"] for item in free_story.get("judgments", [])])
                    if body.user_question:
                        bundle["user_question"] = body.user_question
                else:
                    row = await self.prepare_personal_full(row, owner, network, lease=lease)
                    chart = json.loads(row["chart"])
                    bundle = self.adapters["astrology"].personal_bundle(body, chart, full=True)
                    bundle["previous_points"] = [*free_story["free_lines"],
                        *(item["text"] for item in free_story.get("traits", [])), free_story.get("opportunity_action", "")]
                    if relationship := free_story.get("relationship"):
                        allowed = bundle["citation_rules"]["themes"]["love"]
                        aspect = next((key for key in relationship.get("evidence_ids", ())
                                       if key in allowed and bundle["evidence"][key]["type"] == "aspect"), None)
                        bundle["relationship_preview"] = {"text": relationship["text"], "action": relationship["action"],
                                                          "natal_aspect_id": aspect}
                    bundle["free_lines"] = free_story["free_lines"]
                generated = await self.write_part(report_id, lease, bundle, owner, network)
                values = {"full_state": generated["state"], "lease": "", "lease_until": 0}
                if generated["state"] == "ready" and generated.get("story"):
                    story = self.parts_writer.validate(encoded(generated["story"]), bundle)
                    values["chapters"] = encoded({"personal": {"story": story, "evidence": bundle["evidence"]}})
                    values["full_state"] = "ready"
                    self.record_progress(report_id, lease, {"personal_full": 100})
                elif generated["state"] == "ready":
                    values["full_state"] = "unavailable"
                self.update(report_id, expected_lease=lease, **values)
                return
            preview = preview_record["story"]
            # Carry the preview's meaning without leaking its citations into another topic.
            preview_context = {"summary": preview["summary"]["text"],
                               "traits": [{key: item[key] for key in ("key", "title", "text")} for item in preview["traits"]]}
            preview_context.update({key: preview[key]["text"] for key in ("environment", "favorable", "unfavorable", "recent", "response") if preview.get(key)})
            records = json.loads(row["chapters"])
            chapter_keys = WESTERN_CHAPTERS if western(chart) else FORTUNE_CHAPTERS if body.report_kind == "fortune" else CHAPTERS
            slots = asyncio.Semaphore(self.chapter_concurrency)

            async def chapter(reading):
                async with slots:
                    self.update(report_id, expected_lease=lease, lease_until=time.time() + self.lease_seconds)
                    months = []
                    if reading == "annual":
                        async with self.calculation_slots:
                            months = await asyncio.to_thread(thai.annual, body.year, chart["chart"]["points"]["ascendant"]["sign"])
                    bundle = self.bundle(body, chart, reading, months)
                    previous = [text for key, record in records.items() if key in chapter_keys for kind in ("insights", "watchpoints", "actions")
                                for point in record["story"][kind] for text in (point["title"], point["text"])]
                    bundle.update(stage="chapter", preview=preview_context, previous_points=previous)
                    if (western(chart) and reading == "career"
                            and preview_record.get("free_excerpt_origin") == {"version": 1, "topic": "career"}):
                        bundle["free_excerpt"] = {
                            key: {field: deepcopy(preview[key][field]) for field in ("text", "evidence_ids")}
                            if preview.get(key) else None
                            for key in ("favorable", "unfavorable", "recent")
                        }
                    generated = await self.write_part(report_id, lease, bundle, owner, network)
                    if generated.get("story"):
                        # No await between merging and saving, so concurrent completions cannot overwrite each other.
                        records[reading] = {"story": generated["story"], "evidence": bundle["evidence"]}
                        self.update(report_id, expected_lease=lease, chapters=encoded(records), lease_until=time.time() + self.lease_seconds)
                        self.record_progress(report_id, lease, {reading: 100})
                    return generated["state"]

            # Independent topics share the preview; a failed topic does not discard or block its siblings.
            async with asyncio.TaskGroup() as group:
                jobs = [group.create_task(chapter(reading)) for reading in chapter_keys if reading not in records]
            failures = [job.result() for job in jobs if job.result() != "ready"]
            if failures:
                state = next((failure for failure in failures if failure != "pending"), "pending")
                self.finish_full_attempt(report_id, lease, state)
                return
            # The editor selects existing actions from concise excerpts; full details stay in the snapshot.
            actions = {f"{reading}:{index}": {"title": item["title"], "text": item["text"], "first_step": item["steps"][0], "check": item["check"]}
                       for reading in chapter_keys for index, item in enumerate(records[reading]["story"]["actions"])}
            bundle = {"stage": "plan", "reading": "life-plan", "language": body.profile.language, "preview": preview_context,
                      "source_actions": actions, "translation_fields": {}, "fixed_translations": {}}
            if western(chart):
                bundle["format"] = WESTERN_VERSION
            if not body.profile.birth_time:
                bundle["birth_time_basis"] = {"mode": "estimated", "assumed_local_time": "12:00"}
            generated = await self.write_part(report_id, lease, bundle, owner, network)
            if generated.get("story"):
                self.update(report_id, expected_lease=lease, plan=encoded(generated["story"]), full_state="ready", lease="", lease_until=0)
            else:
                self.finish_full_attempt(report_id, lease, generated["state"])
        except ReportLeaseLost:
            return
        except asyncio.CancelledError:
            try:
                self.update(report_id, expected_lease=lease, full_state="pending", lease="", lease_until=time.time() + 21)
            except ReportLeaseLost:
                pass
            raise
        except Exception:
            logger.exception("Life report generation failed: %s", report_id)
            self.fail_lease(report_id, lease)
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
            report_usage_context.reset(usage_token)

    async def keep_lease(self, report_id, lease):
        while True:
            await asyncio.sleep(self.heartbeat_seconds)
            try:
                self.update(report_id, expected_lease=lease, lease_until=time.time() + self.lease_seconds)
            except ReportLeaseLost:
                return

    def fail_lease(self, report_id, lease):
        with self.store.connect() as db:
            db.execute("UPDATE life_reports SET full_state='unavailable',lease='',lease_until=0 WHERE id=%s AND lease=%s", (report_id, lease))

    def fail_preview(self, report_id, lease):
        with self.store.connect() as db:
            db.execute("UPDATE life_reports SET preview_state=CASE WHEN preview::jsonb->>'source'='swiss_local' THEN 'ready' ELSE 'unavailable' END,"
                       "lease='',lease_until=0 WHERE id=%s AND lease=%s AND (preview IS NULL OR preview::jsonb->>'source'=ANY(%s))",
                       (report_id, lease, LOCAL_NATAL_SOURCES))

    async def close(self):
        self.queue_closing = True
        if self.dispatcher:
            self.queue_wakeup.set()
            await asyncio.gather(self.dispatcher, return_exceptions=True)
        tasks = [*self.tasks.values(), *self.preview_tasks.values(), *self.writer.inflight.values(), *self.parts_writer.inflight.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def sunlands_notification(request: Request, payments, *, reports=None):
    if not payments.order_only:
        return JSONResponse({"code": 0, "msg": "unavailable"}, status_code=404)
    try:
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/x-www-form-urlencoded":
            raise HTTPException(415, "invalid_content_type")
        params = parse_qs((await request.body()).decode("utf-8"), keep_blank_values=True, max_num_fields=32)
        if any(len(values) != 1 for values in params.values()):
            raise ValueError("duplicate_fields")
        notice = {key: values[0] for key, values in params.items()}
        number = notice.get("orderNumber", "")
        if reports is None:
            order = await asyncio.to_thread(payments.from_sunlands_number, number, tarot_only=True)
        else:
            order = await asyncio.to_thread(payments.from_sunlands_number, number)
        if not order:
            raise HTTPException(404, "order_not_found")
        # The documented callback is a signal; only an authenticated server inquiry can grant access.
        confirmed = (await payments.confirm_sunlands(order, notice) if reports is None
                     else await reports.confirm_card_order(order, order["owner"], notice))
        if not confirmed:
            raise HTTPException(409, "life_payment_required")
    except (ValueError, UnicodeError):
        return JSONResponse({"code": 0, "msg": "invalid_form"}, status_code=400)
    except HTTPException as error:
        return JSONResponse({"code": 0, "msg": error.detail}, status_code=error.status_code)
    return {"code": 1, "msg": "success"}


def life_report_router(service):
    @asynccontextmanager
    async def lifespan(app):
        service.start()
        try:
            yield
        finally:
            await service.close()
    router = APIRouter(prefix="/api/life-reports", lifespan=lifespan)
    key_header = Annotated[str, Header(alias="X-Report-Key", min_length=32, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")]

    def scopes(key, request):
        return "life:" + hashlib.sha256(key.encode()).hexdigest(), "network:" + service.store.hash(request.client.host if request.client else "unknown")

    @router.post("")
    async def create(body: LifeInput, request: Request, key: key_header, wait: bool = True,
                     submission_id: Annotated[UUID | None, Header(alias="Idempotency-Key")] = None):
        owner, network = scopes(key, request)
        try:
            return await service.create(body, owner, network, wait=wait, submission_id=submission_id,
                                        visit_device=device_from_headers(request.headers) if body.landing_visit else None)
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @router.get("")
    def listing(request: Request, key: key_header):
        return {"items": service.list(scopes(key, request)[0])}

    @router.get("/submissions/{submission_id}")
    def get_submission(submission_id: UUID, request: Request, key: key_header, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return service.get_submission(scopes(key, request)[0], submission_id)

    @router.get("/{report_id}")
    async def get(report_id: str, request: Request, key: key_header, wait_preview: bool = False):
        owner = scopes(key, request)[0]
        result = await asyncio.to_thread(service.get, report_id, owner)
        task = service.preview_tasks.get(report_id)
        if wait_preview and result["preview_state"] == "generating" and task and not task.done():
            # Return as soon as the saved preview is ready; a disconnected reader must not cancel its generation.
            await asyncio.wait({task}, timeout=3)
            result = await asyncio.to_thread(service.get, report_id, owner)
        return result

    @router.post("/{report_id}/retry-preview")
    async def retry_preview(report_id: str, request: Request, key: key_header):
        return await service.retry_preview(report_id, *scopes(key, request))

    @router.post("/{report_id}/app-login-code")
    def app_login_code(report_id: str, request: Request, key: key_header):
        owner, _ = scopes(key, request)
        service.row(report_id, owner)
        result = service.store.issue_h5_login_code(owner, report_id)
        if result is None:
            raise HTTPException(503, "h5_login_code_unavailable")
        return result

    @router.delete("/{report_id}", status_code=204)
    async def delete(report_id: str, request: Request, key: key_header):
        service.delete(report_id, scopes(key, request)[0])

    @router.post("/{report_id}/unlock")
    async def unlock(report_id: str, request: Request, key: key_header):
        owner, network = scopes(key, request)
        return await service.unlock(report_id, owner, network)

    @router.get("/{report_id}/payment")
    async def existing_payment(report_id: str, request: Request, key: key_header):
        if not (service.settings.h5_checkout_enabled or service.settings.sunlands_payment_required):
            raise HTTPException(404, "life_payment_unavailable")
        service.row(report_id, scopes(key, request)[0])
        order = service.card_payments.existing_sunlands(report_id)
        return order if order is not None else Response(status_code=204)

    @router.post("/{report_id}/payment")
    async def create_payment(report_id: str, request: Request, key: key_header, body: PaymentContact | None = None,
                             prepare: bool = False):
        owner, network = scopes(key, request)
        service.row(report_id, owner)
        if prepare and not service.settings.h5_payment_prepare_enabled:
            raise HTTPException(404, "life_payment_unavailable")
        token = PAYMENT_REPORT.set(report_id)
        try:
            return await service.create_card_order(
                report_id, owner, network, contact=body if body and (body.mobile or body.nationCode) else None,
                visit_id=request.headers.get("X-Visit-Id"), origin=request.headers.get("origin"), prepare=prepare,
                device_type=sunlands_device_type(request.headers))
        finally:
            PAYMENT_REPORT.reset(token)

    @router.get("/{report_id}/payment/methods")
    async def payment_methods(report_id: str, request: Request, key: key_header):
        language, order = service.sunlands_checkout_state(report_id, scopes(key, request)[0])
        if language is None:
            return {"methods": [], "check_payment": True}
        result = await service.card_payments.sunlands_methods(order, language, device_type=sunlands_device_type(request.headers))
        if service.settings.sunlands_payment_required:
            result["methods"] = [wallet for wallet in FATE_CHECKOUT_WALLETS if wallet in result["methods"]]
        return result

    @router.post("/{report_id}/payment/start")
    async def start_payment(report_id: str, body: SunlandsPayment, request: Request, background: BackgroundTasks, key: key_header):
        owner, network = scopes(key, request)
        started = time.monotonic()
        profile = {"quote_source": "none"}
        payments = service.card_payments
        token = None

        async def current_order():
            reading = time.monotonic()
            current = await payment_db_call(payments.order_for, report_id)
            profile["final_read_ms"] = elapsed_ms(reading)
            return current

        try:
            language, order = await payment_db_call(service.sunlands_checkout_state, report_id, owner)
            profile.update(report_state_ms=elapsed_ms(started), report=report_id)
            token = PAYMENT_REPORT.set(report_id)
            if language is None and not body.checkout:
                return {"redirect_url": None}
            origin = request.headers.get("origin")
            checkout_origin = service.card_payments.h5_return_origin
            if origin and checkout_origin and origin != checkout_origin:
                raise HTTPException(503, "life_checkout_return_unavailable")
            if body.checkout and body.method != "FM_ANTOM_TRUEMONEY":
                raise HTTPException(409, "life_checkout_method_unavailable")
            if service.settings.sunlands_payment_required and body.method not in FATE_CHECKOUT_WALLETS:
                raise HTTPException(409, "life_checkout_method_unavailable")
            if language is None:
                return {"redirect_url": None, "paid": payments.verified_sunlands_order(order)}
            try:
                if body.checkout == "pay" and (not order or payments.can_retry_sunlands_creation(order)):
                    await service.create_card_order(report_id, owner, network, visit_id=request.headers.get("X-Visit-Id"),
                                                    origin=origin, defer_visit_attribution=True)
                    order = None  # Read the now-persisted gateway order number before requesting its wallet link.
                result = await payments.start_sunlands_payment(
                    report_id, body.method, language, origin=origin, device_type=sunlands_device_type(request.headers),
                    checkout=body.checkout, order_row=order, profile=profile, request_started=started)
            except HTTPException as error:
                if body.checkout and error.detail == "life_checkout_start_busy":
                    if body.checkout == "pay" and order is None:
                        await payment_db_call(payments.mark_astrology_checkout_started, report_id)
                    return {"redirect_url": None, "wallet_state": "check_only"}
                # Settlement can also commit while the original order's read-only quote times out.
                quote_transport_error = (error.status_code == 503 and error.detail == "life_checkout_unavailable"
                                         and isinstance(error.__cause__, httpx.TransportError))
                if not quote_transport_error and error.detail not in {"life_checkout_start_failed", "life_checkout_channel_link_missing"}:
                    raise
                if not payments.verified_sunlands_order(await current_order()):
                    raise
                result = {"redirect_url": None, **({"paid": True} if body.checkout else {})}
            else:
                # A callback can commit settlement even after the wallet link has been saved.
                current = await current_order()
                if current is None or current["provider_order"] is not None or result.get("paid"):
                    paid = payments.verified_sunlands_order(current)
                    result = {"redirect_url": None, **({"paid": paid} if body.checkout else {})}
            if result.get("paid"):
                service.wake_dispatcher()
            if result.get("redirect_url") or result.get("paid"):
                background.add_task(payments.sync_sunlands_visit_attribution, report_id)
            return result
        finally:
            if token is not None:
                PAYMENT_REPORT.reset(token)
            profile["duration_ms"] = elapsed_ms(started)
            PAYMENT_LOG.info("H5 wallet_start_profile %s", json.dumps(profile))

    @router.post("/{report_id}/payment/check")
    async def check_payment(report_id: str, request: Request, key: key_header, include_order: bool = False):
        owner, _ = scopes(key, request)
        row = service.row(report_id, owner)
        if row["unlocked"] and not service.h5_line_checkout:
            return {"paid": True}
        order = service.card_payments.order_for(report_id)
        if service.h5_line_checkout and (not order or not order["merchant"].startswith("sunlands:")):
            return {"paid": False, "order": None} if include_order else {"paid": False}
        if order and order["merchant"].startswith("sunlands:") and json.loads(order["sunlands_order"]).get("state") == "CREATING":
            return {"paid": False, "creating": True}
        paid = await service.confirm_card_order(order, owner)
        if not paid and include_order and service.card_payments.order_only:
            current = service.card_payments.existing_sunlands(report_id)
            return {"paid": bool(current and current["paid"]), "order": current}
        return {"paid": paid}

    @router.post("/{report_id}/payment/simulate")
    async def simulate_payment(report_id: str, body: SimulatedPayment, request: Request, key: key_header):
        owner, _ = scopes(key, request)
        return await service.simulate_payment(report_id, owner, body.reference)

    @router.post("/payment/payso/postback")
    async def payso_postback(request: Request):
        if not service.card_payments.enabled:
            raise HTTPException(404)
        params = parse_qs((await request.body()).decode("utf-8", errors="replace"))
        reference = params.get("refno", [""])[0]
        order = service.card_payments.from_reference(reference)
        if not order or not await service.confirm_card_order(order, order["owner"]):
            raise HTTPException(409, "life_payment_required")
        return PlainTextResponse("OK")

    @router.post("/payment/sunlands/notify")
    async def sunlands_notify(request: Request):
        return await sunlands_notification(request, service.card_payments, reports=service)

    @router.post("/{report_id}/feedback")
    async def feedback(report_id: str, body: Feedback, request: Request, key: key_header):
        owner, _ = scopes(key, request)
        service.row(report_id, owner)
        service.update(report_id, feedback=body.rating)
        return {"rating": body.rating}
    return router
