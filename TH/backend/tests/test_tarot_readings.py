import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Event
from time import monotonic, sleep

import httpx
import pytest
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb

from backend.app.bazi_reports import InvalidBaziReport, report_progress_context
from backend.app.config import ProviderConfig, Settings
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.app.tarot_readings import (
    FORMAL_REPORT_JOB_PREFIX, PRODUCT_SPREADS, WORD_CARD_MEANINGS, FormalReportOwnershipLost,
    TarotOverviewRequest, TarotReadings, TarotRequest, TarotWriter,
    public_card_excerpt, publish_card_interpretations, quick_tarot_spread, tarot_public_text,
)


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
        if behavior.get("writer_down"):
            return httpx.Response(503)
        payload = json.loads(request.content)
        if provider == "doubao":
            assert request.headers["Authorization"] == f"Bearer {config.key}"
            assert payload["thinking"] == {"type": "disabled"}
            assert payload["max_completion_tokens"] > 0 and "max_tokens" not in payload
            assert "enable_thinking" not in payload and payload["stream_options"] == {"include_usage": True}
        bundle = json.loads(payload["messages"][1]["content"])
        behavior.setdefault("models", []).append(payload["model"])
        if behavior.get("flash_unavailable") and payload["model"] == "qwen3.7-flash":
            return httpx.Response(404)
        if behavior.get("flash_bad_stream") and payload["model"] == "qwen3.7-flash":
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, content="data: malformed\n\n")
        if provider == "doubao" and bundle.get("include_synthesis") and "correction" not in bundle:
            contract = payload["response_format"]["json_schema"]
            phase = bundle.get("tarot_phase")
            assert contract["strict"] and contract["name"] == (f"tarot_staged_{phase}" if phase else "tarot_full_report")
            if phase != "preview":
                assert contract["schema"]["properties"]["synthesis"]["items"]["type"] == "string"
        prompts.append(bundle)
        behavior.setdefault("instructions", []).append(payload["messages"][0]["content"])
        if bundle.get("stage") == "question_analysis":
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
                         next_step=FULL_NEXT_STEP[bundle["language"]])
            for index, card in enumerate(story["cards"]):
                card.pop("position_signal")
                card.pop("action")
                card["interpretation"] = FULL_CARD_PROSE[bundle["language"]][index]
                card["keyword"] = keyword
            if behavior.pop("overconfident_report_once", False):
                story["summary"] = "你一定会立刻得到自己想要的回答。"
            if invented := behavior.pop("invented_sentences_once", None):
                story["cards"][1]["interpretation"] = invented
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
        return story

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    return prompts, behavior


