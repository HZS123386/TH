import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.bazi_reports import InvalidBaziReport
from backend.app.config import ProviderConfig, Settings
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.app.tarot_readings import (
    PRODUCT_SPREADS, WORD_CARD_MEANINGS, TarotOverviewRequest, TarotReadings, TarotRequest, TarotWriter,
    publish_card_interpretations,
)


CARD_IDS = {
    "world": 21, "fool": 0, "strength": 8, "temperance": 14, "judgement": 20,
    "justice": 11, "magician": 1,
}
COPIES = {
    "zh": ("先看看你最在意的条件", "这组牌提醒你先把已经发生的事写下来，再想你想怎样回应。",
           "今天先问自己一句‘我眼下最需要确认的是什么？’", "确认边界",
           "这张牌像在说，你可以给自己的决定留一点余地。", "放回咱们的选择里，这一位指向可能还没确认的条件。这个条件一变，原本更适合的方向也可能会变。"),
    "th": ("ค่อยทบทวนสิ่งที่สำคัญ", "ไพ่ชุดนี้ชวนให้ทบทวนสิ่งที่เกิดขึ้นจริง แล้วดูว่าคุณอยากตอบอย่างไร",
           "ลองจดความต้องการที่สำคัญที่สุดหนึ่งข้อ", "ขอบเขต",
           "ไพ่ใบนี้เหมือนชวนให้คุณเผื่อเวลาให้ตัวเองได้ตัดสินใจ", "เราลองดูด้วยกันว่าเงื่อนไขไหนที่คุณอยากรู้ให้ชัดก่อนเลือก"),
}
POSITION_SIGNALS = {
    "zh": ("这个牌位上的正位指向一段经历的收尾和回顾。", "这个牌位上的逆位指向手头还有细节没有收好。"),
    "th": ("ไพ่ตั้งตรงในตำแหน่งนี้ชี้ไปที่การทบทวนสิ่งที่ทำสำเร็จแล้ว", "ไพ่กลับหัวในตำแหน่งนี้ชี้ไปที่รายละเอียดที่ยังต้องจัดการ"),
}
SYNTHESES = {
    "zh": [
        "这道题难在眼下的选择和你真正想保住的东西可能不是同一回事。几张牌连起来，可以先看看你在比较不同方向时是否用了一样的标准。一个方案听起来有吸引力，实际需要的时间和手边能投入的时间却可能对不上。",
        "迟迟没有决定有两条线索值得核对，一条是外部条件还没问清，另一条是有了信息却缺一次实际试做。先回看上一次类似的尝试停在哪一步。时间不足需要重新排安排，缺少把握则要从能当场看到结果的一步起手。",
        "当前最值得先投入的是手上条件足够支撑的小尝试。它能帮你判断要不要继续投入。需要提前承诺很久的安排应当往后放，把限制和答复时间问清，再留一段时间比较。这样即使改方向，你也知道这次决定是依据什么做出的。",
    ],
    "th": [
        "ความยากของคำถามนี้อาจอยู่ที่สิ่งที่คุณอยากรักษาไว้กับสิ่งที่อยากเปลี่ยนยังไม่ไปทางเดียวกัน ลองดูว่าคุณให้ความสำคัญกับเงื่อนไขเดียวกันในแต่ละทางเลือกหรือเปล่า",
        "ข้อมูลสำคัญที่ยังขาดเป็นจุดแรกที่ควรตรวจสอบ การรู้เงื่อนไขนั้นจะช่วยคลายความลังเลได้ อีกด้านหนึ่งคือลองย้อนดูว่าครั้งก่อนอะไรทำให้การลงมือทำติดขัดจริง",
        "การเริ่มจากก้าวเล็กด้วยเวลาและทรัพยากรที่มีจะช่วยให้เห็นผลก่อนตัดสินใจ ส่วนทางที่ต้องผูกพันระยะยาวตั้งแต่แรกควรรอจนรู้ข้อจำกัดที่อาจเปลี่ยนทางเลือกได้",
    ],
}


