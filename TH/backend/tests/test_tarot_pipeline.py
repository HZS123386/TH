"""Report contract and persistence pipeline regressions; no live providers."""

import asyncio
import json
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import httpx
import pytest

from backend.app.bazi_reports import (InvalidBaziReport, report_progress_context, report_timing_context,
                                     report_progress_publication_allowed)
from backend.app.config import ProviderConfig, Settings
from backend.app.storage import Storage
from backend.app.tarot_readings import (TarotWriter, TarotReadings, TarotOverviewRequest, WORD_CARD_MEANINGS,
                                       TarotRequest, formal_report_job_key, publish_full_card_excerpts)
from backend.tests.test_tarot_readings import (COPIES, FULL_CARD_PROSE, FULL_NEXT_STEP, SYNTHESES, staged_draw,
                                             wait_for_formal, REAL_HTTPX_CLIENT)

pytest_plugins = ["backend.tests.test_tarot_readings"]


def slot_bundle(language="zh", count=3):
    cards = [{"id": card, "reversed": index == 1} for index, card in enumerate((0, 5, 17)[:count])]
    for card in cards:
        card["meaning"] = WORD_CARD_MEANINGS[language][card["id"]][card["reversed"]]
    return {"reading": "tarot", "language": language, "include_synthesis": True, "topic": "general",
            "spread": "relationship-assessment", "question": "", "cards": cards}


def slot_story(language="zh", count=3):
    return {"headline": COPIES[language][0], "cards": {
        f"card_{index + 1}": {"interpretation": FULL_CARD_PROSE[language][index], "keyword": COPIES[language][3]}
        for index in range(count)
    }, "summary": COPIES[language][1], "synthesis": SYNTHESES[language], "next_step": FULL_NEXT_STEP[language]}


@pytest.mark.parametrize("language", ["zh", "th"])
def test_full_contract_returns_text_slots_and_binds_authoritative_cards(language):
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = slot_bundle(language)
    schema = writer.response_format(bundle)["json_schema"]["schema"]
    cards = schema["properties"]["cards"]
    assert cards["type"] == "object"
    assert cards["required"] == ["card_1", "card_2", "card_3"]
    assert cards["additionalProperties"] is False
    raw = json.dumps(slot_story(language), ensure_ascii=False)
    normalized = writer.normalize_model_output(raw, bundle)
    report = writer.validate(normalized, bundle)
    assert [(card["id"], card["reversed"]) for card in report["cards"]] == [(0, False), (5, True), (17, False)]
    assert [card["interpretation"] for card in report["cards"]] == FULL_CARD_PROSE[language]


@pytest.mark.parametrize("problem", ["missing", "extra", "duplicate", "identity"])
def test_slot_contract_rejects_ambiguous_model_metadata(problem):
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    if problem == "missing":
        del story["cards"]["card_2"]
    elif problem == "extra":
        story["cards"]["card_4"] = story["cards"]["card_1"]
    elif problem == "identity":
        story["cards"]["card_2"]["id"] = 20
    raw = json.dumps(story, ensure_ascii=False)
    if problem == "duplicate":
        raw = raw.replace('"card_1":', '"card_1": {}, "card_1":', 1)
    with pytest.raises(InvalidBaziReport):
        writer.normalize_model_output(raw, slot_bundle())


def test_staged_contract_keeps_card_identity():
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = {**slot_bundle(), "tarot_phase": "preview"}
    assert writer.response_format(bundle)["json_schema"]["schema"]["properties"]["cards"]["type"] == "array"


def test_closed_slots_publish_in_their_authoritative_positions():
    story = slot_story()
    story["cards"] = {key: story["cards"][key] for key in ("card_2", "card_1", "card_3")}
    raw = json.dumps(story, ensure_ascii=False)
    raw = raw[:raw.index(', "card_3":')] + ', "card_3": {"interpretation": "'
    published, headlines = [], []
    publish_full_card_excerpts(raw, {**slot_bundle(), "card_slots": True}, set(), None,
                               on_validated=lambda index, card: published.append((index, card)),
                               on_headline=headlines.append)
    assert headlines == [story["headline"]]
    assert [(index, card["id"], card["reversed"]) for index, card in published] == [(1, 5, True), (0, 0, False)]


def test_prose_failure_identifies_only_the_field_to_repair():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["cards"]["card_2"]["interpretation"] = "你一定会立刻得到自己想要的回答。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert raised.value.repair_fields == {"card_2": ("cards", 1, "interpretation")}


