import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from time import monotonic, sleep

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from fastapi import HTTPException
from psycopg.types.json import Jsonb

from backend.app.bazi_reports import InvalidBaziReport, report_timing_context
from backend.app.config import ProviderConfig, Settings
from backend.app.life_card_payments import (
    LifeCardPayments, SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER,
)
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.app.tarot_readings import (
    PRODUCT_SPREADS, WORD_CARD_MEANINGS, FormalReportOwnershipLost, TarotOverviewRequest, TarotQuestionPlan,
    TarotQuestionAnalysisWriter, TarotReadings, TarotRequest, TarotWriter,
    formal_report_job_key, freeze_card, public_card_excerpt, publish_card_interpretations,
    future_timeframes, publish_full_card_excerpts, quick_tarot_spread,
    tarot_public_text,
)
from backend.tests.test_life_reports import sunlands_phone_response


REAL_HTTPX_CLIENT = httpx.AsyncClient

GUIDANCE = {
    "zh": {
        "stages": ["先厘清眼下最想知道的事。", "接下来观察安排能否落实。", "最后再根据结果调整节奏。"],
        "week": ["写下自己最在意的条件。", "核实其中一件小事。", "记录和预期不同的信号。", "看看还有哪些信息需要补充。"],
        "farewell": "希望你在等待回音的日子里也能安心做自己喜欢的事。",
    },
    "th": {
        "stages": ["เริ่มจากเรื่องที่ยังค้างใจ", "ลองดูว่าแผนเริ่มชัดขึ้นไหม", "ค่อยเลือกตามสิ่งที่เกิดขึ้น"],
        "week": ["เขียนเรื่องที่สำคัญที่สุด", "ลองตรวจสอบสิ่งที่สงสัย", "จดสิ่งที่ต่างจากที่คิดไว้", "ทบทวนว่ายังอยากรู้อะไรอีก"],
        "farewell": "ขอให้คุณได้ทำสิ่งที่ชอบในวันที่ยังรอคำตอบอยู่นะ",
    },
}


class HeldTarotStream(httpx.AsyncByteStream):
    def __init__(self, story, gate, *, interrupt=False):
        self.story = story
        self.gate = gate
        self.interrupt = interrupt

    async def __aiter__(self):
        raw = json.dumps(self.story, ensure_ascii=False)
        boundary = raw.index(', "synthesis":')
        for text, last in ((raw[:boundary], False), (raw[boundary:], True)):
            if last:
                assert await asyncio.to_thread(self.gate.wait, 12)
                if self.interrupt:
                    raise httpx.ReadTimeout("Test stream interrupted")
            packet = {"choices": [{"finish_reason": "stop" if last else None, "delta": {"content": text}}]}
            yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()
        yield b"data: [DONE]\n\n"


class HeadlineHeldTarotStream(httpx.AsyncByteStream):
    def __init__(self, story, gate, processed):
        self.story, self.gate, self.processed = story, gate, processed

    async def __aiter__(self):
        ordered = {name: self.story[name] for name in ("headline", "cards", "summary", "synthesis", "next_step", "guidance")}
        raw = json.dumps(ordered, ensure_ascii=False)
        boundary = raw.index(', "cards":')
        for text, last in ((raw[:boundary] + ',', False), (raw[boundary + 1:], True)):
            if last:
                self.processed.set()
                assert await asyncio.to_thread(self.gate.wait, 12)
            packet = {"choices": [{"finish_reason": "stop" if last else None, "delta": {"content": text}}]}
            yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()
        yield b"data: [DONE]\n\n"


class RepairHeldTarotStream(httpx.AsyncByteStream):
    def __init__(self, story, gate, started):
        self.story, self.gate, self.started = story, gate, started

    async def __aiter__(self):
        raw = json.dumps(self.story, ensure_ascii=False)
        for index, text in enumerate((raw[:-1], raw[-1:])):
            if index:
                self.started.set()
                assert await asyncio.to_thread(self.gate.wait, 12)
            packet = {"choices": [{"finish_reason": "stop" if index else None, "delta": {"content": text}}]}
            yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()


CARD_IDS = {
    "world": 21, "fool": 0, "strength": 8, "temperance": 14, "judgement": 20,
    "justice": 11, "magician": 1,
}
COPIES = {
    "zh": ("先看看你最在意的条件", "这组牌提醒你先把已经发生的事写下来，再想你想怎样回应。",
           "今天先问自己一句‘我眼下最需要确认的是什么？’", "确认边界",
           "这张牌像在说，你可以给自己的决定留一点余地。", "先核对手头哪项条件还没确认。留意哪项条件一变就会影响选择。"),
    "th": ("ค่อยทบทวนสิ่งที่สำคัญ", "ไพ่ชุดนี้ชวนให้ทบทวนสิ่งที่เกิดขึ้นจริง แล้วดูว่าคุณอยากตอบอย่างไร",
           "ลองจดความต้องการที่สำคัญที่สุดหนึ่งข้อ", "ขอบเขต",
           "ไพ่ใบนี้เหมือนชวนให้คุณเผื่อเวลาให้ตัวเองได้ตัดสินใจ", "เราลองดูด้วยกันว่าเงื่อนไขไหนที่คุณอยากรู้ให้ชัดก่อนเลือก"),
}
FULL_CARD_PROSE = {
    "zh": [
        "你可能已经看见一条能走的路，想再等等的是它能走到哪一步。",
        "眼下最难选的是要不要现在答应，太早答应就少了比较的机会。",
        "如果安排从口头上落实到具体时间，事情才算过了最难的一关。",
    ],
    "th": [
        "บางทีคุณมองเห็นทางที่เดินต่อได้แล้ว แต่ยังไม่แน่ใจว่าจะไปได้ไกลแค่ไหน",
        "ตอนนี้อาจลังเลว่าจะตอบตกลงเลยหรือรอดูอีกหน่อย เพราะยังอยากเทียบทางเลือก",
        "ถ้าเริ่มมีวันนัดที่ตกลงกันได้ เรื่องที่ค้างอยู่ก็น่าจะขยับได้จริง",
    ],
}
FULL_NEXT_STEP = {
    "zh": "先看有没有人愿意定下时间，这比口头答应更能说明进展。",
    "th": "ลองสังเกตว่ามีใครเสนอวันและเวลาที่ชัดเจนหรือยัง",
}
POSITION_SIGNALS = {
    "zh": ("这个牌位上的正位指向一段经历的收尾和回顾。", "这个牌位上的逆位指向手头还有细节没有收好。"),
    "th": ("ไพ่ตั้งตรงในตำแหน่งนี้ชี้ไปที่การทบทวนสิ่งที่ทำสำเร็จแล้ว", "ไพ่กลับหัวในตำแหน่งนี้ชี้ไปที่รายละเอียดที่ยังต้องจัดการ"),
}
SYNTHESES = {
    "zh": [
        "把眼下的选择和你真正想保住的东西放在一起看。几张牌连起来，可以先看看你在比较不同方向时是否用了一样的标准。先核对一个方案实际需要的时间和手边能投入的时间，两者对得上再往下比较。",
        "迟迟没有决定有两条线索值得核对，一条是外部条件还没问清，另一条是有了信息却缺一次实际试做。先回看上一次类似的尝试停在哪一步。时间不足需要重新排安排，缺少把握则要从能当场看到结果的一步起手。",
        "当前最值得先投入的是手上条件足够支撑的小尝试。它能帮你判断要不要继续投入。需要提前承诺很久的安排应当往后放，把限制和答复时间问清，再留一段时间比较。这样即使改方向，你也知道这次决定是依据什么做出的。",
    ],
    "th": [
        "ลองเทียบสิ่งที่คุณอยากรักษาไว้กับสิ่งที่อยากเปลี่ยน แล้วดูว่าคุณให้ความสำคัญกับเงื่อนไขเดียวกันในแต่ละทางเลือกหรือเปล่า",
        "ข้อมูลสำคัญที่ยังขาดเป็นจุดแรกที่ควรตรวจสอบ การรู้เงื่อนไขนั้นจะช่วยคลายความลังเลได้ อีกด้านหนึ่งคือลองย้อนดูว่าครั้งก่อนอะไรทำให้การลงมือทำติดขัดจริง",
        "การเริ่มจากก้าวเล็กด้วยเวลาและทรัพยากรที่มีจะช่วยให้เห็นผลก่อนตัดสินใจ ส่วนทางที่ต้องผูกพันระยะยาวตั้งแต่แรกควรรอจนเห็นชัดว่าข้อจำกัดกระทบทางเลือกอย่างไร",
    ],
}


def expected_card_prose(language, reversed):
    return (" " if language == "th" else "").join((POSITION_SIGNALS[language][reversed], COPIES[language][5], COPIES[language][2]))


@pytest.fixture
def tarot_settings(postgres_url, request):
    model = getattr(request, "param", "test")
    if model in ("openai", "staged-openai"):
        return Settings(database_url=postgres_url, tarot_report_provider="openai", providers={
            "openai": ProviderConfig(key="test", base_url="https://writer.example/v1",
                                     model="gpt-6.1-sol", reasoning_effort="low"),
        }, tarot_staged_test=model == "staged-openai")
    if model in ("doubao", "staged-doubao"):
        return Settings(database_url=postgres_url, tarot_report_provider="doubao", providers={
            "qwen": ProviderConfig(key="writer-test-key", base_url="https://writer.example/v1", model="qwen3.7-plus"),
            "doubao": ProviderConfig(key="doubao-test-key", base_url="https://doubao.example/api/v3", model="doubao-test"),
        }, tarot_staged_test=model == "staged-doubao")
    return Settings(database_url=postgres_url,
                    providers={"qwen": ProviderConfig(key="writer-test-key", base_url="https://writer.example/v1", model=model)})


@pytest.fixture
def tarot_transport(tarot_settings, monkeypatch):
    prompts = []
    behavior = {}
    real_client = httpx.AsyncClient

    async def handler(request):
        provider = tarot_settings.tarot_report_provider or tarot_settings.bazi_report_provider
        config = tarot_settings.providers[provider]
        assert request.url == f"{config.base_url}/chat/completions"
        if status := behavior.get("writer_status") or (503 if behavior.get("writer_down") else None):
            behavior["last_client_request_id"] = request.headers.get("x-client-request-id")
            return httpx.Response(status, headers={"x-request-id": "fixture-supplier-request"})
        payload = json.loads(request.content)
        if provider == "doubao":
            assert request.headers["Authorization"] == f"Bearer {config.key}"
            assert payload["thinking"] == {"type": "disabled"}
            assert payload["max_completion_tokens"] > 0 and "max_tokens" not in payload
            assert "enable_thinking" not in payload and payload["stream_options"] == {"include_usage": True}
        bundle = json.loads(payload["messages"][1]["content"])
        behavior.setdefault("models", []).append(payload["model"])
        behavior.setdefault("efforts", []).append(payload.get("reasoning_effort"))
        if behavior.get("flash_unavailable") and payload["model"] == "qwen3.7-flash":
            return httpx.Response(404)
        if behavior.get("flash_bad_stream") and payload["model"] == "qwen3.7-flash":
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, content="data: malformed\n\n")
        if provider == "doubao" and bundle.get("include_synthesis") and "correction" not in bundle:
            contract = payload["response_format"]["json_schema"]
            phase = bundle.get("tarot_phase")
            assert contract["strict"] and contract["name"] == (f"tarot_staged_{phase}" if phase else "tarot_full_report")
            if not phase:
                order = ["headline", "cards", "summary", "synthesis", "next_step", "guidance"]
                assert list(contract["schema"]["properties"]) == contract["schema"]["required"] == order
            if phase != "preview":
                assert contract["schema"]["properties"]["synthesis"]["items"]["type"] == "string"
        prompts.append(bundle)
        behavior.setdefault("instructions", []).append(payload["messages"][0]["content"])
        if bundle.get("include_synthesis") and (gate := behavior.get("formal_start_gate")) is not None:
            behavior["formal_started"].set()
            await asyncio.sleep(behavior.get("formal_start_delay", 0))
            assert await asyncio.to_thread(gate.wait, 12)
        if bundle.get("stage") == "question_analysis":
            if gate := behavior.get("plan_gate"):
                behavior["plan_started"].set()
                assert await asyncio.to_thread(gate.wait, 8)
            if delay := behavior.get("plan_delay"):
                await asyncio.sleep(delay)
            story = behavior.pop("first_plan", behavior["plan"])
        elif bundle.get("stage") == "spread_focus":
            story = {"positions": behavior["focus"]}
        else:
            story = write_report(bundle)
        phase = bundle.get("tarot_phase")
        if phase == "preview":
            story = {"headline": story["headline"], "cards": [
                {"id": card["id"], "reversed": card["reversed"], "interpretation": public_card_excerpt(card["interpretation"])}
                for card in story["cards"]
            ]}
        elif phase == "continuation":
            if behavior.get("interrupt_continuation"):
                raise httpx.ReadTimeout("Test continuation interrupted")
            if gate := behavior.get("tail_gate"):
                behavior["tail_started"].set()
                async with asyncio.timeout(12):
                    while not gate.is_set():
                        await asyncio.sleep(0.02)
            story.pop("headline")
            for card, prefix in zip(story["cards"], bundle["frozen_preview"]["cards"], strict=True):
                assert card["interpretation"].startswith(prefix["interpretation"])
                card["interpretation"] = card["interpretation"][len(prefix["interpretation"]):].lstrip()
                if behavior.get("bad_tail"):
                    card["interpretation"] = (card["interpretation"] + "牌面更支持先看手上的条件。" * 40)[:420]
        if bundle.get("include_synthesis") and not phase:
            story = TarotWriter.slot_draft(story)
        if "correction" in bundle:
            if repairs := behavior.pop("sentence_replacements", None):
                story = repairs
            else:
                replacements = {}
                for name, path in bundle["correction"]["fields"].items():
                    value = story
                    for part in path:
                        value = value[part]
                    replacements[name] = value
                story = replacements
            if gate := behavior.get("repair_tail_gate"):
                return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                      stream=RepairHeldTarotStream(story, gate, behavior["repair_started"]))
        if behavior.get("non_streamed_report"):
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {
                "content": json.dumps(story, ensure_ascii=False)}}]})
        if (gate := behavior.get("headline_gate")) is not None and "headline" in story and "cards" in story:
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  stream=HeadlineHeldTarotStream(story, gate, behavior["headline_processed"]))
        if (gate := behavior.get("formal_tail_gate")) is not None and set(("headline", "cards", "synthesis")) <= story.keys():
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  stream=HeldTarotStream(story, gate,
                                                         interrupt=behavior.pop("interrupt_formal_tail", False)))
        packet = {"choices": [{"finish_reason": "stop", "delta": {"content": json.dumps(story, ensure_ascii=False)}}]}
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              content=f"data: {json.dumps(packet, ensure_ascii=False)}\n\ndata: [DONE]\n\n")

    def write_report(bundle):
        headline, summary, step, keyword, _, interpretation = COPIES[bundle["language"]]
        story = {"summary": summary, "cards": [
            {"id": card["id"], "reversed": card["reversed"],
             "position_signal": POSITION_SIGNALS[bundle["language"]][card["reversed"]],
             "interpretation": interpretation, "action": step}
            for card in bundle["cards"]
        ]}
        if bundle["include_synthesis"]:
            story.update(headline=headline, synthesis=SYNTHESES[bundle["language"]],
                         next_step=FULL_NEXT_STEP[bundle["language"]], guidance=GUIDANCE[bundle["language"]])
            for index, card in enumerate(story["cards"]):
                card.pop("position_signal")
                card.pop("action")
                card["interpretation"] = FULL_CARD_PROSE[bundle["language"]][index]
                card["keyword"] = keyword
            if behavior.pop("overconfident_report_once", False):
                story["summary"] = "你一定会立刻得到自己想要的回答。"
            if invented := behavior.pop("invented_sentences_once", None):
                story["cards"][1]["interpretation"] = invented
            if first_card := behavior.pop("first_card_once", None):
                story["cards"][0]["interpretation"] = first_card
            if scalar := behavior.pop("invalid_scalar_once", None):
                field, invalid = scalar
                story[field] = invalid
        if behavior.get("wrong_orientation"):
            story["cards"][0]["reversed"] = not story["cards"][0]["reversed"]
        if behavior.get("wrong_language") or behavior.pop("wrong_language_once", False):
            story["summary"] = "Look for what you can do first."
        if behavior.pop("jargon_once", False):
            story["cards"][0]["interpretation"] = "在技能匹配上，这里指向如何让专业能力服务于关键目标。"
        if behavior.pop("missing_card_action_once", False):
            story["cards"][0].pop("action")
        if alias := behavior.pop("preview_interpretation_alias", None):
            card = story["cards"][0]
            card["interpretation "] = card["interpretation"]
            if alias == "typo":
                card.pop("interpretation")
        if behavior.pop("header_only_signal_once", False):
            story["cards"][0]["position_signal"] = "逆位 近期状态"
        return story

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    return prompts, behavior


