import json as json_module
import time
from datetime import date

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import gemini_natal, swiss_natal
from backend.app.config import Settings
from backend.app.life_reports import LifeProfile
from backend.app.main import create_app


PROFILE = {"birth_date": "2000-01-01", "birth_time": "12:00", "timezone": "Etc/UTC",
           "birthplace": "Greenwich", "latitude": 51.48, "longitude": 0, "country_code": "GB", "language": "zh"}
REFERENCE = date(2026, 12, 2)
HEADERS = {"X-Report-Key": "synthetic-gemini-natal-test-report-owner"}


def sample_story(bundle):
    result = {}
    scenes = {"identity": "初次见面时", "tensions": "意见相左时", "life_scene": "一起做安排时", "timing": "本周约谈之前"}
    for layer in gemini_natal.LAYERS:
        refs = [group[0] for group in bundle["required_groups"][layer]] or [bundle["allowed"][layer][0]]
        scene = scenes[layer]
        result[layer] = [
            {"text": f"{scene}，你可能会先考虑自己的安排。", "refs": refs[:1]},
            {"text": f"{scene}，你可以观察自己的第一反应。", "refs": refs[1:] or refs[:1]},
            {"text": f"{scene}，完整段落才有的行动建议。", "refs": refs[:1]},
        ]
    return result


def test_swiss_j2000_birth_time_and_dated_transits():
    chart = swiss_natal.calculate(LifeProfile(**PROFILE), REFERENCE)
    assert chart["raw"]["planets"][0]["longitude"] == pytest.approx(280.36892, abs=0.0001)
    assert len(chart["raw"]["houses"]) == 12 and len(chart["raw"]["planets"]) == 10
    assert chart["transits"]["at_utc"] == "2026-12-02T00:00:00Z"
    assert all(1 <= p["house"] <= 12 for p in chart["raw"]["planets"])
    earlier = swiss_natal.calculate(LifeProfile(**{**PROFILE, "timezone": "Europe/Paris", "birth_time": "13:00"}), REFERENCE)
    assert earlier["raw"] == chart["raw"]
    bundle = gemini_natal.contract(chart, "zh", "wealth")
    assert set(bundle["required_groups"]["identity"][i][0] for i in range(3)) == {"sun", "moon", "ascendant"}
    assert "venus" in bundle["allowed"]["life_scene"]
    assert gemini_natal.contract(chart, "zh", "career")["allowed"]["life_scene"] != bundle["allowed"]["life_scene"]
    assert bundle["required_groups"]["timing"][0] and "Greenwich" not in json_module.dumps(bundle)


def test_unknown_time_cites_limits_not_assumed_angles_or_aspects():
    chart = swiss_natal.calculate(LifeProfile(**{**PROFILE, "birth_time": None}), REFERENCE)
    assert not chart["raw"]["houses"] and not chart["raw"]["aspects"] and not chart["transits"]["contacts"]
    assert not any(p.get("house") or p["name"] == "Moon" for p in chart["raw"]["planets"])
    bundle = gemini_natal.contract(chart, "zh", "relationship")
    assert ["unknown_time"] in bundle["required_groups"]["identity"]
    assert all(k not in bundle["evidence"] for k in ("ascendant", "midheaven", "moon"))
    free, full = gemini_natal.sections(sample_story(bundle), bundle)
    assert all(f["paragraphs"][0].count("。") == 2 and p["paragraphs"][0].startswith(f["paragraphs"][0])
               for f, p in zip(free, full))


