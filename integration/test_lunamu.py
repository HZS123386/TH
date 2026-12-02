import asyncio
from uuid import uuid4
import json
import time

from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.main import create_app
from backend.app import landing_features
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.life_report_content import LifeWriter
from backend.app.lunamu_gemini import GeminiReports, opening_length
from backend.app.lunamu_voice import birth_opening, editorial_reading, highlight_bundle, validate_highlight
from backend.tests.test_roxy_astrology import HEADERS, PROFILE, settings, transport  # shared Roxy transport fixture


ANSWERS = {"gender": "nonbinary", "relationship": "engaged", "goals": ["education", "travel"],
           "color": "green", "element": "water"}


def test_gemini_owns_preview_highlight_and_line_delivery(postgres_url, monkeypatch):
    pytest.importorskip("swisseph", reason="The ZX Gemini provider uses the optional Swiss Ephemeris bindings")
    pytest.importorskip("regex")
    config = settings(postgres_url)
    config.roxy_enabled = False
    config.life_astrology_provider = "thai"
    config.lunamu_report_provider = "gemini"
    config.lunamu_gemini_api_key = "gemini-test-key"
    calls = []
    # Deliberately outside the former chart-only guide and length rules.
    prose = "在旅行与学习之间，你留给明天的还有一个问题。\n" * 12

    def fill(schema):
        if schema["type"] == "string":
            return prose
        return {key: fill(value) for key, value in schema["properties"].items()}

    async def post(_self, url, *, headers, json):
        assert url == "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent"
        assert headers["x-goog-api-key"] == config.lunamu_gemini_api_key
        req = httpx.Request("POST", url)
        calls.append(json)
        if len(calls) == 1:
            return httpx.Response(503, request=req)
        schema = json["generationConfig"]["responseJsonSchema"]
        document = fill(schema)
        if "lead" in document["portrait"]:
            document["portrait"]["lead"] = {
                "scene": "在[birth]的[place]，你的故事从这一刻开始。",
                "sky": {"brief": "太阳落在白羊座，把本命盘的火象底色照得格外鲜明。",
                        "rich": "白羊座的太阳是盘中明亮的一笔，也让同为火象的落点彼此呼应。"},
                "character": {"brief": "你的热忱里带着主见。", "rich": "你有一种干脆的勇气，心里有了方向，就很难被别人的犹豫牵住。"}}
        return httpx.Response(200, request=req, json={"candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"text": "private reasoning", "thought": True}, {"text": encoded(document)}]}}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 30}})

    encoded = json.dumps
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    payload = {"report_kind": "fortune", "year": 2026, "profile": {**PROFILE, "language": "zh"}, "lunamu": ANSWERS}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    with TestClient(create_app(config)) as http:
        route = "/api/life-reports"
        first = http.post(route, headers=headers, json=payload).json()
        assert first["preview_state"] == "unavailable"
        fresh = http.post(route, headers=headers, json=payload).json()
        assert fresh["id"] == first["id"] and fresh["claim_code"] == first["claim_code"] and fresh["preview_state"] == "ready"
        assert fresh["method"]["model"] == "gemini-4-hydrogen" and fresh["chart"]["engine"] == "Swiss Ephemeris"
        assert fresh["natal"]["highlight"] == prose and fresh["natal"]["full"] is None
        free, core = fresh["natal"]["preview"]
        lead = free["lunamu_voice"]["lead"]
        assert lead == free["paragraphs"][0] and 80 <= opening_length(lead) <= 100 and "Bangkok" in lead
        assert [entry["key"] for entry in core["lunamu"]] == ["current_focus"]
        assert set(calls[1]["generationConfig"]["responseJsonSchema"]["properties"]) == {"portrait", "highlight", "current_focus"}
        context = json.loads(calls[1]["contents"][0]["parts"][0]["text"])
        assert set(context["answers"]["goals"]) == set(ANSWERS["goals"]) and "7点15分" in context["birth"]["date_time"]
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
        assert {"relationship", "color", "element", "goal_education", "lens_sun", "rising"} <= {item["key"] for item in expanded["lunamu"]}
        full_context = json.loads(calls[2]["contents"][0]["parts"][0]["text"])
        assert full_context["free_question"] == core["lunamu"][0]
        detail = delivered["natal"]["full"][2]["lunamu_detail"]
        assert set(detail["areas"]) == {"love", "work", "money", "self"} and detail["week"]["act"] == prose
        assert set(detail["goals"]) == set(ANSWERS["goals"]) and len(calls) == 3
        assert http.get(route + "/" + fresh["id"], headers=headers).json()["natal"]["full"] is None
        with admin.store.connect() as db:
            rows = db.execute("SELECT phase,validated,model FROM report_model_usage WHERE report_id=%s ORDER BY id", (fresh["id"],)).fetchall()
        assert [(r["phase"], r["validated"]) for r in rows] == [("preview", 0), ("preview", 1), ("full", 1)]
        assert all(r["model"] == "gemini-4-hydrogen" for r in rows)


def test_gemini_revises_only_an_out_of_range_thai_opening(monkeypatch):
    pytest.importorskip("regex")
    writer = GeminiReports(None, None, None)
    calls = []
    sky = {"brief": "ดวงอาทิตย์และดาวพุธอยู่ในราศีสิงห์", "rich": "ดวงอาทิตย์และดาวพุธอยู่ในราศีสิงห์"}
    traits = {"brief": "คุณจึงกล้าบอกความคิดของตัวเอง", "rich": "คุณเปล่งประกายเมื่อได้ถ่ายทอดสิ่งที่เชื่อให้คนใกล้ตัวฟัง"}
    async def write(stage, context, purpose, schema, lang):
        calls.append(stage)
        if stage == "opening":
            assert min(context["measured_lengths"]) > 100 and "passages" not in context
            return {"scene": "[birth] คือวันที่คุณลืมตาดูโลก", "sky": sky, "character": traits}
        draft = {"scene": "[birth] คือวันที่คุณลืมตาดูโลก", "sky": dict.fromkeys(sky, sky["brief"] * 7), "character": traits}
        return {"portrait": {"lead": draft, "title": "ดวงกำเนิด", "text": "เนื้อหาเดิม"}, "highlight": "ข้อความเดิม"}
    monkeypatch.setattr(writer, "write", write)
    birth = {"date_time": "วันที่ 19 สิงหาคม พ.ศ. 2535", "place": None}
    out = asyncio.run(writer.write_report("preview", {"birth": birth, "answers": {}, "chart": {}}, "", {}, "th"))
    lead = out["portrait"]["lead"]
    assert calls == ["preview", "opening"] and opening_length("กี้ กี้") == 2
    assert opening_length(lead) == 84 and birth["date_time"] in lead and lead.endswith(traits["brief"])
    assert out["highlight"] == "ข้อความเดิม" and out["portrait"]["text"] == "เนื้อหาเดิม"


@pytest.mark.parametrize("language, known", [("zh", True), ("th", False)])
def test_lunamu_reading_and_claim(postgres_url, transport, monkeypatch, language, known):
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
    payload = {"year": 2026, "report_kind": "fortune", "profile": profile, "lunamu": ANSWERS, "landing_visit": visit}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    with TestClient(create_app(settings(postgres_url))) as http:
        route = "/api/life-reports"
        response = http.post(route, headers=headers, json=payload)
        assert response.status_code == 200, response.text
        report = response.json()
        assert report["format"] == "roxy-natal" and report["preview_state"] == "ready"
        assert report["input"]["lunamu"] == ANSWERS and report["claim_code"].isdigit()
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
        assert {"relationship", "color", "element", "lens_sun", "goal_education", "goal_travel"} <= passages.keys()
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
        assert all(passages[key] != other_passages[key] for key in ("relationship", "element", "color"))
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


def test_lunamu_provider_retry_keeps_claim(postgres_url, transport):
    calls, mode = transport
    mode["status"] = 503
    payload = {"year": 2026, "report_kind": "fortune", "profile": PROFILE, "lunamu": ANSWERS}
    headers = {**HEADERS, "Idempotency-Key": str(uuid4())}
    with TestClient(create_app(settings(postgres_url))) as http:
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
