import asyncio
import json as json_module
import time
from contextlib import asynccontextmanager
from datetime import date
from threading import Event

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
    result["identity"][0]["text"] = "稳健、愿意把构想付诸实践"
    result["identity"][1].update(text="盘面呈现出先梳理再行动的节奏", area="安排长期任务", emphasis="你倾向于先把复杂的计划拆成能落实的小步骤")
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
    free, full = gemini_natal.sections(sample_story(bundle), bundle, LifeProfile(**{**PROFILE, "birth_time": None}))
    opening = free[0]["paragraphs"][0]
    assert opening.index("你是一个稳健") < opening.index("2000年1月1日") < opening.index("盘面呈现出")
    assert opening.endswith("先梳理再行动的节奏。") and "尤其在" in full[0]["paragraphs"][0]
    assert "出生时间待确认" in opening and "Greenwich" in opening and "12:00" not in opening
    assert all(f["paragraphs"][0].count("。") == 2 for f in free)
    assert all(p["paragraphs"][0].startswith(f["paragraphs"][0]) for f, p in zip(free[1:], full[1:]))


@pytest.mark.parametrize("language", gemini_natal.TITLES)
def test_local_preview_for_unknown_time(language):
    profile = LifeProfile(**{**PROFILE, "language": language, "birth_time": None})
    chart = swiss_natal.calculate(profile, REFERENCE)
    local = gemini_natal.local_preview(chart, profile, "career")
    assert [s["key"] for s in local] == list(gemini_natal.LAYERS)
    assert all(s["paragraphs"][0].strip() for s in local)
    assert gemini_natal.UNKNOWN_TIME[language] in local[0]["paragraphs"][0]
    assert "12:00" not in local[0]["paragraphs"][0]


@pytest.mark.parametrize("issue", ["wrong_ref", "missing_evidence", "extra_sentence", "wrong_language", "invented_placement", "duplicate", "missing_area", "missing_emphasis", "invented_emphasis"])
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
        story["identity"][0]["text"] += "。第二句话。"
    if issue == "wrong_language":
        story["identity"][0]["text"] = "Written in the wrong language."
    if issue == "invented_placement":
        story["identity"][0]["text"] = "你的金星在天秤座让你做事迟疑。"
    if issue == "duplicate":
        story["identity"][0]["text"] = story["identity"][1]["text"]
    if issue == "missing_emphasis":
        story["identity"][1].pop("emphasis")
    if issue == "missing_area":
        story["identity"][1].pop("area")
    if issue == "invented_emphasis":
        story["identity"][1]["emphasis"] = "你在摩羯座的能量很强"
    with pytest.raises(ValueError):
        gemini_natal.sections(story, bundle, LifeProfile(**PROFILE))


