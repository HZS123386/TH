"""Paid continuation recovery. No checkout endpoint or payment gateway is used."""
import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import replace
import json
from threading import Event
from time import time

import httpx
import pytest

from backend.app.bazi_reports import BaziReports, InvalidBaziReport
from backend.app.storage import Storage
from backend.app.tarot_readings import (
    CHECKOUT_JOB_PREFIX, FORMAL_RETRY_EXHAUSTED, FormalReportOwnershipLost,
    PAID_CHECKOUT_LEASE, PAID_GENERATION_SECONDS, PAID_READ_SECONDS,
    TarotOverviewRequest, TarotReadings, formal_report_job_key,
    is_transient_report_error,
)
from backend.tests.postgres_fixture import mira_settings
from backend.tests.test_tarot_readings import staged_draw


def service(url):
    return TarotReadings(Storage(url), mira_settings(url), asyncio.Semaphore(3))


def test_paid_retry_survives_restart_and_rejects_stale_workers(postgres_url):
    svc = service(postgres_url)
    _, request = staged_draw()
    body = TarotOverviewRequest.model_validate(request)
    key = (body.draw_reference.report_id, svc.preview_input_hash(body))
    svc.formal_report(key, body=body)
    job = formal_report_job_key(key)
    assert not svc.verified_formal_payment(key)
    old = None
    for round_no, expected in enumerate((5, 15, 900, 3600, 21600, None), 1):
        svc = service(postgres_url)
        connection, owner = svc.lock_formal(job)
        with connection:
            owner = replace(owner, paid=True)
            assert svc.claim_formal(owner)
            assert svc.lock_formal(job) == (None, None)
            assert svc.admit_formal(owner, "fixture", charge=False)
            if old:
                with pytest.raises(FormalReportOwnershipLost):
                    svc.paid_sections(old, completed=("outlook", {}))
                assert svc.paid_sections(owner) == {"actions": {"next_step": "saved"}}
            else:
                svc.paid_sections(owner, completed=("actions", {"next_step": "saved"}))
            start = time()
            assert svc.retry_formal(key, owner, transient="ReadTimeout") == bool(expected)
            if expected:
                with svc.store.connect() as db:
                    saved = db.execute("SELECT payload,retry_after FROM bazi_reports WHERE cache_key=%s", (job,)).fetchone()
                    assert json.loads(saved["payload"])["attempts"] == round_no
                    assert bool(json.loads(saved["payload"]).get("delayed")) == (round_no >= 3)
                    assert start + expected <= saved["retry_after"] <= time() + expected
                    assert not svc.claim_formal(owner)
                    db.execute("UPDATE bazi_reports SET retry_after=0 WHERE cache_key=%s", (job,))
            else:
                assert svc.formal_report(key)["failure_code"] == FORMAL_RETRY_EXHAUSTED
            old = owner


def test_paid_lease_renewal_is_exclusive(postgres_url):
    svc = service(postgres_url)
    key = CHECKOUT_JOB_PREFIX + "fixture"
    state, _, lease = svc.writer.claim(key, "fixture", "fixture", charge=False)
    assert state == "claimed" and PAID_CHECKOUT_LEASE > PAID_GENERATION_SECONDS
    assert not svc.renew_paid_checkout(key, "another")
    start = time()
    assert svc.renew_paid_checkout(key, lease)
    with svc.store.connect() as db:
        row = db.execute("SELECT pending_until FROM bazi_reports WHERE cache_key=%s", (key,)).fetchone()
        assert row["pending_until"] >= start + PAID_CHECKOUT_LEASE
        db.execute("UPDATE bazi_reports SET pending_until=0 WHERE cache_key=%s", (key,))
    assert not svc.renew_paid_checkout(key, lease)
    assert not svc.save_checkout(key, lease, "fixture", {"stale": True})


@pytest.mark.parametrize("code,retry", [
    ("upstream_status_502", True), ("upstream_status_503", True), ("upstream_status_504", True),
    ("model_rate_limit", True), ("upstream_status_429", True), ("model_quota_exhausted", False),
    ("tarot_frozen_conflict", False), ("tarot_frozen_review", False), ("model_prompt_rejected", False),
])
def test_paid_error_policy(code, retry):
    assert is_transient_report_error(InvalidBaziReport(code)) is retry
    assert is_transient_report_error(httpx.ReadTimeout("slow"))
    assert is_transient_report_error(httpx.ConnectError("offline"))