@pytest.fixture
def tarot_client(tarot_settings, tarot_transport):
    prompts, behavior = tarot_transport
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        yield client, prompts, behavior


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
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
    assert behavior["models"] == ["doubao-test", "doubao-test", "doubao-test"]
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


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_free_tarot_recovers_saved_report_and_reuses_it_for_line(tarot_settings, tarot_transport, postgres_url, monkeypatch):
    prompts, behavior = tarot_transport
    settings = replace(tarot_settings, tarot_line_claim_enabled=True)
    store = Storage(postgres_url)
    draft, request = staged_draw()
    report_id = draft["report_id"]
    endpoint = "/api/tarot/readings?line_claim=true"
    base_url = "http://127.0.0.1"

    async def interrupted(*args, **kwargs):
        raise InvalidBaziReport("simulated_worker_interruption")

    with monkeypatch.context() as unavailable:
        unavailable.setattr(TarotReadings, "generate_formal", interrupted)
        with TestClient(create_app(settings), base_url=base_url) as first:
            assert first.post("/api/tarot/draw-drafts", json=draft).status_code == 204
            assert first.post(endpoint, json=request).status_code == 503
    with store.connect() as db:
        assert db.execute("SELECT reading FROM tarot_report_previews WHERE report_id=%s", (report_id,)).fetchone() == {"reading": None}
        queued = db.execute("SELECT cache_key,payload FROM bazi_reports WHERE cache_key LIKE 'tarot-formal:%%'").fetchall()
    assert len(queued) == 1
    worker = TarotReadings(store, settings, asyncio.Semaphore(1))
    connection, owner = worker.lock_formal(queued[0]["cache_key"])
    assert owner is not None
    network = json.loads(queued[0]["payload"])["network"]
    try:
        assert worker.claim_formal(owner)
        assert worker.admit_formal(owner, network)
    finally:
        # Simulate a disconnected worker that could not release its persisted lease.
        connection.close()

    with TestClient(create_app(settings), base_url=base_url) as recovered:
        deadline = monotonic() + 7
        while monotonic() < deadline:
            with store.connect() as db:
                saved = db.execute("SELECT payload,reading FROM tarot_report_previews WHERE report_id=%s", (report_id,)).fetchone()
            if saved["reading"] is not None:
                break
            sleep(0.05)
        assert saved["reading"] is not None
        assert len(prompts) == 1

        reopened = recovered.post(endpoint, json=request)
        assert reopened.is_success and reopened.json() == saved["payload"]
        assert set(reopened.json()) == {"source", "language", "base_meanings", "summary", "card_previews"}
        assert recovered.post(endpoint, json={**request, "draw_reference": {**request["draw_reference"], "request_key": "b" * 32}}).status_code == 409

        receipt = {**request, "request_key": "c" * 32, "report_id": report_id}
        registered = recovered.post("/api/tarot/receipts?line_claim=true", json=receipt)
        assert registered.is_success
        with store.connect() as db:
            db.execute("UPDATE tarot_receipts SET accepted_at=extract(epoch from now()) WHERE claim_code=%s",
                       (registered.json()["claim_code"],))
        behavior["writer_down"] = True
        deadline = monotonic() + 8
        while monotonic() < deadline:
            with store.connect() as db:
                receipt_reading = db.execute("SELECT paid_reading FROM tarot_receipts WHERE report_id=%s", (report_id,)).fetchone()["paid_reading"]
            if receipt_reading:
                break
            sleep(0.1)
        assert receipt_reading == saved["reading"]
        assert len(prompts) == 1
        with store.connect() as db:
            assert db.execute("SELECT count(*) AS count FROM roxy_usage WHERE scope=%s", (network,)).fetchone()["count"] == 1


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_free_tarot_stream_rejoins_without_replacing_a_frozen_card(tarot_settings, postgres_url, monkeypatch):
    settings = replace(tarot_settings, tarot_line_claim_enabled=True)
    store = Storage(postgres_url)
    draft, request = staged_draw()
    corrections = []

    async def model(self, bundle, *, correction=None):
        headline, summary, _, keyword, _, _ = COPIES["zh"]
        cards = [{"id": card["id"], "reversed": card["reversed"], "keyword": keyword,
                  "interpretation": FULL_CARD_PROSE["zh"][index], "meaning": card["meaning"]}
                 for index, card in enumerate(bundle["cards"])]
        corrections.append(correction)
        if len(corrections) == 1:
            first = {name: value for name, value in cards[0].items() if name != "meaning"}
            await report_progress_context.get()('{"cards":[' + json.dumps(first, ensure_ascii=False))
            with store.connect() as db:
                saved = db.execute("SELECT frozen_cards,reading FROM tarot_report_previews WHERE report_id=%s",
                                   (draft["report_id"],)).fetchone()
                assert saved["frozen_cards"]["0"]["text"] == public_card_excerpt(first["interpretation"])
                assert saved["reading"] is None
                assert db.execute("SELECT count(*) AS count FROM bazi_reports WHERE cache_key LIKE %s",
                                  (FORMAL_REPORT_JOB_PREFIX + "%",)).fetchone()["count"] == 1
            raise FormalReportOwnershipLost
        return {"headline": headline, "summary": summary, "cards": cards,
                "next_step": FULL_NEXT_STEP["zh"], "synthesis": SYNTHESES["zh"]}

    monkeypatch.setattr(TarotWriter, "write", model)
    with TestClient(create_app(settings), base_url="http://127.0.0.1") as client:
        assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        response = client.post("/api/tarot/readings?line_claim=true", json=request,
                               headers={"Accept": "text/event-stream"})
    frames = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line.startswith("data: ")]
    assert [frame["type"] for frame in frames] == ["card", "result"]
    assert frames[0]["text"] == frames[1]["report"]["card_previews"][0]
    assert corrections[0] is None and len(corrections) == 2
    assert "card_1" not in corrections[1]["fields"] and "card_2" in corrections[1]["fields"]


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
@pytest.mark.parametrize("frozen_needs_review", [False, True])
def test_free_tarot_keeps_the_original_card_and_reports_the_conflict(tarot_settings, monkeypatch, frozen_needs_review):
    settings = replace(tarot_settings, tarot_line_claim_enabled=True)
    draft, request = staged_draw()
    original = FULL_CARD_PROSE["zh"][0]
    calls = []

    async def model(self, bundle, *, correction=None):
        calls.append(correction)
        first = {"id": bundle["cards"][0]["id"], "reversed": bundle["cards"][0]["reversed"],
                 "keyword": COPIES["zh"][3], "interpretation": original}
        await report_progress_context.get()('{"cards":[' + json.dumps(first, ensure_ascii=False))
        if frozen_needs_review:
            error = InvalidBaziReport("tarot_grounding")
            error.repair_fields = {"card_1_sentence_1": ("cards", 0, "interpretation")}
            error.repair_spans = {"card_1_sentence_1": (0, 8)}
            raise error
        return {"cards": [{**first, "interpretation": "改写后的文字。" + original}]}

    monkeypatch.setattr(TarotWriter, "write", model)
    endpoint = "/api/tarot/readings?line_claim=true"
    code = "tarot_frozen_review" if frozen_needs_review else "tarot_frozen_conflict"
    with TestClient(create_app(settings), base_url="http://127.0.0.1") as client:
        assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        for _ in range(2):
            response = client.post(endpoint, json=request, headers={"Accept": "text/event-stream"})
            frames = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line.startswith("data: ")]
            assert frames == [{"type": "card", "index": 0, "text": public_card_excerpt(original)},
                              {"type": "error", "code": code}]
        response = client.post(endpoint, json=request)
        assert response.status_code == 409
        assert response.json()["code"] == code
    assert calls == [None]


