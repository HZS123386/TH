import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from threading import Event
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import tarot_library
from backend.app.config import ProviderConfig
from backend.app.main import create_app
from backend.app.mira_chat import LINE_INVITATION, MiraQuestion, answered_turn
from backend.app.tarot_readings import MiraChatWriter
from backend.tests.postgres_fixture import mira_settings


def test_mira_chat_preserves_only_reader_supplied_names():
    bundle = {"language": "zh", "original_question": "我和 Sun 还有机会吗？", "follow_up": "问问 Moon 可以吗？",
              "free_conversation": [{"question": "Star 也认识他。", "answer": "Justice"}],
              "conversation": [{"question": "还有 World", "answer": "Strength"}],
              "cards": [{"id": 8, "reversed": False}, {"id": 11, "reversed": True}]}
    raw = json.dumps({"answer": "Sun、Moon、Star、World 都可以问。Strength 和 Justice 给了不同的提示。"})
    answer, _ = MiraChatWriter.validate(raw, bundle)
    assert answer == "Sun、Moon、Star、World 都可以问。力量 和 正义 给了不同的提示。"


@pytest.mark.parametrize(("context", "completed", "expected"), [
    ("neutral", 2, False), ("neutral", 3, True), ("neutral", 4, False),
    ("continue", 0, True), ("continue", 4, True),
    ("skip", 3, False), (None, 3, False), ("unknown", 3, False),
])
def test_line_invitation_uses_completed_turns_and_skips_uncertain_context(context, completed, expected):
    question = MiraQuestion(index=completed, question="我还没聊够" if context == "continue" else "聊聊吧", language="zh")
    history = [{"question": "之前的问题", "answer": "之前的回答"}] * completed
    raw = json.dumps({"answer": "我在这里。", "line_context": context})
    answer, label = MiraChatWriter.validate(raw, {"language": "zh"})
    turn = answered_turn(question, answer, label, history, 5)
    assert bool(turn.get("line_invited")) is expected
    assert turn["answer"] == answer + ("\n\n" + LINE_INVITATION["zh"] if expected else "")


@pytest.mark.parametrize(("language", "question", "label", "invited"), [
    ("zh", "最近我有些累，陪我聊一会儿好吗？", "continue", False),
    ("zh", "可以接着聊刚才的事吗？", "continue", True),
    ("zh", "我很低落，还想继续聊", "skip", False),
    ("zh", "他想和我继续聊", "neutral", False),
    ("th", "คุยเป็นเพื่อนหน่อยได้ไหมคะ", "continue", False),
    ("th", "ยังคุยไม่จุใจเลยค่ะ", "continue", True),
    ("th", "อยากคุยเรื่องนี้ต่อค่ะ", "continue", True),
])
def test_early_invitation_needs_both_intent_and_current_evidence(language, question, label, invited):
    message = MiraQuestion(index=0, question=question, language=language)
    turn = answered_turn(message, "我在。" if language == "zh" else "ได้เลยค่ะ", label, [], 5)
    assert bool(turn.get("line_invited")) is invited


def test_line_invitation_keeps_valid_answers_and_ignores_missing_labels():
    question = MiraQuestion(index=3, question="还有呢？", language="zh")
    history = [{}, {}, {}]
    answer, label = MiraChatWriter.validate('{"answer":"先歇一会儿。"}', {"language": "zh"})
    assert answered_turn(question, answer, label, history, 5)["answer"] == answer
    long_answer = "好" * 1200
    assert answered_turn(question, long_answer, "continue", history, 5)["answer"] == long_answer