def test_paid_read_deadline_only_on_full_requests(monkeypatch):
    async def inspect_timeout(self, bundle, **options):
        return options["request_timeout"]
    monkeypatch.setattr(BaziReports, "write", inspect_timeout)
    svc = service("postgresql://localhost/fate_test")
    writer = svc.full_writer
    full = {"include_synthesis": True, "tarot_phase": "continuation"}
    for extras in ({}, {"open_section": "outlook"}, {"stage": "tarot_repair"}):
        timeout = asyncio.run(writer.write({**full, **extras}, paid=True))
        assert timeout.read == PAID_READ_SECONDS == 65
    assert asyncio.run(writer.write(full)) is None
    preview = {**full, "tarot_phase": "preview", "stage": "tarot_preview"}
    assert asyncio.run(writer.write(preview)).read == 25


@pytest.mark.parametrize("language", ["zh", "th"])
def test_paid_contract_and_single_card_repair(monkeypatch, language):
    from backend.app.config import ProviderConfig
    from backend.app.tarot_library import ROXY_SCENE, v13
    from backend.app.tarot_readings import MIRA_THREE, POSITIONS, SelectedCard, card_facts

    provider = ProviderConfig("test-only", "https://fixture.invalid/v1", "gpt-6.1-sol")
    settings = replace(mira_settings("postgresql://localhost/fate_test"), tarot_report_provider="openai",
                       providers={"openai": provider})
    writer = TarotReadings(None, settings, asyncio.Semaphore(3)).full_writer
    cards = [card_facts(SelectedCard(id=i, reversed=i == 1), p, language) for i, p in enumerate(POSITIONS["timeline"])]
    sizes = [180, 205, 238]
    frozen = {"source": "word", "ai_preview": True, "headline": "opening", "cards": [
        {**c, "interpretation": "A" * n} for c, n in zip(cards, sizes, strict=True)
    ]}
    bundle = dict(reading="tarot", include_synthesis=True, question="question", tarot_phase="continuation",
                  fixed_card_names=True, language=language, cards=cards, frozen_preview=frozen,
                  library_version="v13", library_scene=ROXY_SCENE, report_style=MIRA_THREE, spread="timeline")
    before = json.dumps(bundle)
    async def inspect(self, data, **options):
        assert options["reasoning_effort"] == "medium"
        return self.response_format(data), self.model_input(data)
    monkeypatch.setattr(BaziReports, "write", inspect)
    for part, expected in (("cards", ["cards"]), ("outlook", ["summary", "synthesis", "stages"]),
                           ("actions", ["next_step", "week", "farewell"])):
        fmt, data = asyncio.run(writer.write({**bundle, "open_section": part}, paid=True))
        schema = fmt["json_schema"]["schema"]
        assert fmt["json_schema"]["strict"] and schema["additionalProperties"] is False
        assert list(schema["properties"]) == schema["required"] == expected
        assert "_paid_card_indices" not in data
        if part == "cards":
            field = schema["properties"]["cards"]
            assert field["minItems"] == field["maxItems"] == len(cards)
            assert set(field["items"]["required"]) == {"keyword", "interpretation"}
            for item in data["frozen_preview"]["cards"]:
                target = (item["min_continuation_characters"] + item["max_continuation_characters"]) // 2
                assert item["target_continuation_characters"] == sum(item["target_paragraph_characters"]) + 2 == target
        else:
            assert all("target_continuation_characters" not in c for c in data["frozen_preview"]["cards"])
    fix = {"fields": {"card_3_interpretation": ("cards", 2, "interpretation")}}
    fmt, _ = asyncio.run(writer.write(bundle, correction=fix, paid=True))
    field = fmt["json_schema"]["schema"]["$defs"]["CardReading"]["properties"]["interpretation"]
    assert field["minLength"] == v13.minimum("A" * 238) and field["maxLength"] == 360
    _, unmodified = asyncio.run(writer.write(bundle, paid=False))
    assert "target_continuation_characters" not in unmodified["frozen_preview"]["cards"][0]
    assert json.dumps(bundle) == before