@pytest.fixture
def tarot_client(tarot_settings, tarot_transport):
    prompts, behavior = tarot_transport
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        yield client, prompts, behavior


@pytest.mark.parametrize("tarot_settings", ["doubao", "openai"], indirect=True)
def test_tarot_uses_its_own_provider_for_analysis_preview_and_full_report(tarot_client, tarot_settings):
    client, _, behavior = tarot_client
    question = "我最近的感情怎样？"
    roles = [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]
    behavior["plan"] = {
        "restated_question": "你最近的感情怎样", "translated_question": "ช่วงนี้ความรักของคุณเป็นอย่างไร",
        "intent": "trend", "question_context": {"topic": "感情", "scope": {"people": ["我", "你", "前任"], "matter": "感情变化"}},
        "spread_reason": {"zh": "帮你梳理感情的过往状态、当下现状与未来的可能变化走势", "th": "ดูความรักตามลำดับเวลา"},
        "position_questions": [{"zh": "过去有什么值得回看", "th": "อดีตมีเรื่องอะไรที่ควรมองย้อนกลับ"},
                               {"zh": "眼下要作什么选择", "th": "ตอนนี้ต้องตัดสินใจเรื่องใด"},
                               {"zh": "接下来会看到什么变化", "th": "ต่อจากนี้จะเห็นความเปลี่ยนแปลงอะไร"}],
    }
    response = client.post("/api/tarot/question-analysis",
                           json={"question": question, "language": "zh", "spread_id": "timeline", "position_names": roles})
    assert response.status_code == 200
    assert response.json()["plan"]["question_context"]["scope"] == {"people": ["我"], "choices": []}
    assert "先看什么在影响你，再看眼下的选择会把事情带向哪里" in response.json()["analysis"]
    assert "可能" not in response.json()["analysis"]

    request = {"question": question, "spread_id": "single", "language": "zh", "topic": "connection",
               "cards": [{"id": CARD_IDS["justice"], "reversed": False}]}
    assert client.post("/api/tarot/readings", json=request).status_code == 200

    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(TarotRequest.model_validate(request), "tarot:test"))
    assert report["synthesis"] and report["cards"][0]["id"] == CARD_IDS["justice"]
    if tarot_settings.tarot_report_provider == "openai":
        assert behavior["models"] == ["gpt-6.1-sol"] * 3
        assert behavior["efforts"] == ["low", "low", "medium"]
        assert tarot_settings.providers["openai"].reasoning_effort == "low"
    else:
        assert behavior["models"] == ["doubao-test"] * 3
        assert behavior["efforts"] == [None] * 3
    assert tarot_settings.bazi_report_provider == "qwen"


def test_tarot_draw_draft_saves_final_plan_and_rejects_an_old_revision(postgres_url):
    store = Storage(postgres_url)
    path = "/api/tarot/draw-drafts"
    first = {"request_key": "1" * 32, "revision": 1, "original_question": "我下一步可以怎么做？",
             "background": "正在准备考试。", "spread_id": "exam"}
    final = {**first, "revision": 2, "background": "最近在考虑跳槽。", "spread_id": "career"}
    cards_first = {"request_key": "2" * 32, "revision": 1, "original_question": "",
                   "background": "", "spread_id": "universal"}

    with TestClient(create_app(Settings(database_url=postgres_url))) as client:
        assert client.post(path, json=first, headers={"Origin": "https://other.example"}).status_code == 403
        assert client.post(path, json={**cards_first, "spread_id": "career"}).status_code == 422
        assert client.post(path, json={**cards_first, "background": "Unexpected background"}).status_code == 422
        assert client.post(path, json={**first, "spread_id": "unknown"}).status_code == 422
        assert client.post(path, json=first).status_code == 204
        assert client.post(path, json=final).status_code == 204
        assert client.post(path, json=final).content == b""
        assert client.post(path, json=first).status_code == 409
        assert client.post(path, json={**final, "background": "同一版本的冲突内容"}).status_code == 409
        assert client.post(path, json=cards_first).status_code == 204

    with store.connect() as db:
        rows = db.execute("""
            SELECT draft_hash, revision, original_question, background, spread_id FROM tarot_draw_drafts
        """).fetchall()
    assert {row.pop("draft_hash"): row for row in rows} == {
        store.hash(plan["request_key"]): {key: value for key, value in plan.items() if key != "request_key"}
        for plan in (final, cards_first)
    }


@pytest.mark.parametrize("tarot_settings", ["qwen3.7-plus"], indirect=True)
def test_tarot_report_reuses_the_saved_question_plan_and_order(tarot_client, postgres_url, tarot_settings):
    client, prompts, behavior = tarot_client
    names = [("你的看法", "มุมมองของคุณ"), ("对方态度", "ท่าทีของอีกฝ่าย"), ("关系走向", "แนวโน้มความสัมพันธ์")]
    questions = [("哪些回应让你觉得她在疏远你？", "คำตอบแบบไหนทำให้คุณรู้สึกว่าเธอเริ่มห่างออกไป"),
                 ("她最近回应你时有什么变化？", "ช่วงนี้วิธีตอบของเธอเปลี่ยนไปอย่างไร"),
                 ("如果联系继续变少，这段关系可能会怎样？", "ถ้าคุยกันน้อยลงต่อไป ความสัมพันธ์อาจเป็นอย่างไร")]
    plan = {"core_question": "最近相处中是什么让她对我变得冷淡？", "intent": "cause",
            "analysis": {"zh": "先对比最近几次联系，看看变化从哪一次开始。", "th": "ลองเทียบช่วงหลังว่าการคุยกันเริ่มเปลี่ยนไปเมื่อไหร่"},
            "positions": [{"sequence": i, "name": dict(zip(("zh", "th"), name)),
                           "question": dict(zip(("zh", "th"), question))}
                          for i, (name, question) in enumerate(zip(names, questions), 1)]}
    reference = {"request_key": "a" * 32, "revision": 1, "report_id": "MIRA-TEST-DRAW-PLAN"}
    draft = {**reference, "original_question": "她最近为什么对我这么冷淡？", "background": "最近两周很少联系。",
             "reading_question": "她最近为什么减少和我的联系？", "spread_id": "relationship-assessment", "question_plan": plan}
    choices = [{"id": 21, "reversed": True}, {"id": 0, "reversed": False}, {"id": 8, "reversed": True}]
    read = {"question": draft["reading_question"], "spread_id": draft["spread_id"], "topic": "connection",
            "language": "zh", "cards": choices, "draw_reference": reference}

    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    assert client.post("/api/tarot/draw-drafts", json={**draft, "request_key": "b" * 32}).status_code == 409
    assert client.post("/api/tarot/draw-drafts", json={**draft, "revision": 2, "background": "另一份背景"}).status_code == 409
    assert client.post("/api/tarot/readings", json={**read, "draw_reference": {**reference, "request_key": "b" * 32}}).status_code == 409
    with Storage(postgres_url).connect() as db:
        row = db.execute("SELECT question_plan, drawn_cards FROM tarot_draw_drafts WHERE report_id=%s", (reference["report_id"],)).fetchone()
    assert row == {"question_plan": plan, "drawn_cards": None}

    behavior["flash_bad_stream"] = True
    result = client.post("/api/tarot/readings", json=read)
    behavior["flash_bad_stream"] = False
    assert result.status_code == 200
    preview = result.json()
    assert len(result.headers["x-tarot-trace-id"]) == 32
    assert preview["summary"] == COPIES["zh"][0]
    assert set(preview) == {"source", "language", "summary", "base_meanings", "card_previews"}
    assert prompts[0]["question"] == draft["original_question"]
    assert prompts[0]["clarified_question"] == draft["reading_question"]
    assert prompts[0]["background"] == draft["background"]
    assert "question_analysis" not in prompts[0]
    assert prompts[0]["include_synthesis"] is True
    assert prompts[0]["core_question"] == plan["core_question"] and prompts[0]["intent"] == plan["intent"]
    assert prompts[0]["spread_name"] == "关系评估"
    assert "where the interaction is heading" in prompts[0]["spread_purpose"]
    assert [card["position"] for card in prompts[0]["cards"]] == [
        "your view of the relationship", "the other person's possible attitude", "relationship trend",
    ]
    assert all("position_question" not in card for card in prompts[0]["cards"])
    assert [card["id"] for card in prompts[0]["cards"]] == [card["id"] for card in choices]
    assert [card["symbolic_meaning"] for card in prompts[0]["cards"]] == [
        WORD_CARD_MEANINGS["symbols"]["zh"][card["id"]][card["reversed"]] for card in choices
    ]
    assert client.post("/api/tarot/readings", json={**read, "cards": choices[::-1]}).status_code == 409
    behavior["flash_unavailable"] = True
    thai = client.post("/api/tarot/readings", json={**read, "language": "th"})
    assert thai.status_code == 200
    assert "question_analysis" not in prompts[1]
    assert [card["id"] for card in prompts[1]["cards"]] == [card["id"] for card in choices]
    with Storage(postgres_url).connect() as db:
        row = db.execute("SELECT drawn_cards FROM tarot_draw_drafts WHERE report_id=%s", (reference["report_id"],)).fetchone()
    assert row["drawn_cards"] == [{"sequence": i, "card_id": card["id"], "reversed": card["reversed"]}
                                 for i, card in enumerate(choices, 1)]

    test_path = "/api/tarot/readings?full_report_test=true"
    assert client.post(test_path, json=read).status_code == 404
    tarot_settings.tarot_full_report_test = True
    assert client.post(test_path, json=read, headers={"Host": "fate.example"}).status_code == 404
    report = client.post(test_path, json=read).json()["test_reading"]
    assert report["synthesis"] == SYNTHESES["zh"]
    assert [card["interpretation"] for card in report["cards"]] == FULL_CARD_PROSE["zh"]
    for output in (preview, thai.json()):
        for excerpt, full_text in zip(output["card_previews"], FULL_CARD_PROSE[output["language"]], strict=True):
            assert full_text.startswith(excerpt)
            assert len(full_text) * .35 <= len(excerpt) <= len(full_text) // 2 + 2
    result = client.post("/api/tarot/readings", json=read, headers={"Accept": "text/event-stream"})
    assert result.status_code == 200
    frames = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    assert frames == [{"type": "result", "report": preview}]
    assert behavior["models"] == ["qwen3.7-flash", "qwen3.7-plus", "qwen3.7-flash", "qwen3.7-plus"]
    with Storage(postgres_url).connect() as db:
        assert db.execute("SELECT 1 FROM tarot_receipts WHERE report_id=%s", (reference["report_id"],)).fetchone() is None
        usage = db.execute("SELECT report_id, phase FROM report_model_usage WHERE reading='tarot'").fetchall()
        attempts = db.execute("""SELECT context FROM tarot_activity
                               WHERE event='model_attempt' AND visitor_hash='server' AND report_id=%s""",
                              (reference["report_id"],)).fetchall()
        assert len(attempts) == len(usage) > 0
        assert all(item["context"]["duration_ms"] >= 0 and "request_id" not in item["context"] for item in attempts)
    assert len(usage) == len(behavior["models"])
    assert all(row == {"report_id": reference["report_id"], "phase": "preview"} for row in usage)


def staged_draw():
    reference = {"request_key": "a" * 32, "revision": 1, "report_id": "MIRA-TEST-STAGED"}
    question = "眼下这件事更值得朝哪个方向走？"
    cards = [{"id": 21, "reversed": True}, {"id": 0, "reversed": False}, {"id": 8, "reversed": True}]
    draft = {**reference, "original_question": question, "reading_question": question, "background": "",
             "spread_id": "short-term", "question_plan": {
                 "core_question": question, "intent": "trend",
                 "analysis": {"zh": "先看看眼下的情况，再看哪一步值得做。", "th": "ลองดูว่าสถานการณ์ตอนนี้จะเปลี่ยนไปอย่างไร"},
                 "positions": [{"sequence": i, "name": {"zh": f"位置{i}", "th": f"ตำแหน่ง {i}"},
                                "question": {"zh": f"这一步第{i}项有什么可以确认？", "th": f"ตอนนี้ตรวจสอบเรื่องที่ {i} อย่างไร"}}
                               for i in range(1, 4)],
             }}
    request = {"question": question, "spread_id": "short-term", "topic": "general",
               "language": "zh", "cards": cards, "draw_reference": reference}
    return draft, request