def expected_card_prose(language, reversed):
    return (" " if language == "th" else "").join((POSITION_SIGNALS[language][reversed], COPIES[language][5], COPIES[language][2]))


@pytest.fixture
def tarot_settings(postgres_url, request):
    model = getattr(request, "param", "test")
    return Settings(database_url=postgres_url,
                    providers={"qwen": ProviderConfig(key="writer-test-key", base_url="https://writer.example/v1", model=model)})


@pytest.fixture
def tarot_client(tarot_settings, monkeypatch):
    prompts = []
    behavior = {}
    real_client = httpx.AsyncClient

    def handler(request):
        assert request.url == "https://writer.example/v1/chat/completions"
        if behavior.get("writer_down"):
            return httpx.Response(503)
        payload = json.loads(request.content)
        behavior.setdefault("models", []).append(payload["model"])
        if behavior.get("flash_unavailable") and payload["model"] == "qwen3.7-flash":
            return httpx.Response(404)
        bundle = json.loads(payload["messages"][1]["content"])
        prompts.append(bundle)
        behavior.setdefault("instructions", []).append(payload["messages"][0]["content"])
        if bundle.get("stage") == "question_analysis":
            story = behavior.pop("first_plan", behavior["plan"])
        elif bundle.get("stage") == "spread_focus":
            story = {"positions": behavior["focus"]}
        else:
            story = write_report(bundle)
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
            story.update(headline=headline, next_step=step, synthesis=SYNTHESES[bundle["language"]])
            for card in story["cards"]:
                card["keyword"] = keyword
            if behavior.pop("hypothetical_aside_once", False):
                story["synthesis"] = [*story["synthesis"][:-1], story["synthesis"][-1] + "若他主动回应，就说明愿意进一步沟通。"]
        if behavior.pop("overconfident_report_once", False):
            story["summary"] = "先整理现有条件。再观察手边的变化。最后决定先试哪一步。"
            story["synthesis"] = ["先看看手里的条件。"]
            story["next_step"] = "先整理现有条件。再观察手边的变化。"
            story["cards"][0]["meaning"] = bundle["cards"][0]["meaning"]
            story["cards"][0]["interpretation"] = "你的阻碍源于回避责任与自我欺骗。"
            story["cards"][1]["interpretation"] = "你其实知道哪里不稳，只要处理这一项就能避免其他问题。"
        if behavior.get("wrong_orientation"):
            story["cards"][0]["reversed"] = not story["cards"][0]["reversed"]
        if behavior.get("wrong_language") or behavior.pop("wrong_language_once", False):
            story["summary"] = "Look for what you can do first."
        if behavior.pop("jargon_once", False):
            story["cards"][0]["interpretation"] = "在技能匹配上，这里指向如何让专业能力服务于关键目标。"
        if behavior.pop("missing_card_action_once", False):
            story["cards"][0].pop("action")
        if "correction" in bundle:
            replacements = {}
            for name, path in bundle["correction"]["fields"].items():
                value = story
                for part in path:
                    value = value[part]
                replacements[name] = value
            story = replacements
        return story

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    with TestClient(create_app(tarot_settings), base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        yield client, prompts, behavior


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

    assert client.post("/api/tarot/readings", json=read).status_code == 200
    assert prompts[0]["question"] == draft["original_question"]
    assert prompts[0]["background"] == draft["background"]
    assert prompts[0]["question_analysis"] == plan["analysis"]["zh"]
    assert prompts[0]["core_question"] == plan["core_question"] and prompts[0]["intent"] == plan["intent"]
    assert prompts[0]["spread_name"] == "关系评估"
    assert "where the interaction is heading" in prompts[0]["spread_purpose"]
    assert [card["position"] for card in prompts[0]["cards"]] == [
        "your view of the relationship", "the other person's possible attitude", "relationship trend",
    ]
    assert [card["position_name"] for card in prompts[0]["cards"]] == [name[0] for name in names]
    assert [card["position_question"] for card in prompts[0]["cards"]] == [question[0] for question in questions]
    instructions = behavior["instructions"][0]
    assert "core_question, spread_purpose, the card's fixed position" in instructions
    assert "unrelated meaning, all textbook explanations" in instructions
    assert [card["id"] for card in prompts[0]["cards"]] == [card["id"] for card in choices]
    assert client.post("/api/tarot/readings", json={**read, "cards": choices[::-1]}).status_code == 409
    behavior["flash_unavailable"] = True
    assert client.post("/api/tarot/readings", json={**read, "language": "th"}).status_code == 200
    assert prompts[1]["question_analysis"] == plan["analysis"]["th"]
    assert [card["position_question"] for card in prompts[1]["cards"]] == [question[1] for question in questions]
    with Storage(postgres_url).connect() as db:
        row = db.execute("SELECT drawn_cards FROM tarot_draw_drafts WHERE report_id=%s", (reference["report_id"],)).fetchone()
    assert row["drawn_cards"] == [{"sequence": i, "card_id": card["id"], "reversed": card["reversed"]}
                                 for i, card in enumerate(choices, 1)]

    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    body = TarotRequest.model_validate({key: value for key, value in read.items() if key != "draw_reference"})
    saved_plan = readings.bind_draw_plan(body, reference["report_id"])
    behavior["flash_unavailable"] = False
    behavior["hypothetical_aside_once"] = True
    report = asyncio.run(readings.read(body, "tarot:test", saved_plan))
    assert report["synthesis"] == SYNTHESES["zh"]
    assert prompts[2]["question_analysis"] == plan["analysis"]["zh"]
    assert prompts[2]["include_synthesis"] is True
    assert prompts[2]["core_question"] == prompts[0]["core_question"]
    assert prompts[2]["cards"] == prompts[0]["cards"]
    assert "unrelated meaning, all textbook explanations" in behavior["instructions"][2]
    assert behavior["models"] == ["qwen3.7-flash", "qwen3.7-flash", "qwen3.7-plus", "qwen3.7-flash"]

    test_path = "/api/tarot/readings?full_report_test=true"
    assert client.post(test_path, json=read).status_code == 404
    tarot_settings.tarot_full_report_test = True
    assert client.post(test_path, json=read, headers={"Host": "fate.example"}).status_code == 404
    behavior["flash_unavailable"] = True
    result = client.post(test_path, json=read, headers={"Accept": "text/event-stream"})
    assert result.status_code == 200
    frames = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    assert frames[:-1] == [{"type": "card", "index": index, "text": expected_card_prose("zh", card["reversed"])}
                           for index, card in enumerate(choices)]
    assert frames[-1] == {"type": "result", "report": {"test_reading": report}}
    assert prompts[3]["question_analysis"] == plan["analysis"]["zh"]
    assert behavior["models"][-2:] == ["qwen3.7-flash", "qwen3.7-plus"]
    assert "test_reading" not in client.post("/api/tarot/readings", json=read).json()
    with Storage(postgres_url).connect() as db:
        assert db.execute("SELECT 1 FROM tarot_receipts WHERE report_id=%s", (reference["report_id"],)).fetchone() is None


def test_tarot_matches_main_intent_and_returns_fixed_position_names(tarot_client):
    client, prompts, behavior = tarot_client
    question = "我们目前算什么关系？"
    names = [{"zh": name, "th": th} for name, th in (
        ("你的看法", "มุมมองของคุณ"), ("对方态度", "ท่าทีของอีกฝ่าย"), ("关系走向", "แนวโน้มความสัมพันธ์"),
    )]
    options = {key: [{"zh": f"位置{i}", "th": f"ไพ่ใบที่ {i}"} for i in range(1, len(roles)+1)]
               for key, roles in PRODUCT_SPREADS.items()}
    options["relationship-assessment"] = names
    behavior["plan"] = {
        "restated_question": "好，我们就看看你们现在算是什么关系？",
        "translated_question": "ตอนนี้ความสัมพันธ์ของคุณสองคนเป็นแบบไหน",
        "intent": "current_state", "spread_id": "relationship-assessment",
        "position_questions": [{"zh": f"这段来往的第{i}个具体观察点是什么？", "th": f"ควรสังเกตอะไรในข้อที่ {i}"} for i in range(1, 4)],
    }

    response = client.post("/api/tarot/question-analysis", json={
        "question": question, "language": "zh", "spread_options": options,
    })

    assert response.status_code == 200
    result = response.json()
    assert result["spread_id"] == "relationship-assessment"
    assert result["analysis"] == "好，我们就看看你们现在算是什么关系。先在心里想一想你在意的这件事，慢慢静下来。准备好了，我们就开始抽牌。"
    assert result["plan"]["analysis"] == {
        "zh": result["analysis"],
        "th": "เรามาดูกันว่าตอนนี้ความสัมพันธ์ของคุณสองคนเป็นแบบไหน ลองนึกถึงเรื่องที่คุณใส่ใจ แล้วค่อย ๆ ทำใจให้สงบ ถ้าพร้อมแล้ว เรามาเริ่มเลือกไพ่กันนะ",
    }
    assert result["plan"]["core_question"] == "你们现在算是什么关系"
    assert result["plan"]["intent"] == "current_state"
    assert [position["name"] for position in result["plan"]["positions"]] == names
    assert set(prompts[0]["spread_roles"]) == set(PRODUCT_SPREADS)
    assert "spread_options" not in prompts[0]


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
    }
    assumed = {"zh": "你的技能如何匹配下一个关键任务？", "th": "ทักษะของคุณเหมาะกับงานสำคัญชิ้นถัดไปอย่างไร"}
    behavior["first_plan"] = {**behavior["plan"], "position_questions": [angles[0], assumed, angles[2]]}

    response = client.post("/api/tarot/question-analysis", json={
        "question": question, "language": "zh", "spread_id": "universal", "position_names": names,
    })

    assert response.status_code == 200 and len(prompts) == 2
    assert [position["question"] for position in response.json()["plan"]["positions"]] == angles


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
        spoken_questions[1] = "你擅长的事怎么用到下一件重要的活？"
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
    if question:
        assert prompts[-1]["question_analysis"] == plan["analysis"]["zh"]
    else:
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


