"""Exercise real draw, model wire format, frozen preview and entitlement boundaries offline."""
import asyncio
import json
from dataclasses import replace
from time import monotonic, sleep

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import tarot_library
from backend.app.config import ProviderConfig
from backend.app.main import create_app
from backend.app.tarot_library import catalog, v10, v13
from backend.tests.test_tarot_v13 import size_fixture
from backend.app.storage import Storage
from backend.app.tarot_readings import InvalidBaziReport, TarotReadings, TarotWriter
from backend.tests.postgres_fixture import mira_settings


@pytest.mark.parametrize("event,code", [
    (None, "incomplete"),
    ({"type": "response.incomplete", "response": {"status": "incomplete"}}, "incomplete"),
    ({"type": "response.failed"}, "upstream_protocol"),
    ({"type": "error", "error": {"type": "invalid_request_error", "code": "invalid_prompt"}},
     "model_prompt_rejected"),
    ({"type": "error", "code": "credit_balance_exhausted"}, "model_quota_exhausted"),
    ({"type": "error", "error": {"type": "insufficient_quota"}}, "model_quota_exhausted"),
    ({"type": "response.failed", "response": {"error": {"code": "credit_balance_exhausted"}}},
     "model_quota_exhausted"),
    ({"type": "response.refusal.delta"}, "model_refusal"),
    ({"type": "response.completed", "response": {"status": "completed", "output": [
        {"type": "message", "content": [{"type": "output_text", "text": "different"}]}]}}, "upstream_protocol"),
])
def test_ultrafast_preview_requires_matching_completed_text(monkeypatch, event, code):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from backend.app.bazi_reports import BaziReports

    config = ProviderConfig("test-only", "https://fixture.invalid/v1", "gpt-6.1-sol")
    writer = BaziReports(None, SimpleNamespace(bazi_report_provider="openai", providers={"openai": config}), None)
    writer.record_model_usage = Mock()
    packets = [{"type": "response.output_text.delta", "delta": '{"headline":"开头"}'}]
    if event:
        packets.append(event)
    stream = "".join("data: " + json.dumps(item) + "\n\n" for item in packets)
    transport = httpx.MockTransport(lambda request: httpx.Response(
        200, headers={"Content-Type": "text/event-stream"}, content=stream))
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=transport, **kwargs))
    with pytest.raises(InvalidBaziReport, match=code):
        asyncio.run(writer.write({"reading": "tarot", "language": "zh"}, service_tier="ultrafast",
                                 reasoning_effort="medium"))
    assert writer.record_model_usage.call_args.args[3] is False


def test_opening_stream_only_releases_checked_headline_text():
    from backend.app.tarot_readings import preview_headline_prefix

    bundle = dict(language="zh", library_version="v12", tarot_phase="preview", topic="general",
                  question="接下来一个月，编辑愿意谈出版吗？", required_timeframe="接下来一个月",
                  cards=[{"id": 21, "reversed": False}])
    first = "接下来一个月，我不太看好"
    start = '{"headline":"'
    assert preview_headline_prefix(start + first, bundle, "") == first
    assert preview_headline_prefix(start + first, bundle, first) is None
    assert preview_headline_prefix(start + "接下来一个月，改变看法", bundle, first) is None
    for raw in (start + "没有时间范围", start + first + "[[card_", start + first + "一定会",
                start + first + '","summary":"未解锁', '{"cards":[{"headline":"接下来一个月"',
                start + first + "mixed language", start + first + "sk-"):
        assert preview_headline_prefix(raw, bundle, "") is None


