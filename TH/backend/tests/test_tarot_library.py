import json
from contextlib import ExitStack
from dataclasses import replace
from time import monotonic, sleep
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from backend.app import tarot_library
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.config import ProviderConfig, Settings
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.app.tarot_readings import (
    HEADLINE_MAX_LENGTH, POSITIONS, SelectedCard, TarotStory, TarotWriter, card_facts, future_timeframes, public_card_excerpt,
)


def test_library_matching_distinguishes_window_intent_and_context():
    for scene_id, scene in tarot_library.SCENES.items():
        for question in scene["question"]:
            assert tarot_library.match(question, preset_id=scene["preset"]) == (scene_id, "preset")
            assert tarot_library.match(question) == (scene_id, "standard")
        for alias in scene["aliases"]:
            assert tarot_library.match(alias)[0] == scene_id
    for question in ("今后三个月我的感情如何", "ในอีก ๓ เดือนความรักของฉันจะเป็นอย่างไร"):
        assert tarot_library.match(question) == ("love_next_3_months", "intent")
    for question in ("未来三年感情怎么样", "三个月内能和前任复合吗", "我们不适合长期在一起吗",
                     "他是真的忙还是在躲我，他上周没回我", "สามปีข้างหน้าความรักจะเป็นยังไง",
                     "เขาไม่ได้หลบหน้าฉันใช่ไหม", "未来三个月我和他会不会分开"):
        assert tarot_library.match(question, preset_id="home_suggestion_1_1")[0] is None
    assert tarot_library.match("我们适合长期在一起吗？", background="我们异国两年")[0] is None


@pytest.mark.parametrize(("scene_id", "scene"), tarot_library.SCENES.items())
def test_library_validates_all_bilingual_card_positions(scene_id, scene):
    # Rotate the three-card positions so every card and orientation appears in each position.
    for reversed_card in (False, True):
        for offset in range(22):
            cards = [SelectedCard(id=(offset + 7 * index) % 22, reversed=reversed_card) for index in range(3)]
            materials = tarot_library.materials_for("v1", scene_id, cards)
            assert tarot_library.decision_for(materials["th"]) == tarot_library.decision_for(materials["zh"])
            for language, question in zip(("th", "zh"), scene["question"], strict=True):
                story = TarotStory.model_validate(tarot_library.assemble(
                    "v1", scene_id, cards, materials[language], language,
                ))
                facts = [card_facts(card, role, language)
                         for card, role in zip(cards, POSITIONS[scene["spread"]], strict=True)]
                TarotWriter.validate_full(story, {
                    "language": language, "question": question, "topic": "general", "cards": facts,
                    "required_timeframe": next(iter(future_timeframes(question, language)), None),
                })


def test_library_combination_changes_headline_and_advice():
    scene = "love_next_3_months"
    original = [SelectedCard(id=9, reversed=False), SelectedCard(id=18, reversed=False),
                SelectedCard(id=19, reversed=False)]
    reversed_sun = [*original[:2], SelectedCard(id=19, reversed=True)]
    reordered = [original[2], original[1], original[0]]
    reports = [tarot_library.assemble("v1", scene, cards,
               tarot_library.materials_for("v1", scene, cards)["zh"], "zh")
               for cards in (original, reversed_sun, reordered)]
    assert len({report["headline"] for report in reports}) == 3
    assert reports[0]["next_step"] != reports[1]["next_step"]
    assert reports[0]["synthesis"] != reports[2]["synthesis"]