@pytest.mark.parametrize("tarot_settings", ["staged-doubao"], indirect=True)
@pytest.mark.parametrize("fail_first", [False, True])
def test_tarot_staged_preview_survives_reads_and_paid_retry(tarot_client, postgres_url, fail_first):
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
        assert set(preview) == {"source", "language", "summary", "base_meanings", "card_previews"}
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
    assert tarot_public_text(altered, frozen=frozen)["card_previews"] != preview["card_previews"]
    assert unlocked["reading"]["synthesis"] == SYNTHESES["zh"]
    assert [call["tarot_phase"] for call in prompts] == ["preview"] + ["continuation"] * (3 if fail_first else 1)
    with store.connect() as db:
        row = db.execute("SELECT COUNT(*) AS total FROM life_card_payments WHERE tarot_receipt_hash=%s",
                         (receipt_hash,)).fetchone()
        assert row["total"] == 1


@pytest.mark.parametrize("tarot_settings", ["staged-doubao"], indirect=True)
def test_tarot_staged_recovery_resumes_without_an_order(tarot_settings, tarot_transport, postgres_url):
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
        missing = db.execute("SELECT staged_reading,staged_failed FROM tarot_draw_drafts WHERE report_id=%s",
                             (report_id,)).fetchone()
        assert missing == {"staged_reading": None, "staged_failed": False}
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
        assert restarted.post("/api/tarot/readings", json=request).json() == preview.json()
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


@pytest.mark.parametrize("tarot_settings", ["doubao"], indirect=True)
def test_automatic_tarot_draw_streams_the_spread_and_reuses_the_saved_plan(tarot_client, postgres_url):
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
    endpoint = "/api/tarot/question-analysis"
    response = client.post(endpoint, json=body, headers={"Accept": "text/event-stream"})
    assert response.status_code == 200
    events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[0] == {"type": "spread", "spread_id": "timeline"}
    assert events[1]["type"] == "result"
    result = events[1]["analysis"]
    assert result["plan"]["question_context"]["scope"]["timeframe"] == "未来三个月"

    retry = client.post(endpoint, json=body)
    assert retry.json() == result and retry.headers["server-timing"] == "draft_reuse"
    assert client.post(endpoint, json={**body, "question": "下个月工作怎么样？"}).status_code == 409
    assert len(prompts) == 1
    assert "draw_reference" not in prompts[0]
    assert set(prompts[0]["spread_roles"]) == {"timeline"}
    with Storage(postgres_url).connect() as db:
        saved = db.execute("SELECT report_id, original_question, spread_id FROM tarot_draw_drafts").fetchone()
    assert saved == {"report_id": reference["report_id"], "original_question": body["question"], "spread_id": "timeline"}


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

    response = client.post("/api/tarot/question-analysis", json={
        "question": f"{timeframe}，感情会有什么变化？",
        "language": "zh",
        "spread_options": {"timeline": [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]},
    })

    assert len(prompts) == 2
    if omission == "repeated":
        assert response.status_code == 503
        return
    assert response.status_code == 200
    result = response.json()
    assert result["spread_id"] == "timeline"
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
    assert client.post("/api/tarot/readings", json=args).status_code == 200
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
             "synthesis": [closing]}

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
             "next_step": FULL_NEXT_STEP[language], "cards": [{**card, "interpretation": line, "keyword": keyword}]}
    if accepted:
        assert TarotWriter.validate(json.dumps(story), bundle)["cards"][0]["interpretation"] == line
    else:
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as failure:
            TarotWriter.validate(json.dumps(story), bundle)
        assert list(failure.value.repair_fields.values()) == [("cards", 0, "interpretation")]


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
             "next_step": line, "cards": [{**card, "interpretation": FULL_CARD_PROSE["th"][0], "keyword": COPIES["th"][3]}]}
    if accepted:
        assert TarotWriter.validate(json.dumps(story), bundle)["next_step"] == line
    else:
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as failure:
            TarotWriter.validate(json.dumps(story), bundle)
        assert failure.value.repair_fields == {"next_step_sentence_1": ("next_step",)}
        assert "assumes an existing romantic counterpart" in failure.value.field_errors[0]