def test_paid_repair_collects_length_defects_in_one_pass():
    from backend.app.tarot_readings import TarotWriter
    cards = [{"id": i, "reversed": False} for i in range(3)]
    preview = {"source": "library", "headline": "start",
               "cards": [{**c, "interpretation": "X" * 200} for c in cards]}
    bundle = dict(library_version="v13", tarot_phase="continuation", include_synthesis=True,
                  cards=cards, frozen_preview=preview, _paid_card_indices={0, 1, 2}, language="th")
    # Only the first card exceeds the base DTO limit. The second fails its own remaining length.
    draft = {"summary": "A" * 210, "synthesis": ["B" * 195] * 3, "next_step": "C" * 190,
             "guidance": {"stages": ["D" * 160] * 3, "week": ["E" * 110] * 4, "farewell": "F" * 330},
             "cards": [{**c, "keyword": "OK", "interpretation": "G" * n}
                       for c, n in zip(cards, (421, 280, 350), strict=True)]}
    with pytest.raises(InvalidBaziReport, match="tarot_structure") as failed:
        TarotWriter.validate(json.dumps(draft), bundle)
    assert set(failed.value.repair_fields.values()) == {("cards", 0, "interpretation"), ("cards", 1, "interpretation")}
    draft["cards"][0]["id"] = 10
    with pytest.raises(InvalidBaziReport, match="tarot_structure") as conflict:
        TarotWriter.validate(json.dumps(draft), bundle)
    assert not conflict.value.repair_fields


def test_paid_card_length_margin_preserves_free_limits_and_targets_only_overflow():
    from pydantic import ValidationError
    from backend.app.tarot_readings import CardReading, LongCard, TarotWriter, card_context
    context = card_context({"_paid_report": True})
    for schema, limit in [(CardReading, 420), (LongCard, 600)]:
        entry = {"id": 1, "reversed": False, "keyword": "test", "interpretation": "泰" * (limit + 100)}
        assert schema.model_validate(entry, context=context).interpretation == entry["interpretation"]
        with pytest.raises(ValidationError, match="string_too_long"):
            schema.model_validate(entry)
        with pytest.raises(ValidationError, match="string_too_long"):
            schema.model_validate({**entry, "interpretation": entry["interpretation"] + "字"}, context=context)
    cards = [{"id": i, "reversed": False} for i in range(3)]
    frozen = {"headline": "test", "cards": [{**c, "interpretation": "甲" * 100} for c in cards]}
    bundle = dict(include_synthesis=True, tarot_phase="continuation", _paid_report=True,
                  cards=cards, language="zh", frozen_preview=frozen)
    draft = {"summary": "甲" * 25, "synthesis": ["乙" * 25], "next_step": "丙" * 20,
             "guidance": {"stages": ["丁" * 12] * 3, "week": ["戊" * 12] * 4, "farewell": "己" * 20},
             "cards": [{**c, "keyword": "测试", "interpretation": "字" * n}
                       for c, n in zip(cards, (420, 421, 300), strict=True)]}
    with pytest.raises(InvalidBaziReport, match="tarot_continuation_length") as bad:
        TarotWriter.validate(json.dumps(draft), bundle)
    assert list(bad.value.repair_fields.values()) == [("cards", 1, "interpretation")]