def test_library_draw_persists_both_languages_and_unlocks_one_saved_report(postgres_url, monkeypatch):
    origin = "http://127.0.0.1:8001"
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True,
                        tarot_payment_test_mode=True, tarot_checkout_enabled=True, sunlands_order_only=True,
                        sunlands_app_key="local_payment_test", sunlands_app_secret="local-payment-test-only",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_amount=3200, tarot_sunlands_return_url=origin + "/tarot/")
    reference = {"request_key": "4a" * 16, "report_id": "MIRA-STATIC-TEST", "revision": 1}
    cards = [{"id": 9, "reversed": False}, {"id": 18, "reversed": False}, {"id": 19, "reversed": False}]
    reading = {"topic": "general", "spread_id": "timeline", "language": "zh", "cards": cards,
               "question": "未来三个月，感情会有什么变化？", "draw_reference": reference}
    positions = [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]
    question = {"question": reading["question"], "language": "zh", "spread_options": {"timeline": positions},
                "preset_id": "home_suggestion_1_1", "draw_reference": reference}
    plan_path = "/api/tarot/question-analysis"
    draw_path = "/api/tarot/draw-drafts"
    report_path = "/api/tarot/readings"
    pay_path = "/api/tarot/payment"
    checkout_key = {"request_key": "4b" * 16, "report_id": reference["report_id"]}
    payment = {**reading, **checkout_key, "expected_amount": 3200, "method": "FM_ANTOM_TRUEMONEY"}
    with TestClient(create_app(settings), base_url=origin) as client:
        result = client.post(plan_path, json=question).json()
        assert result["plan"]["library"] == {"version": "v1", "scene": "love_next_3_months", "topic": "general"}
        assert client.post(plan_path + "/status", json=question).json() == {"state": "ready", "result": result}
        assert client.post(draw_path, json={**reference, "picked_cards": cards[:1]}).status_code == 204
        assert client.post(draw_path, json={**reference, "picked_cards": cards[:2]}).status_code == 204
        changed_first = [{"id": 9, "reversed": True}, *cards[1:]]
        assert client.post(draw_path, json={**reference, "picked_cards": changed_first}).status_code == 409
        assert client.post(report_path, json=reading).status_code == 409
        real_assemble = tarot_library.assemble

        def fail_thai(*args, **kwargs):
            if args[-1] == "th":
                raise InvalidBaziReport("test_library_failure")
            return real_assemble(*args, **kwargs)

        with monkeypatch.context() as fault:
            fault.setattr(tarot_library, "assemble", fail_thai)
            assert client.post(draw_path, json={**reference, "picked_cards": cards}).json()["code"] == (
                "tarot_library_assembly_failed"
            )
            with Storage(postgres_url).connect() as db:
                assert db.execute("SELECT COUNT(*) AS count FROM tarot_report_previews").fetchone()["count"] == 0
            assert client.post(pay_path, json=payment).status_code == 409
            assert client.post(draw_path, json={**reference, "picked_cards": [*cards[:2], changed_first[0] | {"id": 19}]}).status_code == 409
        assert client.post(draw_path, json={**reference, "picked_cards": cards}).status_code == 204
        assert client.post(draw_path, json={**reference, "picked_cards": cards[:1]}).status_code == 204
        assert client.post(draw_path, json={**reference, "picked_cards": cards}).status_code == 204
        public = {lang: client.post(report_path, json={**reading, "language": lang}).json() for lang in ("zh", "th")}
        assert all(report["source"] == "library" and "synthesis" not in report and "translation" not in report
                   for report in public.values())
        opened = client.post(pay_path, json=payment)
        assert opened.status_code == 200, opened.json()
        assert "reading" not in opened.json()
        wallet = opened.json()["redirect_url"]
        assert "reading" not in client.post(pay_path + "/status", json=checkout_key).json()
        returned = client.post(wallet, headers={"Origin": origin}, follow_redirects=False)
        assert returned.status_code == 303
        paid = client.post(pay_path + "/status?check=true", json=checkout_key).json()
        assert paid["state"] == "paid"
        for lang, story in (("zh", paid["reading"]), ("th", paid["reading"]["translation"])):
            assert story["language"] == lang and story["headline"] == public[lang]["summary"]
            assert all(card["interpretation"].startswith(text)
                       for card, text in zip(story["cards"], public[lang]["card_previews"], strict=True))
        token = parse_qs(urlsplit(returned.headers["location"]).fragment)["payment-return"][0]
        recovered = client.post(pay_path + "/status", json={"report_id": reference["report_id"], "return_token": token})
        assert recovered.json()["reading"] == paid["reading"]
        assert client.post(report_path, json={**reading, "topic": "connection"}).status_code == 409
    with TestClient(create_app(replace(settings, tarot_static_library_enabled=False)), base_url=origin) as restarted:
        assert restarted.post(report_path, json=reading).json() == public["zh"]
        new_ref = {**reference, "report_id": "MIRA-STATIC-OFF", "request_key": "4c" * 16}
        assert restarted.post(plan_path, json={**question, "draw_reference": new_ref}).json()["plan"]["source"] == "fallback"


