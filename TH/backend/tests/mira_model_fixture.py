"""Offline model responses for the isolated Mira wallet and report contract tests."""

from contextlib import asynccontextmanager, contextmanager
import json
from unittest.mock import patch
from urllib.parse import urlsplit

import httpx

from backend.app.bazi_reports import BaziReports
from backend.app.config import ProviderConfig
from backend.app.tarot_readings import MiraChatWriter, TarotWriter, mira_image_reference
from backend.tests.postgres_fixture import test_database_name


def three_paragraph_draft(language, picks):
    from backend.tests.test_tarot_readings import COPIES, FULL_NEXT_STEP, GUIDANCE, SYNTHESES

    zh = language == "zh"
    imagery = [mira_image_reference(pick, language) for pick in picks]
    if not zh:
        imagery = [(line[:68].rpartition(" ")[0] or line) if len(line) > 68 else line for line in imagery]
    judgments = (["对你来说，最难的是不知道怎样重新开口。先看还有没有一句话能让两个人都愿意停下来。",
                  "你可以先给对方一点接话的时间。如果对方主动关心你的近况，谈话就有了新的方向。",
                  "你在意的那份亲近，还要看没有别人牵线的时候，两个人会不会想起对方。",
                  "留心两个人约好的事能不能照常进行，这比一句客套话更值得你看重。"] if zh else
                 ["สำหรับคุณ จุดที่ยากคือการเริ่มบทสนทนา ลองดูว่าอีกฝ่ายหยุดฟังหรือเปล่า",
                  "คุณให้เวลาตอบได้ ดูว่าอีกฝ่ายถามถึงชีวิตช่วงนี้ของคุณไหม",
                  "สิ่งที่คุณอยากรู้จะชัดขึ้นเมื่อทั้งคู่ยังอยากติดต่อกันแม้ไม่มีใครชวน",
                  "การทำตามข้อตกลงเล็ก ๆ จะช่วยให้คุณเห็นทิศทางชัดขึ้น"])
    action = ("如果对方停下来，就聊一句近况；如果对方转身，就先给彼此留点空间。" if zh else
              "ถ้าอีกฝ่ายหยุดฟัง ให้คุยเรื่องใกล้ตัว ถ้าอีกฝ่ายเดินต่อ ให้เวลากันก่อน")
    closing = (["挑一个安静的时刻。", "让对方把话讲完。", "给自己留出考虑时间。",
                "别急着下结论。", "别替对方回答。", "别反复追问。"] if zh else
               ["เลือกเวลาที่สงบ", "ฟังให้จบ", "ให้เวลาตัวเองคิด", "อย่าเพิ่งสรุป", "อย่าตอบแทนใคร", "อย่าถามซ้ำ"])
    guidance = GUIDANCE[language]
    return {
        "cards": [{"id": pick["id"], "reversed": pick["reversed"], "keyword": COPIES[language][3],
                   "interpretation": "\n\n".join([imagery[i], judgments[i], action])} for i, pick in enumerate(picks)],
        "summary": COPIES[language][1], "synthesis": SYNTHESES[language], "next_step": FULL_NEXT_STEP[language],
        "guidance": {**guidance, "farewell": "\n".join([*closing, guidance["farewell"]])},
    }