@pytest.mark.parametrize("issue", ["wrong_ref", "missing_evidence", "extra_sentence", "wrong_language", "invented_placement", "duplicate"])
def test_rejects_invalid_or_ungrounded_output(issue):
    chart = swiss_natal.calculate(LifeProfile(**PROFILE), REFERENCE)
    bundle = gemini_natal.contract(chart, "zh", "relationship")
    story = sample_story(bundle)
    if issue == "wrong_ref":
        story["timing"][0]["refs"] = ["invented_saturn_return"]
    if issue == "missing_evidence":
        for sentence in story["identity"]:
            sentence["refs"] = ["sun"]
    if issue == "extra_sentence":
        story["identity"][0]["text"] += "第二句话。"
    if issue == "wrong_language":
        story["identity"][0]["text"] = "Written in the wrong language."
    if issue == "invented_placement":
        story["identity"][0]["text"] = "你的金星在天秤座让你做事迟疑。"
    if issue == "duplicate":
        story["identity"][0]["text"] = story["identity"][1]["text"]
    with pytest.raises(ValueError):
        gemini_natal.sections(story, bundle)


def test_http_preview_and_unlock_share_one_generation(postgres_url, monkeypatch):
    calls = []

    async def google_post(_client, url, *, headers, json: dict):
        assert url == gemini_natal.BASE + "/models/gemini-3.8-flash:generateContent"
        assert headers == {"x-goog-api-key": "synthetic-key"}
        bundle = json_module.loads(json["contents"][0]["parts"][0]["text"])
        calls.append(bundle)
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {
            "parts": [{"text": json_module.dumps(sample_story(bundle))}]}}], "usageMetadata": {"promptTokenCount": 15, "candidatesTokenCount": 25}})

    monkeypatch.setattr(httpx.AsyncClient, "post", google_post)
    config = Settings(database_url=postgres_url, h5_gemini_api_key="synthetic-key", h5_checkout_enabled=True)
    with TestClient(create_app(config)) as client:
        profile = {**PROFILE, "country_code": "TH", "timezone": "Asia/Bangkok", "birthplace": "Bangkok",
                   "latitude": None, "longitude": None, "location_id": "geonames:1609350"}
        body = {"profile": profile, "year": 2026, "report_kind": "fortune", "focus": "wealth"}
        first = client.post("/api/life-reports", headers=HEADERS, json=body)
        assert first.status_code == 200, first.text
        report = first.json()
        path = "/api/life-reports/" + report["id"]
        assert report["preview_state"] == "ready" and report["method"]["name"] == "Swiss Ephemeris"
        assert report["location"]["latitude"] == pytest.approx(13.75398)
        assert report["natal"]["full"] is None and "完整段落才有" not in first.text
        assert report["natal"] == client.get(path, headers=HEADERS).json()["natal"]
        assert [s["key"] for s in report["natal"]["preview"]] == list(gemini_natal.LAYERS)
        assert client.get(path, headers={"X-Report-Key": "another-synthetic-gemini-report-owner"}).status_code == 404
        assert client.post(path + "/unlock", headers=HEADERS).status_code == 402
        # Isolated test checkout only. No gateway configured.
        order = client.post(path + "/payment", headers=HEADERS, json={}).json()
        assert client.post(path + "/payment/simulate", headers=HEADERS, json={"reference": order["reference"]}).json()["paid"]
        assert client.post(path + "/unlock", headers=HEADERS).status_code == 200
        for _ in range(100):
            completed = client.get(path, headers=HEADERS).json()
            if completed["full_state"] == "ready":
                break
            time.sleep(.02)
        assert completed["progress"] == {"total": 4, "completed": 4}
        for free, full in zip(report["natal"]["preview"], completed["natal"]["full"], strict=True):
            excerpt = free["paragraphs"][0]
            assert excerpt.count("。") == 2 and full["paragraphs"][0].startswith(excerpt)
            assert "完整段落才有" in full["paragraphs"][0][len(excerpt):]
        assert client.post("/api/life-reports", headers=HEADERS, json=body).json()["id"] == report["id"]
        assert len(calls) == 1 and calls[0]["focus"] == "wealth"
        config.h5_gemini_api_key = ""
        assert client.post("/api/life-reports", headers=HEADERS, json={**body, "focus": "career"}).status_code == 503