def test_blank_draw_uses_saved_roxy_cards_without_a_model(postgres_url):
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True)
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True}, {"id": 11, "reversed": False}]
    reference = {"request_key": "5c" * 16, "report_id": "MIRA-ROXY-BLANK", "revision": 1}
    with TestClient(create_app(settings), base_url="http://fatespread.top") as client:
        for language in ("zh", "th"):
            draw = {"question": "", "cards": cards, "language": language, "draw_reference": reference}
            response = client.post("/api/tarot/spread-focus", json=draw)
            assert response.status_code == 200, response.text
            plan = response.json()["plan"]
            assert plan["source"] == "library" and plan["library"]["scene"] == tarot_library.ROXY_SCENE
            assert plan["core_question"] is None
            preview = client.post("/api/tarot/readings", json={**draw, "spread_id": "universal", "topic": "general"})
            assert preview.status_code == 200, preview.text
            assert preview.json()["source"] == "library" and preview.json()["language"] == language
            assert preview.json()["card_previews"] == [
                public_card_excerpt(tarot_library.roxy_cards()[card["id"]][
                    "reversed" if card["reversed"] else "upright"][language]["detail"])
                for card in cards
            ]
        changed = [{**cards[0], "reversed": True}, *cards[1:]]
        assert client.post("/api/tarot/spread-focus", json={**draw, "cards": changed}).status_code == 409


@pytest.mark.parametrize(("question", "language"), [("", "th"), ("我的学业", "zh")])
def test_line_published_draw_requests_reuse_static_cards(postgres_url, question, language):
    settings = Settings(database_url=postgres_url, app_env="production", tarot_static_library_enabled=True)
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True}, {"id": 11, "reversed": False}]
    reference = {"request_key": "3e" * 16, "report_id": "MIRA-ROXY-LINE-CARDS", "revision": 1}
    with TestClient(create_app(settings), base_url="https://fatespread.top") as client:
        if question:
            analysis = client.post("/api/tarot/question-analysis", json={
                "question": question, "language": language, "spread_id": "universal",
                "position_names": tarot_library.roxy_positions(),
            })
            assert analysis.status_code == 200, analysis.text
            plan = analysis.json()["plan"]
        else:
            focus = client.post("/api/tarot/spread-focus", json={"question": "", "language": language, "cards": cards})
            assert focus.status_code == 200, focus.text
            plan = {"core_question": None, "intent": None,
                    "analysis": {"zh": "看看这三张牌各自带来的提示。", "th": "ลองดูข้อคิดจากไพ่ทั้งสามใบ"},
                    "positions": [{"sequence": index, "name": label, "question": label}
                                  for index, label in enumerate(focus.json()["positions"], 1)]}

        draft = {**reference, "spread_id": "universal", "original_question": question, "reading_question": question,
                 "background": "", "question_plan": plan, "drawn_cards": cards}
        saved = client.post("/api/tarot/draw-drafts", json=draft)
        assert saved.status_code == 204, saved.text
        assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        report = {"question": question, "topic": "general", "spread_id": "universal", "language": language,
                  "cards": cards, "draw_reference": reference}
        preview = client.post("/api/tarot/readings", json=report)
        assert preview.status_code == 200 and preview.json()["source"] == "library", preview.text
        excerpt = public_card_excerpt(tarot_library.roxy_cards()[14]["reversed"][language]["detail"])
        assert preview.json()["card_previews"][1] == excerpt
        receipt = client.post("/api/tarot/receipts?line_claim=true", json={
            **report, "request_key": "4e" * 16, "report_id": reference["report_id"],
        })
        assert receipt.status_code == 200 and receipt.json()["claim_code"], receipt.text
        assert not client.get("/api/tarot/payment").json()["enabled"]


