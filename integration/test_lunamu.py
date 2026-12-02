from uuid import uuid4
import time

from fastapi.testclient import TestClient
import pytest

from backend.app.main import create_app
from backend.app import landing_features
from backend.tests.test_roxy_astrology import HEADERS, PROFILE, settings, transport  # shared Roxy transport fixture


ANSWERS = {"gender": "nonbinary", "relationship": "engaged", "goals": ["education", "travel"],
           "color": "green", "element": "water"}


@pytest.mark.parametrize("language, known", [("zh", True), ("th", False)])
def test_lunamu_reading_and_claim(postgres_url, transport, language, known):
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
        assert {"relationship", "color", "element", "lens_sun", "goal_education", "goal_travel"} <= passages.keys()
        assert all(p in "\n".join(core["paragraphs"]) for p in passages.values())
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