def test_schema_and_content_failures_are_collected_without_rewriting_good_fields():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["summary"] = ""
    story["cards"]["card_2"]["keyword"] = ""
    story["cards"]["card_3"]["interpretation"] = "你一定会立刻得到自己想要的回答。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert set(raised.value.repair_fields.values()) == {("summary",), ("cards", 1, "keyword"), ("cards", 2, "interpretation")}


def test_schema_repair_keeps_original_indices_for_later_orientation_errors():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["cards"]["card_1"]["interpretation"] = ""
    story["cards"]["card_2"]["interpretation"] += "这张牌的正位说明当前仍有阻碍。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert set(raised.value.repair_fields.values()) == {("cards", 0, "interpretation"), ("cards", 1, "interpretation")}


def test_model_usage_runs_in_managed_background_tasks(monkeypatch):
    from threading import Event
    async def exercise():
        started, release = Event(), Event()
        writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
        writer._usage_tasks = set()

        def save(*args, **kwargs):
            started.set()
            assert release.wait(3)

        monkeypatch.setattr(writer, "record_model_usage", save)
        task = asyncio.create_task(writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None))
        try:
            assert await asyncio.to_thread(started.wait, 1)
            await asyncio.wait_for(asyncio.shield(task), 0.5)
            assert len(writer._usage_tasks) == 1
        finally:
            release.set()
            await task
            await asyncio.gather(*writer._usage_tasks)
        assert not writer._usage_tasks

    asyncio.run(exercise())


def test_model_receives_remaining_output_while_progress_storage_is_blocked(monkeypatch):
    async def exercise():
        started, release, received = asyncio.Event(), asyncio.Event(), asyncio.Event()
        raw = json.dumps(slot_story(), ensure_ascii=False)
        boundary = raw.index(', "cards":') + 1

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                for index, text in enumerate((raw[:boundary], raw[boundary:])):
                    if index:
                        await started.wait()
                        received.set()
                    packet = {"choices": [{"delta": {"content": text}, "finish_reason": "stop" if index else None}]}
                    yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()

        @asynccontextmanager
        async def client(_config=None):
            async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(
                200, headers={"Content-Type": "text/event-stream"}, stream=Stream()))) as value:
                yield value

        settings = Settings(providers={"qwen": ProviderConfig(key="test", base_url="https://fixture.invalid", model="test")})
        writer = TarotWriter(None, settings, asyncio.Semaphore(1))
        monkeypatch.setattr(writer, "model_client", client)
        monkeypatch.setattr(writer, "record_model_usage", lambda *args, **kwargs: None)

        async def save(_raw):
            started.set()
            await release.wait()

        token = report_progress_context.set(save)
        task = asyncio.create_task(writer.write(slot_bundle()))
        try:
            await asyncio.wait_for(received.wait(), 1)
            assert not task.done(), "Final validation must wait for progress persistence"
        finally:
            release.set()
            await asyncio.wait_for(task, 2)
            report_progress_context.reset(token)

    asyncio.run(exercise())


