"""Offline model responses for the isolated Mira wallet and report contract tests."""

from contextlib import asynccontextmanager, contextmanager
import json
from unittest.mock import patch
from urllib.parse import urlsplit

import httpx

from backend.app.bazi_reports import BaziReports
from backend.app.config import ProviderConfig
from backend.app.tarot_readings import TarotWriter, mira_image_reference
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
        values = json.loads(payload["messages"][1]["content"])
        if values.get("tarot_phase") == "preview":
            lines = (["先观察对方是否愿意尊重你的决定。", "现在需要先厘清彼此的界限。", "接下来看看对方会怎么做。",
                      "请留意下次谈话时对方的反应。"] if values["language"] == "zh" else
                     ["ให้ดูว่าเพื่อนเคารพการตัดสินใจของคุณไหม", "ลองบอกขอบเขตที่สบายใจก่อน",
                      "ลองสังเกตการกระทำในครั้งต่อไป", "คุณให้เวลาตอบได้ ดูว่าอีกฝ่ายถามถึงชีวิตช่วงนี้ของคุณไหม"])
            draft = {"headline": ((values.get("required_timeframe") or "") + " " + lines[0]).strip(),
                     "cards": [{"interpretation": f"[[card_{i+1}]] " + lines[i]} for i in range(len(values["cards"]))]}
        else:
            draft = three_paragraph_draft(values["language"], values["cards"])
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(draft)}}]})

    @asynccontextmanager
    async def client(self, config=None):
        # Keep other clients sharing the fixture's provider (e.g. follow-up chat) offline, too.
        response = reply if isinstance(self, TarotWriter) else lambda request: httpx.Response(503)
        async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as transport:
            yield transport

    with patch.object(BaziReports, "model_client", client):
        yield