@pytest.mark.parametrize("reading_language", ["th", "zh"])
def test_roxy_fallback_stays_static_until_checkout_and_keeps_its_opening(postgres_url, monkeypatch, reading_language):
    paid_origin = "http://127.0.0.1:8001"
    line_origin = "http://fatespread.top"
    calls = []
    passages = (
        "ลองเลือกเรื่องที่ทั้งสองฝ่ายพร้อมพูดถึง แล้วถามอีกฝ่ายว่าตอนนี้สะดวกคุยเรื่องนั้นไหม",
        "ถ้ามีจังหวะคุยอีกครั้ง ลองเลือกวิธีที่ทั้งคู่คุยกันได้สบาย แล้วดูว่าจะพูดเรื่องค้างได้ครบไหม",
        "หากความเห็นยังต่างกัน ลองหาข้อตกลงเล็ก ๆ ที่ทั้งสองคนทดลองทำได้",
        "ถ้าได้คุยกันอีกครั้ง ให้สังเกตว่าคำตอบนำไปสู่การตกลงเวลาหรือนัดหมายได้จริงไหม",
    )

    async def continue_report(_writer, bundle, **_kwargs):
        calls.append(bundle["frozen_preview"])
        assert bundle["tarot_phase"] == "continuation"
        assert bundle["language"] == reading_language
        continuation = {
            "summary": "เริ่มจากเรื่องที่ทั้งคู่คุยกันได้อย่างใจเย็น แล้วดูว่าจะให้พื้นที่กันพอไหม",
            "synthesis": ["เมื่อทั้งคู่พูดถึงความต้องการของตัวเองได้ชัด ก็มีพื้นที่ทบทวนความเห็นต่างที่เคยค้างอยู่",
                          "ลองตกลงเรื่องที่ทำได้จริงสักอย่าง ถ้าอีกฝ่ายเสนอเวลาที่สะดวก ก็อาจมีพื้นที่ให้สานต่อการติดต่อ"],
            "next_step": "ลองชวนคุยหนึ่งครั้งโดยให้เวลาอีกฝ่ายตอบ ถ้าเขาเสนอเวลาที่ชัดเจน ค่อยตกลงขั้นต่อไป",
        }
        localized_passages, keyword = passages, "คุยให้ชัด"
        if reading_language == "zh":
            continuation = {
                "summary": "现在的线索还比较有限，可以从一次简短的交流看对方是否愿意接话。",
                "synthesis": ["愿意接话和愿意重新相处是两件事，可以再留意双方有没有持续的投入。"],
                "next_step": "选一个容易回答的话题发出邀请，再根据实际回应决定要不要往下谈。",
            }
            localized_passages, keyword = (
                "先回想哪件小事最容易引发分歧，等条件合适再谈这件具体的事。",
                "如果还想主动联系，可以观察对方能不能把话题接下去。",
                "留意两人对下一次联系的期待有没有差别，再决定各自愿意付出多少。",
                "如果交流能稳定下来，可以试着约一次双方都有空的短聊。",
            ), "沟通边界"
        continuation["cards"] = [{"id": card["id"], "reversed": card["reversed"], "keyword": keyword,
                                  "interpretation": passage}
                                 for card, passage in zip(bundle["cards"], localized_passages, strict=True)]
        return TarotWriter.validate(json.dumps(continuation, ensure_ascii=False), bundle)

    monkeypatch.setattr(TarotWriter, "write", continue_report)
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True,
                        providers={"qwen": ProviderConfig(key="fixture", base_url="https://writer.example/v1", model="test")},
                        tarot_payment_test_mode=True, tarot_checkout_enabled=True, tarot_prepare_enabled=True,
                        sunlands_order_only=True,
                        sunlands_app_key="local_payment_test", sunlands_app_secret="local-payment-test-only",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_amount=3200, tarot_sunlands_return_url=paid_origin + "/tarot/")
    spreads = {
        "universal": [{"zh": zh, "th": th} for zh, th in (
            ("眼下", "สถานการณ์"), ("影响", "ปัจจัย"), ("下一步", "ก้าวถัดไป"),
        )],
        "reunion": [{"zh": zh, "th": th} for zh, th in (
            ("分手原因", "เหตุที่เลิกกัน"), ("双方现状", "สถานะตอนนี้"),
            ("复合障碍", "อุปสรรค"), ("复合机会", "โอกาสกลับมาคบ"),
        )],
    }
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True},
             {"id": 11, "reversed": False}, {"id": 18, "reversed": True}]
    with ExitStack() as clients:
        line_settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True)
        line = clients.enter_context(TestClient(create_app(line_settings), base_url=line_origin))
        paid_client = clients.enter_context(TestClient(create_app(settings), base_url=paid_origin))
        assert line.get("/api/tarot/payment").json()["enabled"] is False
        for client, question, spread, count, id_suffix, digit in (
            (line, "我的学业", "universal", 3, "LINE", "6"),
            (paid_client, "ในอีกสามเดือนข้างหน้า ฉันกับแฟนเก่ายังมีโอกาสกลับมาคบกันไหม", "reunion", 4, "PAID", "7"),
        ):
            reference = {"request_key": digit * 32, "report_id": "MIRA-ROXY-" + id_suffix, "revision": 1}
            body = {"question": question, "language": "zh", "spread_options": spreads, "draw_reference": reference}
            plan = client.post("/api/tarot/question-analysis", json=body)
            assert plan.status_code == 200, plan.text
            assert plan.json()["spread_id"] == spread
            assert plan.json()["plan"]["library"]["scene"] == tarot_library.ROXY_SCENE
            for index in range(1, count + 1):
                assert client.post("/api/tarot/draw-drafts",
                                   json={**reference, "picked_cards": cards[:index]}).status_code == 204
            report = {"question": question, "spread_id": spread, "topic": "general", "cards": cards[:count],
                      "draw_reference": reference}
            for language in ("zh", "th"):
                response = client.post("/api/tarot/readings", json={**report, "language": language})
                assert response.status_code == 200, response.text
                preview = response.json()
                assert preview["source"] == "library"
                material = tarot_library.roxy_cards()[14]["reversed"][language]["detail"]
                assert preview["card_previews"][1] == public_card_excerpt(material)
            assert not calls

        client = paid_client
        paid_preview = client.post("/api/tarot/readings", json={**report, "language": reading_language}).json()
        if reading_language == "th":
            assert "ในอีกสามเดือนข้างหน้า" in paid_preview["summary"]
        assert len(paid_preview["summary"]) <= HEADLINE_MAX_LENGTH
        checkout_key = {"request_key": "8" * 32, "report_id": reference["report_id"]}
        receipt_language = "zh" if reading_language == "th" else "th"
        receipt = {**report, **checkout_key, "language": receipt_language}
        prepared = client.post("/api/tarot/payment/prepare", json=receipt)
        assert prepared.status_code == 200, prepared.text
        assert prepared.json()["state"] == "prepared"
        payment = {**receipt, "reading_language": reading_language, "expected_amount": 3200,
                   "method": "FM_ANTOM_TRUEMONEY"}
        opened = client.post("/api/tarot/payment", json=payment)
        assert opened.status_code == 200, opened.text
        assert opened.json()["order_reference"] == prepared.json()["order_reference"]
        assert "reading" not in opened.json()
        repeated = client.post("/api/tarot/payment", json={**payment, "reading_language": receipt_language})
        assert repeated.json()["redirect_url"] == opened.json()["redirect_url"]
        assert "reading" not in client.post("/api/tarot/payment/status", json=checkout_key).json()
        assert not client.app.state.h5_admin.tarot_readings.due_checkout_jobs([], 1)
        assert not calls
        returned = client.post(opened.json()["redirect_url"], headers={"Origin": paid_origin}, follow_redirects=False)
        assert returned.status_code == 303
        deadline = monotonic() + 6
        while monotonic() < deadline:
            paid = client.post("/api/tarot/payment/status?check=true", json=checkout_key).json()
            if paid["state"] != "paid_generating":
                break
            sleep(0.05)
        assert paid["state"] == "paid", paid
        assert len(calls) == 1
        assert paid["reading"]["language"] == reading_language
        assert paid["reading"]["headline"] == paid_preview["summary"]
        assert all(card["interpretation"].startswith(text) for card, text in zip(
            paid["reading"]["cards"], paid_preview["card_previews"], strict=True,
        ))
        token, = parse_qs(urlsplit(returned.headers["Location"]).fragment)["payment-return"]
        recovered = client.post("/api/tarot/payment/status", json={"report_id": reference["report_id"], "return_token": token})
        assert recovered.json()["report"]["language"] == reading_language
        assert recovered.json()["reading"] == paid["reading"]
