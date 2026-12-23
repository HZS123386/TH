import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock
from uuid import uuid4
import json
import time

from fastapi import HTTPException
from fastapi.testclient import TestClient
import httpx
from httpx import AsyncClient
import pytest

from backend.app.config import ProviderConfig, Settings
from backend.app.main import create_app
from backend.app import landing_features
from backend.app import lunamu_book
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.life_report_content import LifeWriter
from backend.app.lunamu_report import OpenAIReports, evidence, opening_length, opening_options, preview_sections, preview_writing_progress, select_opening
from backend.app.lunamu_voice import birth_opening, editorial_reading, highlight_bundle, validate_highlight
from backend.tests.test_roxy_astrology import GOLDEN, HEADERS, PROFILE, settings, transport  # shared Roxy transport fixture


ANSWERS = {"gender": "nonbinary", "relationship": "engaged", "goals": ["education", "travel"],
           "color": "green", "element": "water"}
COLOR_ONLY = {key: value for key, value in ANSWERS.items() if key != "element"}
GOALS_ONLY = {key: value for key, value in COLOR_ONLY.items() if key != "color"}


@pytest.mark.parametrize("answers", [GOALS_ONLY, COLOR_ONLY, ANSWERS], ids=["goals-submit", "legacy-color", "legacy-element"])
def test_roxy_chart_with_openai_preview_highlight_and_line_delivery(postgres_url, transport, monkeypatch, answers):
    create_complete_book(postgres_url, transport, monkeypatch, answers)