def test_http_preview_and_unlock_share_one_generation(postgres_url, monkeypatch):
    calls = []

    partial_written, release_stream = Event(), Event()

    @asynccontextmanager
    async def google_stream(_client, method, url, *, params, headers, json: dict):
        assert method == "POST" and url == gemini_natal.BASE + "/models/gemini-4-hydrogen:streamGenerateContent"
        assert params == {"alt": "sse"} and headers == {"x-goog-api-key": "synthetic-key"}
        bundle = json_module.loads(json["contents"][0]["parts"][0]["text"])
        assert "Bangkok" not in json_module.dumps(bundle)
        calls.append(bundle)
        raw = json_module.dumps(sample_story(bundle), ensure_ascii=False)
        split = raw.index('"tensions"')

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                for text, final in ((raw[:split], False), (raw[split:], True)):
                    candidate = {"content": {"parts": [{"text": text}]}}
                    if final:
                        candidate["finishReason"] = "STOP"
                    chunk = {"candidates": [candidate], "usageMetadata": {"promptTokenCount": 15, "candidatesTokenCount": 25}}
                    yield ("data: " + json_module.dumps(chunk) + "\n\n").encode()
                    if not final:
                        partial_written.set()
                        assert await asyncio.to_thread(release_stream.wait, 8)

        yield httpx.Response(200, stream=Stream())

    monkeypatch.setattr(httpx.AsyncClient, "stream", google_stream)
    config = Settings(database_url=postgres_url, h5_gemini_api_key="synthetic-key", h5_checkout_enabled=True)
    with TestClient(create_app(config)) as client:
        profile = {**PROFILE, "country_code": "TH", "timezone": "Asia/Bangkok", "birthplace": "Bangkok",
                   "latitude": None, "longitude": None, "location_id": "geonames:1609350"}
        body = {"profile": profile, "year": 2026, "report_kind": "fortune", "focus": "wealth"}
        started = time.perf_counter()
        first = client.post("/api/life-reports?wait=false", headers=HEADERS, json=body)
        assert first.status_code == 200, first.text
        assert time.perf_counter() - started < 20
        local = first.json()
        assert local["preview_state"] == "ready" and local["natal"]["source"] == "swiss_local"
        assert local["natal"]["preview"][0]["paragraphs"][0].endswith("交织在一起。")
        assert len(local["natal"]["preview"]) == 4 and local["natal"]["full"] is None
        path = "/api/life-reports/" + first.json()["id"]
        try:
            assert partial_written.wait(6)
            pending = client.get(path, headers=HEADERS).json()
            assert pending["natal"]["refining"] and pending["natal"]["preview"] == local["natal"]["preview"]
            assert pending["natal"]["full"] is None
        finally:
            release_stream.set()
        for _ in range(100):
            report = client.get(path, headers=HEADERS).json()
            if not report["natal"]["refining"]:
                break
            time.sleep(.02)
        assert report["preview_generation_progress"]["percent"] == 100
        opening = report["natal"]["preview"][0]["paragraphs"][0]
        assert "2000年1月1日，12:00，Bangkok" in opening and opening.endswith("先梳理再行动的节奏。")
        assert report["natal"]["source"] == "gemini" and report["claim_code"] == local["claim_code"]

        assert report["preview_state"] == "ready" and report["method"]["name"] == "Swiss Ephemeris"
        assert report["location"]["latitude"] == pytest.approx(13.75398)
        assert report["natal"]["full"] is None and "完整段落才有" not in json_module.dumps(report, ensure_ascii=False)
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
            assert excerpt.count("。") == 2
            if free["key"] == "identity":
                assert "尤其在" not in excerpt and "尤其在" in full["paragraphs"][0]
            else:
                assert full["paragraphs"][0].startswith(excerpt)
            assert "完整段落才有" in full["paragraphs"][0][len(excerpt):]
        assert client.post("/api/life-reports", headers=HEADERS, json=body).json()["id"] == report["id"]
        assert len(calls) == 1 and calls[0]["focus"] == "wealth"
        config.h5_gemini_api_key = ""
        assert client.post("/api/life-reports", headers=HEADERS, json={**body, "focus": "career"}).status_code == 503


@pytest.mark.parametrize("unlock_early", [False, True])
def test_model_failure_preserves_readable_preview_and_pending_unlock(postgres_url, monkeypatch, unlock_early):
    entered, release = Event(), Event()
    calls = []

    async def reading(self, bundle, model, profile):
        calls.append(model)
        if len(calls) == 1:
            entered.set()
            assert await asyncio.to_thread(release.wait, 12)
            raise ValueError("simulated_provider_failure")
        return gemini_natal.sections(sample_story(bundle), bundle, profile)

    monkeypatch.setattr(gemini_natal.GeminiNatalWriter, "reading", reading)
    config = Settings(database_url=postgres_url, h5_gemini_api_key="synthetic-key", h5_checkout_enabled=True)
    with TestClient(create_app(config)) as client:
        first = client.post("/api/life-reports?wait=false", headers=HEADERS,
                            json={"profile": PROFILE, "year": 2026, "report_kind": "fortune"}).json()
        path = "/api/life-reports/" + first["id"]
        try:
            assert entered.wait(6)
            assert first["generation_queue"] == {"state": "ready", "position": 0}
            if unlock_early:
                assert client.post(path + "/unlock", headers=HEADERS).status_code == 402
                order = client.post(path + "/payment", headers=HEADERS, json={}).json()
                assert client.post(path + "/payment/simulate", headers=HEADERS, json={"reference": order["reference"]}).json()["paid"]
                pending = client.post(path + "/unlock", headers=HEADERS).json()
                assert pending["preview_state"] == "ready" and pending["full_state"] == "queued"
                assert pending["natal"]["full"] is None
            assert len(calls) == 1
        finally:
            release.set()
        for _ in range(100):
            result = client.get(path, headers=HEADERS).json()
            if not result["natal"]["refining"] and (not unlock_early or result["full_state"] == "ready"):
                break
            time.sleep(.02)
        assert result["preview_state"] == "ready" and not result["natal"]["refining"]
        assert result["claim_code"] == first["claim_code"]
        if unlock_early:
            assert len(calls) == 2 and len(result["natal"]["full"]) == 4
            assert result["natal"]["source"] == "gemini"
        else:
            assert len(calls) == 1 and result["natal"]["full"] is None
            assert result["natal"]["preview"] == first["natal"]["preview"]
            assert result["natal"]["source"] == "swiss_local"