@contextmanager
def simulated_mira_model(settings):
    offline = settings.tarot_full_report_test and not settings.tarot_checkout_enabled
    if (settings.providers or not (offline or settings.tarot_payment_test_mode) or settings.app_env != "development"
            or not test_database_name(urlsplit(settings.database_url).path.lstrip("/"))):
        raise RuntimeError("Use the isolated Mira test database without model credentials.")
    settings.tarot_report_provider = "openai"
    settings.providers = {"openai": ProviderConfig(key="test-only", base_url="https://fixture.invalid", model="gpt-6.1-sol")}

    def reply(request):
        payload = json.loads(request.content)
        responses = request.url.path.endswith("/responses")
        values = json.loads(payload["input" if responses else "messages"][1]["content"])
        if values.get("tarot_phase") == "preview":
            lines = (["先观察对方是否愿意尊重你的决定。", "现在需要先厘清彼此的界限。", "接下来看看对方会怎么做。",
                      "请留意下次谈话时对方的反应。"] if values["language"] == "zh" else
                     ["ให้ดูว่าเพื่อนเคารพการตัดสินใจของคุณไหม", "ลองบอกขอบเขตที่สบายใจก่อน",
                      "ลองสังเกตการกระทำในครั้งต่อไป", "คุณให้เวลาตอบได้ ดูว่าอีกฝ่ายถามถึงชีวิตช่วงนี้ของคุณไหม"])
            draft = {"headline": ((values.get("required_timeframe") or "") + " " + lines[0]).strip(),
                     "cards": [{"interpretation": f"[[card_{i+1}]] " + lines[i]} for i in range(len(values["cards"]))]}
        else:
            draft = three_paragraph_draft(values["language"], values["cards"])
        version = values.get("library_version")
        if version in ("v10", "v11", "v12", "v13"):
            zh = values["language"] == "zh"
            if values["tarot_phase"] == "preview":
                note = ("这是离线测试。把注意力放在你能确认的一件小事上，看看下一次发生了什么变化。"
                        if zh else " ทดสอบ")
                for card, material in zip(draft["cards"], values["library_notes"]["faces"], strict=True):
                    card["interpretation"] = material + note
            else:
                if version in ("v11", "v12", "v13"):
                    from backend.tests.test_tarot_v11 import sample_tail
                    draft.update(sample_tail(values))
                evidence = ("这一步最难的地方，也许是给答案一点时间。你可以先想想，什么样的变化会让你更愿意再试一次。"
                            "等到那件事发生时，看看实际结果和自己原来的猜测有什么不同，再决定之后要把多少心力放在这里。"
                            if zh else " ลองดูสิ่งที่เกิดขึ้นจริงก่อนตัดสินใจว่าจะเดินต่ออย่างไร และให้เวลาตัวเองคิดอีกครั้ง"
                            " คุณไม่จำเป็นต้องตอบในตอนนี้")
                actions = (["如果事情有了变化，就记下当时做了什么。如果还没有新的线索，就先把注意力放回原来的安排。",
                            "如果对方有时间，就约一个彼此方便说话的时刻。如果眼下不方便，就先把最想说的话写下来。",
                            "如果这次尝试让你感到轻松，下次可以再试一次。如果一直要你费力维持，就允许自己先休息一下。",
                            "如果还有具体的问题，就找机会问一件。如果心里已经有了答案，就照自己的节奏先走一步。"]
                           if zh else ["ถ้าเห็นความเปลี่ยนแปลงให้จดไว้ ถ้ายังไม่เห็นให้เวลากับตัวเอง",
                                       "ถ้ามีเวลาให้ลองนัดคุยกัน ถ้ายังไม่พร้อมให้เขียนสิ่งที่อยากบอกไว้ก่อน",
                                       "ถ้าลองแล้วสบายใจให้ลองอีกครั้ง ถ้าต้องฝืนตลอดให้พักบ้าง",
                                       "ถ้ายังมีข้อสงสัยให้ถามทีละข้อ ถ้าชัดแล้วให้ทำตามจังหวะของคุณ"])
                for card, action in zip(draft["cards"], actions):
                    _, judgment, _ = card["interpretation"].split("\n\n")
                    card["interpretation"] = judgment + evidence + "\n\n" + action
                if version in ("v12", "v13"):
                    from backend.tests.test_tarot_v12 import add_forecast
                    add_forecast(draft, values["language"])
            if version == "v13":
                from backend.tests.test_tarot_v13 import size_fixture
                size_fixture(values, draft)
            if values.get("open_section"):
                from backend.tests.test_tarot_v10 import open_fixture
                draft = open_fixture(values, draft)
        if responses:
            part = {"type": "output_text", "text": json.dumps(draft)}
            return httpx.Response(200, json={"status": "completed", "output": [{"type": "message", "content": [part]}]})
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(draft)}}]})

    def chat_reply(request):
        payload = json.loads(request.content)
        entry = (payload.get("messages") or payload["input"])[1]
        question = json.loads(entry["content"])
        answer = "可以先约一次短聊。" if question["language"] == "zh" else "ลองเริ่มคุยสั้น ๆ ดูนะ"
        result = json.dumps({"answer": answer, "line_context": "neutral"})
        if "input" in payload:
            part = {"type": "output_text", "text": result}
            return httpx.Response(200, json={"status": "completed", "output": [{"type": "message", "content": [part]}]})
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": result}}]})

    @asynccontextmanager
    async def client(self, config=None):
        response = chat_reply if isinstance(self, MiraChatWriter) else (
            reply if isinstance(self, TarotWriter) else lambda request: httpx.Response(503))
        async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as transport:
            yield transport

    with patch.object(BaziReports, "model_client", client):
        yield