def create_complete_book(postgres_url, transport, monkeypatch, answers=GOALS_ONLY):
    config = settings(postgres_url)
    # ZX selects its own calculator even when another landing page uses the Thai engine.
    config.life_astrology_provider = "thai"
    config.providers["openai"] = ProviderConfig("test", "https://model.example/v1", "gpt-full")
    config.life_preview_openai_model = "gpt-preview"
    natal_calls, roxy = transport
    calls = []
    # Deliberately outside the former chart-only guide and length rules.
    prose = "在旅行与学习之间，你留给明天的还有一个问题。\n" * 12

    def fill(schema):
        if schema["type"] == "string":
            return prose
        if schema["type"] == "array":
            return ["venus"]
        return {key: fill(value) for key, value in schema["properties"].items()}

    original_stream = AsyncClient.stream

    @asynccontextmanager
    async def stream(_self, method, url, *, headers, json=None, **kwargs):
        if not url.endswith("/chat/completions"):
            async with original_stream(_self, method, url, headers=headers, json=json, **kwargs) as response:
                yield response
            return
        assert method == "POST" and url == "https://model.example/v1/chat/completions"
        assert headers["Authorization"] == "Bearer test" and json["stream"]
        req = httpx.Request(method, url)
        calls.append(json)
        if len(calls) == 1:
            yield httpx.Response(503, request=req)
            return
        schema = json["response_format"]["json_schema"]["schema"]
        document = fill(schema)
        context = decode(json["messages"][1]["content"])
        if "rows" in context:
            if "title" in document:
                document["title"] = "当两颗星靠近"
            for key, question in context["rows"].items():
                ref = "w" + key[-1] if key in ("future1","future2") and "w"+key[-1] in context["facts"] else "venus"
                document[key] = {"question": question, "text": key + prose, "refs": [ref]}
        if "lead" in document.get("portrait", {}):
            document["portrait"]["lead"] = {
                "scene": "在[birth]的[place]，你的故事从这一刻开始。",
                "sky": {"brief": "太阳落在白羊座，把本命盘的火象底色照得格外鲜明。",
                        "rich": "白羊座的太阳是盘中明亮的一笔，也让同为火象的落点彼此呼应。"},
                "trait": "果敢",
                "character": {"brief": "你热忱又果敢。", "rich": "你拿主意时很果敢，心里有了方向，就很难被别人的犹豫牵住。"}}
        event = {"choices": [{"delta": {"content": encoded(document)}, "finish_reason": "stop"}],
                 "usage": {"prompt_tokens": 10, "completion_tokens": 30}}
        yield httpx.Response(200, request=req, text="data: " + encoded(event) + "\n\ndata: [DONE]\n")

    encoded, decode = json.dumps, json.loads
    monkeypatch.setattr(AsyncClient, "stream", stream)
    payload = {"report_kind": "fortune", "year": 2026, "profile": {**PROFILE, "language": "zh"}, "lunamu": answers}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    with TestClient(create_app(config)) as http:
        route = "/api/life-reports"
        roxy["status"] = 503
        pending = http.post(route + "?wait=false", headers=headers, json=payload).json()
        for _ in range(100):
            failed = http.get(route + "/" + pending["id"], headers=headers).json()
            if failed["preview_state"] == "unavailable":
                break
            time.sleep(.04)
        assert failed["preview_state"] == "unavailable" and failed["chart"] is None and not calls
        roxy["status"] = 200
        adapter = http.app.state.life_reports.adapters["astrology"]
        adapter.failures.clear()
        forecast = AsyncMock(wraps=adapter.forecast)
        monkeypatch.setattr(adapter, "forecast", forecast)
        first = http.post(route, headers=headers, json=payload).json()
        assert first.get("preview_state") == "unavailable" and first["id"] == pending["id"], first.get("detail")
        assert first["natal"]["preview"] is None
        # Simulate a failed pre-upgrade request with an already validated Roxy chart.
        with http.app.state.life_reports.store.connect() as db:
            row = db.execute("SELECT chart FROM life_reports WHERE id=%s", (first["id"],)).fetchone()
            old = {**json.loads(row["chart"]), "report_writer": "gemini"}
            db.execute("UPDATE life_reports SET chart=%s WHERE id=%s", (json.dumps(old), first["id"]))
        fresh = http.post(route, headers=headers, json=payload).json()
        assert fresh["id"] == first["id"] and fresh["claim_code"] == first["claim_code"] and fresh["preview_state"] == "ready"
        assert fresh["method"]["model"] == "gpt-preview"
        assert fresh["preview_generation_progress"]["percent"] == 100
        assert fresh["method"]["name"] == fresh["chart"]["engine"] == "RoxyAPI Western Astrology"
        assert len(natal_calls) == 3  # One bounded retry during the initial 503, then a fresh chart.
        forecast.assert_not_awaited()
        assert fresh["natal"]["highlight"] == prose and fresh["natal"]["full"] is None
        free, core = fresh["natal"]["preview"]
        with http.app.state.life_reports.store.connect() as db:
            marks = json.loads(db.execute("SELECT generation_progress FROM life_reports WHERE id=%s", (fresh["id"],)).fetchone()["generation_progress"])
        assert marks == {"lunamu_opening": 90, "lunamu_portrait": 100, "lunamu_focus": 100}
        lead = free["lunamu_voice"]["lead"]
        assert lead == free["paragraphs"][0] and 80 <= opening_length(lead) <= 100 and "Bangkok" in lead
        assert lead.index("Bangkok") < lead.index("白羊座") < lead.index("你", lead.index("白羊座"))
        assert "果敢" in lead
        assert free["paragraphs"] == [lead, free["lunamu_voice"]["text"]]
        assert "reflection" not in free["lunamu_voice"]
        assert [entry["key"] for entry in core["lunamu"]] == ["current_focus"]
        assert set(calls[1]["response_format"]["json_schema"]["schema"]["properties"]) == {"portrait", "highlight", "current_focus"}
        context = json.loads(calls[1]["messages"][1]["content"])
        assert fresh["input"]["lunamu"] == answers
        assert ("color" in context["answers"]) == ("color" in answers)
        if "element" in answers:
            assert context["answers"]["element"] == "水"
        else:
            assert "element" not in context["answers"]
            assert context["chart"]["sun_element"] == "火"
        assert set(context["answers"]["goals"]) == set(ANSWERS["goals"]) and "7点15分" in context["birth"]["date_time"]
        assert context["chart"]["source"] == "RoxyAPI Western Astrology" and "timing" not in context
        sun = next(p for p in context["chart"]["planets"] if p["id"] == "sun")
        upstream_sun = next(p for p in GOLDEN["planets"] if p["name"] == "Sun")
        assert sun["degree"] == round(upstream_sun["degree"], 3) and sun["house"] == upstream_sun["house"]
        assert len(fresh["chart"]["houses"]) == 12
        assert http.post(route + "/" + fresh["id"] + "/lunamu-highlight", headers=headers).json() == {"text": prose}
        assert http.post(route, headers=headers, json=payload).json()["natal"] == fresh["natal"] and len(calls) == 2
        admin = http.app.state.h5_admin
        http.portal.call(admin.line_delivery_action, fresh["id"], "confirm", "integration-test")
        for _ in range(100):
            with admin.store.connect() as db:
                state = db.execute("SELECT full_state FROM life_reports WHERE id=%s", (fresh["id"],)).fetchone()["full_state"]
            if state == "ready":
                break
            time.sleep(.05)
        delivered = admin.line_contact_report(fresh["id"])
        complete, expanded, _ = delivered["natal"]["full"]
        assert complete["paragraphs"][0] == complete["lunamu_voice"]["lead"] == lead
        keys = {item["key"] for item in expanded["lunamu"]}
        assert {"relationship", "element", "goal_education", "lens_sun", "rising"} <= keys
        assert keys & {"action", "color"} == ({"color"} if "color" in answers else {"action"})
        assert all(("color" in json.loads(call["messages"][1]["content"])["answers"]) == ("color" in answers)
                   for call in calls[2:])
        full_context = json.loads(calls[2]["messages"][1]["content"])
        assert full_context["free_question"] == core["lunamu"][0]
        timing = full_context["timing"]
        assert timing["source"] == "RoxyAPI forecast/transits" and timing["timezone"] == "UTC"
        assert timing["events"][0]["body"] == "Jupiter" and timing["events"][0]["orb"] == .1
        forecast.assert_awaited_once()
        assert len(natal_calls) == 3
        detail = delivered["natal"]["full"][2]["lunamu_detail"]
        assert "reflection" not in delivered["natal"]["full"][0]["lunamu_voice"]
        assert set(detail["areas"]) == {"love", "work", "money", "self"} and detail["week"]["act"] == prose
        assert set(detail["goals"]) == set(ANSWERS["goals"]) and len(calls) == 6
        assert http.get(route + "/" + fresh["id"], headers=headers).json()["natal"]["full"] is None
        with admin.store.connect() as db:
            rows = db.execute("SELECT phase,validated,model FROM report_model_usage WHERE report_id=%s ORDER BY id", (fresh["id"],)).fetchall()
        assert [(r["phase"], r["validated"]) for r in rows] == [("preview", 0), ("preview", 1)] + [("full", 1)] * 4
        assert [r["model"] for r in rows] == ["gpt-preview"] * 2 + ["gpt-full"] * 4
        book = delivered["natal"]["book"]
        assert delivered["method"]["model"] == book["model"] == "gpt-full"
        assert [len(part["items"]) for part in book["sections"]] == [3] * 8
        assert [item["question"] for item in book["sections"][0]["items"]] == [
            "谁容易让你心动，为什么？", "怎样的相处节奏最适合你？", "你可以先改变哪一个习惯？"]
        assert len(book["sky"]["houses"]) == 12 and book["sky"]["windows"]
        assert admin.report_content(fresh["id"], "full")["natal"]["book"] == book
        assert "book" not in admin.report_content(fresh["id"], "preview")["natal"]
        assert "book" not in http.get(route + "/" + fresh["id"], headers=headers).json()["natal"]
        assert json.loads(admin.report(fresh["id"])["generation_progress"])["lunamu_full"] == 100