def test_paid_overflow_keeps_checked_cards_on_both_sides_of_gap(postgres_url):
    from psycopg.types.json import Jsonb
    from backend.app.tarot_readings import TarotWriter, paid_card_progress, validated_continuations
    from backend.tests.test_tarot_pipeline import continuation_case

    svc = service(postgres_url)
    _, request = staged_draw()
    body = TarotOverviewRequest.model_validate(request)
    key = (body.draw_reference.report_id, svc.preview_input_hash(body))
    svc.formal_report(key, body=body)
    bundle, story = continuation_case()
    bundle["_paid_report"] = True
    opening = bundle["frozen_preview"]
    opening["source"] = "library"
    public = {"language": "th", "source": "library", "summary": opening["headline"],
              "card_previews": [c["interpretation"] for c in opening["cards"]]}
    frozen = {str(i): {"text": c["interpretation"], "card": c} for i, c in enumerate(opening["cards"])}
    with svc.store.connect() as db:
        db.execute("UPDATE tarot_report_previews SET payload=%s, frozen_cards=%s WHERE report_id=%s AND input_hash=%s",
                   (Jsonb(public), Jsonb(frozen), *key))
    valid = json.dumps(story)
    story["cards"][1]["interpretation"] = "ก" * 505
    raw = json.dumps(story)
    with pytest.raises(InvalidBaziReport) as bad:
        TarotWriter.validate(raw, bundle)
    correction = {"draft": raw, "fields": bad.value.repair_fields, "field_errors": bad.value.field_errors}
    assert list(correction["fields"].values()) == [("cards", 1, "interpretation")]
    job = formal_report_job_key(key)
    connection, owner = svc.lock_formal(job)
    with connection:
        owner = replace(owner, paid=True)
        assert svc.claim_formal(owner) and svc.admit_formal(owner, "fixture", charge=False)
        asyncio.run(svc.save_continuation_progress(bundle, owner, key, [], raw, correction=correction))
        assert svc.retry_formal(key, owner, transient="timeout")
    restarted = service(postgres_url)
    progress = paid_card_progress(restarted.formal_report(key))
    assert len(progress["cards"]) == 1
    assert list(progress["additional_cards"]) == ["2"]
    assert progress["additional_cards"]["2"]["interpretation"] == " " + story["cards"][2]["interpretation"]
    with restarted.store.connect() as db:
        db.execute("UPDATE bazi_reports SET retry_after=0 WHERE cache_key=%s", (job,))
    connection, owner = restarted.lock_formal(job)
    with connection:
        owner = replace(owner, paid=True)
        assert restarted.claim_formal(owner) and restarted.admit_formal(owner, "fixture", charge=False)
        assert restarted.paid_sections(owner)["card_repair"] == json.loads(json.dumps(correction))
        ready = progress["cards"]
        revised = validated_continuations(valid, bundle, ready)
        restarted.save_paid_cards(key, ready, dict(enumerate(revised, 1)), owner=owner)
        updated = paid_card_progress(restarted.formal_report(key))
        assert len(updated["cards"]) == 3 and "additional_cards" not in updated
        assert updated["cards"][2] == progress["additional_cards"]["2"]


@pytest.mark.parametrize("failure", ["transport", "structure", "invalid_field"])
def test_open_report_only_retries_missing_section(postgres_url, monkeypatch, failure):
    from backend.app.tarot_readings import TarotWriter
    from backend.tests.test_tarot_pipeline import continuation_case

    svc = service(postgres_url)
    job = formal_report_job_key(("MIRA-PRIVATE", "b" * 64))
    seen = []
    bundle, draft = continuation_case()
    bundle.update(_paid_report=True, stage="tarot_parallel")
    bundle["frozen_preview"]["source"] = "library"
    data = {"cards": {"cards": draft["cards"]},
            "actions": {"next_step": draft["next_step"], "farewell": draft["guidance"]["farewell"],
                        "week": draft["guidance"]["week"]},
            "outlook": {"summary": draft["summary"], "synthesis": draft["synthesis"],
                        "stages": draft["guidance"]["stages"]}}

    async def respond(bundle, **kwargs):
        part = bundle["open_section"]
        seen.append(part)
        if part == "outlook" and seen.count(part) < 3:
            if failure == "structure":
                raise InvalidBaziReport("tarot_structure")
            if failure == "invalid_field":
                return {**data[part], "summary": None}
            raise httpx.ReadTimeout("slow")
        return data[part]
    monkeypatch.setattr(svc.full_writer, "write", respond)
    for attempt in range(3):
        connection, owner = svc.lock_formal(job)
        with connection:
            owner = replace(owner, paid=True)
            assert svc.claim_formal(owner)
            assert svc.admit_formal(owner, "fixture", charge=False)
            if attempt == 2:
                assert asyncio.run(svc.generate_open_report(bundle, owner)) == TarotWriter.validate(json.dumps(draft), bundle)
                break
            with pytest.raises(httpx.ReadTimeout if failure == "transport" else InvalidBaziReport):
                asyncio.run(svc.generate_open_report(bundle, owner))
            assert set(svc.paid_sections(owner)) == {"actions", "cards"}
            assert svc.retry_formal(("MIRA-PRIVATE", "b" * 64), owner, transient=failure)
            with svc.store.connect() as db:
                db.execute("UPDATE bazi_reports SET retry_after=0 WHERE cache_key=%s", (job,))
    assert seen.count("actions") == seen.count("cards") == 1
    assert seen.count("outlook") == 3