@pytest.mark.parametrize(("tarot_settings", "report_conflict", "pending_plan", "interruptions"), [
    pytest.param("test", False, False, 0, id="delivered"),
    pytest.param("test", True, False, 0, id="retains-payment-on-failure"),
    pytest.param("test", False, True, 0, id="confirmed-draw-with-pending-plan"),
    pytest.param("staged-doubao", False, False, 0, id="staged-before-preview"),
    pytest.param("doubao", False, False, 1, id="automatic-recovery-with-browser-away"),
    pytest.param("doubao", False, False, 2, id="bounded-recovery-and-support"),
], indirect=["tarot_settings"])
def test_tarot_can_pay_before_the_formal_report_has_any_text(
    tarot_settings, tarot_transport, monkeypatch, sunlands_phone_response, report_conflict, pending_plan, interruptions,
):
    origin = "http://127.0.0.1:8000"
    item, number = "123456789", "OFFLINE_PHONE_ORDER_001"
    method, wallet = "FM_ANTOM_TRUEMONEY", "https://wallet.example.test/truemoney"
    settings = replace(tarot_settings, sunlands_order_only=True, sunlands_app_secret="synthetic-secret",
                       sunlands_order_mobile="13000000000", sunlands_province_id="4", tarot_checkout_enabled=True,
                       tarot_prepare_enabled=pending_plan or bool(interruptions),
                       tarot_sunlands_return_url=f"{origin}/tarot/", tarot_sunlands_item_no=item,
                       tarot_sunlands_product_no="123456", sunlands_item_title="Test product")
    calls = []

    def gateway(request):
        path = request.url.path
        calls.append(path)
        if path == SUNLANDS_CREATE_ORDER:
            payload = json.loads(sunlands_phone_response)
            payload["data"]["totalAmount"] = 32
            payload["data"]["orderDetails"][0].update(itemNo=item, itemPrice=32)
            return httpx.Response(200, json=payload)
        if request.method == "HEAD":
            url = f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test"
            return httpx.Response(302, headers={"Location": url})
        if path == SUNLANDS_LOAD_CHECKOUT:
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "currency": "THB", "totalAmount": "32.00", "waitPaidAmount": "32.00",
                "paymentStatus": "WAIT_FOR_PAYMENT", "payBankList": [{"payMethodCode": method, "payMaxLimitAmount": "32.00"}],
            }})
        if path == SUNLANDS_PAY_SINGLE:
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "payMethodCode": method, "actionType": "REDIRECT",
                "redirectMethod": "GET", "payUrl": wallet,
            }})
        assert path == SUNLANDS_QUERY_ORDER
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": 12345, "channelCode": settings.sunlands_app_key,
            "currency": "THB", "orderType": "NORMAL", "orderStatus": "PAID", "totalAmount": "32.00",
            "paidAmount": "32.00", "unpaidAmount": "0.00", "orderDetails": [{
                "itemNo": item, "subOrderSerialNo": number + "_1", "subOrderStatus": "PAID", "totalAmount": "32.00",
                "payInfo": {"currency": "THB", "totalAmount": "32.00", "paidAmount": "32.00"},
            }],
        }]})

    monkeypatch.setattr(LifeCardPayments, "sunlands_gateway", lambda _: REAL_HTTPX_CLIENT(transport=httpx.MockTransport(gateway)))
    if report_conflict:
        write = TarotWriter.write

        async def conflicting_write(self, *args, **kwargs):
            story = await write(self, *args, **kwargs)
            story["headline"] = "另一个开场不能取代已经公开的原文"
            return story

        monkeypatch.setattr(TarotWriter, "write", conflicting_write)
    prompts, behavior = tarot_transport
    staged = settings.tarot_staged_test
    gate = behavior["formal_start_gate"] = Event()
    behavior["formal_started"] = Event()
    behavior["formal_start_delay"] = 0 if report_conflict or pending_plan or staged or interruptions else 30
    if interruptions:
        # Release the first request after payment, freeze the preview, then break its upstream stream.
        behavior.update(formal_tail_gate=Event(),
                        interrupt_formal_tail=True, interrupt_continuation=interruptions == 2)
    draft, request = staged_draw()
    if pending_plan:
        request.update(question="这次考试我能通过吗？", spread_id="exam")
        positions = draft["question_plan"]["positions"]
        analysis = {"question": request["question"], "language": request["language"],
                    "spread_options": {"exam": [item["name"] for item in positions]},
                    "draw_reference": request["draw_reference"]}
        behavior.update(plan_gate=Event(), plan_started=Event(), plan={
            "intent": "trend", "spread_id": "exam", "restated_question": request["question"],
            "translated_question": "การสอบครั้งนี้ฉันจะสอบผ่านไหม",
            "position_questions": [item["question"] for item in positions],
        })
    report_id = draft["report_id"]
    lookup = {"request_key": "b" * 32, "report_id": report_id}
    prepare = {**request, **lookup}
    checkout = {**prepare, "expected_amount": 3200}
    path = "/api/tarot/payment"
    store = Storage(settings.database_url)
    with TestClient(create_app(settings), base_url=origin, client=("127.0.0.1", 50000)) as client, ThreadPoolExecutor(2) as pool:
        try:
            denied = client.post(path, json=checkout)
            assert denied.status_code == 409 and denied.json()["code"] == "tarot_draw_plan_conflict"
            if pending_plan:
                planning = pool.submit(client.post, "/api/tarot/question-analysis", json=analysis)
                assert behavior["plan_started"].wait(5)
            else:
                assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
            forged = {**checkout, "draw_reference": {**request["draw_reference"], "request_key": "c" * 32}}
            assert client.post(path, json=forged).json()["code"] == "tarot_draw_plan_conflict"
            assert calls == []
            if pending_plan or interruptions:
                assert client.post(path + "/prepare", json={**prepare, "draw_reference": forged["draw_reference"]}).json()["code"] == "tarot_draw_plan_conflict"
                prepared = client.post(path + "/prepare", json=prepare)
                assert prepared.status_code == 200 and prepared.json()["state"] == "prepared"
                assert calls == [SUNLANDS_CREATE_ORDER, "/trade/web/trade/payDirect.action", SUNLANDS_LOAD_CHECKOUT]
                if pending_plan:
                    assert not behavior["formal_started"].is_set()
            started = monotonic()
            payment = client.post(path, json=checkout)
            assert payment.status_code == 200, payment.text
            assert payment.json()["redirect_url"] == wallet
            assert monotonic() - started < 15
            if pending_plan:
                assert not behavior["formal_started"].is_set()
            elif not staged:
                assert behavior["formal_started"].wait(5)
            assert client.post(path, json=checkout).json() == payment.json()
            assert client.post(path + "/status", json=lookup).json()["state"] == "pending"
            confirmed = client.post(path + "/status?check=true", json=lookup).json()
            assert confirmed["state"] == "paid_generating" and "reading" not in confirmed
            with store.connect() as db:
                if staged:
                    assert db.execute("SELECT staged_preview, staged_reading FROM tarot_draw_drafts WHERE report_id=%s",
                                      (report_id,)).fetchone() == {"staged_preview": None, "staged_reading": None}
                else:
                    assert db.execute("SELECT payload, reading FROM tarot_report_previews WHERE report_id=%s",
                                      (report_id,)).fetchone() == {"payload": None, "reading": None}
        finally:
            gate.set()
            if pending_plan:
                behavior["plan_gate"].set()
        if pending_plan:
            assert planning.result(timeout=8).status_code == 200
        if interruptions:
            tail = behavior["formal_tail_gate"]
            try:
                deadline = monotonic() + 6
                public = None
                while monotonic() < deadline:
                    with store.connect() as db:
                        row = db.execute("SELECT payload,reading FROM tarot_report_previews WHERE report_id=%s",
                                         (report_id,)).fetchone()
                    if row["payload"]:
                        public = row["payload"]
                        assert row["reading"] is None
                        break
                    sleep(0.025)
                assert public is not None
            finally:
                tail.set()
            if interruptions == 2:
                # Advance only the isolated job, without asking a browser to restart generation.
                for count in (3, 4, 5):
                    deadline = monotonic() + 35
                    while monotonic() < deadline:
                        with store.connect() as db:
                            job = db.execute("""
                                SELECT cache_key FROM bazi_reports WHERE cache_key LIKE 'tarot-formal:%%'
                                  AND split_part(cache_key, ':', 3)=%s AND retry_after>0
                                  AND payload::jsonb->>'attempts'=%s AND payload::jsonb->>'delayed'='true'
                            """, (report_id, str(count))).fetchone()
                        if job:
                            break
                        sleep(0.1)
                    assert job and len(prompts) == count
                    delayed = client.post(path + "/status?retry_report=true", json=lookup).json()
                    assert delayed["state"] == "paid_generating" and delayed["report_resolution"] == "delayed"
                    assert "reading" not in delayed
                    with store.connect() as db:
                        db.execute("UPDATE bazi_reports SET retry_after=0 WHERE cache_key=%s", (job["cache_key"],))
            formal = wait_for_formal(store, report_id, timeout=10)
            if interruptions == 1:
                # No browser request is involved in saving and unlocking the recovered report.
                deadline = monotonic() + 8
                while monotonic() < deadline:
                    with store.connect() as db:
                        receipt = db.execute("SELECT paid_reading FROM tarot_receipts WHERE report_id=%s", (report_id,)).fetchone()
                    if receipt["paid_reading"] is not None:
                        break
                    sleep(0.05)
                assert receipt["paid_reading"] == formal["reading"] and receipt["paid_reading"] is not None
            paid = client.post(path + "/status", json=lookup).json()
            assert paid["order_reference"] == payment.json()["order_reference"]
            assert formal["payload"] == public
            if interruptions == 1:
                assert paid["state"] == "paid" and paid["reading"]["headline"] == public["summary"]
                assert all(card["interpretation"].startswith(prefix) for card, prefix in
                           zip(paid["reading"]["cards"], public["card_previews"], strict=True))
            else:
                assert paid["state"] == "paid_report_failed" and paid["report_resolution"] == "manual_review"
                assert paid["report_error"] == "tarot_report_retry_exhausted" and "reading" not in paid
                assert client.post(path + "/status?retry_report=true", json=lookup).json() == paid
            assert len(prompts) == (6 if interruptions == 2 else 2)
            assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
            return
        reading_request = pool.submit(client.post, "/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
        preview = reading_request.result(timeout=42)
        assert preview.status_code == 200, preview.text
        events = [json.loads(line[6:]) for line in preview.text.splitlines() if line.startswith("data: ")]
        assert "report" in events[-1], events
        public = events[-1]["report"]
        assert "synthesis" not in public and public["card_previews"]
        if staged:
            deadline = monotonic() + 8
            while monotonic() < deadline:
                paid = client.post(path + "/status", json=lookup).json()
                if paid["state"] == "paid":
                    break
                sleep(0.05)
            assert paid["state"] == "paid" and paid["order_reference"] == confirmed["order_reference"]
            assert [call["tarot_phase"] for call in prompts] == ["preview", "continuation"]
            assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
            return
        formal = wait_for_formal(store, report_id)
        paid = client.post(path + "/status", json=lookup).json()
        assert paid["amount"] == 3200 and formal["payload"] == public
        assert paid["order_reference"] == payment.json()["order_reference"] == confirmed["order_reference"]
        if report_conflict:
            assert formal["reading"] is None
            assert paid["state"] == "paid_report_failed" and paid["report_resolution"] == "manual_review"
            assert client.post(path, json=checkout).json()["order_reference"] == paid["order_reference"]
        else:
            assert paid["state"] == "paid" and paid["reading"] == formal["reading"]
            assert paid["reading"]["headline"] == public["summary"]
            assert [card["interpretation"][:len(text)] for card, text in
                    zip(paid["reading"]["cards"], public["card_previews"], strict=True)] == public["card_previews"]
        assert sum(call.get("stage") != "question_analysis" for call in prompts) == 1
        assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


def test_tarot_formal_schema_generates_the_opening_before_cards():
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = {"language": "zh", "include_synthesis": True, "spread": "relationship-assessment"}
    schema = writer.response_format(bundle)["json_schema"]["schema"]
    assert list(schema["properties"]) == schema["required"] == ["headline", "cards", "summary", "synthesis", "next_step", "guidance"]
    assert "headline → cards → summary → synthesis → next_step" in writer.prompt(bundle)


@pytest.mark.parametrize("invalid", [False, True])
def test_tarot_publishes_only_a_persisted_valid_headline_before_any_card(tarot_client, postgres_url, caplog, invalid):
    client, _, behavior = tarot_client
    caplog.set_level("INFO", logger="uvicorn.error.tarot_timing")
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    gate, processed = Event(), Event()
    behavior.update(headline_gate=gate, headline_processed=processed)
    if invalid:
        behavior["invalid_scalar_once"] = ("headline", "你一定会立刻得到自己想要的回答。")
    store = Storage(postgres_url)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(client.post, "/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
        try:
            assert processed.wait(5), "The model did not reach the card gate"
            deadline = monotonic() + 5
            while monotonic() < deadline:
                messages = [record.getMessage() for record in caplog.records]
                wanted = '"event":"headline_validation_finished"' if invalid else '"event":"first_content_sent"'
                if any(wanted in message for message in messages):
                    break
                sleep(0.01)
            else:
                pytest.fail("The independent progress consumer did not finish the opening")
            with store.connect() as db:
                row = db.execute("SELECT frozen_cards,payload,reading FROM tarot_report_previews WHERE report_id=%s",
                                 (draft["report_id"],)).fetchone()
            assert row["payload"] is row["reading"] is None
            assert row["frozen_cards"] == ({} if invalid else {"headline": COPIES["zh"][0]})
            timing = [json.loads(record.getMessage().removeprefix("tarot_timing ")) for record in caplog.records
                      if record.getMessage().startswith("tarot_timing ")]
            first = [event for event in timing if event["event"] == "first_content_sent"]
            assert bool(first) is not invalid
            if not invalid:
                assert first[0]["frame_type"] == "headline"
        finally:
            gate.set()
        response = future.result(timeout=8)
    assert response.status_code == 200
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[-1]["type"] == "result", response.text
    openings = [event for event in events if event["type"] == "headline"]
    assert events[-1]["report"]["summary"] == COPIES["zh"][0]
    if invalid:
        assert all(event["text"] == COPIES["zh"][0] for event in openings)
    else:
        assert openings == [events[0]] == [{"type": "headline", "text": COPIES["zh"][0]}]


def test_tarot_model_clients_reuse_connections_and_isolate_credentials(tarot_settings, monkeypatch):
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "*")
    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))

    async def check():
        async with readings.model_clients():
            async with readings.writer.model_client() as first:
                async with readings.writer.model_client() as second:
                    assert second is first and not first.is_closed
            assert not first.is_closed
            config = tarot_settings.providers[readings.writer.provider]
            tarot_settings.providers[readings.writer.provider] = replace(config, key="different-test-key")
            async with readings.writer.model_client() as other:
                assert other is not first
        assert first.is_closed and other.is_closed
        async with readings.writer.model_client() as independent:
            assert independent is not first
        assert independent.is_closed

    asyncio.run(check())


def test_tarot_shared_client_reuses_tcp_without_sharing_gateway_cookies(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "*")
    requests = []

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):
            requests.append((self.client_address, self.headers.get("cookie")))
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.send_header("Set-Cookie", "upstream-session=do-not-share; Path=/")
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    settings = Settings(providers={"qwen": ProviderConfig(key="test-key", base_url=f"http://127.0.0.1:{server.server_port}")})
    readings = TarotReadings(None, settings, asyncio.Semaphore(1))

    async def check():
        async with readings.model_clients():
            for _ in range(2):
                async with readings.writer.model_client() as client:
                    assert (await client.get(settings.providers["qwen"].base_url)).text == "ok"

    try:
        asyncio.run(check())
        assert len(requests) == 2 and requests[0][0] == requests[1][0]
        assert all(cookie is None for _, cookie in requests)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_tarot_openai_streams_return_tcp_to_pool_after_completion(postgres_url, monkeypatch):
    from backend.app.bazi_reports import BaziReports
    from backend.tests.test_tarot_pipeline import slot_bundle, slot_story

    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "*")
    clients = []
    raw = json.dumps(slot_story())

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            clients.append((self.client_address, self.headers.get("cookie")))
            if self.path == "/v1/responses":
                message = {"type": "message", "content": [{"type": "output_text", "text": raw}]}
                events = [{"type": "response.output_text.delta", "delta": raw},
                          {"type": "response.completed", "response": {"status": "completed", "output": [message]}}]
                data = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
            else:
                event = {"choices": [{"delta": {"content": raw}, "finish_reason": "stop"}]}
                data = f"data: {json.dumps(event)}\n\ndata: [DONE]\n\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Set-Cookie", "session=private; Path=/")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            payload = data.encode()
            self.wfile.write(f"{len(payload):x}\r\n".encode() + payload + b"\r\n0\r\n\r\n")

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    config = ProviderConfig("local-test-key", f"http://127.0.0.1:{server.server_port}/v1", "gpt-6.1-sol")
    settings = Settings(database_url=postgres_url, tarot_report_provider="openai", providers={"openai": config})
    readings = TarotReadings(Storage(postgres_url), settings, asyncio.Semaphore(1))

    async def exercise():
        async with readings.model_clients():
            for tier in ("ultrafast", "fast", "ultrafast"):
                story = await BaziReports.write(readings.writer, slot_bundle(), reasoning_effort="medium", service_tier=tier)
                assert story["headline"] == slot_story()["headline"]

    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        asyncio.run(exercise())
        assert len(clients) == 3 and len(set(clients)) == 1, clients
        assert all(cookie is None for _, cookie in clients)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_openai_stream_tail_is_bounded_and_preserves_cancellation():
    from backend.app.bazi_reports import finish_openai_stream

    async def exercise():
        started = asyncio.Event()

        async def stalled():
            yield ""
            started.set()
            await asyncio.Event().wait()

        async def disconnected():
            yield ""
            raise httpx.ReadError("upstream closed after completion")

        async def endless():
            for _ in range(4):
                yield ""
            pytest.fail("unexpected data should not be drained indefinitely")

        await finish_openai_stream(endless())
        await finish_openai_stream(disconnected())
        await asyncio.wait_for(finish_openai_stream(stalled()), timeout=1)
        started.clear()
        task = asyncio.create_task(finish_openai_stream(stalled()))
        await asyncio.wait_for(started.wait(), timeout=1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(exercise())


def test_tarot_shutdown_stops_ordinary_generations_before_closing_model_clients(tarot_settings, monkeypatch):
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "*")
    readings = TarotReadings(None, tarot_settings, asyncio.Semaphore(1))

    async def check():
        started, stopped = asyncio.Event(), asyncio.Event()
        async with readings.model_clients():
            async with readings.writer.model_client() as client:
                async def generation():
                    started.set()
                    try:
                        await asyncio.Event().wait()
                    finally:
                        assert not client.is_closed
                        stopped.set()

                task = asyncio.create_task(generation())
                readings.inflight["ordinary"] = (task, {}, set(), None)
                await started.wait()
                try:
                    await readings.stop_checkout_jobs()
                    assert stopped.is_set() and task.cancelled()
                finally:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
        assert client.is_closed

    asyncio.run(check())