def test_paid_owner_reads_saved_book_without_line_confirmation(postgres_url, transport, monkeypatch):
    create_complete_book(postgres_url, transport, monkeypatch)
    config = settings(postgres_url)
    config.sunlands_order_only = True
    app = create_app(config)
    admin = app.state.h5_admin
    with TestClient(app) as http:
        with admin.store.connect() as db:
            row = db.execute("SELECT * FROM life_reports WHERE full_state='ready'").fetchone()
            rid = row["id"]
            sections = json.loads(row["chapters"])
            db.execute("""UPDATE life_reports SET unlocked=1, line_contact_at=NULL, line_confirmed_at=NULL,
                       full_state='generating', generation_progress='{"lunamu_full":52}',lease='qa',lease_until=%s
                       WHERE id=%s""", (time.time()+600, rid))
            db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,provider_order,
                         sunlands_gateway,sunlands_order_number,sunlands_order,landing_visit_id)
                         VALUES(%s,%s,'test','sunlands:sample',3200,'unverified',%s,'book-test',%s,NULL)""",
                       (rid,rid,config.sunlands_base_url,json.dumps({"paymentStatus":"PAID","delivery":"line"})))
        path = "/api/life-reports/" + rid
        assert http.get(path,headers=HEADERS).json()["access"] == "preview"
        with admin.store.connect() as db:
            db.execute("UPDATE life_card_payments SET provider_order=sunlands_gateway||'/'||sunlands_order_number WHERE report_id=%s",(rid,))
        pending = http.get(path,headers=HEADERS).json()
        assert pending["access"] == "full" and pending["full_state"] == "generating"
        assert pending["generation_progress"]["percent"] == 52
        assert not pending["natal"]["full"] and "book" not in pending["natal"]
        with admin.store.connect() as db:
            db.execute("UPDATE life_reports SET full_state='ready',lease='',lease_until=0 WHERE id=%s",(rid,))
        published = http.get(path,headers=HEADERS).json()
        assert published["natal"]["book"] == sections["relationship_book"] == admin.report_content(rid, "full")["natal"]["book"]
        assert published["generation_progress"]["percent"] == 100
        assert http.get(path,headers={"X-Report-Key":"wrong-owner-" + uuid4().hex}).status_code == 404
        assert "book" not in admin.report_content(rid, "preview")["natal"]
        assert admin.report(rid)["line_confirmed_at"] is None


@pytest.mark.parametrize("missing", ["time", "place"])
def test_estimated_roxy_chart_only_supplies_signs_to_openai(postgres_url, transport, monkeypatch, missing):
    config = settings(postgres_url)
    config.providers["openai"] = ProviderConfig("test", "https://model.example/v1", "gpt-full")
    config.life_preview_openai_model = "gpt-preview"
    profile = {**PROFILE, "language": "th"}
    if missing == "time":
        profile["birth_time"] = None
    else:
        profile.update(birthplace="", latitude=None, longitude=None, country_code=None)
    async def preview(self, chart, birth):
        from backend.app.life_reports import LifeInput
        parsed = LifeInput.model_validate({"report_kind":"fortune","year":2026,"profile":birth,"lunamu":ANSWERS})
        book_sky, facts = lunamu_book.material(chart, parsed.profile)
        assert not book_sky["houses"] and not book_sky["windows"] and not book_sky["houseSystem"]
        assert "unknown_time" in facts and "ascendant" not in facts and "moon" not in facts
        if missing == "place":
            assert not book_sky["coordinates"] and not book_sky["zone"]
        context = evidence(chart, birth, include_timing=True)
        sky = context["chart"]
        assert sky["source"] == "RoxyAPI Western Astrology" and sky["precision"] == "estimated"
        assert not sky["houses"] and not sky["aspects"] and "timing" not in context
        assert {"moon", "ascendant", "midheaven"}.isdisjoint(p["id"] for p in sky["planets"])
        assert all("house" not in p and "degree" not in p for p in sky["planets"])
        if missing == "place":
            assert context["birth"]["place"] is None and context["birth"]["timezone"] is None
        else:
            assert "12:00" not in context["birth"]["date_time"]
        return {"sections": [{"key": "chart_overview"}, {"key": "core_configurations"}], "model": "gpt-preview"}
    monkeypatch.setattr(OpenAIReports, "preview", preview)
    with TestClient(create_app(config)) as http:
        response = http.post("/api/life-reports", headers=HEADERS, json={
            "report_kind": "fortune", "year": 2026, "profile": profile, "lunamu": ANSWERS})
        assert response.status_code == 200 and response.json()["preview_state"] == "ready"
        assert len(transport[0]) == 1


def test_openai_revises_only_an_out_of_range_thai_opening(monkeypatch):
    writer = OpenAIReports(Settings(), None, None)
    calls = []
    sky = {"brief": "ดวงอาทิตย์และดาวพุธอยู่ในราศีสิงห์", "rich": "ดวงอาทิตย์และดาวพุธอยู่ในราศีสิงห์"}
    traits = {"brief": "คุณจึงกล้าบอกความคิดของตัวเอง", "rich": "คุณเปล่งประกายเมื่อได้ถ่ายทอดสิ่งที่เชื่อให้คนใกล้ตัวฟัง"}
    async def write(stage, context, purpose, schema, lang):
        calls.append(stage)
        if stage == "opening":
            assert min(context["measured_lengths"]) > 100 and "passages" not in context
            return {"scene": "[birth] คือวันที่คุณลืมตาดูโลก", "sky": sky, "trait": "กล้า", "character": traits}
        draft = {"scene": "[birth] คือวันที่คุณลืมตาดูโลก", "sky": dict.fromkeys(sky, sky["brief"] * 7), "trait": "กล้า", "character": traits}
        return {"portrait": {"lead": draft, "title": "ดวงกำเนิด", "text": "เนื้อหาเดิม"}, "highlight": "ข้อความเดิม"}
    monkeypatch.setattr(writer, "write", write)
    birth = {"date_time": "วันที่ 19 สิงหาคม พ.ศ. 2535", "place": None}
    out = asyncio.run(writer.write_report("preview", {"birth": birth, "answers": {}, "chart": {}}, "", {}, "th"))
    lead = out["portrait"]["lead"]
    assert calls == ["preview", "opening"] and opening_length("กี้ กี้") == 2
    assert opening_length(lead) == 84 and birth["date_time"] in lead and lead.endswith(traits["brief"])
    assert out["highlight"] == "ข้อความเดิม" and out["portrait"]["text"] == "เนื้อหาเดิม"


def test_free_opening_chooses_explicit_temperament_over_closer_length():
    birth = {"date_time": "1994年10月19日午后3点41分", "place": "乌隆他尼"}
    character = {"brief": "你待人温和，却很清楚哪些事值得坚持。", "rich": "你会照顾关系里的分寸，也有直接表达自己需要的勇气。"}
    draft = {"scene": "[birth]，你在[place]出生。", "trait": "温和", "character": character,
             "sky": {"brief": "太阳在天秤座，月亮在白羊座，一个顾着对方的感受，一个急着把真话说出口。"}}
    lead = select_opening(opening_options(draft, birth, "zh"))
    assert 80 <= opening_length(lead) <= 100 and lead.endswith(character["brief"])


def test_preview_progress_counts_only_finished_fields_in_the_stream():
    prefix = '{"portrait":{"lead":{"scene":"'
    first = preview_writing_progress(prefix + "unfinished")
    assert not any(first.values())
    second = preview_writing_progress(prefix + 'done","sky":{"brief":"complete","rich":"unfinished')
    assert second == {"lunamu_opening": 36, "lunamu_portrait": 0, "lunamu_focus": 0}


@pytest.mark.parametrize("lang,birth,sign", [
    ("zh", {"date_time": "1999年2月20日清晨7点15分", "place": "邯郸市"}, "双鱼座"),
    ("th", {"date_time": "วันที่ 20 กุมภาพันธ์ พ.ศ. 2542 ช่วงเช้าตรู่ เวลา 07:15 น.", "place": "หานตาน"}, "มีน"),
])
def test_ready_report_survives_a_rejected_opening_revision(monkeypatch, lang, birth, sign):
    writer = OpenAIReports(Settings(), None, None)
    long_phrases = dict.fromkeys(("brief", "rich"), "x" * 300)
    draft = {"scene": "placeholders missing", "sky": long_phrases, "trait": "★", "character": long_phrases}
    async def write(stage, *args):
        if stage == "opening":
            if lang == "zh":
                return draft
            raise HTTPException(503, "lunamu_openai_unavailable")
        return {"portrait": {"lead": draft, "title": "☼", "text": "original text"}, "highlight": "original guide"}
    monkeypatch.setattr(writer, "write", write)
    context = {"birth": birth, "chart": {"planets": [{"id": "sun", "sign_name": sign}]}, "answers": {}}
    result = asyncio.run(writer.write_report("preview", context, "", {}, lang))
    lead = result["portrait"]["lead"]
    assert 80 <= opening_length(lead) <= 100 and "x" not in lead
    assert ("细腻" if lang == "zh" else "ละเอียดอ่อน") in lead
    assert birth["place"] in lead and lead.index(birth["place"]) < lead.index(sign)
    assert result["portrait"]["text"] == "original text" and result["highlight"] == "original guide"


@pytest.mark.parametrize("lang,scene,sky,trait,observation", [
    ("zh", "你在邯郸市出生。", "水星落在双鱼座。", "你留意语气。", "朋友停顿时，你会等一等。"),
    ("th", "คุณเกิดที่หานตาน", "ดาวพุธอยู่ราศีมีน", "คุณช่างสังเกต", "เพื่อนเงียบไป คุณก็รอฟัง"),
])
def test_saved_free_openings_return_to_the_birth_chart_order(lang, scene, sky, trait, observation):
    joiner = "" if lang == "zh" else " "
    original = joiner.join((scene, trait, observation, sky))
    lead = joiner.join((scene, sky, observation, trait))
    voice = {"lead": original, "title": "★", "text": "☉", "personality": trait, "reflection": "☆"}
    sections = [{"lunamu_voice": voice, "paragraphs": [original, "☉", "☆"]}, {"key": "core_configurations"}]
    first, second = preview_sections(sections, lang)
    assert first == {"lunamu_voice": {"lead": lead, "title": "★", "text": "☉"}, "paragraphs": [lead, "☉"]}
    assert second == sections[1] and sections[0]["paragraphs"] == [original, "☉", "☆"]
    assert preview_sections([first, second], lang) == [first, second]


@pytest.mark.parametrize("language, known, answers", [
    ("zh", True, GOALS_ONLY), ("th", False, GOALS_ONLY),
    ("zh", True, ANSWERS), ("zh", True, COLOR_ONLY), ("th", False, COLOR_ONLY),
])
def test_lunamu_reading_and_claim(postgres_url, transport, monkeypatch, language, known, answers):
    calls = []
    async def write(self, bundle, owner, network, **kwargs):
        calls.append(bundle)
        if len(calls) == 1:
            return {"state": "unavailable"}
        first, second = [f["subject"] for f in bundle["features"]]
        raw = json.dumps({"text": f"{first}格外突出，{second}同样鲜明。" if known else f"{first}เด่นชัด ส่วน{second}โดดเด่นเป็นพิเศษ"})
        return {"state": "ready", "story": self.validate(raw, bundle)}
    monkeypatch.setattr(LifeWriter, "generate", write)
    visit = {"id": str(uuid4()), "source": "instagram", "campaign": "zx", "region": "TH"}
    profile = {**PROFILE, "gender": None, "language": language}
    if not known:
        profile.update(birth_date="1900-06-15", birth_time=None, latitude=None, longitude=None, country_code=None, birthplace="")
    payload = {"year": 2026, "report_kind": "fortune", "profile": profile, "lunamu": answers, "landing_visit": visit}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    config = settings(postgres_url)
    config.lunamu_report_provider = "roxy"
    with TestClient(create_app(config)) as http:
        route = "/api/life-reports"
        response = http.post(route, headers=headers, json=payload)
        assert response.status_code == 200, response.text
        report = response.json()
        assert report["format"] == "roxy-natal" and report["preview_state"] == "ready"
        assert report["input"]["lunamu"] == answers and report["claim_code"].isdigit()
        assert report["input"]["profile"]["birthplace"] == profile["birthplace"]
        assert report["time_accuracy"]["mode"] == ("exact" if known else "estimated")
        if not known:
            assert report["chart"]["houses"] == []
            assert not {"ascendant", "moon"} & {p["id"] for p in report["chart"]["planets"]}
        core = report["natal"]["preview"][1]
        passages = {p["key"]: p["text"] for p in core["lunamu"]}
        portrait = report["natal"]["preview"][0]["lunamu_voice"]
        assert report["natal"]["preview"][0]["paragraphs"][:2] == [portrait["lead"], portrait["text"]]
        if known:
            scene, sky, configuration, personality, _ = portrait["lead"].split("。")
            assert "1992年4月15日清晨7点15分" in scene and "在Bangkok的天空下" in scene
            assert "太阳" in sky and sky.startswith("那一刻")
            assert portrait["features"][0]["subject"] in configuration and "尤其" in configuration
            assert personality.startswith("这份星盘展现出你") and personality.endswith("的性格")
        else:
            sky, personality = portrait["lead"].split(" ดวงกำเนิดนี้สะท้อนว่าคุณเป็นคน")
            assert sky.startswith("วันที่ 15 มิถุนายน พ.ศ. 2443 คุณลืมตาดูโลก") and personality.strip()
            assert "ประมาณตำแหน่งดาว" in sky
            assert sky.endswith("จุดที่เด่นเป็นพิเศษคือ" + portrait["features"][0]["subject"])
            assert all(w not in portrait["lead"] for w in ("กรุงเทพ", "เที่ยง", "ดวงจันทร์"))
        assert portrait["title"] == report["natal"]["preview"][0]["title"]
        assert ("timing" in passages) == known
        assert {"relationship", "element", "lens_sun", "goal_education", "goal_travel"} <= passages.keys()
        assert passages.keys() & {"action", "color"} == ({"color"} if "color" in answers else {"action"})
        if "element" not in answers:
            assert not any(text in passages["element"] for text in ("你选了", "选中大地", "คุณเลือกธาตุ"))
        assert all(p in "\n".join(core["paragraphs"]) for p in passages.values())
        guide = route + "/" + report["id"] + "/lunamu-highlight"
        # An existing claim can contain the previous edition's behavioral message and opening.
        store = http.app.state.life_reports.store
        with store.connect() as db:
            saved = json.loads(db.execute("SELECT preview FROM life_reports WHERE id=%s", (report["id"],)).fetchone()["preview"])
            saved["sections"][0]["lunamu_voice"].update(revision=5, lead="old opening")
            saved["lunamu_highlight"] = "old behavioral guide"
            db.execute("UPDATE life_reports SET preview=%s WHERE id=%s", (json.dumps(saved), report["id"]))
        assert http.post(guide, headers={"X-Report-Key": "another-private-owner-" + uuid4().hex}).status_code == 404
        assert http.post(guide, headers=HEADERS).status_code == 503
        pending = http.get(route + "/" + report["id"], headers=HEADERS).json()
        assert pending["preview_state"] == "ready" and "highlight" not in pending["natal"]
        assert pending["natal"]["preview"][0]["lunamu_voice"]["lead"] == portrait["lead"]
        generated = http.post(guide, headers=HEADERS)
        assert generated.status_code == 200, generated.text
        sentence = generated.json()["text"]
        assert all(f["subject"] in sentence for f in portrait["features"])
        assert http.post(guide, headers=HEADERS).json() == {"text": sentence}
        assert len(calls) == 2 and calls[0]["language"] == language
        assert set(calls[0]) == {"stage", "reading", "language", "features"}
        if not known:
            assert "ดวงจันทร์" not in sentence and all(f["kind"] != "aspect" for f in portrait["features"])
        report = http.get(route + "/" + report["id"], headers=HEADERS).json()
        assert report["natal"]["highlight"] == sentence and sentence in report["natal"]["preview"][1]["paragraphs"][0]
        assert http.post(route, headers=headers, json=payload).json()["id"] == report["id"]
        event = f"/api/landing/visits/{visit['id']}/events"
        assert http.post(event, headers=HEADERS, json={"report_id": report["id"], "event": "line_contact"}).json()["recorded"]
        assert http.get(route + "/" + report["id"], headers=HEADERS).json()["natal"]["full"] is None
        admin = http.app.state.h5_admin
        http.portal.call(admin.line_delivery_action, report["id"], "confirm", "integration-test")
        for _ in range(100):
            with admin.store.connect() as db:
                state = db.execute("SELECT full_state FROM life_reports WHERE id=%s", (report["id"],)).fetchone()["full_state"]
            if state == "ready":
                break
            time.sleep(.05)
        delivered = admin.line_contact_report(report["id"])
        assert delivered["claim_code"] == report["claim_code"] and delivered["access"] == "full"
        assert delivered["natal"]["preview"] == report["natal"]["preview"]
        assert delivered["natal"]["full"][1] == report["natal"]["preview"][1]
        full_intro = delivered["natal"]["full"][0]["paragraphs"][0]
        assert full_intro.startswith("在1992年4月15日清晨的" if known else "บนท้องฟ้าในวันที่")
        assert [s["key"] for s in delivered["natal"]["full"]] == ["chart_overview", "core_configurations", "planet_details"]
        details = delivered["natal"]["full"][-1]
        original_sections = details["paragraphs"][details["planet_paragraph_count"]:]
        headings = ("四个生活面向", "给自己的提问", "继续深造") if language == "zh" else ("อ่านต่อใน 4 ด้านของชีวิต", "คำถามชวนคิด", "เรียนต่อ")
        assert len(original_sections) >= 12 and all(text in "\n".join(original_sections) for text in headings)
        assert http.get(route + "/" + report["id"], headers=HEADERS).json()["natal"]["full"] is None
        assert http.get(route + "/" + report["id"], headers={"X-Report-Key": "another-private-owner-" + uuid4().hex}).status_code == 404
        changed = {**payload, "lunamu": {**ANSWERS, "relationship": "single", "goals": ["friends"], "element": "air", "color": "violet"}}
        assert http.post(route, headers=headers, json=changed).status_code == 409
        other = http.post(route, headers={**HEADERS, "Idempotency-Key": str(uuid4())}, json=changed).json()
        other_passages = {p["key"]: p["text"] for p in other["natal"]["preview"][1]["lunamu"]}
        assert other["id"] != report["id"] and other["claim_code"] != report["claim_code"]
        assert all(passages[key] != other_passages[key] for key in ("relationship", "element"))
        assert passages.get("color") != other_passages["color"]
        assert "goal_friends" in other_passages and "goal_travel" not in other_passages
        assert len(transport[0]) == 1  # Same birth, recalculated reading, reused provider calculation.


def test_birth_opening_uses_actual_cluster_and_owns_its_local_clock():
    def planet(key, label, sign, index):
        return {"id": key, "label": label, "sign_name": sign, "sign_index": index}
    group = [planet(k, label, "摩羯座", 9) for k, label in (("sun", "太阳"), ("venus", "金星"), ("mars", "火星"))]
    points = {p["id"]: p for p in [*group, planet("moon", "月亮", "巨蟹座", 3)]}
    profile = {"birth_date": "1993-12-28", "birth_time": "06:30", "birthplace": "中国 · 河北省 · 沧州市 · 运河区"}
    lead = birth_opening(profile, points, group, "zh", False)
    assert lead.startswith("在1993年12月28日清晨的沧州运河区上空") and "摩羯座的群星" in lead and "巨蟹座的月亮" in lead
    preview = birth_opening({**profile, "birth_time": "06:04"}, points, group, "zh", False,
                            preview_feature={"kind": "cluster", "subject": "摩羯座的群星能量"})
    assert preview.startswith("1993年12月28日清晨6点04分，你在沧州运河区的天空下与这个世界初次相遇。")
    assert "太阳落在摩羯座，月亮位于巨蟹座，土象的沉稳与水象的细腻" in preview
    assert preview.endswith("摩羯座的群星能量尤其集中。这份星盘展现出你坚韧务实、沉着自持的性格。")
    for clock, period, display in (("00:00", "凌晨", "0点00分"), ("12:00", "中午", "12点00分"),
                                   ("12:32", "中午", "12点32分"), ("14:30", "午后", "2点30分"), (None, "", "")):
        line = birth_opening({**profile, "birth_time": clock, "birthplace": ""}, {"sun": points["sun"]}, group[:1], "zh", True)
        assert "估算" in line and "沧州" not in line and "月亮" not in line and "群星" not in line
        assert f"28日{period}的天空中" in line
        free = birth_opening({**profile, "birth_time": clock, "birthplace": ""}, {"sun": points["sun"]}, group[:1], "zh", True,
                             preview_feature={"kind": "placement", "subject": "摩羯座的太阳"})
        assert "估算" in free and "月亮" not in free and "沧州" not in free
        assert free.startswith(f"1993年12月28日{period}{display}，你与这个世界初次相遇。")

    thai_sun = planet("sun", "อาทิตย์", "มังกร", 9)
    thai_moon = planet("moon", "จันทร์", "กันย์", 5)
    thai = birth_opening({**profile, "birthplace": "ประเทศไทย · เชียงใหม่"}, {"sun": thai_sun, "moon": thai_moon},
                         [thai_sun], "th", False, preview_feature={"kind": "placement", "subject": "ดวงอาทิตย์ในราศีมังกร"})
    assert thai.startswith("ช่วงเช้าตรู่ของวันที่ 28 ธันวาคม พ.ศ. 2536 เวลา 06:30 น. คุณลืมตาดูโลกที่เชียงใหม่")
    assert "ดาวทั้งสองสะท้อนความหนักแน่นของธาตุดิน" in thai and thai.count("ธาตุดิน") == 1


def test_highlight_describes_only_the_two_verified_chart_configurations():
    bundle = highlight_bundle([{"subject": "白羊座的群星能量", "kind": "cluster"},
                               {"subject": "巨蟹座的月亮", "kind": "placement"}], "zh")
    line = "白羊座的群星能量相当集中，巨蟹座的月亮也格外鲜明。"
    assert validate_highlight(json.dumps({"text": line}), bundle) == {"text": line}
    for bad in (line.replace("巨蟹座", "天蝎座"), line.replace("，", "。"), line.replace("相当集中", "让你行动力极强"),
                line[:-1] + "，让身体在不知不觉中稳稳受益。", "你会把每天喝水和拉伸拆成小步骤逐一打勾。"):
        with pytest.raises(InvalidBaziReport):
            validate_highlight(json.dumps({"text": bad}), bundle)


def test_lunamu_voice_uses_the_readers_aspects_and_local_transit_date():
    names = {"sun": ("太阳", "白羊座", 0), "moon": ("月亮", "双子座", 2),
             "mercury": ("水星", "白羊座", 0), "venus": ("金星", "金牛座", 1), "saturn": ("土星", "天秤座", 6)}
    points = [{"id": key, "label": v[0], "sign_name": v[1], "sign_index": v[2]} for key, v in names.items()]
    chart = {"precision": "exact", "planets": points, "aspects": [
        {"planet1": "venus", "planet2": "mercury", "type": "sextile", "orb": 1.17},
        {"planet1": "sun", "planet2": "moon", "type": "square", "orb": 2.34}]}
    transits = {"state": "ready", "events": [{"datetime": "2026-12-27T22:00:00Z", "body": "Venus", "target": "Mercury",
                 "aspect": "SEXTILE", "significance": 78, "orb": .18}]}
    words = {"sextile": "六分相", "square": "四分相"}
    def read(answers, sky):
        portrait, passages = editorial_reading(answers, sky, "zh", words, transits, "Asia/Bangkok", lambda k: "已核对的星位")
        return portrait, {p["key"]: p for p in passages}
    portrait, rows = read({**ANSWERS, "goals": ["education", "friends"]}, chart)
    assert "1.17°" in rows["element"]["text"] and "2.34°" in rows["relationship"]["text"]
    assert "2026年12月28日" in rows["timing"]["text"] and "0.18°" in rows["timing"]["text"]
    assert "上完课" in rows["color"]["title"] and "下课后" in rows["color"]["text"]
    other_chart = {**chart, "precision": "estimated", "aspects": [], "planets": [
        {**points[0], "sign_index": 1, "sign_name": "金牛座"}, *points[2:]]}
    other, rows = read({**ANSWERS, "goals": ["marriage"], "relationship": "single", "gender": "female"}, other_chart)
    assert other["title"] != portrait["title"] and "金星落在金牛座" in rows["lens_venus"]["text"]
    assert "timing" not in rows and "°" not in rows["element"]["text"] and "独立" in rows["color"]["text"]


def test_lunamu_meta_dedup_and_privacy(postgres_url, monkeypatch):
    recorded = []
    cfg = settings(postgres_url)
    cfg.astro_meta_capi_access_token = "fixture"
    def accept(pixel, token, event):
        recorded.append(event)
        return True
    monkeypatch.setattr(landing_features, "send_meta_event", accept)
    origin = "https://ads.example.test"
    headers = {**HEADERS, "Origin": origin, "Sec-Fetch-Site": "same-origin", "User-Agent": "Instagram WebView"}
    with TestClient(create_app(cfg), base_url=origin) as http:
        path = "/api/landing/pixel/add-to-cart"
        body = {"event_time": int(time.time()), "source_path": "/zx/"}
        for privacy in ({"DNT": "1"}, {"Sec-GPC": "1"}, {"Origin": "https://another.example.test"}):
            assert http.post(path, headers={**headers, **privacy}, json=body).status_code == 403
        assert http.post(path, headers=headers, json={**body, "relationship": "engaged"}).status_code == 422
        for _ in range(2):
            assert http.post(path, headers=headers, json=body).status_code == 204
        assert len(recorded) == 1 and recorded[0]["event_name"] == "AddToCart"
        assert recorded[0]["event_source_url"] == origin + "/zx/"
        assert set(recorded[0]["user_data"]) <= {"client_user_agent", "client_ip_address", "fbp", "fbc"}


@pytest.mark.parametrize("lang", ["th", "zh"])
def test_chart_retry_and_rate_limited_preview_reuse_the_original_report(postgres_url, transport, monkeypatch, lang):
    config = settings(postgres_url)
    config.providers["openai"] = ProviderConfig("test", "https://model.example/v1", "gpt-full")
    config.life_preview_openai_model = "gpt-preview"
    original = AsyncClient.stream
    attempts = []

    @asynccontextmanager
    async def stream(client, method, url, **kwargs):
        req = httpx.Request(method, url)
        if url.endswith("/natal-chart") and not attempts:
            attempts.append("malformed")
            yield httpx.Response(200, request=req, text="{")
        elif url.endswith("/chat/completions"):
            attempts.append(kwargs["json"]["model"])
            yield httpx.Response(429, request=req, headers={"Retry-After":"60"}, json={"error":{"code":"rate_limit_exceeded"}})
        else:
            async with original(client, method, url, **kwargs) as result:
                yield result

    monkeypatch.setattr(AsyncClient, "stream", stream)
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    profile = {**PROFILE, "language":lang}
    if lang == "th":
        profile["birth_time"] = None
    body = {"report_kind":"fortune","year":2027,"profile":profile,"lunamu":GOALS_ONLY}
    with TestClient(create_app(config)) as http:
        record = http.post("/api/life-reports",headers=headers,json=body).json()
        assert record["preview_state"] == "ready" and "model" not in record["method"]
        portrait, core = record["natal"]["preview"]
        assert portrait["lunamu_voice"]["lead"] and portrait["lunamu_voice"]["text"]
        assert [item["key"] for item in core["lunamu"]] == ["current_focus"]
        assert record["natal"]["highlight"] and record["natal"]["full"] is None
        assert http.post("/api/life-reports",headers=headers,json=body).json()["id"] == record["id"]
        assert attempts == ["malformed", "gpt-preview"] and len(transport[0]) == 1
        assert not http.app.state.life_reports.adapters["astrology"].failures


def test_model_backoff_releases_capacity_and_honors_retry_after(postgres_url, monkeypatch):
    config = settings(postgres_url)
    config.providers["openai"] = ProviderConfig("test", "https://model.example/v1", "gpt-full")
    config.life_preview_openai_model = "gpt-preview"
    usage, waits = [], []
    slots = asyncio.Semaphore(1)
    writer = OpenAIReports(config, slots, lambda *args, **kw: usage.append((kw["model"],kw["error_code"])))
    async def pause(delay):
        assert not slots.locked()
        waits.append(delay)
    def respond(req):
        if len(usage) < 2:
            return httpx.Response(429,headers={"Retry-After":"2"},json={"error":{"code":"rate_limit_exceeded"}})
        event = {"choices":[{"delta":{"content":json.dumps({"text":"ok"})},"finish_reason":"stop"}]}
        return httpx.Response(200,text="data: "+json.dumps(event)+"\n\ndata: [DONE]\n")
    monkeypatch.setattr(httpx,"AsyncClient",lambda **kw: AsyncClient(transport=httpx.MockTransport(respond)))
    monkeypatch.setattr(asyncio,"sleep",pause)
    schema = {"type":"object","properties":{"text":{"type":"string"}}}
    result = asyncio.run(writer.write("preview",{}, "test", schema, "th"))
    assert result["text"] == "ok" and result["_author_model"]=="gpt-full"
    assert usage == [("gpt-preview","429"), ("gpt-preview","429"), ("gpt-full","")]
    assert len(waits)==2 and 2<=waits[0]<2.3 and 3<=waits[1]<3.3


@pytest.mark.parametrize("status,attempts", [(401,1), (422,1), (429,1), (503,2)])
def test_roxy_concurrent_failure_shares_retry_and_backoff(postgres_url, monkeypatch, status, attempts):
    from backend.app.astrology import RoxyAstrology
    from backend.app.roxy import RoxyError
    from backend.app.storage import Storage
    adapter = RoxyAstrology(settings(postgres_url),Storage(postgres_url),retry_transient=True)
    sent = []
    def upstream(req):
        sent.append(req.url.path)
        return httpx.Response(status)
    monkeypatch.setattr(httpx,"AsyncClient",lambda **kw: AsyncClient(transport=httpx.MockTransport(upstream)))
    async def run():
        async def request():
            with pytest.raises(RoxyError):
                await adapter.request("transits",{}, "en","owner","network")
        await asyncio.gather(*(request() for _ in range(10)))
        await request()
    asyncio.run(run())
    assert sent == ["/api/v2/forecast/transits"] * attempts


def test_lunamu_provider_retry_keeps_claim(postgres_url, transport):
    calls, mode = transport
    mode["status"] = 503
    payload = {"year": 2026, "report_kind": "fortune", "profile": PROFILE, "lunamu": ANSWERS}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    config = settings(postgres_url)
    config.lunamu_report_provider = "roxy"
    with TestClient(create_app(config)) as http:
        route = "/api/life-reports"
        queued = http.post(route + "?wait=false", headers=headers, json=payload).json()
        for _ in range(100):
            state = http.get(route + "/" + queued["id"], headers=HEADERS).json()["preview_state"]
            if state == "unavailable":
                break
            time.sleep(.04)
        assert state == "unavailable"
        mode["status"] = 200
        # Expire the shared adapter's short failure backoff after simulated recovery.
        http.app.state.life_reports.adapters["astrology"].failures.clear()
        restored = http.post(route, headers=headers, json=payload).json()
        assert restored["preview_state"] == "ready" and restored["id"] == queued["id"]
        assert restored["claim_code"] == queued["claim_code"] and len(calls) >= 2