@pytest.mark.parametrize(("mira", "report_ready", "limit"), [
    (True, True, 5), (True, False, 5), (True, True, 10), (False, True, None),
])
def test_paid_chat_uses_one_receipt_and_counts_only_completed_answers(postgres_url, monkeypatch, mira, report_ready, limit):
    origin = "http://127.0.0.1:8001"
    settings = mira_settings(postgres_url, wallet_port=8001)
    settings.tarot_report_provider = "openai"
    settings.providers = {"openai": ProviderConfig(key="fixture", base_url="https://writer.example/v1", model="test")}
    calls, started, release = [], Event(), Event()

    async def reply(request):
        data = json.loads(request.content)
        bundle = json.loads(data["messages"][1]["content"])
        system = data["messages"][0]["content"]
        assert "日常聊天或倾诉时，用一两句" in system
        assert "一个简短括号标注依据" in system and "具体到可证伪" in system
        assert "首句直接点明这张牌" in system and "明确回答这张牌指向什么" in system
        assert "不要讨论牌能否预测、判断或证明什么" in system
        assert "不要加免责声明" in system and "不要把未来写成既定事实" in system
        assert "牌义只支持解读，不能证明现实事件" not in system
        assert "只有用户在本轮主动请求行动建议时才列清单" in system
        assert "3 条建议做的行动和 3 条不建议做的行动" in system
        assert "倾诉、单纯问牌、询问结果或只请你代写消息都不算请求行动建议" in system
        assert "结尾给 3 个可执行的行动建议" not in system
        assert "每组从 1 到 3 编号" in system and "把问题和卡牌换成别的" in system
        assert "巴纳姆式模糊句；绝对化预言；疾病、法律、投资决策建议" in system
        assert "不编造事实、揣测他人内心或保证结果。" in system
        if bundle["language"] == "th":
            assert "用自然的泰语回答" in system and "第二人称“คุณ”" in system
            assert "ไม่ได้รับประกัน" in system and "ไม่ได้ยืนยัน" in system and "มีแนวโน้ม" in system
            assert "ไม่ย้อนตอบคำถามก่อนหน้า" in system
            assert "ฉันควรทำยังไงดีคะ" in system
            assert "“สิ่งที่แนะนำให้ทำ”和“สิ่งที่ควรเลี่ยง”" in system
        else:
            assert "用自然的简体中文回答" in system and "第二人称“你”" in system
            assert "“不保证”“不能证明”" in system and "“倾向于”" in system
            assert "连续问牌只补充新牌带来的信息" in system
            assert "我该怎么办？" in system
            assert "“建议做”和“不建议做”" in system
        calls.append(bundle)
        if len(calls) == 1:
            raise httpx.ConnectError("offline")
        if len(calls) == 2:
            answer = ""
        else:
            if len(calls) == 3:
                started.set()
                assert await asyncio.to_thread(release.wait, 5)
            answer = "可以先约一次短聊。" if bundle["language"] == "zh" else "ลองเริ่มคุยสั้น ๆ ดูนะ"
        # Exercise an early invitation even if the report is unavailable, then switch languages.
        context = "continue" if not report_ready else "neutral"
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps({"answer": answer, "line_context": context})}}]})

    @asynccontextmanager
    async def model_client(self, config=None):
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            yield client

    monkeypatch.setattr(MiraChatWriter, "model_client", model_client)
    ref = {"request_key": "af" * 16, "report_id": "MIRA-CHAT-TEST", "revision": 1}
    cards = [{"id": 9, "reversed": True}, {"id": 18, "reversed": False}, {"id": 19, "reversed": False}]
    scene = tarot_library.SCENES["love_next_3_months"]
    positions = [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]
    body = {"question": scene["question"][1], "language": "zh", "draw_reference": ref}
    proof = {"report_id": ref["report_id"], "request_key": "bb" * 16}
    pay = "/api/tarot/payment"
    chat = "/api/tarot/mira/chat"
    first = {"index": 0, "language": "zh", "question": "那怎么开口？",
             "free_context": [{"question": "他不回呢？", "answer": "先等等。"}]}
    if not report_ready:
        first["question"] = "这个话题我还想再深入聊聊"
    with TestClient(create_app(settings), base_url=origin) as client:
        def send(message=None, key=proof):
            return client.post(chat, json={"proof": key, "message": message})

        assert client.post("/api/tarot/question-analysis?library_only=true", json={
            **body, "spread_options": {"timeline": positions}}).status_code == 200
        assert client.post("/api/tarot/draw-drafts", json={**ref, "picked_cards": cards}).status_code == 204
        entry = "?entry=mira" if mira else ""
        options = client.get(pay + entry).json()
        assert options.get("chat_limit") == (5 if mira else None)
        tracking = {"X-Mira-Visit": "18" * 16, "X-Tarot-Visitor": "27" * 16}
        order = client.post(pay + entry, headers=tracking, json={**body, **proof, "spread_id": "timeline", "topic": "general",
                                              "cards": cards, "method": "FM_ANTOM_TRUEMONEY"}).json()
        with client.app.state.store.connect() as db:
            details = db.execute("SELECT sunlands_order::jsonb AS data FROM life_card_payments WHERE reference=%s",
                                 (order["order_reference"],)).fetchone()["data"]
            assert details.get("miraChatLimit") == (5 if mira else None)
            assert "miraChatLimit" not in details["requestSummary"]
            assert "miraVisit" not in details["requestSummary"]
            assert details.get("miraVisit") == ({"id": "18" * 16, "visitor": client.app.state.store.hash("27" * 16),
                                                 "test": True} if mira else None)
            if limit == 10:
                # Older orders predate the per-order limit.
                db.execute("""UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb - 'miraChatLimit')::text
                              WHERE reference=%s""", (order["order_reference"],))
        assert send(first).status_code == 403
        returned = client.post(order["redirect_url"], headers={"Origin": origin}, follow_redirects=False)
        token = parse_qs(urlsplit(returned.headers["location"]).fragment)["payment-return"][0]
        other = {"report_id": proof["report_id"], "return_token": token}
        paid = client.post(pay + "/status?check=true", json=proof).json()
        assert paid["state"] == "paid"
        if not mira:
            assert send(first).status_code == 403 and not calls
            return
        if not report_ready:
            # Reproduce a verified payment with a terminal report error in this isolated schema.
            with client.app.state.store.connect() as db:
                db.execute("UPDATE tarot_receipts SET paid_reading=NULL WHERE report_id=%s", (ref["report_id"],))
                db.execute("""UPDATE tarot_report_previews SET reading=NULL, failure_code='tarot_report_retry_exhausted'
                              WHERE report_id=%s""", (ref["report_id"],))
            assert client.post(pay + "/status", json=proof).json()["report_resolution"] == "manual_review"
        assert send(first, {**other, "return_token": "0"*64}).status_code == 403
        assert send(first, {**proof, "request_key": "0"*32}).status_code == 403
        assert client.post(chat, json={"proof": proof, "message": first},
                           headers={"origin": "https://other.example"}).status_code == 403
        assert send({**first, "question": " "}).status_code == 422
        assert send({**first, "index": 2}).status_code == 409
        assert not calls
        for _ in range(2):
            assert send(first).status_code == 503
            assert send().json()["turns"] == []
        with ThreadPoolExecutor() as pool:
            pending = pool.submit(send, first)
            try:
                assert started.wait(3)
                assert send(first, other).json()["code"] == "mira_chat_busy"
                assert send().json()["turns"] == []
            finally:
                release.set()
            saved = pending.result().json()
        assert len(saved["turns"]) == 1 and saved["limit"] == limit
        assert send(first, other).json() == saved and len(calls) == 3
        assert calls[-1]["original_question"] == body["question"]
        if report_ready:
            assert calls[-1]["reading_context"]["summary"] == paid["reading"]["summary"]
        else:
            assert not calls[-1]["reading_context"]
        assert [{"id": c["id"], "reversed": c["reversed"]} for c in calls[-1]["cards"]] == cards
        assert calls[-1]["cards"][0]["card"] == "隐士"
        assert calls[-1]["cards"][0]["position"] == "过去"
        assert calls[-1]["cards"][0]["orientation"] == "逆位"
        for i in range(1, limit):
            message = {"index": i, "question": f"แล้วต้องทำอย่างไร {i}", "language": "th"}
            current = send(message, other).json()
            assert calls[-1]["cards"][0]["card"] == "ไพ่ฤๅษี"
            assert calls[-1]["cards"][0]["position"] == "อดีต"
            assert calls[-1]["cards"][0]["orientation"] == "กลับหัว"
            assert len(current["turns"]) == i + 1 and calls[-1]["conversation"] == saved["turns"]
            assert calls[-1]["free_conversation"] == first["free_context"]
            saved = current
        invited = [i for i, turn in enumerate(saved["turns"]) if turn.get("line_invited")]
        assert invited == ([limit - 2] if report_ready else [0])
        assert saved["turns"][invited[0]]["answer"].endswith(LINE_INVITATION["th" if report_ready else "zh"])
        assert sum(t["answer"].count("LINE") for t in saved["turns"]) == 1
        blocked = send({**first, "index": limit})
        assert blocked.status_code == 409 and blocked.json()["code"] == "mira_chat_limit"
        assert send().json() == saved == send(first).json() and len(calls) == limit + 2
        after = client.post(pay + "/status", json=proof).json()
        if report_ready:
            assert after["reading"] == paid["reading"]
        else:
            assert after["report_resolution"] == "manual_review" and "reading" not in after