def test_frozen_draw_read_does_not_wait_for_a_row_lock(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    service.bind_draw_plan(body, draft["report_id"], body.draw_reference)
    with ThreadPoolExecutor(1) as pool:
        with service.store.connect() as db:
            db.execute("SELECT 1 FROM tarot_draw_drafts WHERE report_id=%s FOR UPDATE", (draft["report_id"],))
            future = pool.submit(service.bind_draw_plan, body, draft["report_id"], body.draw_reference)
            try:
                assert future.result(timeout=0.5)["question_plan"] == draft["question_plan"]
            finally:
                db.rollback()


def test_first_draw_binding_cannot_overwrite_a_concurrent_winner(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    barrier = Barrier(2)

    def bind(cards):
        from fastapi import HTTPException
        body = TarotOverviewRequest.model_validate({**request, "cards": cards})
        barrier.wait()
        try:
            service.bind_draw_plan(body, draft["report_id"], body.draw_reference)
            return 200
        except HTTPException as error:
            return error.status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(bind, (request["cards"], request["cards"][::-1]))) == [200, 409]


def test_request_preparation_uses_one_database_transaction(tarot_client, tarot_settings, monkeypatch):
    from contextlib import contextmanager
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    store = Storage(tarot_settings.database_url)
    connect = store.connect
    calls = []

    @contextmanager
    def counted():
        calls.append(True)
        with connect() as db:
            yield db

    monkeypatch.setattr(store, "connect", counted)
    service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
    plan, row = service.prepare_formal(TarotOverviewRequest.model_validate(request), draft["report_id"], "test:network")
    assert len(calls) == 1
    assert plan["question_plan"] == draft["question_plan"]
    assert row["reading"] is None


def test_database_timings_separate_connection_queries_and_commit(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    events = []
    token = report_timing_context.set(lambda event, **values: events.append((event, values)))
    try:
        service.prepare_formal(TarotOverviewRequest.model_validate(request), draft["report_id"], "test:network")
    finally:
        report_timing_context.reset(token)
    timing, = [data for event, data in events if event == "database_transaction"]
    assert timing["operation"] == "prepare" and timing["succeeded"]
    assert timing["query_count"] >= 4
    assert all(timing[key] >= 0 for key in ("connection_ms", "sql_ms", "locking_sql_ms", "commit_ms"))


def test_last_card_and_preview_share_a_transaction(tarot_client, tarot_settings, monkeypatch):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    store = Storage(tarot_settings.database_url)
    service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    key = (draft["report_id"], service.preview_input_hash(body))
    service.formal_report(key, body=body, recovery_network="test:network")
    connection, owner = service.lock_formal(formal_report_job_key(key))
    try:
        assert service.claim_formal(owner)
        cards = [(i, {**card, "interpretation": FULL_CARD_PROSE["zh"][i], "keyword": COPIES["zh"][3]})
                 for i, card in enumerate(request["cards"])]
        frozen, public = service.save_frozen_progress(key, headline=COPIES["zh"][0], cards=cards[:2], previous={},
                                                      owner=owner, language="zh", base_meanings=["a", "b", "c"])
        assert public is None
        with store.connect() as db:
            db.execute("ALTER TABLE tarot_report_previews ADD CONSTRAINT preview_failure CHECK (payload IS NULL) NOT VALID")
        import psycopg
        with pytest.raises(psycopg.errors.CheckViolation):
            service.save_frozen_progress(key, cards=cards[2:], previous=frozen, owner=owner,
                                         language="zh", base_meanings=["a", "b", "c"])
        row = service.formal_report(key)
        assert row["payload"] is None and "2" not in row["frozen_cards"]
        with store.connect() as db:
            db.execute("ALTER TABLE tarot_report_previews DROP CONSTRAINT preview_failure")
        frozen, public = service.save_frozen_progress(key, cards=cards[2:], previous=frozen, owner=owner,
                                                      language="zh", base_meanings=["a", "b", "c"])
        assert public["card_previews"] == [frozen[str(i)]["text"] for i in range(3)]
    finally:
        connection.close()


def test_repaired_card_and_preview_publish_before_repair_stream_finishes(tarot_client, tarot_settings):
    client, prompts, behavior = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    gate, started = Event(), Event()
    behavior.update(invented_sentences_once="你一定会立刻得到自己想要的回答。", repair_tail_gate=gate, repair_started=started)
    store = Storage(tarot_settings.database_url)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(client.post, "/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
        try:
            assert started.wait(5), "Repair stream did not reach the unfinished tail"
            response = future.result(timeout=3)
            events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            assert events[-1]["type"] == "result", events
            assert sorted(event["index"] for event in events if event["type"] == "card") == [0, 1, 2]
            row = store.connect()
            with row as db:
                row = db.execute("SELECT payload,reading FROM tarot_report_previews WHERE report_id=%s", (draft["report_id"],)).fetchone()
            assert row["payload"] is not None and row["reading"] is None
            assert prompts[1]["correction"]["fields"] == {"card_2": ["cards", "card_2", "interpretation"]}
        finally:
            gate.set()
    assert wait_for_formal(store, draft["report_id"])["reading"] is not None


@pytest.mark.parametrize("repair_non_streamed", [False, True])
def test_cancel_waits_for_started_commit_and_suppresses_publication(tarot_client, tarot_settings, monkeypatch, repair_non_streamed):
    client, _, behavior = tarot_client
    behavior["non_streamed_report"] = repair_non_streamed
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    plan, _ = service.prepare_formal(body, draft["report_id"], "test:network")
    key = (draft["report_id"], service.preview_input_hash(body))
    connection, owner = service.lock_formal(formal_report_job_key(key))
    started, release, finished = Event(), Event(), Event()
    save = service.save_frozen_progress
    published = []

    def blocked(*args, **kwargs):
        started.set()
        assert release.wait(5)
        try:
            return save(*args, **kwargs)
        finally:
            finished.set()

    monkeypatch.setattr(service, "save_frozen_progress", blocked)

    async def exercise():
        assert service.claim_formal(owner)
        frozen = None
        if repair_non_streamed:
            service.save_frozen_headline(key, COPIES["zh"][0], owner=owner)
            frozen = {"headline": COPIES["zh"][0]}
        task = asyncio.create_task(service.generate(
            TarotRequest.model_validate(body.model_dump(exclude={"draw_reference", "background"})), "test:network", "test", plan,
            formal_key=key, formal_owner=owner, frozen=frozen, on_card=lambda *args: published.append(args),
            on_preview=lambda *args: published.append(args),
        ))
        try:
            assert await asyncio.to_thread(started.wait, 2)
            task.cancel()
            await asyncio.sleep(0.02)
            task.cancel()  # shutdown and owner-watch cleanup may cancel the same task twice
            await asyncio.sleep(0.02)
            assert not task.done(), "Ownership must outlive the in-progress commit"
        finally:
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert finished.is_set()
        assert published == []

    try:
        asyncio.run(exercise())
    finally:
        connection.close()


def test_full_slot_counts_follow_the_spread():
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    for count in (1, 3, 5):
        bundle = {**slot_bundle(), "cards": [{"id": index, "reversed": False} for index in range(count)]}
        cards = writer.response_format(bundle)["json_schema"]["schema"]["properties"]["cards"]
        assert cards["required"] == [f"card_{index + 1}" for index in range(count)]


def test_usage_queue_full_falls_back_and_shutdown_drains_started_writes(monkeypatch):
    async def exercise():
        service = TarotReadings(None, Settings(), asyncio.Semaphore(1))
        started, release = Event(), Event()

        def save(*args, **kwargs):
            started.set()
            assert release.wait(3)

        monkeypatch.setattr(service.writer, "record_model_usage", save)
        service.writer._usage_tasks = {object() for _ in range(64)}
        task = asyncio.create_task(service.writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None))
        try:
            assert await asyncio.to_thread(started.wait, 1)
            assert not task.done()
        finally:
            release.set()
            await task
        assert len(service.writer._usage_tasks) == 64

        started.clear()
        release.clear()

        async def managed():
            async with service.model_clients():
                await service.writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None)

        closing = asyncio.create_task(managed())
        try:
            assert await asyncio.to_thread(started.wait, 1)
            assert not closing.done()
        finally:
            release.set()
            await closing
        assert service.writer._usage_tasks is None

    asyncio.run(exercise())


def test_upstream_error_stops_publication_before_transport_cleanup(monkeypatch):
    async def exercise():
        started, release_save, saved = asyncio.Event(), asyncio.Event(), asyncio.Event()
        closing, release_close = asyncio.Event(), asyncio.Event()
        published = []

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                packet = {"choices": [{"delta": {"content": json.dumps(slot_story(), ensure_ascii=False)}, "finish_reason": None}]}
                yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()
                await started.wait()
                raise httpx.ReadError("Synthetic receive failure")

            async def aclose(self):
                closing.set()
                await release_close.wait()

        @asynccontextmanager
        async def client(_config=None):
            async with REAL_HTTPX_CLIENT(transport=httpx.MockTransport(lambda _: httpx.Response(
                200, headers={"Content-Type": "text/event-stream"}, stream=Stream()))) as value:
                yield value

        settings = Settings(providers={"qwen": ProviderConfig(key="test", base_url="https://fixture.invalid", model="test")})
        writer = TarotWriter(None, settings, asyncio.Semaphore(1))
        monkeypatch.setattr(writer, "model_client", client)
        monkeypatch.setattr(writer, "record_model_usage", lambda *args, **kwargs: None)

        async def progress(_raw):
            started.set()
            await release_save.wait()
            if report_progress_publication_allowed():
                published.append(True)
            saved.set()

        token = report_progress_context.set(progress)
        task = asyncio.create_task(writer.write(slot_bundle()))
        try:
            await asyncio.wait_for(closing.wait(), 1)
            release_save.set()
            await asyncio.wait_for(saved.wait(), 1)
            assert published == []
        finally:
            release_save.set()
            release_close.set()
            with pytest.raises(httpx.ReadError):
                await task
            report_progress_context.reset(token)

    asyncio.run(exercise())