def test_tarot_never_streams_an_opening_when_its_commit_fails(tarot_client, postgres_url, monkeypatch):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204

    def unavailable(*args, **kwargs):
        raise psycopg.OperationalError("Synthetic commit failure")

    monkeypatch.setattr(TarotReadings, "save_frozen_progress", unavailable)
    response = client.post("/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert len(events) == 1 and events[0]["type"] == "error"
    assert events[0]["code"] in {"tarot_report_recovering", "tarot_report_retry_exhausted"}
    with Storage(postgres_url).connect() as db:
        assert db.execute("SELECT frozen_cards FROM tarot_report_previews WHERE report_id=%s",
                          (draft["report_id"],)).fetchone()["frozen_cards"] == {}


def test_tarot_persists_validated_preview_and_reuses_it_after_restart(tarot_settings, tarot_transport):
    prompts, behavior = tarot_transport
    draft, request = staged_draw()
    report_id = request["draw_reference"]["report_id"]
    store = Storage(tarot_settings.database_url)
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1") as client:
        assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        behavior["writer_down"] = True
        assert client.post("/api/tarot/readings", json=request).status_code == 503
        with store.connect() as db:
            row = db.execute("SELECT payload,reading FROM tarot_report_previews WHERE report_id=%s",
                             (report_id,)).fetchone()
            assert row == {"payload": None, "reading": None}
        behavior["writer_down"] = False
        response = client.post("/api/tarot/readings", json=request)
        assert response.status_code == 200, response.text
        public = response.json()
        with store.connect() as db:
            assert db.execute("SELECT payload FROM tarot_report_previews WHERE report_id=%s",
                              (report_id,)).fetchone()["payload"] == public
    behavior["writer_down"] = True
    calls = len(prompts)
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1") as client:
        assert client.post("/api/tarot/readings", json=request).json() == public
        other = {**request, "draw_reference": {**request["draw_reference"], "request_key": "f" * 32}}
        assert client.post("/api/tarot/readings", json=other).status_code == 409
        legacy = {name: value for name, value in request.items() if name != "draw_reference"}
        assert client.post("/api/tarot/readings", json=legacy, headers={"X-Tarot-Preview-Id": report_id}).status_code == 409
    assert len(prompts) == calls


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_formal_tarot_records_terminal_failure_on_non_retryable_provider_error(tarot_client, postgres_url, caplog):
    client, _, behavior = tarot_client
    caplog.set_level("INFO", logger="uvicorn.error.tarot_timing")
    draft, request = staged_draw()
    report_id = draft["report_id"]
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    behavior["writer_status"] = 401
    assert client.post("/api/tarot/readings", json=request).status_code == 503
    store = Storage(postgres_url)
    formal = wait_for_formal(store, report_id)
    assert formal["failure_code"] == "tarot_report_generation_failed"
    assert formal["reading"] is None
    with store.connect() as db:
        assert db.execute("SELECT error_code,request_id FROM report_model_usage WHERE report_id=%s", (report_id,)).fetchall() == [
            {"error_code": "upstream_status_401", "request_id": "fixture-supplier-request"},
        ]
        assert not db.execute("SELECT 1 FROM bazi_reports WHERE cache_key LIKE %s", ("%:" + report_id,)).fetchone()
    events = [json.loads(record.message.removeprefix("tarot_timing ")) for record in caplog.records
              if record.name == "uvicorn.error.tarot_timing"]
    call, = [event for event in events if event["event"] == "model_call"]
    assert call["client_request_id"] == behavior["last_client_request_id"]
    assert call["supplier_request_id"] == "fixture-supplier-request"
    assert any(event["event"] == "model_slot_releasing" for event in events)


@pytest.mark.parametrize(("writer_status", "terminal_code"), [
    (503, "tarot_report_retry_exhausted"),
    (401, "tarot_report_generation_failed"),
])
def test_local_full_report_returns_persisted_failure_without_another_model_call(
        tarot_client, tarot_settings, postgres_url, writer_status, terminal_code):
    client, _, behavior = tarot_client
    tarot_settings.tarot_full_report_test = True
    draft, body = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    behavior["writer_status"] = writer_status
    path = "/api/tarot/readings?full_report_test=true"
    if writer_status == 503:
        first = client.post(path, json=body)
        assert first.status_code == 503 and first.json()["code"] == "upstream_unavailable"
    failed = client.post(path, json=body)
    assert failed.status_code == 409 and failed.json()["code"] == terminal_code
    store = Storage(postgres_url)
    assert wait_for_formal(store, draft["report_id"])["failure_code"] == terminal_code
    del behavior["writer_status"]
    repeated = client.post(path, json=body)
    assert repeated.status_code == 409 and repeated.json()["code"] == terminal_code
    with store.connect() as db:
        count = db.execute("SELECT count(*) AS n FROM report_model_usage WHERE report_id=%s",
                           (draft["report_id"],)).fetchone()["n"]
    assert count == (2 if writer_status == 503 else 1)


def test_formal_recovery_rechecks_capacity_after_looking_up_due_jobs(tarot_settings, monkeypatch):
    query_started = Event()
    query_ready = Event()

    def due_jobs(_active, _available):
        query_started.set()
        assert query_ready.wait(3)
        return [{"report_id": "MIRA-RECOVERY", "input_hash": "recovery"}]

    async def exercise():
        settings = replace(tarot_settings, life_generation_concurrency=1)
        service = TarotReadings(Storage(settings.database_url), settings, asyncio.Semaphore(1))
        monkeypatch.setattr(service, "due_formal_jobs", due_jobs)
        stop = asyncio.Event()
        foreground_done = asyncio.Event()
        worker = asyncio.create_task(service.recover_formal_jobs(stop))
        assert await asyncio.to_thread(query_started.wait, 3)
        foreground = asyncio.create_task(foreground_done.wait(), name=formal_report_job_key(("MIRA-NEW", "new")))
        service.inflight["foreground"] = foreground, {}, set(), None
        stop.set()
        query_ready.set()
        await asyncio.wait_for(worker, 3)
        foreground_done.set()
        await foreground
        assert not service.formal_recovery_tasks

    asyncio.run(exercise())


def test_formal_recovery_records_terminal_failure_when_saved_context_is_invalid(tarot_settings):
    async def exercise():
        store = Storage(tarot_settings.database_url)
        service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
        body = TarotOverviewRequest(question="测试问题", spread_id="single", language="zh", topic="general",
                                    cards=[{"id": 0, "reversed": False}])
        key = ("MIRA-INVALID-CONTEXT", service.preview_input_hash(body))
        service.formal_report(key, body=body, recovery_network="fixture")
        with store.connect() as db:
            db.execute("UPDATE tarot_report_previews SET report_context=%s WHERE report_id=%s AND input_hash=%s",
                       (Jsonb({"language": "invalid"}), *key))
        row, = service.due_formal_jobs([], 1)
        with pytest.raises(ValueError, match="validation errors"):
            await service.resume_formal(row)
        assert service.formal_report(key)["failure_code"] == "tarot_report_generation_failed"
        assert service.due_formal_jobs([], 1) == []

    asyncio.run(exercise())


def test_formal_tarot_freezes_stream_before_scalar_repair_and_joins_concurrent_reads(tarot_client, postgres_url, caplog):
    client, prompts, behavior = tarot_client
    caplog.set_level("INFO", logger="uvicorn.error.tarot_timing")
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    behavior["invalid_scalar_once"] = ("summary", "")

    def report():
        response = client.post("/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
        return response.headers["X-Tarot-Trace-Id"], [
            json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
        ]

    with ThreadPoolExecutor(2) as pool:
        streams = list(pool.map(lambda _: report(), range(2)))
    expected = [public_card_excerpt(text) for text in FULL_CARD_PROSE["zh"]]
    timing = [json.loads(message.removeprefix("tarot_timing ")) for record in caplog.records
              if (message := record.getMessage()).startswith("tarot_timing ")]
    for trace_id, events in streams:
        assert events[-1]["report"]["card_previews"] == expected
        assert all(event["text"] == expected[event["index"]] for event in events[:-1] if event["type"] == "card")
        assert events[0] == {"type": "headline", "text": COPIES["zh"][0]}
        request_event, = (event for event in timing if event.get("trace_id") == trace_id and event["event"] == "request_entered")
        first_frame, = (event for event in timing if event.get("trace_id") == trace_id and event["event"] == "first_content_sent")
        assert first_frame["report_id"] == request_event["report_id"] == draft["report_id"]
        assert first_frame["frame_type"] == events[0]["type"]
        assert first_frame["timestamp"] >= request_event["timestamp"]
    assert any(len(events) == 5 for _, events in streams)
    starts = [event for event in timing if event["event"] == "card_validation_started"]
    ends = [event for event in timing if event["event"] == "card_validation_finished"]
    assert [(event["card_index"], event["accepted"]) for event in ends] == [(1, True), (2, True), (3, True)]
    assert all(start["timestamp"] <= end["timestamp"] for start, end in zip(starts, ends, strict=True))
    row = wait_for_formal(Storage(postgres_url), request["draw_reference"]["report_id"])
    assert len(prompts) == 2 and prompts[-1]["correction"]["fields"] == {"summary": ["summary"]}
    assert [row["frozen_cards"][str(i)]["text"] for i in range(3)] == expected
    assert all(card["interpretation"].startswith(text) for card, text in zip(row["reading"]["cards"], expected, strict=True))


def wait_for_formal(store, report_id, *, timeout=6):
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        with store.connect() as db:
            row = db.execute("SELECT reading,payload,failure_code,frozen_cards FROM tarot_report_previews WHERE report_id=%s",
                             (report_id,)).fetchone()
        if row and (row["reading"] or row["failure_code"]):
            return row
        sleep(0.025)
    pytest.fail("The formal reading did not finish")


def test_formal_tarot_blocks_a_final_result_that_conflicts_with_persisted_stream(tarot_client, postgres_url, monkeypatch):
    client, prompts, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    write = TarotWriter.write

    async def changed(self, *args, **kwargs):
        story = await write(self, *args, **kwargs)
        story["cards"][0]["interpretation"] = "这张牌提示先试着对比不同的选择。"
        return story

    monkeypatch.setattr(TarotWriter, "write", changed)
    response = client.post("/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[0] == {"type": "headline", "text": COPIES["zh"][0]}
    assert events[1] == {"type": "card", "index": 0, "text": public_card_excerpt(FULL_CARD_PROSE["zh"][0])}
    public = events[-1]["report"]
    row = wait_for_formal(Storage(postgres_url), request["draw_reference"]["report_id"])
    assert row["reading"] is None and row["failure_code"] == "tarot_frozen_conflict"
    assert row["frozen_cards"]["0"]["text"] == events[1]["text"]
    assert row["payload"] == public == client.post("/api/tarot/readings", json=request).json()
    assert len(prompts) == 1


@pytest.mark.parametrize("preview_published", [True, False])
def test_formal_tarot_failed_repair_routes_paid_order_to_support(tarot_client, postgres_url, preview_published):
    client, prompts, behavior = tarot_client
    draft, request = staged_draw()
    reference = request["draw_reference"]
    report_id = reference["report_id"]
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    field, invalid = ("summary", "") if preview_published else ("headline", "长" * 161)
    behavior["invalid_scalar_once"] = (field, invalid)
    behavior["sentence_replacements"] = {field: invalid}
    result = client.post("/api/tarot/readings", json=request)
    store = Storage(postgres_url)
    formal = wait_for_formal(store, report_id)
    assert formal["failure_code"] == "tarot_frozen_review" and formal["reading"] is None
    if preview_published:
        assert result.status_code == 200
        assert formal["payload"] == result.json() == client.post("/api/tarot/readings", json=request).json()
    else:
        assert result.status_code == 409 and formal["payload"] is None
        assert result.json()["code"] == "tarot_frozen_review"
    assert len(prompts) == 2

    request_hash = store.hash(reference["request_key"])
    with store.connect() as db:
        db.execute("""
            INSERT INTO tarot_receipts (request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested)
            VALUES (%s,'T62814',%s,%s,%s,%s,%s,%s,true)
        """, (request_hash, report_id, request["question"], request["topic"], request["spread_id"], request["language"],
              Jsonb(request["cards"])))
        db.execute("""
            INSERT INTO life_card_payments(reference,network,merchant,amount,provider_order,sunlands_order,
                                           sunlands_gateway,sunlands_order_number,tarot_receipt_hash)
            VALUES ('fixture-order','fixture','fixture',3200,'fixture/confirmed',
                    '{"state":"CREATED","paymentStatus":"PAID"}','fixture','confirmed',%s)
        """, (request_hash,))
    lookup = {"report_id": report_id, "request_key": reference["request_key"]}
    for query in ("", "?retry_report=true"):
        paid = client.post("/api/tarot/payment/status" + query, json=lookup).json()
        assert paid["state"] == "paid_report_failed" and paid["report_resolution"] == "manual_review"
        assert paid["order_reference"] == "fixture-order" and "reading" not in paid
    assert len(prompts) == 2


def test_formal_tarot_rejects_all_stale_writes_after_connection_reuse(tarot_client, tarot_settings, postgres_url):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    body = TarotOverviewRequest.model_validate(request)
    service = TarotReadings(Storage(postgres_url), tarot_settings, asyncio.Semaphore(1))
    key = (body.draw_reference.report_id, service.preview_input_hash(body))
    job_key = formal_report_job_key(key)
    service.formal_report(key, body=body)
    old_connection, old_owner = service.lock_formal(job_key)
    try:
        assert service.claim_formal(old_owner)
        assert service.lock_formal(job_key) == (None, None)
        card = {**request["cards"][0], "interpretation": FULL_CARD_PROSE["zh"][0], "keyword": COPIES["zh"][3]}
        frozen = service.save_frozen_card(key, 0, card, owner=old_owner)
        old_connection.rollback()
        assert old_connection.execute("SELECT 1").fetchone() == (1,)
        with pytest.raises(FormalReportOwnershipLost):
            service.save_frozen_card(key, 1, card, owner=old_owner)
        connection, owner = service.lock_formal(job_key)
        try:
            assert service.claim_formal(owner)
            for action in (
                lambda: service.claim_formal(old_owner),
                lambda: service.save_frozen_headline(key, COPIES["zh"][0], owner=old_owner),
                lambda: service.save_frozen_card(key, 1, card, owner=old_owner),
                lambda: service.complete_formal(key, {}, owner=old_owner),
                lambda: service.save_formal_failure(key, "tarot_frozen_conflict", owner=old_owner),
            ):
                with pytest.raises(FormalReportOwnershipLost):
                    action()
            service.release_checkout(job_key, old_owner.lease)
            service.check_formal_owner(owner)
            row = service.formal_report(key)
            assert row["frozen_cards"] == {"0": frozen}
            assert row["reading"] is None and row["failure_code"] is None
        finally:
            connection.close()
    finally:
        old_connection.close()


@pytest.mark.parametrize("history", ["interrupted", "headline_only", "open_passage", "public_only", "missing"])
def test_formal_tarot_recovery_respects_existing_text(tarot_client, tarot_settings, postgres_url, history):
    client, prompts, behavior = tarot_client
    draft, request = staged_draw()
    body = TarotOverviewRequest.model_validate(request)
    report_id = body.draw_reference.report_id
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    store = Storage(postgres_url)
    service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
    key = (report_id, service.preview_input_hash(body))
    original = [public_card_excerpt(text) for text in FULL_CARD_PROSE["zh"]]
    if history in ("interrupted", "headline_only", "open_passage"):
        card = {**request["cards"][0], "interpretation": FULL_CARD_PROSE["zh"][0], "keyword": COPIES["zh"][3]}
        partial = history == "open_passage"
        if partial:
            opening = "牌面显示，下次沟通会推进。"
            full_text = opening + FULL_CARD_PROSE["zh"][0] + "尝试在回应前留出一晚，把最关心的条件想清楚。"
            behavior["first_card_once"] = full_text
            original[0] = public_card_excerpt(full_text)
            card = {**request["cards"][0], "interpretation": opening}
        service.formal_report(key, body=body)
        connection, owner = service.lock_formal(formal_report_job_key(key))
        try:
            assert service.claim_formal(owner)
            if history == "headline_only":
                service.save_frozen_headline(key, COPIES["zh"][0], owner=owner)
            elif partial:
                # Simulate a row saved before the streaming experiment was retired.
                old = {"0": {**freeze_card(card, opening), "partial": True}, "headline": COPIES["zh"][0]}
                with store.connect() as db:
                    db.execute("UPDATE tarot_report_previews SET frozen_cards=%s WHERE report_id=%s AND input_hash=%s",
                               (Jsonb(old), *key))
            else:
                service.save_frozen_card(key, 0, card, owner=owner)
        finally:
            connection.close()
    elif history == "public_only":
        with store.connect() as db:
            db.execute("INSERT INTO tarot_report_previews(report_id,input_hash,payload) VALUES (%s,%s,%s)",
                       (*key, Jsonb({"source": "word", "language": "zh", "summary": COPIES["zh"][0],
                                     "card_previews": original, "base_meanings": ["A", "B", "C"]})))
    else:
        with store.connect() as db:
            db.execute("INSERT INTO tarot_activity(id,visitor_hash,event,report_id,occurred_at,context) "
                       "VALUES(gen_random_uuid(),'server','generation_succeeded',%s,now(),'{}')", (report_id,))
    response = client.post("/api/tarot/readings", json=request,
                           headers={"Accept": "text/event-stream"} if history == "open_passage" else None)
    if history == "missing":
        assert response.status_code == 409 and response.json()["code"] == "tarot_report_source_missing"
        assert not prompts
        return
    assert response.status_code == 200, response.text
    if history == "open_passage":
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
        assert events[:2] == [{"type": "headline", "text": COPIES["zh"][0]},
                              {"type": "card_part", "index": 0, "text": opening}]
        assert events[-1]["report"]["summary"] == COPIES["zh"][0]
        assert events[-1]["report"]["card_previews"] == original
    else:
        assert response.json()["card_previews"] == original
    assert wait_for_formal(store, report_id)["reading"] is not None
    assert len(prompts) == 1
    if history == "interrupted":
        assert "card_1" not in prompts[0]["correction"]["fields"]
    elif history == "headline_only":
        correction = prompts[0]["correction"]
        assert json.loads(correction["draft"])["headline"] == COPIES["zh"][0]
        assert "headline" not in correction["fields"]
        assert {f"card_{index + 1}" for index in range(3)} <= correction["fields"].keys()
    elif history == "open_passage":
        resumed = json.loads(prompts[0]["correction"]["draft"])
        assert resumed["cards"]["card_1"]["interpretation"] == opening and resumed["headline"] == COPIES["zh"][0]
        assert "headline" not in prompts[0]["correction"]["fields"]
    else:
        assert prompts[0]["tarot_phase"] == "continuation"
        assert [card["interpretation"] for card in prompts[0]["frozen_preview"]["cards"]] == original


@pytest.mark.parametrize("tarot_settings", ["staged-doubao", "staged-openai"], indirect=True)
@pytest.mark.parametrize("fail_first", [False, True])
def test_tarot_staged_preview_survives_reads_and_paid_retry(tarot_client, postgres_url, fail_first, tarot_settings):
    client, prompts, behavior = tarot_client
    store = Storage(postgres_url)
    draft, request = staged_draw()
    reference = request["draw_reference"]
    report_id = reference["report_id"]
    lookup = {"request_key": "b" * 32, "report_id": report_id}
    receipt_hash = store.hash(lookup["request_key"])
    status = "/api/tarot/payment/status"

    def confirm_payment():
        with store.connect() as db:
            db.execute("""
                UPDATE life_card_payments SET provider_order='test/test-order', sunlands_gateway='test',
                    sunlands_order='{"state":"CREATED","paymentStatus":"PAID"}' WHERE tarot_receipt_hash=%s
            """, (receipt_hash,))
    registered = client.post("/api/tarot/draw-drafts", json=draft)
    assert registered.status_code == 204, registered.text
    behavior.update(tail_gate=Event(), tail_started=Event(), bad_tail=fail_first)
    try:
        result = client.post("/api/tarot/readings", json=request)
        assert result.status_code == 200, result.text
        preview = result.json()
        assert behavior["tail_started"].wait(5)
        with ThreadPoolExecutor(2) as pool:
            refreshed = list(pool.map(lambda _: client.post("/api/tarot/readings", json=request).json(), range(2)))
        assert refreshed == [preview, preview]
        assert [call["tarot_phase"] for call in prompts] == ["preview", "continuation"]
        with store.connect() as db:
            row = db.execute("SELECT staged_preview, staged_reading FROM tarot_draw_drafts WHERE report_id=%s",
                             (report_id,)).fetchone()
            frozen = row["staged_preview"]
            assert [card["interpretation"] for card in frozen["cards"]] == preview["card_previews"]
            assert [card["public_end"] for card in frozen["cards"]] == [len(text) for text in preview["card_previews"]]
            assert row["staged_reading"] is None
            # The payment fixture only sets the verified marker after the first status request.
            db.execute("""
                INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,
                                           checkout_requested,staged_draft_hash)
                VALUES (%s,'T23456',%s,%s,'general','short-term','zh',%s,TRUE,%s)
            """, (receipt_hash, report_id, request["question"], Jsonb(request["cards"]), store.hash(reference["request_key"])))
            db.execute("""
                INSERT INTO life_card_payments(reference,network,merchant,amount,sunlands_order,sunlands_order_number,
                                               tarot_receipt_hash)
                VALUES ('123456789012','test','test',3500,'{"state":"CREATED"}','test-order',%s)
            """, (receipt_hash,))
        unpaid = client.post(status, json=lookup).json()
        assert unpaid["state"] != "paid" and "reading" not in unpaid
        assert client.post(status, json={**lookup, "request_key": "c" * 32}).json() == {"state": "none"}
        if fail_first:
            confirm_payment()
            assert client.post(status, json=lookup).json()["state"] == "paid_generating"
    finally:
        behavior["tail_gate"].set()

    def wait_for(expected):
        deadline = monotonic() + 8
        while monotonic() < deadline:
            reply = client.post(status, json=lookup).json()
            if reply["state"] == expected:
                return reply
            sleep(0.05)
        pytest.fail(f"Expected {expected}, got {reply['state']}")

    if fail_first:
        assert "reading" not in wait_for("paid_report_failed")
        assert client.post("/api/tarot/readings", json=request).json() == preview
        assert len(prompts) == 3
        behavior["bad_tail"] = False
        client.post(status + "?retry_report=true", json=lookup).raise_for_status()
    else:
        deadline = monotonic() + 8
        reading = None
        while reading is None and monotonic() < deadline:
            with store.connect() as db:
                reading = db.execute("SELECT staged_reading FROM tarot_draw_drafts WHERE report_id=%s",
                                     (report_id,)).fetchone()["staged_reading"]
            sleep(0.05)
        assert reading is not None
        unpaid = client.post(status, json=lookup).json()
        assert unpaid["state"] == "pending" and "reading" not in unpaid
        confirm_payment()
    unlocked = wait_for("paid")
    assert unlocked["reading"]["headline"] == preview["summary"]
    assert tarot_public_text(unlocked["reading"], frozen=frozen) == {
        field: preview[field] for field in ("summary", "card_previews")
    }
    altered = {**unlocked["reading"], "cards": [dict(card) for card in unlocked["reading"]["cards"]]}
    altered["cards"][0]["interpretation"] = "先" + altered["cards"][0]["interpretation"][1:]
    with pytest.raises(InvalidBaziReport, match="tarot_frozen_projection"):
        tarot_public_text(altered, frozen=frozen)
    assert unlocked["reading"]["synthesis"] == SYNTHESES["zh"]
    assert [call["tarot_phase"] for call in prompts] == ["preview"] + ["continuation"] * (3 if fail_first else 1)
    if tarot_settings.tarot_report_provider == "openai":
        assert behavior["efforts"] == ["low"] + ["medium"] * (3 if fail_first else 1)
        assert tarot_settings.providers["openai"].reasoning_effort == "low"
    with store.connect() as db:
        row = db.execute("SELECT COUNT(*) AS total FROM life_card_payments WHERE tarot_receipt_hash=%s",
                         (receipt_hash,)).fetchone()
        assert row["total"] == 1


@pytest.mark.parametrize("tarot_settings", ["staged-doubao"], indirect=True)
@pytest.mark.parametrize("paid_legacy", [False, True])
def test_tarot_staged_recovery_resumes_saved_preview(tarot_settings, tarot_transport, postgres_url, paid_legacy):
    prompts, behavior = tarot_transport
    draft, request = staged_draw()
    report_id = request["draw_reference"]["report_id"]
    store = Storage(postgres_url)
    behavior.update(tail_gate=Event(), tail_started=Event())
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1") as first:
        assert first.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        preview = first.post("/api/tarot/readings", json=request)
        assert preview.is_success and behavior["tail_started"].wait(5)
    with store.connect() as db:
        assert db.execute("SELECT count(*) AS n FROM tarot_receipts").fetchone()["n"] == 0
        missing = db.execute("SELECT staged_preview,staged_reading,staged_failed FROM tarot_draw_drafts WHERE report_id=%s",
                             (report_id,)).fetchone()
        frozen = missing.pop("staged_preview")
        assert missing == {"staged_reading": None, "staged_failed": False}
        if paid_legacy:
            request_hash = store.hash("b" * 32)
            db.execute("""
                INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,
                                           checkout_requested,staged_draft_hash)
                VALUES (%s,'T24105',%s,%s,'general','short-term','zh',%s,TRUE,%s)
            """, (request_hash, report_id, request["question"], Jsonb(request["cards"]),
                  store.hash(request["draw_reference"]["request_key"])))
            db.execute("""
                INSERT INTO life_card_payments(reference,network,merchant,amount,sunlands_order,sunlands_order_number,
                                               sunlands_gateway,provider_order,tarot_receipt_hash)
                VALUES ('123456789012','test','test',3500,'{"state":"CREATED","paymentStatus":"PAID"}',
                        'test-order','test','test/test-order',%s)
            """, (request_hash,))
    if paid_legacy:
        tarot_settings.tarot_staged_test = False
    behavior["tail_gate"].set()
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1") as restarted:
        deadline = monotonic() + 8
        while monotonic() < deadline:
            with store.connect() as db:
                reading = db.execute("SELECT staged_reading FROM tarot_draw_drafts WHERE report_id=%s",
                                     (report_id,)).fetchone()["staged_reading"]
            if reading is not None:
                break
            sleep(0.05)
        assert reading is not None
        pending = preview.json()
        if paid_legacy:
            result = restarted.post("/api/tarot/payment/status", json={"report_id": report_id, "request_key": "b" * 32}).json()
            assert result["state"] == "paid"
            assert tarot_public_text(result["reading"], frozen=frozen) == {
                field: pending[field] for field in ("summary", "card_previews")
            }
        else:
            assert restarted.post("/api/tarot/readings", json=request).json() == pending
    assert [call["tarot_phase"] for call in prompts] == ["preview", "continuation", "continuation"]


def test_tarot_matches_main_intent_and_returns_fixed_position_names(tarot_client):
    client, prompts, behavior = tarot_client
    question = "我们目前算什么关系？"
    names = [{"zh": name, "th": th} for name, th in (
        ("你的看法", "มุมมองของคุณ"), ("对方态度", "ท่าทีของอีกฝ่าย"), ("关系走向", "แนวโน้มความสัมพันธ์"),
    )]
    options = {key: [{"zh": f"位置{i}", "th": f"ไพ่ใบที่ {i}"} for i in range(1, len(roles)+1)]
               for key, roles in PRODUCT_SPREADS.items()}
    options["relationship-assessment"] = names
    reason = {"zh": "这三张牌分别看看你们各自的看法和这段关系的走向",
              "th": "ไพ่สามใบช่วยดูมุมมองของทั้งสองคนและทิศทางของความสัมพันธ์"}
    behavior["plan"] = {
        "restated_question": "我们先看看你们现在算是什么关系？",
        "translated_question": "ตอนนี้ความสัมพันธ์ของคุณสองคนเป็นแบบไหน",
        "intent": "current_state", "spread_id": "relationship-assessment",
        "question_context": {"topic": "人际关系", "scope": {"people": ["我们"], "timeframe": "目前"}},
        "spread_reason": reason,
        "position_questions": [{"zh": f"这段来往的第{i}个具体观察点是什么？", "th": f"ควรสังเกตอะไรในข้อที่ {i}"} for i in range(1, 4)],
    }

    response = client.post("/api/tarot/question-analysis", json={
        "question": question, "language": "zh", "spread_options": options,
    })

    assert response.status_code == 200
    result = response.json()
    assert result["spread_id"] == "relationship-assessment"
    assert result["analysis"] == f"我们先看看你们现在算是什么关系。{reason['zh']}。带着这个问题抽牌吧。"
    assert result["plan"]["analysis"] == {
        "zh": result["analysis"],
        "th": f"มาลองดูด้วยกันว่าตอนนี้ความสัมพันธ์ของคุณสองคนเป็นแบบไหน {reason['th']} เก็บคำถามนี้ไว้ในใจแล้วเลือกไพ่ได้เลย",
    }
    assert result["plan"]["core_question"] == "你们现在算是什么关系"
    assert result["plan"]["intent"] == "current_state"
    assert result["plan"]["question_context"]["scope"] == {"people": ["我们"], "choices": [], "timeframe": "目前"}
    assert [position["name"] for position in result["plan"]["positions"]] == names
    assert set(prompts[0]["spread_roles"]) == set(PRODUCT_SPREADS)
    assert "spread_options" not in prompts[0]


@pytest.mark.parametrize(("question", "spread"), [
    ("未来三个月，感情会有什么变化？", "timeline"),
    ("未来三个月，我和前任还有复合机会吗？", "reunion"),
    ("อีกสามเดือนความสัมพันธ์ของฉันจะเปลี่ยนไปอย่างไร?", "timeline"),
    ("ความรักของฉันจะเปลี่ยนไปอย่างไรในอีกสามเดือน", "timeline"),
    ("我们适合长期在一起吗？", "relationship-assessment"),
    ("เราเหมาะจะคบกันในระยะยาวไหม?", "relationship-assessment"),
    ("เขายุ่งจริง ๆ หรือกำลังหลบหน้าฉัน?", "other-perspective"),
    ("ฉันกับแฟนเก่ายังมีโอกาสกลับมาคบกันไหม?", "reunion"),
    ("我们还有机会复合吗？", "reunion"),
    ("我和前任还有可能吗？", "reunion"),
    ("我该先开口，还是继续等？", "two-options"),
    ("ฉันควรเป็นฝ่ายเข้าหาต่อ หรือถอยออกมาหนึ่งก้าว?", "two-options"),
    ("我该继续这段关系，还是分手？", "breakup-choice"),
    ("ฉันควรคบต่อหรือเลิกกันดีคะ", "breakup-choice"),
    ("我在这份工作里为什么会这么累？", "triangle"),
    ("ฉันจะสอบผ่านไหมคะ?", "exam"),
    ("我能通过这次考试吗？", "exam"),
    ("未来三个月，我的工作会怎么发展？", "timeline"),
    ("พรุ่งนี้ดวงของฉันจะเป็นอย่างไรคะ", "short-term"),
    ("接下来两周，我的整体运势怎么样？", "short-term"),
    ("未来十年，我的整体运势怎么样？", None),
    ("我们目前算什么关系，我该等他还是相亲？", None),
    ("เราเหมาะจะคบกันในระยะยาวไหม หรือฉันควรไปเจอคนอื่น", None),
    ("未来三个月，感情会有什么变化？主要想问他为什么不回消息。", None),
    ("我不想复合，我只想知道为什么一直想起前任", None),
    ("我该先开口，还是继续等？也想看看能不能复合。", None),
    ("ฉันจะสอบผ่านไหมคะ หรือควรย้ายงาน", None),
])
def test_quick_tarot_spread_requires_an_unambiguous_full_question(question, spread):
    assert quick_tarot_spread(question) == spread


@pytest.mark.parametrize("question, language, expected", [
    ("เดือนนี้จะมีคนจองครบหกที่ไหม", "th", ("เดือนนี้",)),
    ("สัปดาห์นี้หรืออาทิตย์หน้า", "th", ("สัปดาห์นี้", "อาทิตย์หน้า")),
    ("ปีนี้จะมีงานใหม่ไหม", "th", ("ปีนี้",)),
    ("เดือนนี้ที่ผ่านมาเป็นอย่างไร", "th", ()),
    ("เดือนหน้าฉันจะได้เปลี่ยนกะไหม", "th", ("เดือนหน้า",)),
    ("周末见面后，他们会同意吗？", "zh", ("周末",)),
    ("上周末谈过了，下周末还会见吗？", "zh", ("下周末",)),
    ("上个周末见过面，这周会再见吗？", "zh", ("这周",)),
    ("每周末都加班，本周末会放假吗？", "zh", ("本周末",)),
    ("这个月内有机会吗？", "zh", ("这个月",)),
])
def test_explicit_calendar_windows(question, language, expected):
    assert future_timeframes(question, language) == expected


def test_paid_wait_does_not_cancel_or_start_checkout_jobs():
    async def exercise():
        readings = object.__new__(TarotReadings)
        event = asyncio.Event()
        job = asyncio.create_task(event.wait())
        readings.checkout_tasks = {"order": job}
        try:
            assert not await readings.wait_for_checkout("other", "report", staged=False)
            assert not await readings.wait_for_checkout("order", "report", staged=True)
            waiter = asyncio.create_task(readings.wait_for_checkout("order", "report", staged=False))
            await asyncio.sleep(0)
            waiter.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiter
            assert not job.done()
            assert not await readings.wait_for_checkout("order", "report", staged=False)
            assert not job.done()
            event.set()
            assert await readings.wait_for_checkout("order", "report", staged=False)
        finally:
            event.set()
            await job
    asyncio.run(exercise())


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_automatic_tarot_draw_reuses_the_pending_and_saved_plan(tarot_client, tarot_settings, postgres_url):
    client, prompts, behavior = tarot_client
    positions = [
        {"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"},
    ]
    reference = {"request_key": "2d" * 16, "revision": 1, "report_id": "MIRA-AUTO-TIMELINE"}
    body = {"question": "未来三个月，感情会有什么变化？", "language": "zh",
            "spread_options": {"timeline": positions}, "draw_reference": reference}
    behavior["plan"] = {
        "spread_id": "timeline", "intent": "trend",
        "restated_question": "你未来三个月的感情会怎么变",
        "translated_question": "ความรักของคุณในอีกสามเดือนจะเปลี่ยนอย่างไร",
        "question_context": {"topic": "感情"},
        "position_questions": [
            {"zh": "过去感情经历了什么", "th": "ที่ผ่านมาเกิดอะไรขึ้นกับความรัก"},
            {"zh": "感情现在走到哪一步", "th": "ตอนนี้ความรักอยู่ตรงไหน"},
            {"zh": "未来三个月感情会怎么变", "th": "ความรักจะเปลี่ยนอย่างไรในอีกสามเดือน"},
        ],
    }
    behavior["plan_gate"], behavior["plan_started"] = Event(), Event()
    endpoint = "/api/tarot/question-analysis"
    with TestClient(create_app(tarot_settings)) as other, ThreadPoolExecutor(max_workers=2) as executor:
        assert other.post(endpoint + "/status", json=body).json() == {"state": "missing"}
        first = executor.submit(client.post, endpoint, json=body, headers={"Accept": "text/event-stream"})
        try:
            assert behavior["plan_started"].wait(5)
            with Storage(postgres_url).connect() as db:
                frozen = db.execute("SELECT report_id, spread_id, question_plan FROM tarot_draw_drafts").fetchone()
            assert frozen == {"report_id": reference["report_id"], "spread_id": "timeline", "question_plan": None}
            assert other.post(endpoint + "/status", json=body).json() == {"state": "running", "spread_id": "timeline"}
            assert other.post(endpoint + "?retry=true", json=body).status_code == 409
            assert other.post(endpoint + "/status", json={**body, "question": "不同的问题"}).status_code == 409
            second = executor.submit(client.post, endpoint, json=body)
            changed = client.post(endpoint, json={**body, "question": "下个月工作怎么样？"})
            assert changed.status_code == 409
        finally:
            behavior["plan_gate"].set()
        original, duplicate = first.result(), second.result()

    assert original.status_code == duplicate.status_code == 200
    events = [json.loads(line.removeprefix("data: ")) for line in original.text.splitlines() if line.startswith("data: ")]
    assert events[0] == {"type": "spread", "spread_id": "timeline"}
    assert events[1] == {"type": "result", "analysis": duplicate.json()}
    result = duplicate.json()
    assert result["spread_id"] == "timeline"
    assert result["plan"]["question_context"]["scope"]["timeframe"] == "未来三个月"
    retry = client.post(endpoint, json=body)
    assert retry.json() == result and retry.headers["server-timing"] == "draft_reuse"
    with TestClient(create_app(tarot_settings)) as restarted:
        status = restarted.post(endpoint + "/status", json=body)
        assert status.json() == {"state": "ready", "result": result}
        assert status.headers["cache-control"] == "no-store"
    assert client.post(endpoint, json={**body, "question": "下个月工作怎么样？"}).status_code == 409
    assert len(prompts) == 1
    assert "draw_reference" not in prompts[0]
    assert prompts[0]["fixed_spread"] == "timeline" and set(prompts[0]["spread_roles"]) == {"timeline"}
    with Storage(postgres_url).connect() as db:
        rows = db.execute("""
            SELECT report_id, original_question, spread_id FROM tarot_draw_drafts
            """).fetchall()
    assert rows == [{"report_id": reference["report_id"], "original_question": body["question"], "spread_id": "timeline"}]


def test_tarot_plan_requires_confirmed_failure_before_retry(tarot_client, monkeypatch):
    client, _, _ = tarot_client
    calls = []

    async def writer(_self, bundle):
        calls.append(bundle["stage"])
        if len(calls) == 1:
            raise RuntimeError("fixture: original task cannot continue")
        raise HTTPException(503, "upstream_unavailable")

    monkeypatch.setattr("backend.app.tarot_readings.TarotQuestionAnalysisWriter.write", writer)
    positions = [{"zh": f"牌位{i}", "th": f"ตำแหน่ง {i}"} for i in range(1, 4)]
    body = {"question": "我的工作机会有什么变化？", "language": "zh", "spread_options": {"universal": positions},
            "draw_reference": {"request_key": "29" * 16, "revision": 1, "report_id": "MIRA-CONFIRMED-FAILURE"}}
    endpoint = "/api/tarot/question-analysis"
    assert client.post(endpoint + "?retry=true", json=body).status_code == 409
    assert not calls
    response = client.post(endpoint, json=body, headers={"Accept": "text/event-stream"})
    assert '"type": "error"' in response.text
    assert client.post(endpoint + "/status", json=body).json() == {"state": "failed"}
    assert client.post(endpoint, json=body).status_code == 409
    assert len(calls) == 1
    retry = client.post(endpoint + "?retry=true", json=body)
    assert retry.status_code == 200
    assert retry.json()["plan"]["source"] == "fallback"
    assert len(calls) == 2


@pytest.mark.parametrize("failure", ["ungrounded_scope", "timeout", "late_recommendation"])
def test_automatic_draw_keeps_the_saved_spread_through_report_generation(tarot_client, postgres_url, monkeypatch, failure):
    client, prompts, behavior = tarot_client
    monkeypatch.setattr("backend.app.tarot_readings.DRAW_SPREAD_WAIT_SECONDS", 0.05)
    analysis_timeout = 0.15 if failure == "timeout" else 2
    monkeypatch.setattr("backend.app.tarot_readings.DRAW_ANALYSIS_TIMEOUT_SECONDS", analysis_timeout)
    if failure in ("timeout", "late_recommendation"):
        behavior["plan_delay"] = 1 if failure == "timeout" else 0.3
    positions = [
        {"zh": "眼下能确认什么", "th": "ตอนนี้ยืนยันอะไรได้บ้าง"},
        {"zh": "哪项条件还需核对", "th": "เงื่อนไขไหนยังต้องตรวจสอบ"},
        {"zh": "接下来可以怎么做", "th": "จากนี้ลองทำอะไรได้บ้าง"},
    ]
    question = "新工作的通勤会影响家里安排，我该怎么权衡？"
    reference = {"request_key": "2f" * 16, "revision": 1, "report_id": "MIRA-RECOVER-DRAW"}
    behavior["plan"] = {
        "spread_id": "triangle", "intent": "choice", "restated_question": "你该怎么权衡通勤和家里安排",
        "translated_question": "คุณจะชั่งน้ำหนักเรื่องการเดินทางกับการจัดการที่บ้านอย่างไร",
        "question_context": {"scope": {"choices": ["辞职"]} if failure == "ungrounded_scope" else {}},
        "position_questions": positions,
    }
    body = {"question": question, "language": "zh", "spread_options": {"universal": positions, "triangle": positions},
            "draw_reference": reference}
    endpoint = "/api/tarot/question-analysis"
    stream = client.post(endpoint, json=body, headers={"Accept": "text/event-stream"})
    frames = [json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")]
    assert frames[0] == {"type": "spread", "spread_id": "universal"}
    assert frames[1]["type"] == "result"
    result = frames[1]["analysis"]
    assert result["spread_id"] == "universal"
    assert result["plan"]["source"] == ("model_context" if failure == "late_recommendation" else "fallback")
    assert client.post(endpoint, json=body).json() == result
    assert sum(p.get("stage") == "question_analysis" for p in prompts) == (2 if failure == "ungrounded_scope" else 1)
    cards = [{"id": card, "reversed": reverse} for card, reverse in [(11, True), (1, False), (20, True)]]
    report = client.post("/api/tarot/readings", json={
        "question": question, "spread_id": "universal", "language": "zh", "topic": "general",
        "draw_reference": reference, "cards": cards,
    })
    assert report.status_code == 200
    assert prompts[-1]["question"] == question
    assert prompts[-1]["core_question"] == result["plan"]["core_question"]
    assert ("question_context" in prompts[-1]) == (failure == "late_recommendation")
    with Storage(postgres_url).connect() as db:
        saved = db.execute("SELECT question_plan, drawn_cards FROM tarot_draw_drafts").fetchone()
    assert TarotQuestionPlan.model_validate(saved["question_plan"]).model_dump(exclude_none=True) == result["plan"]
    assert [(card["card_id"], card["reversed"]) for card in saved["drawn_cards"]] == [
        (card["id"], card["reversed"]) for card in cards
    ]


def test_tarot_open_work_question_retries_a_presumed_next_task(tarot_client):
    client, prompts, behavior = tarot_client
    question = "我的工作接下来可以从哪一步做起？"
    names = [{"zh": f"第 {i} 张", "th": f"ไพ่ใบที่ {i}"} for i in range(1, 4)]
    angles = [
        {"zh": "眼下可以先看清哪一件事？", "th": "ตอนนี้มีเรื่องไหนที่ควรมองให้ชัดก่อน"},
        {"zh": "哪一小步值得先做起来？", "th": "ก้าวเล็ก ๆ แบบไหนที่ควรลองทำก่อน"},
        {"zh": "做过之后怎么看要不要继续？", "th": "หลังจากลองแล้วจะดูอย่างไรว่าควรทำต่อไหม"},
    ]
    behavior["plan"] = {
        "restated_question": "你接下来的工作可以从哪一步做起",
        "translated_question": "คุณควรเริ่มงานจากขั้นตอนไหน",
        "intent": "action", "position_questions": angles,
        "question_context": {"topic": "工作", "scope": {"timeframe": "接下来"}},
        "spread_reason": {"zh": "三张牌可以帮你从三个角度想清楚怎样开始",
                          "th": "ไพ่สามใบช่วยมองจากสามมุมว่าจะเริ่มอย่างไร"},
    }
    assumed = {"zh": "你的技能如何匹配下一个关键任务？", "th": "ทักษะของคุณเหมาะกับงานสำคัญชิ้นถัดไปอย่างไร"}
    behavior["first_plan"] = {**behavior["plan"], "position_questions": [angles[0], assumed, angles[2]]}

    response = client.post("/api/tarot/question-analysis", json={
        "question": question, "language": "zh", "spread_id": "universal", "position_names": names,
    })

    assert response.status_code == 200 and len(prompts) == 2
    assert [position["question"] for position in response.json()["plan"]["positions"]] == angles


@pytest.mark.parametrize("omission", ["scope", "future_position", "repeated"])
def test_tarot_requires_explicit_timeframe_before_drawing(tarot_client, omission):
    client, prompts, behavior = tarot_client
    timeframe = "未来三个月"
    positions = [
        {"zh": "过去哪些经历影响了现在", "th": "ประสบการณ์ใดในอดีตที่ส่งผลถึงตอนนี้"},
        {"zh": "你现在的感情状态是什么样", "th": "สถานะความรักของคุณตอนนี้เป็นอย่างไร"},
        {"zh": f"{timeframe}的感情可能怎么变", "th": "ความรักจะเปลี่ยนไปอย่างไรในสามเดือนข้างหน้า"},
    ]
    valid = {
        "spread_id": "timeline", "intent": "trend",
        "restated_question": f"你{timeframe}的感情会有什么变化",
        "translated_question": "ความรักจะเปลี่ยนไปอย่างไรในสามเดือนข้างหน้า",
        "question_context": {"topic": "感情", "scope": {"timeframe": timeframe}},
        "spread_reason": {"zh": "按过去、现在和未来看感情变化", "th": "ดูความรักผ่านอดีต ปัจจุบัน และอนาคต"},
        "position_questions": positions,
    }
    if omission == "scope":
        invalid = {**valid, "question_context": {"topic": "感情", "scope": {}}}
    else:
        untimed = {**positions[-1], "zh": "接下来的感情可能怎么变"}
        invalid = {**valid, "position_questions": [*positions[:-1], untimed]}
    behavior["first_plan"] = invalid
    behavior["plan"] = invalid if omission == "repeated" else valid

    body = {
        "question": f"{timeframe}，感情会有什么变化？",
        "language": "zh",
        "spread_options": {"timeline": [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]},
    }
    response = client.post("/api/tarot/question-analysis", json=body)

    assert len(prompts) == 2
    assert response.status_code == 200
    result = response.json()
    assert result["spread_id"] == "timeline"
    if omission == "repeated":
        # The planner rejects the invalid answer twice, then the endpoint keeps the original question.
        with pytest.raises(InvalidBaziReport, match="tarot_question_plan_missing_timeframe"):
            TarotQuestionAnalysisWriter.validate(json.dumps(invalid), body)
        fallback = result["plan"]
        assert fallback["source"] == "fallback"
        assert fallback["core_question"] == body["question"]
        assert "question_context" not in fallback
        assert [pos["name"]["zh"] for pos in fallback["positions"]] == ["过去", "现在", "未来"]
        assert fallback["positions"][-1]["question"] != untimed
        return
    assert result["plan"]["question_context"]["scope"]["timeframe"] == timeframe
    assert result["plan"]["positions"][-1]["question"] == positions[-1]


@pytest.mark.parametrize("question", ["", "这件事我接下来该怎么做？"])
def test_tarot_draw_first_saves_angles_and_binds_actual_cards(tarot_client, postgres_url, question):
    client, prompts, behavior = tarot_client
    cards = [{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}]
    angles = [
        {"zh": "判断的标准", "th": "เกณฑ์ที่ใช้ตัดสินใจ"},
        {"zh": "现有的资源", "th": "ทรัพยากรที่มีตอนนี้"},
        {"zh": "过往的经验", "th": "ประสบการณ์ที่ผ่านมา"},
    ]
    if not question:
        behavior["focus"] = angles
        focus = client.post("/api/tarot/spread-focus", json={"question": "", "language": "zh", "cards": cards})
        assert focus.status_code == 200 and focus.json()["positions"] == angles
        assert [card["meaning"] for card in prompts[0]["cards"]] == [
            WORD_CARD_MEANINGS["zh"][card["id"]][card["reversed"]] for card in cards
        ]
    draft = {"request_key": "1" * 32, "revision": 1, "original_question": "", "background": "", "spread_id": "universal"}
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    reference = {"request_key": draft["request_key"], "revision": 2, "report_id": "MIRA-DRAW-FIRST-TEST"}
    plan = {"core_question": question or None, "intent": "action" if question else None,
            "analysis": {"zh": COPIES["zh"][1], "th": COPIES["th"][1]},
            "positions": [{"sequence": i, "name": angle, "question": angle} for i, angle in enumerate(angles, 1)]}
    spoken_questions = [angle["zh"] for angle in angles]
    if question:
        plan["positions"][1]["question"] = {
            "zh": "你的技能如何匹配下一个关键任务？", "th": "ทักษะของคุณเหมาะกับงานสำคัญชิ้นต่อไปอย่างไร?",
        }
        spoken_questions[1] = plan["positions"][1]["question"]["zh"]
    record = {**draft, **reference, "reading_question": question, "original_question": question,
              "question_plan": plan, "drawn_cards": cards}
    assert client.post("/api/tarot/draw-drafts", json=record).status_code == 204
    assert client.post("/api/tarot/draw-drafts", json=record).status_code == 204
    assert client.post("/api/tarot/draw-drafts", json={**record, "drawn_cards": cards[::-1]}).status_code == 409
    args = {"question": question, "spread_id": "universal", "language": "zh", "topic": "general",
            "draw_reference": reference, "cards": cards}
    assert client.post("/api/tarot/readings", json={**args, "cards": cards[::-1]}).status_code == 409
    stream = client.post("/api/tarot/readings", json=args, headers={"Accept": "text/event-stream"})
    assert stream.status_code == 200
    frames = [json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")]
    excerpts = [public_card_excerpt(text) for text in FULL_CARD_PROSE["zh"]]
    assert frames[:-1] == [{"type": "headline", "text": COPIES["zh"][0]},
                          *[{"type": "card", "index": index, "text": text} for index, text in enumerate(excerpts)]]
    assert frames[-1]["type"] == "result" and frames[-1]["report"]["card_previews"] == excerpts
    assert set(frames[-1]["report"]) == {"source", "language", "summary", "base_meanings", "card_previews"}
    assert prompts[-1]["core_question"] == plan["core_question"]
    assert prompts[-1]["include_synthesis"] is True
    assert "question_analysis" not in prompts[-1]
    assert [card["position_question"] for card in prompts[-1]["cards"]] == spoken_questions
    with Storage(postgres_url).connect() as db:
        result = db.execute("SELECT question_plan, drawn_cards FROM tarot_draw_drafts WHERE report_id=%s",
                            (reference["report_id"],)).fetchone()
    assert result["question_plan"] == plan
    assert result["drawn_cards"] == [{"sequence": i, "card_id": card["id"], "reversed": card["reversed"]}
                                    for i, card in enumerate(cards, 1)]


@pytest.mark.parametrize(("spread", "language", "count"), [
    ("single", "zh", 1), ("relationship", "th", 3), ("decision", "zh", 5),
])
def test_tarot_uses_original_order_orientation_and_question(tarot_client, spread, language, count):
    client, prompts, _ = tarot_client
    question = {"zh": "我该继续这份工作，还是接受新的机会？",
                "th": "ฉันควรอยู่ที่เดิมหรือเปิดใจรับโอกาสใหม่"}[language]
    choices = [{"id": card_id, "reversed": index % 2 == 0}
               for index, card_id in enumerate(list(CARD_IDS.values())[:count])]
    request = {"question": question, "spread_id": spread, "language": language, "topic": "work", "cards": choices}
    assert client.get("/api/tarot/status").json() == {"enabled": True}
    response = client.post("/api/tarot/readings", json=request)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    report = response.json()
    meanings = [WORD_CARD_MEANINGS[language][card["id"]][card["reversed"]] for card in choices]
    assert report == {"source": "word", "language": language, "summary": COPIES[language][1],
                      "base_meanings": meanings,
                      "card_previews": [expected_card_prose(language, card["reversed"]) for card in choices]}
    assert len(prompts) == 1 and prompts[0]["question"] == question
    assert prompts[0]["core_question"] == question
    assert prompts[0]["include_synthesis"] is False
    assert [{"id": card["id"], "reversed": card["reversed"]} for card in prompts[0]["cards"]] == choices
    assert [card["meaning"] for card in prompts[0]["cards"]] == meanings
    assert len({card["position"] for card in prompts[0]["cards"]}) == count
    assert client.post("/api/tarot/readings", json=request).json() == report
    assert len(prompts) == 1


def test_tarot_rejects_mismatched_cards_and_upstream_failures(tarot_client):
    client, prompts, behavior = tarot_client
    body = {"question": "眼前这件事我可以做什么？", "spread_id": "single", "language": "zh",
            "topic": "general", "cards": [{"id": 0, "reversed": False}]}
    for invalid in (
        {**body, "cards": [{"id": 22, "reversed": False}]},
        {**body, "cards": [{"id": 0, "reversed": "false"}]},
        {**body, "spread_id": "relationship", "cards": body["cards"] * 3},
    ):
        assert client.post("/api/tarot/readings", json=invalid).status_code == 422
    assert not prompts

    behavior["wrong_orientation"] = True
    wrong = client.post("/api/tarot/readings", json=body)
    assert wrong.status_code == 503 and "cards" not in wrong.json()
    behavior.clear()
    behavior["writer_down"] = True
    down = client.post("/api/tarot/readings", json={**body, "cards": [{"id": 8, "reversed": False}]})
    assert down.status_code == 503 and down.json()["code"] == "upstream_unavailable"
    assert len(prompts) == 1


@pytest.mark.parametrize("tarot_settings", ["qwen3.7-plus"], indirect=True)
def test_tarot_repairs_wrong_language_and_jargon_without_changing_cards(tarot_client):
    client, prompts, behavior = tarot_client
    body = {"question": "眼前这件事我可以做什么？", "spread_id": "single", "language": "zh",
            "topic": "general", "cards": [{"id": 0, "reversed": True}]}
    behavior["wrong_language_once"] = True
    behavior["jargon_once"] = True
    behavior["missing_card_action_once"] = True
    repaired = client.post("/api/tarot/readings", json=body)
    assert repaired.json() == {"source": "word", "language": "zh", "summary": COPIES["zh"][1],
                               "base_meanings": [WORD_CARD_MEANINGS["zh"][0][True]],
                               "card_previews": [expected_card_prose("zh", True)]}
    assert len(prompts) == 2
    repair = prompts[1].pop("correction")
    assert repair["fields"] == {
        "summary": ["summary"],
        "card_1_interpretation": ["cards", 0, "interpretation"],
        "card_1_action": ["cards", 0, "action"],
    }
    draft = json.loads(repair["draft"])
    assert draft == {"summary": None, "cards": [{"id": 0, "reversed": True, "position_signal": POSITION_SIGNALS["zh"][True],
                                                 "interpretation": None, "action": None}]}
    assert behavior["models"] == ["qwen3.7-flash", "qwen3.7-plus"]
    assert "Simplified Chinese" in prompts[1].pop("writing_rules") and prompts[0] == prompts[1]

    behavior["wrong_language"] = True
    rejected = client.post("/api/tarot/readings", json={**body, "question": "我该怎么做下一步？"})
    assert rejected.status_code == 503 and rejected.json()["code"] == "upstream_unavailable"
    assert len(prompts) == 4


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
@pytest.mark.parametrize("alias,status", [("typo", 200), ("duplicate", 503)])
def test_tarot_preview_handles_only_unambiguous_interpretation_key(tarot_client, alias, status):
    client, prompts, behavior = tarot_client
    behavior["preview_interpretation_alias"] = alias
    body = {"question": "眼前这件事我可以做什么？", "spread_id": "single", "language": "zh",
            "topic": "general", "cards": [{"id": 0, "reversed": True}]}
    response = client.post("/api/tarot/readings", json=body)
    assert response.status_code == status
    if status == 200:
        assert response.json()["card_previews"] == [expected_card_prose("zh", True)]
    assert len(prompts) == 1


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_tarot_preview_repair_states_existing_position_signal_limits(tarot_client):
    client, prompts, behavior = tarot_client
    behavior["header_only_signal_once"] = True
    body = {"question": "眼前这件事我可以做什么？", "spread_id": "single", "language": "zh",
            "topic": "general", "cards": [{"id": 0, "reversed": True}]}
    response = client.post("/api/tarot/readings", json=body)
    assert response.status_code == 200 and len(prompts) == 2
    feedback, = prompts[1]["correction"]["field_errors"]
    assert "8 to 200 characters" in feedback and "你将" in feedback


def test_tarot_direct_reading_streams_completed_sentences():
    card = {"id": CARD_IDS["world"], "reversed": False}
    bundle = {"language": "zh", "question": "我最近顺利吗？", "include_synthesis": False,
              "cards": [{**card, "meaning": WORD_CARD_MEANINGS["zh"][card["id"]][False]}]}
    _, summary, step, _, _, _ = COPIES["zh"]
    signal = POSITION_SIGNALS["zh"][False]
    reading = {**card, "position_signal": signal, "action": step,
               "interpretation": "如果你惦记的事只差最后确认，接下来就会有进展。"}
    story = {"summary": summary, "cards": [reading]}
    with pytest.raises(InvalidBaziReport) as error:
        TarotWriter.validate(json.dumps(story), bundle)
    assert error.value.repair_fields == {"card_1_interpretation": ("cards", 0, "interpretation")}

    reading["interpretation"] = "这张牌的基础牌义是阶段的完成与新的开始。"
    with pytest.raises(InvalidBaziReport) as error:
        TarotWriter.validate(json.dumps(story), bundle)
    assert error.value.repair_fields == {"card_1_interpretation": ("cards", 0, "interpretation")}

    first_sentence = "进展主要体现在收好手头这一段。"
    reading["interpretation"] = first_sentence + "眼下最值得确认的是仍悬着的那个细节。"
    prefix = '{"cards": [' + json.dumps({**card, "position_signal": signal}, ensure_ascii=False)[:-1]
    updates = []
    published = {}
    publish_card_interpretations(prefix, bundle, published, lambda i, text: updates.append((i, text)))
    publish_card_interpretations(prefix + ', "interpretation": "' + first_sentence + "眼下最值得", bundle, published,
                                 lambda i, text: updates.append((i, text)))
    assert updates == [(0, signal), (0, signal + first_sentence)]
    assert TarotWriter.validate(json.dumps(story), bundle)["cards"][0]["interpretation"] == signal + reading["interpretation"] + step


def test_tarot_full_stream_only_publishes_valid_closed_card_excerpts():
    choices = [{"id": card_id, "reversed": False} for card_id in (21, 0, 8)]
    bundle = {"language": "zh", "question": "我想了解这件事。", "topic": "general", "cards": [
        {**card, "meaning": WORD_CARD_MEANINGS["zh"][card["id"]][False]} for card in choices
    ]}
    stories = [{**card, "keyword": "选择", "interpretation": text}
               for card, text in zip(choices, FULL_CARD_PROSE["zh"], strict=True)]
    stories[1]["reversed"] = True
    stories[2]["interpretation"] = "你们去年搬家了，这让你需要重新考虑下一步。"
    raw = '{"summary":"看看下一步怎么安排。","cards":['
    first_card = json.dumps(stories[0], ensure_ascii=False)
    checked, events = set(), []

    def receive(index, text):
        events.append((index, text))

    publish_full_card_excerpts(raw + first_card[:-1], bundle, checked, receive)
    assert not events
    publish_full_card_excerpts(raw + first_card, bundle, checked, receive)
    publish_full_card_excerpts(raw + ','.join(json.dumps(card, ensure_ascii=False) for card in stories), bundle, checked, receive)
    assert events == [(0, public_card_excerpt(FULL_CARD_PROSE["zh"][0]))]


def test_tarot_schema_diagnostics_do_not_emit_unknown_keys_or_values():
    captured = []
    token = report_timing_context.set(lambda event, **data: captured.append((event, data)))
    try:
        raw = json.dumps({"private question": "private answer"})
        with pytest.raises(InvalidBaziReport, match="tarot_structure"):
            TarotWriter.validate(raw, {"include_synthesis": True})
    finally:
        report_timing_context.reset(token)
    schema, = [data for event, data in captured if event == "schema_rejected"]
    assert {"field": "cards", "type": "missing"} in schema["issues"]
    assert {"field": "unknown", "type": "extra_forbidden"} in schema["issues"]
    assert "private" not in json.dumps(captured)


def test_tarot_refresh_replays_and_continues_the_same_preview(monkeypatch):
    async def read_after_refresh():
        settings = Settings(providers={"qwen": ProviderConfig(key="test-key", base_url="https://writer.example/v1", model="test")})
        readings = TarotReadings(None, settings, asyncio.Semaphore(1))
        body = TarotOverviewRequest(question="最近这件事该怎么处理？", spread_id="single", language="zh", topic="general",
                                   cards=[{"id": 21, "reversed": False}])
        started, replayed, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()
        calls, previous, refreshed = [], [], []
        opening = "正位提醒你先处理还没有收尾的环节。"
        complete = opening + "把仍在等确认的那件事列出来。"

        async def generate(body, network, key, plan, *, on_card):
            calls.append(key)
            on_card(0, opening)
            started.set()
            await finish.wait()
            on_card(0, complete)
            return {"summary": opening}

        def after_refresh(index, text):
            refreshed.append((index, text))
            replayed.set()

        monkeypatch.setattr(readings, "generate", generate)
        async with asyncio.timeout(2):
            first = asyncio.create_task(readings.read(body, "test", on_card=lambda i, text: previous.append((i, text))))
            await started.wait()
            second = asyncio.create_task(readings.read(body, "test", on_card=after_refresh))
            await replayed.wait()
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
            finish.set()
            assert await second == {"summary": opening}
        assert len(calls) == 1
        assert previous == [(0, opening)]
        assert refreshed == [(0, opening), (0, complete)]

    asyncio.run(read_after_refresh())


@pytest.mark.parametrize(("language", "summary", "interpretation", "closing", "evidence", "timeframe"), [
    ("zh", "未来一个月，牌面更偏向有复试消息，离 offer 还有一步。", FULL_CARD_PROSE["zh"][2],
     "能不能问到具体入职时间，会比一句客套话更有用。", "我已面试过", "未来一个月"),
    ("th", "เดือนหน้าไพ่บอกว่ามีโอกาสได้คุยต่อ แต่ยังไม่น่าจะได้ข้อสรุป", FULL_CARD_PROSE["th"][2],
     "ดูว่าอีกฝ่ายเสนอวันเริ่มงานหรือยัง เพราะนั่นเป็นจุดที่เรื่องจะเดินต่อจริง", "ฉันสัมภาษณ์แล้ว", "เดือนหน้า"),
])
def test_full_tarot_keeps_natural_conditions_and_supplied_timeframe(
    language, summary, interpretation, closing, evidence, timeframe,
):
    card = {"id": CARD_IDS["world"], "reversed": False}
    bundle = {"language": language, "include_synthesis": True, "required_timeframe": timeframe,
              "background": evidence, "question": "未来一个月能拿到 offer 吗？" if language == "zh" else "เดือนหน้าได้งานไหม",
              "cards": [{**card, "meaning": WORD_CARD_MEANINGS[language][card["id"]][False]}]}
    story = {"summary": COPIES[language][1], "headline": summary, "next_step": FULL_NEXT_STEP[language],
             "cards": [{**card, "interpretation": interpretation, "keyword": COPIES[language][3]}],
             "synthesis": [closing], "guidance": GUIDANCE[language]}

    result = TarotWriter.validate(json.dumps(story), bundle)
    assert result["headline"] == summary
    assert result["summary"] == story["summary"]
    assert result["synthesis"] == [closing]
    assert result["cards"][0]["interpretation"] == interpretation
    assert result["next_step"] == story["next_step"]
    assert result["cards"][0]["keyword"] == story["cards"][0]["keyword"]

    wrong_card = [{**story["cards"][0], "reversed": True}]
    with pytest.raises(InvalidBaziReport, match="tarot_cards"):
        TarotWriter.validate(json.dumps({**story, "cards": wrong_card}), bundle)
    for invalid in (
        {"headline": summary.replace(timeframe, "")},
        {"synthesis": [interpretation]},
        {"cards": [{**story["cards"][0], "interpretation": interpretation.rstrip("。") + "？"}]},
    ):
        with pytest.raises(InvalidBaziReport, match="tarot_prose"):
            TarotWriter.validate(json.dumps({**story, **invalid}), bundle)

    if language == "zh":
        ungrounded = {**bundle, "background": "", "question_context": {"scope": {}}}
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as failure:
            TarotWriter.validate(json.dumps({**story, "synthesis": ["过去你每次面试后都接到了同一位主管的电话。"]}), ungrounded)
        assert failure.value.repair_fields == {"synthesis_1_sentence_1": ("synthesis", 0)}
    else:
        three_months = {**bundle, "required_timeframe": "ในอีกสามเดือนข้างหน้า"}
        numeric_headline = "ภายใน 3 เดือนข้างหน้า เรื่องงานจะคืบหน้าแต่น่าจะยังไม่ตกลงกัน"
        assert TarotWriter.validate(json.dumps({**story, "headline": numeric_headline}), three_months)["headline"] == numeric_headline
        with pytest.raises(InvalidBaziReport, match="tarot_prose"):
            TarotWriter.validate(json.dumps({**story, "headline": numeric_headline.replace("3", "4")}), three_months)


@pytest.mark.parametrize(("language", "background", "line", "accepted"), [
    ("zh", "", "不少人会处在继续等和先做点什么的两难里，拖得久了连一句问候都难发出去。", True),
    ("zh", "", "想主动，又怕一开口就尴尬。翻聊天记录的时候，越是想从一句话里找答案，越容易犹豫。", True),
    ("zh", "", "两个人吵了一架以后，关系很难一下子回温。", True),
    ("zh", "", "有人和前任见了两次面才发现，还是各过各的日子比较自在。", True),
    ("zh", "", "如果你们上周五分手了，见面会是一次试着把话说开的机会。", True),
    ("zh", "", "接下来一个月，有机会收到一条很普通的问候。聊得顺的话，见上一面也在意料之中。", True),
    ("zh", "", "你可以先发一条简单的问候消息，看看这个话题能不能自然地接下去。", True),
    ("zh", "", "过去你可能有过几次小互动，比如偶然多聊了一会儿，以为不会有下文便没在意。", True),
    ("zh", "", "你有过几次接触，比如和对方聊了半小时，却总当成是碰巧。", False),
    ("zh", "", "你那会儿只盯着结果，偶尔约成的一次饭后散步也被你忘了。", False),
    ("zh", "", "之前你的感情进展一直偏慢，有些暖意比如对方找你聊了两句日常，转头就被你忘了。", False),
    ("zh", "", "之前那段时间，你们相处得很自然，比如下班顺路走了一段，这些细节后来很容易被忽略。", False),
    ("zh", "我们下班顺路走了一段。", "之前那段时间，你们相处得很自然，比如下班顺路走了一段。", True),
    ("zh", "", "可以想象，一个小小的机会，比如对方找你聊了两句日常，未必马上改变两人的距离。", True),
    ("zh", "我和前任上周聊过近况。", "你只看得见自己的犹豫，他也在私下翻你们以前的聊天记录。", False),
    ("zh", "我和前任上周聊过近况。", "你总忍不住翻以前的聊天记录，想再看看对方关心过哪些事。", False),
    ("zh", "", "接下来可能再聊上几句。你上周给前任打了三个电话。", False),
    ("zh", "", "你可能会犹豫，但事实上你昨天已经发了三条消息。", False),
    ("zh", "我们上周五分手了。", "你们上周分手了。", True),
    ("zh", "我们上周五分手了。", "上个月，你们分手了。", False),
    ("zh", "上周五我们分手了吗？", "你们上周五分手了。", False),
    ("zh", "分开是因为工作调动，两人都没第三者。", "你们已经分手了，过去两人之间也没有第三者。", True),
    ("zh", "两人都没第三者。", "当时有第三者介入。", False),
    ("zh", "我还没有面试。", "你已经面试过了。", False),
    ("zh", "", "想直接把和前任的难题讲清楚再复合，这只是一种念头。", True),
    ("zh", "", "眼下更值得把话说开，而不是急着确认复合身份。", True),
    ("zh", "我们去年分手了。", "你还没有从分手的状态走出来。", True),
    ("zh", "", "可以提起你们过去常去的那家咖啡馆，接着听听对方想聊什么。", False),
    ("zh", "我们以前常去的那家咖啡馆已经关门了。", "你们以前常去的那家咖啡馆是两人曾有的交集。", True),
    ("zh", "对方上周问过近况。", "你可以聊一聊日常，比如问问他之前提到过的那个新团队最近怎么样。", False),
    ("th", "", "ถ้าคุณเคยส่งข้อความไปแล้ว ความลังเลว่าจะทักอีกครั้งก็เข้าใจได้", True),
    ("th", "", "เมื่อวานคุณส่งข้อความไปสามครั้งแล้ว", False),
])
def test_full_tarot_distinguishes_assertions_from_reading(language, background, line, accepted):
    card = {"id": CARD_IDS["world"], "reversed": False}
    bundle = {"language": language, "include_synthesis": True, "background": background,
              "cards": [{**card, "position": "present", "meaning": WORD_CARD_MEANINGS[language][card["id"]][False]}]}
    headline, summary, _, keyword, _, _ = COPIES[language]
    story = {"headline": headline, "summary": summary, "synthesis": SYNTHESES[language],
             "next_step": FULL_NEXT_STEP[language], "guidance": GUIDANCE[language],
             "cards": [{**card, "interpretation": line, "keyword": keyword}]}
    if accepted:
        assert TarotWriter.validate(json.dumps(story), bundle)["cards"][0]["interpretation"] == line
    else:
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as failure:
            TarotWriter.validate(json.dumps(story), bundle)
        assert list(failure.value.repair_fields.values()) == [("cards", 0, "interpretation")]
        issue = failure.value.diagnostic_issues[0]
        assert issue["field"] == "cards.0.interpretation" and issue["sentence"] >= 1
        assert issue["type"] in ("unsupported_fact", "unsupported_counterpart")
        assert line not in json.dumps(issue, ensure_ascii=False)


@pytest.mark.parametrize(("question", "background", "line", "accepted"), [
    ("ความรักช่วงนี้เป็นอย่างไร", "", "ความต้องการของทั้งสองฝ่ายยังต่างกันและตกลงกันยาก", False),
    ("ความรักช่วงนี้เป็นอย่างไร", "", "ลองคุยกับคนที่คุณเกี่ยวข้องเรื่องเวลาและความชัดเจนดู", False),
    ("ความรักช่วงนี้เป็นอย่างไร", "", "คุณกับอีกฝ่ายยังไปคนละทาง ลองคุยกับคนที่คุณกำลังคบหาเรื่องขอบเขต", False),
    ("ความรักช่วงนี้เป็นอย่างไร", "ฉันโสดและไม่มีแฟน", "ความต้องการของทั้งสองฝ่ายยังต่างกันและตกลงกันยาก", False),
    ("ความรักช่วงนี้เป็นอย่างไร", "", "ถ้าได้เจอใครจากกลุ่มกิจกรรม ให้สังเกตว่าความต้องการของทั้งสองฝ่ายตรงกันไหม", True),
    ("ความสัมพันธ์ของฉันกับเขาจะไปทางไหน", "", "ความต้องการของทั้งสองฝ่ายยังต่างกันและตกลงกันยาก", True),
])
def test_tarot_requires_a_real_or_introduced_romantic_counterpart(question, background, line, accepted):
    card = {"id": CARD_IDS["world"], "reversed": False}
    bundle = {"topic": "connection", "language": "th", "include_synthesis": True, "question": question,
              "background": background, "cards": [{**card, "meaning": WORD_CARD_MEANINGS["th"][card["id"]][False]}]}
    story = {"headline": COPIES["th"][0], "summary": COPIES["th"][1], "synthesis": SYNTHESES["th"],
             "next_step": line, "guidance": GUIDANCE["th"],
             "cards": [{**card, "interpretation": FULL_CARD_PROSE["th"][0], "keyword": COPIES["th"][3]}]}
    if accepted:
        assert TarotWriter.validate(json.dumps(story), bundle)["next_step"] == line
    else:
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as failure:
            TarotWriter.validate(json.dumps(story), bundle)
        assert failure.value.repair_fields == {"next_step_sentence_1": ("next_step",)}
        assert "assumes an existing romantic counterpart" in failure.value.field_errors[0]


def test_full_tarot_repairs_only_two_claims_in_same_paragraph(tarot_client, tarot_settings):
    _, prompts, behavior = tarot_client
    request = TarotRequest(question="感情会有什么变化？", spread_id="timeline", language="zh", topic="connection",
                           cards=[{"id": 19, "reversed": True}, {"id": 12, "reversed": True}, {"id": 6, "reversed": True}])
    behavior["invented_sentences_once"] = (
        "你昨天给前任发了三条消息。想往前走，又怕自己太着急。你上周给前任打了两个电话。"
    )
    behavior["sentence_replacements"] = {
        "card_2_sentence_1": "想发一条问候的时候，先看看话题能不能自然地接下去。",
        "card_2_sentence_3": "如果以后聊得来，再决定要不要约个时间通电话。",
    }
    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(request, "tarot:sentence-repair", report_id="MIRA-REPAIR", phase="checkout"))
    with readings.store.connect() as db:
        calls = db.execute("""SELECT context FROM tarot_activity WHERE event='model_attempt'
                            AND report_id='MIRA-REPAIR' ORDER BY occurred_at""").fetchall()
    failed, passed = [item["context"] for item in calls]
    assert failed["code"] == "tarot_grounding" and not failed["validated"] and passed["validated"]
    assert [issue["sentence"] for issue in failed["issues"]] == [1, 3]
    assert all(issue["field"] == "cards.1.interpretation" for issue in failed["issues"])
    assert "前任" not in json.dumps(calls, ensure_ascii=False)
    assert len(prompts) == 2
    correction = prompts[1]["correction"]
    assert json.loads(correction["draft"])["cards"]["card_2"]["interpretation"] == (
        "[card_2_sentence_1]。想往前走，又怕自己太着急。[card_2_sentence_3]。"
    )
    assert report["cards"][1]["interpretation"] == (
        "想发一条问候的时候，先看看话题能不能自然地接下去。想往前走，又怕自己太着急。"
        "如果以后聊得来，再决定要不要约个时间通电话。"
    )
    assert report["cards"][0]["interpretation"] == FULL_CARD_PROSE["zh"][0]
    assert report["synthesis"] == SYNTHESES["zh"]


def test_tarot_repairs_only_the_overconfident_summary_without_redrawing(tarot_client, tarot_settings):
    _, prompts, behavior = tarot_client
    request = TarotRequest(question="这件事我该往哪个方向走？", spread_id="triangle", language="zh", topic="general",
                           cards=[{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}])
    behavior["overconfident_report_once"] = True
    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(request, "tarot:test"))

    assert report["summary"] == COPIES["zh"][1]
    assert report["synthesis"] == SYNTHESES["zh"]
    assert [card["meaning"] for card in report["cards"]] == [
        WORD_CARD_MEANINGS["zh"][card.id][card.reversed] for card in request.cards
    ]
    assert len(prompts) == 2
    correction = prompts[1]["correction"]
    assert correction["fields"] == {"summary": ["summary"]}
    assert correction["field_errors"] == ["State a clear tendency without guaranteeing a future outcome."]
    assert prompts[0]["cards"] == prompts[1]["cards"]
    draft = json.loads(correction["draft"])
    assert draft["summary"] is None and draft["synthesis"] == report["synthesis"]
    assert [card["interpretation"] for card in draft["cards"].values()] == [card["interpretation"] for card in report["cards"]]


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_tarot_repairs_a_single_invalid_scalar_and_validates_the_merged_report(tarot_client, tarot_settings):
    _, prompts, behavior = tarot_client
    request = TarotRequest(question="这件事我该往哪个方向走？", spread_id="triangle", language="zh", topic="general",
                           cards=[{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}])
    behavior["invalid_scalar_once"] = ("summary", "")
    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(request, "tarot:scalar"))
    correction = prompts[1]["correction"]
    assert correction["fields"] == {"summary": ["summary"]}
    draft = json.loads(correction["draft"])
    assert draft["summary"] is None
    assert report["summary"] == COPIES["zh"][1]
    assert report["synthesis"] == draft["synthesis"]
    assert [card["interpretation"] for card in report["cards"]] == [card["interpretation"] for card in draft["cards"].values()]

    prompts.clear()
    behavior["invalid_scalar_once"] = ("headline", "长" * 161)
    behavior["invented_sentences_once"] = "你昨天给前任发了三条消息。"
    asyncio.run(readings.read(request, "tarot:scalar-with-invented-fact"))
    assert set(map(tuple, prompts[1]["correction"]["fields"].values())) == {("headline",), ("cards", "card_2", "interpretation")}

    prompts.clear()
    behavior["invalid_scalar_once"] = ("summary", "")
    behavior["sentence_replacements"] = {"summary": "你昨天给前任发了三条消息。"}
    with pytest.raises(InvalidBaziReport, match="tarot_grounding"):
        asyncio.run(readings.read(request, "tarot:invalid-scalar-repair"))
    assert len(prompts) == 2


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
@pytest.mark.parametrize(("field", "invalid"), [
    ("next_step", "长" * 261),
    ("summary", "读完发来的 JD，你更容易认出自己能在哪一步把事情做清楚。"),
])
def test_tarot_repairs_only_the_invalid_report_field(tarot_client, tarot_settings, field, invalid):
    _, prompts, behavior = tarot_client
    request = TarotRequest(question="换工作之前，我该注意什么？", spread_id="timeline", language="zh", topic="work",
                           cards=[{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}])
    behavior["invalid_scalar_once"] = (field, invalid)
    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(request, "tarot:action-length"))
    assert len(prompts) == 2
    correction = prompts[1]["correction"]
    assert correction["fields"] == {field: [field]}
    draft = json.loads(correction["draft"])
    assert draft[field] is None
    assert report["next_step"] == FULL_NEXT_STEP["zh"]
    assert report["summary"] == COPIES["zh"][1]
    for key in ("headline", "summary", "synthesis", "next_step"):
        if key != field:
            assert report[key] == draft[key]
    assert [card["interpretation"] for card in report["cards"]] == [card["interpretation"] for card in draft["cards"].values()]


def test_tarot_usage_write_failure_preserves_validation_and_report(tarot_client, tarot_settings, caplog):
    _, prompts, behavior = tarot_client
    store = Storage(tarot_settings.database_url)
    with store.connect() as db:
        db.execute("ALTER TABLE report_model_usage ADD CONSTRAINT reject_tarot_usage CHECK (reading <> 'tarot') NOT VALID")
    request = TarotRequest(question="这件事我该往哪个方向走？", spread_id="triangle", language="zh", topic="general",
                           cards=[{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}])
    behavior["invalid_scalar_once"] = ("summary", "")
    readings = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))

    async def read_twice():
        report = await readings.read(request, "tarot:usage-unavailable")
        assert await readings.read(request, "tarot:usage-unavailable") == report
        return report

    report = asyncio.run(read_twice())
    assert len(prompts) == 2
    assert prompts[1]["correction"]["fields"] == {"summary": ["summary"]}
    assert report["summary"] == COPIES["zh"][1]
    assert "CheckViolation" in caplog.text
    assert tarot_settings.providers["qwen"].key not in caplog.text