def test_tarot_repairs_short_synthesis_and_other_prose_without_redrawing(tarot_client, tarot_settings):
    _, prompts, behavior = tarot_client
    request = TarotRequest(question="这件事我该往哪个方向走？", spread_id="triangle", language="zh", topic="general",
                           cards=[{"id": 11, "reversed": True}, {"id": 1, "reversed": True}, {"id": 20, "reversed": False}])
    behavior["overconfident_report_once"] = True

    readings = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    report = asyncio.run(readings.read(request, "tarot:test"))

    assert report["summary"] == COPIES["zh"][1]
    assert report["synthesis"] == SYNTHESES["zh"]
    assert report["next_step"] == COPIES["zh"][2]
    assert [card["meaning"] for card in report["cards"]] == [
        WORD_CARD_MEANINGS["zh"][card.id][card.reversed] for card in request.cards
    ]
    assert len(prompts) == 2
    assert prompts[0]["cards"] == prompts[1]["cards"]
    assert prompts[0]["cards"][0]["meaning"] == "信息或判断可能有偏差，先检查标准是否公平。"
    assert prompts[1]["correction"]["fields"] == {
        "summary": ["summary"], "synthesis": ["synthesis"], "next_step": ["next_step"],
        "card_1_interpretation": ["cards", 0, "interpretation"],
        "card_2_interpretation": ["cards", 1, "interpretation"],
    }
    draft = json.loads(prompts[1]["correction"]["draft"])
    assert draft["summary"] is None and draft["synthesis"] is None and draft["next_step"] is None
    assert draft["cards"][0]["interpretation"] is None
