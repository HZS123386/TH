from uuid import uuid4
import json
import time

from fastapi.testclient import TestClient
import pytest

from backend.app.main import create_app
from backend.app import landing_features
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.life_report_content import LifeWriter
from backend.app.lunamu_voice import birth_opening, editorial_reading, validate_highlight
from backend.tests.test_roxy_astrology import HEADERS, PROFILE, settings, transport  # shared Roxy transport fixture


ANSWERS = {"gender": "nonbinary", "relationship": "engaged", "goals": ["education", "travel"],
           "color": "green", "element": "water"}


@pytest.mark.parametrize("language, known", [("zh", True), ("th", False)])
def test_lunamu_reading_and_claim(postgres_url, transport, monkeypatch, language, known):
    calls = []
    sentence = ("你能把课堂里偶然听到的想法串成线索，这份洞察力极强。" if known else
                "คุณเปล่งประกายเวลาชวนเพื่อนร่วมชั้นมองคำถามเดิมในมุมใหม่")
    async def write(self, bundle, owner, network, **kwargs):
        calls.append(bundle)
        if len(calls) == 1:
            return {"state": "unavailable"}
        assert bundle["anchor"] in bundle["evidence"]
        raw = json.dumps({"text": sentence})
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
            assert portrait["lead"].startswith("在1992年4月15日清晨的Bangkok上空")
        else:
            assert "15 มิถุนายน พ.ศ. 2443" in portrait["lead"]
            assert all(w not in portrait["lead"] for w in ("กรุงเทพ", "เที่ยง", "ดวงจันทร์"))
        assert portrait["title"] == report["natal"]["preview"][0]["title"]
        assert ("timing" in passages) == known
        assert {"relationship", "color", "element", "lens_sun", "goal_education", "goal_travel"} <= passages.keys()
        assert all(p in "\n".join(core["paragraphs"]) for p in passages.values())
        guide = route + "/" + report["id"] + "/lunamu-highlight"
        assert http.post(guide, headers={"X-Report-Key": "another-private-owner-" + uuid4().hex}).status_code == 404
        assert http.post(guide, headers=HEADERS).status_code == 503
        pending = http.get(route + "/" + report["id"], headers=HEADERS).json()
        assert pending["preview_state"] == "ready" and "highlight" not in pending["natal"]
        assert http.post(guide, headers=HEADERS).json() == {"text": sentence}
        assert http.post(guide, headers=HEADERS).json() == {"text": sentence}
        assert len(calls) == 2 and calls[0]["language"] == language and calls[0]["goals"]
        assert "birthplace" not in calls[0] and "birth_date" not in calls[0] and "gender" not in calls[0]
        if not known:
            assert "moon" not in calls[0]["evidence"] and all("reading" not in p for p in calls[0]["evidence"].values())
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
        assert delivered["natal"]["full"][:2] == report["natal"]["preview"]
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
    for clock, word in (("00:00", "凌晨"), ("12:00", "中午"), (None, "日期")):
        line = birth_opening({**profile, "birth_time": clock, "birthplace": ""}, {"sun": points["sun"]}, group[:1], "zh", True)
        assert "估算" in line and "沧州" not in line and "月亮" not in line and "群星" not in line
        if clock:
            assert word in line
        else:
            assert "28日的天空中" in line and "中午" not in line


def test_highlight_rejects_two_sentences_and_unsupported_evidence():
    bundle = {"language": "zh", "evidence": {"sun": {"sign": "白羊座"}}}
    for line, basis in (("你的行动力极强。快去做吧。", "sun"), ("你把想法变成行动的能力极强。", "moon"),
                        ("给自己定个时间和地点。", "sun")):
        with pytest.raises(InvalidBaziReport):
            validate_highlight(json.dumps({"text": line, "basis": basis}), bundle)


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