def test_materials_are_complete_and_versioned():
    assert catalog.verified_release("v10") == catalog.digest(catalog.editorial_inventory())
    assert len(v10.TOPICS) == 30 and len(v10.FACES) == 44
    for language in ("zh", "th"):
        for scene in tarot_library.SCENES:
            for position in range(len(tarot_library.scene_for("v10", scene)["positions"])):
                results = set()
                for face in range(44):
                    cards = [{"id": (face // 2 + i - position) % 22, "reversed": bool(face % 2)}
                             for i in range(len(tarot_library.scene_for("v10", scene)["positions"]))]
                    notes = v10.notes(scene, cards, language)
                    assert notes["question_distinction"]
                    results.add(notes["faces"][position])
                assert len(results) == 44
        assert "question_distinction" not in v10.notes("roxy_general", [], language)


def test_keep_the_opening_and_add_only_two_paragraphs():
    prefix = "山顶的灯照亮了脚边几步。" * 7
    rich = "她停下来听你说完，也许是想知道你的近况。" * 6
    action = "如果她愿意说下去，就顺着她的问题聊一会儿。如果她只点头，就先给彼此留点空间，别急着追问。"
    assert not v10.opening_issue(prefix)
    assert v10.opening_issue("这件事会有转机。")
    assert v10.opening_issue(prefix + "\n" + prefix)
    assert v10.opening_issue(prefix * 3)
    assert v10.minimum_continuation("字" * 158) == 235
    assert v10.minimum_continuation(prefix) == 155
    assert not v10.continuation_issue(prefix, rich + "\n\n" + action, "zh")
    assert v10.continuation_issue(prefix, prefix + "\n\n" + rich + "\n\n" + action, "zh")
    assert v10.continuation_issue(prefix, rich + "\n\n" + rich[::-1], "zh")


def test_distinguish_possible_meeting_from_invented_history():
    bundle = {"language": "zh", "library_version": "v10", "question": "我们还能像从前那样亲近吗？"}
    for line in ("一次聚会能给你们共同的回忆。", "一次散步可以让你们有机会好好说话。"):
        TarotWriter.validate_full_sections([("summary", ("summary",), line)], (), bundle)
    for line in ("你们上周有过一次约会。", "一次旅行已经让你们重新走到了一起。", "上周，一次聚会让你们重新见了面。"):
        with pytest.raises(InvalidBaziReport, match="tarot_grounding"):
            TarotWriter.validate_full_sections([("summary", ("summary",), line)], (), bundle)


def test_different_openings_cannot_hide_the_same_action():
    ending = "如果还可以再谈一次，就留一个具体的问题。如果眼下不方便，就把想说的先写下来。"
    sections = [(f"card_{i + 1}", ("cards", i, "interpretation"), opening + "\n\n" + ending)
                for i, opening in enumerate(("先看那次争执留下了什么。", "眼前让你难受的是总得先开口。"))]
    with pytest.raises(InvalidBaziReport, match="tarot_prose") as caught:
        TarotWriter.validate_full_sections(sections, (), {"language": "zh", "library_version": "v10"})
    assert any("distinct role" in message for message in caught.value.field_errors)


QUESTIONS = {
    "novel": "我把外婆留下的菜谱整理成小册子，第一本该送给谁才最有意义？",
    "friend": "我和最好的朋友因为一场误会，已经两个月没说话了。下周在同学聚会上又要见面了，如果我先跟她打招呼，我们还能像以前那样亲近吗？",
    "preset": "未来三个月，感情会有什么变化？",
    "custom": "ฉันกำลังจะย้ายไปทำงานที่เชียงใหม่ จะปรับตัวกับทีมใหม่ได้ไหม",
}


def sample(lang, picks, phase, window):
    # Synthetic transport fixture. Never send test prompts or credentials over the network.
    if lang == "zh":
        titles = ["先看什么变了", "给对方接话的时间", "看见微小的回应"]
        first = ["闪电劈落了王冠。过去你很确定的事，如今也许需要反复琢磨才能开口。",
                 "轻轻扶着狮子的手，让我注意到你愿意主动靠近，同时又担心用力过头。",
                 "水从壶里缓缓落下。我更看好关系逐渐恢复自然，尤其在你们重新找到共同话题时。"]
        ends = "最让你在意的也许是，开口之后会听到热情的回应，还是仅仅出于礼貌的问候。"
        evidence = "一个可以留意的细节是，当话题被打断，如果对方绕回来把话说完，你就有理由多一点信心。"
        actions = ["如果你心里最重的是委屈，就先记下自己当时的本意。如果更多是想念，就想想最想分享的那件小事。",
                   "如果对方愿意接着说，就听听她的感受，再说自己的想法。如果她的回答很短，就让这次问候先停在这里。",
                   "如果还有没聊完的话，就在方便时把那张照片发过去。如果她想安静一阵，就留一点时间给她。"]
        development = ["你最难受的也许是，最熟悉的人如今成了最难开口的那个人。", "最难的几秒钟或许是在你主动之后，仍能给她留出接话的时间。", "你真正想要的是散场以后还有人愿意分享那些微不足道的小事。"]
        contrast = "要是两个人只有在别人牵线时才聊得自然，那就先把期待放在友好相处上。你也可以为自己多留一些时间。"
        summary = "先允许有一点生疏，两个人慢慢把难以谈论的事情说开。"
        lines = ["说出一句问候", "听完对方的话", "为具体的事道歉", "别急着解释", "别请别人打听", "别连续追问", "愿你们还会互相分享笑话"]
    else:
        titles = ["จังหวะที่เปลี่ยนไป", "ความกล้าในวันนี้", "ค่อย ๆ กลับมามั่นใจ"]
        first = ["แสงที่ส่องลงมาทำให้เห็นสิ่งที่เคยมั่นใจได้ชัดขึ้น",
                 "มือที่แตะตัวสิงโตทำให้เห็นความกล้าที่จะเริ่มพูดก่อน",
                 "น้ำจากเหยือกค่อย ๆ ไหลลงมา คุณอาจเห็นโอกาสจากเรื่องเล็ก ๆ"]
        ends = " ลองสังเกตว่าคุณเริ่มคุยเรื่องงานโดยไม่ต้องเตรียมทุกคำได้เมื่อไหร่"
        evidence = " คนที่ย้อนกลับมาอธิบายงานให้ฟังหลังจบการประชุมอาจช่วยให้คุณเข้าใจวิธีทำงานของทีมได้ดีขึ้น"
        actions = ["ถ้ามีขั้นตอนที่ยังไม่เข้าใจให้จดตรงนั้นไว้ ถ้าทำได้แล้วลองสรุปวิธีให้คนในทีมฟังสั้น ๆ",
                   "ถ้าเพื่อนร่วมทีมมีเวลาให้ลองถามหนึ่งเรื่อง ถ้ายังยุ่งอยู่ให้จดคำถามไว้คุยในเวลาที่เหมาะสม",
                   "ถ้าได้คำแนะนำให้ลองทำตามหนึ่งครั้ง ถ้ายังติดขัดให้ชวนหัวหน้าดูตัวอย่างงานไปด้วยกัน"]
        development = ["คุณอาจกลัวว่าการถามจะทำให้คนมองว่ายังไม่พร้อม", "การรอคำตอบในความเงียบอาจทำให้คุณลังเล",
                       "สิ่งสำคัญคือทีมพร้อมเปิดพื้นที่ให้คุณได้เรียนรู้แค่ไหน"]
        contrast = ""
        summary = "คุณมีโอกาสค่อย ๆ ปรับตัวเข้ากับเพื่อนร่วมงานได้"
        lines = ["เริ่มทักก่อน", "ฟังให้จบ", "ลองลงมือทำ", "อย่าเร่ง", "อย่าถามซ้ำ", "อย่าด่วนสรุป", "ขอให้คุณยิ้มได้อีกครั้ง"]
    if phase == "preview":
        return {"headline": ((window or "") + summary), "cards": [
            {**p, "interpretation": first[i] + ends} for i, p in enumerate(picks)]}
    return {"cards": [{**p, "keyword": titles[i], "interpretation": development[i] + evidence + contrast + "\n\n" + actions[i]}
                      for i, p in enumerate(picks)], "summary": ends.strip(), "synthesis": first[:2],
            "next_step": actions[1].split("。")[0] if lang == "zh" else actions[1].split(" ")[0],
            "guidance": {"week": [s + titles[0] for s in first + [actions[1]]],
                                               "stages": [s + titles[1] for s in first], "farewell": "\n".join(lines)}}


def open_fixture(data, tail):
    assert data["tarot_phase"] == "continuation" and "outline" not in data
    assert len(data["frozen_preview"]["cards"]) == len(tail["cards"])
    return {
        "cards": dict(cards=tail["cards"]),
        "outlook": dict(summary=tail["summary"], synthesis=tail["synthesis"], stages=tail["guidance"]["stages"]),
        "actions": dict(next_step=tail["next_step"], week=tail["guidance"]["week"], farewell=tail["guidance"]["farewell"]),
    }[data["open_section"]]


def install_transport(monkeypatch, picks, calls, *, version, repair=False, quota_once=False):
    concurrent = set()
    started = asyncio.Event()
    checkout_allowed = asyncio.Event()

    async def respond(request):
        nonlocal quota_once
        assert request.url.host == "fixture.invalid"
        payload = json.loads(request.content)
        responses = request.url.path == "/responses"
        data = json.loads(payload["input" if responses else "messages"][1]["content"])
        assert data["library_version"] == version
        assert payload["model"] == "gpt-6.1-sol"
        free_form = version in ("v12", "v13") and data["question"] != QUESTIONS["preset"]
        assert responses == (free_form and data["tarot_phase"] == "preview")
        if responses:
            if quota_once:
                quota_once = False
                return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                      content='data: {"type":"error","error":{"code":"credit_balance_exhausted",'
                                              '"type":"insufficient_quota","message":"private billing data"}}\n\n')
            assert payload["reasoning"] == {"effort": "medium"}
            assert payload["text"] == {"format": {"type": "json_object"}}
            assert payload["store"] is False and payload["stream"] is True
            assert payload["max_output_tokens"] == TarotWriter.max_output_tokens
            assert not {"messages", "stream_options", "response_format", "max_completion_tokens"} & payload.keys()
        else:
            assert request.url.path == "/chat/completions" and payload["reasoning_effort"] == "medium"
            paid_v13 = version == "v13" and data["question"] in (QUESTIONS["friend"], QUESTIONS["preset"])
            if part := data.get("open_section"):
                assert payload["response_format"]["type"] == "json_schema"
                contract = payload["response_format"]["json_schema"]
                assert contract["strict"] is True
                root = contract["schema"]
                expected = {"cards": ["cards"], "outlook": ["summary", "synthesis", "stages"],
                            "actions": ["next_step", "week", "farewell"]}[part]
                assert root["additionalProperties"] is False
                assert list(root["properties"]) == root["required"] == expected
                for key, field in root["properties"].items():
                    if key == "cards":
                        assert field["type"] == "array"
                        card = field["items"]
                        assert card["additionalProperties"] is False
                        assert set(card["properties"]) == set(card["required"]) == {"keyword", "interpretation"}
                    elif paid_v13 and key in ("synthesis", "stages", "week"):
                        assert field["minItems"] == field["maxItems"] == (4 if key == "week" else 3)
                        assert field["items"]["type"] == "string"
                    elif paid_v13:
                        assert field["type"] == "string" and field["maxLength"] > field["minLength"]
                    elif key in ("synthesis", "stages", "week"):
                        assert field == {"type": "array", "items": {"type": "string"}}
                    else:
                        assert field == {"type": "string"}
            elif version == "v13" and data["tarot_phase"] == "continuation" and not free_form:
                fmt = payload["response_format"]
                assert fmt["type"] == "json_schema" and fmt["json_schema"]["strict"]
                schema = fmt["json_schema"]["schema"]
                if correction := data.get("correction"):
                    assert set(schema["required"]) == set(correction["fields"])
                else:
                    assert schema["properties"]["cards"]["minItems"] == schema["properties"]["cards"]["maxItems"] == len(picks)
                    card = schema["$defs"]["CardReading"]
                    assert set(card["required"]) == {"keyword", "interpretation"}
                    limits = data["frozen_preview"]["cards"]
                    assert card["properties"]["interpretation"]["maxLength"] == max(c["max_continuation_characters"] for c in limits)
                    assert card["properties"]["interpretation"]["minLength"] == min(c["min_continuation_characters"] for c in limits)
                    week = schema["$defs"]["TarotGuidance"]["properties"]["week"]
                    assert week["items"]["type"] == "string" and week["minItems"] == week["maxItems"] == 4
            else:
                assert payload["response_format"] == {"type": "json_object"}
        if free_form:
            assert payload["service_tier"] == ("ultrafast" if responses else "fast")
        else:
            assert "service_tier" not in payload
        if version in ("v11", "v12", "v13"):
            assert len(data["library_notes"]["inner_tension"]) == len(picks)
        assert len(data["library_notes"]["roxy_keywords"]) == len(picks)
        assert len(set(data["library_notes"]["faces"])) == len(picks)
        calls.append(data)
        output = sample(data["language"], picks, data["tarot_phase"], data.get("required_timeframe"))
        if data.get("stage") == "tarot_preview":
            assert request.extensions["timeout"]["read"] == 25
            if version == "v13":
                size_fixture(data, output)
        if data.get("open_section"):
            assert request.extensions["timeout"]["read"] == (65 if data["question"] == QUESTIONS["friend"] else 60)
            assert calls[0]["stage"] == "tarot_preview"
            concurrent.add(data["open_section"])
            if len(concurrent) == 3:
                started.set()
            await asyncio.wait_for(started.wait(), 4)
            assert checkout_allowed.is_set(), "private work started before checkout"
            if version == "v13" and data["question"] == QUESTIONS["friend"]:
                part = data["open_section"]
                if sum(c.get("open_section") == part for c in calls) == 1:
                    if part == "actions":
                        raise httpx.ConnectError("connection unavailable")
                    if part == "outlook":
                        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                              content='data: {"error":{"type":"server_error"}}\n\n')
            if (data["open_section"] == "outlook" and data["question"] == QUESTIONS["custom"]
                    and not data.get("retry_issue")):
                raise httpx.ReadTimeout("slow first token")
            from backend.tests.test_tarot_v11 import sample_tail
            from backend.tests.test_tarot_v12 import add_forecast
            output.update(sample_tail(data))
            add_forecast(output, data["language"])
            if version == "v13":
                size_fixture(data, output)
            output = open_fixture(data, output)
            if data["open_section"] == "cards":
                output["cards"] = [{k: c[k] for k in ("keyword", "interpretation")} for c in output["cards"]]
            if data["open_section"] == "actions" and data["question"] == QUESTIONS["novel"]:
                output["week"][0] = "请等待。"
        elif data["tarot_phase"] == "continuation":
            if version in ("v11", "v12", "v13"):
                from backend.tests.test_tarot_v11 import sample_tail
                output.update(sample_tail(data))
                if version in ("v12", "v13"):
                    from backend.tests.test_tarot_v12 import add_forecast
                    add_forecast(output, data["language"])
            if version == "v13":
                size_fixture(data, output)
            for card in data["frozen_preview"]["cards"]:
                if version == "v13":
                    assert card["min_continuation_characters"] == v13.minimum(card["interpretation"])
                    assert card["max_continuation_characters"] == 598 - len(card["interpretation"])
                    continue
                assert card["min_continuation_characters"] == v10.minimum_continuation(card["interpretation"])
                limit = 560 if version == "v12" and data["language"] == "th" else 420
                assert card["max_continuation_characters"] == min(420, limit - 2 - len(card["interpretation"]))
        if data.get("stage") == "tarot_repair":
            assert data["question"] == QUESTIONS["novel"]
            assert data["correction"]["fields"] == {"guidance_week_0": ["guidance", "week", 0]}
            output = {"guidance_week_0": output["guidance"]["week"][0]}
        elif repair and len(calls) == (1 if version in ("v12", "v13") else 2):
            output["cards"][1]["interpretation"] = "接下来先观察。"
        elif repair and len(calls) == (2 if version in ("v12", "v13") else 3):
            assert data["correction"]["fields"] == {"card_2_interpretation": ["cards", 1, "interpretation"]}
            output = {"card_2_interpretation": output["cards"][1]["interpretation"]}
        else:
            assert "correction" not in data, (data.get("correction", {}).get("fields"), data.get("retry_issue"))
        text = json.dumps(output, ensure_ascii=False)
        if payload.get("stream"):
            if data.get("stage") == "tarot_preview":
                class PreviewChunks(httpx.AsyncByteStream):
                    async def __aiter__(self):
                        cut = text.index(output["headline"]) + 13
                        for fragment, reason in ((text[:cut], None), (text[cut:], "stop")):
                            chunk = {"choices": [{"finish_reason": reason, "delta": {"content": fragment}}]}
                            if responses:
                                chunk = {"type": "response.output_text.delta", "delta": fragment}
                            yield ("data: " + json.dumps(chunk) + "\n\n").encode()
                            await asyncio.sleep(0.02)
                        if responses:
                            result = {"status": "completed", "id": "resp_fixture", "service_tier": "ultrafast",
                                      "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}],
                                      "usage": {"input_tokens": 200, "input_tokens_details": {"cached_tokens": 100},
                                                "output_tokens": 50}}
                            yield ("data: " + json.dumps({"type": "response.completed", "response": result}) + "\n\n").encode()
                        else:
                            yield b"data: [DONE]\n\n"

                return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=PreviewChunks())
            choice = {"finish_reason": "stop", "delta": {"content": text}}
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  content=f"data: {json.dumps({'choices': [choice]})}\n\ndata: [DONE]\n\n")
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": text}}]})

    real = httpx.AsyncClient

    def offline_client(**kwargs):
        # Keep the wallet's own local simulator and intercept every model request.
        transport = kwargs.setdefault("transport", httpx.MockTransport(respond))
        assert isinstance(transport, httpx.MockTransport)
        return real(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", offline_client)
    return checkout_allowed


@pytest.mark.parametrize("entry,case", [("h5", "friend"), ("mira", "friend"), ("h5", "preset"),
                                        ("mira", "preset"), ("h5", "custom"), ("mira", "novel")])
@pytest.mark.parametrize("version", ["v10", "v11", "v12", "v13"])
def test_v10(postgres_url, monkeypatch, entry, case, version):
    lang = "th" if case == "custom" else "zh"
    calls = []
    ref = {"request_key": "ab" * 16, "report_id": "MIRA-EDITION", "revision": 1}
    picks = [{"id": i, "reversed": case == "custom" and i == 8} for i in (16, 8, 17)]
    positions = [{"zh": a, "th": b} for a, b in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    question = QUESTIONS[case]
    plan_body = {"question": question, "language": lang, "topic": "general", "draw_reference": ref,
                 "spread_options": {"timeline": positions}}
    report = {"question": question, "language": lang, "cards": picks, "spread_id": "timeline",
              "topic": "general", "draw_reference": ref}
    if case == "custom":
        plan_body.update(background="ฉันอยู่กรุงเทพ", clarified_question="จะเริ่มคุยกับทีมใหม่อย่างไรดี")
        report["question"] = plan_body["clarified_question"]
    providers = {"openai": ProviderConfig(key="local-fixture-key", model="gpt-6.1-sol", base_url="https://fixture.invalid",
                                          reasoning_effort="low")}
    recover_quota = version == "v13" and entry == "h5" and case == "friend"
    checkout_allowed = install_transport(monkeypatch, picks, calls, version=version, repair=case == "preset",
                                         quota_once=recover_quota)
    static = version in ("v12", "v13") and case == "preset"
    wallet = case == "friend" or static
    settings = replace(mira_settings(postgres_url, wallet_port=5186 if wallet else None),
                       tarot_sunlands_amount=3200, tarot_prepare_enabled=entry == "h5" and wallet,
                       tarot_prepare_percent=100, tarot_report_provider="openai", providers=providers)
    extra = "&library_only=true" if entry == "mira" else ""
    path = "question-analysis?entry=" + entry + extra
    read_path = "readings" + ("?library_only=true" if entry == "mira" else "")
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186/api/tarot/", client=("127.0.0.1", 50000)) as client:
        headers = {"X-Tarot-Library": version}
        if entry == "mira":
            assert client.post("draw-drafts", json={**ref, "spread_id": "timeline", "picked_cards": picks}).status_code == 204
            headers.update({"X-Mira-Draw": "saved", "X-Mira-Preview": "stream"})
        response = client.post(path, headers=headers, json=plan_body)
        assert response.status_code == 200, response.text
        plan = response.json()["plan"]
        assert plan["library"]["version"] == version
        assert (plan["library"]["scene"] == "love_next_3_months") == (case == "preset")
        if entry != "mira":
            locked = client.post("draw-drafts", json={**ref, "picked_cards": picks})
            assert locked.status_code == 204, locked.text
        assert not calls
        streaming = version in ("v12", "v13") and case in ("novel", "custom", "friend")
        headers = {"Accept": "text/event-stream"} if streaming else {}
        if case in ("novel", "custom"):
            headers["X-Tarot-Headline"] = "stream"
        if recover_quota:
            key = {"request_key": "bc" * 16, "report_id": ref["report_id"]}
            first = {**key, "draw_reference": ref, "first_card": picks[0], "language": lang}
            prepared = client.post("payment/prepare", json=first).json()
            assert prepared["state"] == "prepared"
            failed = client.post(read_path, json=report, headers=headers)
            assert [json.loads(line[6:]) for line in failed.text.splitlines() if line.startswith("data: ")] == [
                {"type": "error", "code": "preview_model_limited"}
            ]
            opened = client.post("payment", json={**report, **key, "method": "FM_ANTOM_TRUEMONEY", "expected_amount": 3200})
            assert opened.status_code == 200 and opened.json()["redirect_url"]
            assert opened.json()["order_reference"] == prepared["order_reference"]
            assert client.post("payment/status", json=key).json()["state"] == "pending"
            assert not calls
        response = client.post(read_path, json=report, headers=headers)
        assert response.status_code == 200, (response.text, [c.get("retry_issue") or c.get("correction") for c in calls])
        if streaming:
            frames = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            assert frames[-1]["type"] == "result"
            public = frames[-1]["report"]
            if case == "friend":
                assert not any(e["type"] == "headline_part" for e in frames)
            else:
                assert frames[0] == {"type": "headline_part", "text": public["summary"][:13].strip()}
                assert [e["text"] for e in frames if e["type"] == "headline"] == [public["summary"]]
        else:
            public = response.json()
        assert len(public["card_previews"]) == 3 and "guidance" not in public and "next_step" not in public
        assert client.post(read_path, json=report).json() == public
        parallel = version in ("v12", "v13") and case != "preset"
        if static:
            assert not calls and not plan["ai_preview"] and public["source"] == "library"
        else:
            assert calls[0]["question"] == question
            assert len(calls) == 1
            assert ("question_distinction" in calls[0]["library_notes"]) == (case == "preset")
        if case == "friend":
            assert "私下再联系" in calls[0]["library_notes"]["context_hint"]
        if case == "novel":
            assert "context_hint" not in calls[0]["library_notes"]
        if case == "custom":
            assert "หน้าที่" in calls[0]["library_notes"]["context_hint"]
            assert calls[0]["background"] == plan_body["background"]
            assert calls[0]["clarified_question"] == report["question"]
        assert client.post(read_path, json={**report, "cards": picks[::-1]}).status_code == 409
        if wallet:
            assert settings.tarot_payment_test_mode
            key = {"request_key": "bc" * 16, "report_id": ref["report_id"]}
            receipt = {**report, **key}
            if entry == "h5" and not recover_quota:
                assert client.post("payment/prepare", json=receipt).json()["state"] == "prepared"
            path = "payment?entry=mira" if entry == "mira" else "payment"
            if not recover_quota:
                opened = client.post(path, json={**receipt, "method": "FM_ANTOM_TRUEMONEY", "expected_amount": 3200})
                assert opened.status_code == 200, opened.text
            pending = client.post("payment/status", json=key).json()
            assert pending["state"] == "pending" and "reading" not in pending
            if version in ("v12", "v13"):
                service = TarotReadings(Storage(postgres_url), settings, asyncio.Semaphore(3))
                signal = {**key, "method": "FM_ANTOM_TRUEMONEY", "order_reference": opened.json()["order_reference"]}
                for _ in range(2):
                    assert client.post("payment/handoff", json=signal).status_code == 204
                request_hash = service.store.hash(key["request_key"])
                assert service.checkout_input(request_hash) is None and not service.due_checkout_jobs([], 1)
                formal = service.formal_for_receipt(request_hash)
                assert formal["reading"] is None and not formal["recovery_pending"]
                if entry == "h5" and parallel:
                    # Even a queued handoff left by an older worker must wait for settlement.
                    service.enqueue_public_only_formal((ref["report_id"], formal["input_hash"]), "test", None)
                    assert not service.due_formal_jobs([], 1)
                assert client.post("payment/status?check=true", json=key).json()["state"] == "pending"
                assert client.post(read_path, json=report).json() == public
            assert len(calls) == (0 if static else 1)
            returned = client.post(opened.json()["redirect_url"], headers={"Origin": "http://127.0.0.1:5186"},
                                   follow_redirects=False)
            assert returned.is_redirect and len(calls) == (0 if static else 1)
            checkout_allowed.set()
            status = client.post("payment/status?check=true", json=key).json()
            deadline = monotonic() + 12
            while status["state"] == "paid_generating" and monotonic() < deadline:
                # Use the same passive wait as the browser instead of exhausting the receipt's poll limit.
                sleep(0.5)
                poll = client.post("payment/status", json=key, headers={"Prefer": "wait=2"})
                assert poll.status_code == 200, poll.text
                status = poll.json()
            assert status["state"] == "paid", (status, [c.get("retry_issue") for c in calls])
            saved = status["reading"]
            assert client.post("payment/status", json=key).json()["reading"] == saved
        else:
            checkout_allowed.set()
            response = client.post("readings?full_report_test=true", json=report)
            assert response.status_code == 200, (response.text, [c.get("retry_issue") or c.get("correction") for c in calls])
            saved = response.json()["test_reading"]
        phases = ["continuation"] if static else ["preview", "continuation"]
        if case == "preset":
            phases.append("continuation")
            assert calls[-1]["frozen_preview"] == calls[-2]["frozen_preview"]
            assert calls[-1]["frozen_preview"]["headline"] == public["summary"]
            assert "question_distinction" in calls[-1]["library_notes"]
        if parallel:
            assert calls[0]["stage"] == "tarot_preview" and calls[0]["tarot_phase"] == "preview"
            assert sorted(c["open_section"] for c in calls[1:4]) == ["actions", "cards", "outlook"]
            for c in calls[1:]:
                assert c["frozen_preview"]["headline"] == public["summary"]
                assert [v["interpretation"] for v in c["frozen_preview"]["cards"]] == public["card_previews"]
            if case == "custom":
                assert calls[4]["open_section"] == "outlook" and calls[4]["retry_issue"]
            if version == "v13" and case == "friend":
                for part in ("actions", "outlook"):
                    original, retried_part = [c for c in calls if c.get("open_section") == part]
                    assert original == retried_part
            if case == "novel":
                assert [c.get("stage") for c in calls[4:]] == ["tarot_repair"]
        else:
            assert [c["tarot_phase"] for c in calls] == phases
        assert saved["headline"] == public["summary"]
        for i, card in enumerate(saved["cards"]):
            parts = card["interpretation"].split("\n\n")
            assert len(parts) == 3 and parts[0] == public["card_previews"][i]
        assert client.post(read_path, json=report).json() == public
        retries = 2 if version == "v13" and case == "friend" else int(case in ("novel", "custom"))
        assert len(calls) == (4 + retries if parallel else len(phases)), [
            (c.get("stage"), c.get("retry_issue"), c.get("correction", {}).get("fields")) for c in calls
        ]


@pytest.mark.parametrize("amount,prefetch", [(3200, True), (5900, False)])
def test_verified_wallet_finishes_saved_draw_without_browser_preview(postgres_url, monkeypatch, amount, prefetch):
    calls = []
    picks = [{"id": i, "reversed": False} for i in (16, 8, 17)]
    allowed = install_transport(monkeypatch, picks, calls, version="v13")
    provider = ProviderConfig(key="fixture", model="gpt-6.1-sol", base_url="https://fixture.invalid", reasoning_effort="low")
    settings = replace(mira_settings(postgres_url, wallet_port=5186, tarot_preview=True),
                       tarot_sunlands_amount=amount, tarot_prepare_percent=100, tarot_report_provider="openai",
                       providers={"openai": provider})
    ref = {"request_key": "ab" * 16, "report_id": "MIRA-EARLYPAY", "revision": 1}
    key = {"request_key": "bc" * 16, "report_id": ref["report_id"]}
    positions = [{"zh": a, "th": b} for a, b in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    plan = {"question": QUESTIONS["friend"], "language": "zh", "topic": "general", "draw_reference": ref}
    checkout = {**plan, **key, "spread_id": "timeline", "cards": picks, "method": "FM_ANTOM_TRUEMONEY",
                "expected_amount": amount, "prefetch": prefetch}
    if not prefetch:
        # The receipt kept the earlier language while the buyer switched to Chinese.
        checkout.update(language="th", reading_language="zh")
    origin = "http://127.0.0.1:5186"
    with TestClient(create_app(settings), base_url=origin + "/api/tarot/", client=("127.0.0.1", 50000)) as client:
        response = client.post("question-analysis?entry=h5", headers={"X-Tarot-Library": "v13"},
                               json={**plan, "spread_options": {"timeline": positions}})
        assert response.json()["plan"]["ai_preview"]
        assert client.post("payment", json={**checkout, "prefetch": False}).status_code == 409
        assert client.post("draw-drafts", json={**ref, "picked_cards": picks}).status_code == 204
        assert client.post("payment", json={**checkout, "prefetch": False, "cards": picks[::-1]}).status_code == 409
        if prefetch:
            prepared = client.post("payment/prepare", json={**key, "draw_reference": ref, "first_card": picks[0],
                                                            "language": "zh"}).json()
            assert prepared["state"] == "prepared"
        opened = client.post("payment", json=checkout)
        assert opened.status_code == 200, opened.text
        wallet = opened.json()
        if prefetch:
            assert wallet["order_reference"] == prepared["order_reference"]
        assert client.post("payment/status?check=true", json=key).json()["state"] == "pending"
        assert not calls
        assert client.post(wallet["redirect_url"], headers={"Origin": origin}, follow_redirects=False).is_redirect
        allowed.set()
        assert client.post("payment/status?check=true", json=key).json()["state"] == "paid_generating"
        # The isolated wallet omits the two production recovery loops. Start them on this test schema only.
        store = Storage(postgres_url)
        worker = TarotReadings(store, settings, asyncio.Semaphore(3))
        stop = asyncio.Event()
        tasks = [client.portal.start_task_soon(recover, stop)
                 for recover in (worker.recover_formal_jobs, worker.recover_checkout_jobs)]
        try:
            deadline = monotonic() + 25
            while monotonic() < deadline:
                with store.connect() as db:
                    saved = db.execute("SELECT paid_reading FROM tarot_receipts WHERE report_id=%s",
                                       (ref["report_id"],)).fetchone()["paid_reading"]
                if saved:
                    break
                sleep(0.25)
        finally:
            client.portal.call(stop.set)
            for task in tasks:
                task.result(timeout=5)
            client.portal.call(worker.stop_checkout_jobs)
        assert saved and saved["language"] == "zh" and len(saved["cards"]) == 3
        assert client.post("payment/status", json=key).json()["reading"] == saved
        assert [c["tarot_phase"] for c in calls].count("preview") == 1
        assert {c["open_section"] for c in calls[1:]} == {"actions", "cards", "outlook"}
        assert sum(c.get("open_section") == "cards" for c in calls) == 1