@pytest.mark.parametrize(("language", "background", "text", "blocked"), [
    ("zh", "", "回想你们最近三次相处。", True),
    ("zh", "我们相处了三次。", "回想你们最近三次相处。", False),
    ("zh", "我们相处了两次。", "回想你们最近三次相处。", True),
    ("zh", "", "你们之前一起同居。", True),
    ("zh", "", "你已经有两个孩子。", True),
    ("zh", "", "接下来你可能会有两个孩子。", False),
    ("zh", "", "今天把你拖了最久的那件事列出来。", True),
    ("zh", "", "如果你有一件拖了很久的事，可以今天列出下一步。", False),
    ("zh", "", "未来两周你们有机会见面。你可以先提一个时间。", False),
    ("th", "", "ลองนึกถึงสามครั้งล่าสุดที่คุณสองคนใช้เวลาด้วยกัน", True),
    ("th", "เราใช้เวลาด้วยกันสามครั้ง", "ลองนึกถึงสามครั้งล่าสุดที่คุณสองคนใช้เวลาด้วยกัน", False),
    ("th", "", "คุณสองคนเคยอยู่บ้านเดียวกัน", True),
    ("th", "", "คุณมีลูกสองคน", True),
    ("th", "", "ลองเริ่มจากสิ่งที่คุณเลื่อนไว้", True),
    ("th", "", "สังเกตสิ่งที่คุณทำค้างไว้นานแล้วจบมันในช่วงต้นสัปดาห์", True),
    ("th", "", "หากมีสิ่งที่คุณเลื่อนไว้ ลองเลือกทำทีละอย่าง", False),
    ("th", "", "ในอีกสองสัปดาห์คุณอาจเจอกัน ลองชวนคุยก่อน", False),
])
def test_tarot_history_requires_evidence_without_blocking_suggestions(language, background, text, blocked):
    bundle = {"language": language, "question": "", "background": background, "topic": "relationship"}
    paragraph = [("next_step", ("next_step",), text)]
    if blocked:
        with pytest.raises(InvalidBaziReport, match="tarot_grounding") as invalid:
            TarotWriter.validate_full_sections(paragraph, (), bundle)
        assert invalid.value.repair_fields == {"next_step_sentence_1": ("next_step",)}
    else:
        TarotWriter.validate_full_sections(paragraph, (), bundle)


@pytest.mark.parametrize(("question", "expected"), [
    ("สัปดาห์หน้า ดวงของฉันจะเป็นอย่างไร", "short-term"),
    ("ภายในสองสัปดาห์ข้างหน้า ดวงของฉันจะเป็นอย่างไร", "short-term"),
    ("ดวงของฉันจะเป็นอย่างไรในอีก ๒ สัปดาห์คะ", "short-term"),
    ("เดือนหน้า ความรักจะเปลี่ยนไปอย่างไร", "timeline"),
    ("ภายในสองสัปดาห์ข้างหน้า ดวงของฉันจะเป็นอย่างไร แล้วควรเปลี่ยนงานไหม", None),
])
def test_quick_thai_draw_accepts_a_bounded_simple_question(question, expected):
    assert quick_tarot_spread(question) == expected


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
    report = asyncio.run(readings.read(request, "tarot:sentence-repair"))
    assert len(prompts) == 2
    correction = prompts[1]["correction"]
    assert json.loads(correction["draft"])["cards"][1]["interpretation"] == (
        "[card_2_sentence_1]。想往前走，又怕自己太着急。[card_2_sentence_3]。"
    )
    assert report["cards"][1]["interpretation"] == (
        "想发一条问候的时候，先看看话题能不能自然地接下去。想往前走，又怕自己太着急。"
        "如果以后聊得来，再决定要不要约个时间通电话。"
    )
    assert report["cards"][0]["interpretation"] == FULL_CARD_PROSE["zh"][0]
    assert report["synthesis"] == SYNTHESES["zh"]


def test_tarot_retries_the_complete_reading_without_redrawing(tarot_client, tarot_settings):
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
    assert prompts[1].pop("retry_issue") == ["State a clear tendency without guaranteeing a future outcome."]
    assert prompts[0] == prompts[1]
    assert "correction" not in prompts[1]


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
    assert [card["interpretation"] for card in report["cards"]] == [card["interpretation"] for card in draft["cards"]]

    prompts.clear()
    behavior["invalid_scalar_once"] = ("headline", "长" * 161)
    behavior["invented_sentences_once"] = "你昨天给前任发了三条消息。"
    asyncio.run(readings.read(request, "tarot:scalar-with-invented-fact"))
    assert "retry_issue" in prompts[1] and "correction" not in prompts[1]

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
    assert [card["interpretation"] for card in report["cards"]] == [card["interpretation"] for card in draft["cards"]]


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