@pytest.mark.parametrize("initial_failure", [None, "timeout", "malformed"])
def test_paid_card_repair_resumes_latest_draft_after_restart(postgres_url, monkeypatch, initial_failure):
    from backend.app.config import ProviderConfig
    from backend.app.tarot_readings import TarotWriter
    from backend.tests.test_tarot_pipeline import continuation_case

    settings = replace(mira_settings(postgres_url), tarot_report_provider="openai", providers={
        "openai": ProviderConfig("test-only", "https://fixture.invalid", "gpt-6.1-sol"),
    })
    key = ("MIRA-REPAIR", "d" * 64)
    job = formal_report_job_key(key)
    bundle, valid = continuation_case()
    bundle.update(_paid_report=True, stage="tarot_parallel")
    bundle["frozen_preview"]["source"] = "library"
    opening = deepcopy(bundle["frozen_preview"])
    cards = deepcopy(valid["cards"])
    # The basic schema rejects card 3 before the prose validator can inspect card 2.
    cards[1]["interpretation"] += "()"
    cards[2]["interpretation"] = "ลอง"
    outlook = dict(summary=valid["summary"], synthesis=valid["synthesis"], stages=valid["guidance"]["stages"])
    actions = dict(next_step=valid["next_step"], week=valid["guidance"]["week"], farewell=valid["guidance"]["farewell"])
    requested = []

    def respond(request):
        assert request.url.host == "fixture.invalid"
        data = json.loads(json.loads(request.content)["messages"][1]["content"])
        correction = data["correction"]
        (name, path), = correction["fields"].items()
        assert path[0] == "cards" and path[2] == "interpretation"
        index = path[1]
        requested.append(index)
        if len(requested) == 1 and initial_failure == "timeout":
            raise httpx.ReadTimeout("offline", request=request)
        values = {name: valid["cards"][index]["interpretation"]}
        if len(requested) == 1 and initial_failure == "malformed":
            values["extra"] = "unexpected"
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(values)}}]})

    @asynccontextmanager
    async def client(self, config=None):
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            yield transport

    monkeypatch.setattr(TarotWriter, "model_client", client)
    attempts = [2, 2, 1] if initial_failure else [2, 1]
    for attempt, expected in enumerate(attempts):
        svc = TarotReadings(Storage(postgres_url), settings, asyncio.Semaphore(3))
        connection, owner = svc.lock_formal(job)
        with connection:
            owner = replace(owner, paid=True)
            assert svc.claim_formal(owner) and svc.admit_formal(owner, "fixture", charge=False)
            if not attempt:
                for section in (("cards", {"cards": cards}), ("outlook", outlook), ("actions", actions)):
                    svc.paid_sections(owner, completed=section)
            saved = svc.paid_sections(owner)
            assert saved["actions"] == actions and saved["outlook"] == outlook
            assert saved["cards"]["cards"][:2] == cards[:2]
            assert saved["cards"]["cards"][2] == (valid["cards"][2] if expected == 1 else cards[2])
            if expected == 1:
                assert asyncio.run(svc.generate_open_report(bundle, owner)) == TarotWriter.validate(json.dumps(valid), bundle)
            else:
                with pytest.raises((InvalidBaziReport, httpx.ReadTimeout)) as error:
                    asyncio.run(svc.generate_open_report(bundle, owner))
                if not initial_failure or attempt:
                    assert str(error.value) == "tarot_prose"
                assert svc.retry_formal(key, owner, transient=str(error.value))
                with svc.store.connect() as db:
                    db.execute("UPDATE bazi_reports SET retry_after=0 WHERE cache_key=%s", (job,))
            assert bundle["frozen_preview"] == opening
    assert requested == attempts


def test_multiple_cancellations_during_claim_release_the_real_db_lock(postgres_url, monkeypatch):
    svc = service(postgres_url)
    key = ("MIRA-SHUTDOWN", "d" * 64)
    job = formal_report_job_key(key)
    acquired, resume = Event(), Event()
    lock = svc.lock_formal

    def pause_after_lock(name):
        result = lock(name)
        acquired.set()
        assert resume.wait(5)
        return result

    monkeypatch.setattr(svc, "lock_formal", pause_after_lock)

    async def interrupt():
        task = asyncio.create_task(svc.generate_formal(None, "fixture", "unused", None, key, None, None))
        assert await asyncio.to_thread(acquired.wait, 5)
        try:
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
        finally:
            resume.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(interrupt())
    connection, _ = lock(job)
    assert connection is not None
    connection.close()
