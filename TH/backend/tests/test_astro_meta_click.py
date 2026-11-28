import json
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from urllib.parse import parse_qs

import httpx
from fastapi.testclient import TestClient

from backend.app.config import Settings
from backend.app.landing_features import ASTRO_META_CLICK_PATH, ASTRO_META_PIXEL_ID, ASTRO_META_RETRY_SECONDS
from backend.app.main import create_app


PATH = "/api/landing" + ASTRO_META_CLICK_PATH
HEADERS = {"Origin": "http://testserver", "Sec-Fetch-Site": "same-origin", "X-Report-Key": "a" * 40}
OTHER = {**HEADERS, "X-Report-Key": "b" * 40}
TOKEN = "test-astrology-token"


def test_astro_meta_retries_same_event_until_a_receipt(postgres_url, monkeypatch):
    attempts = []

    def mock_meta(request):
        assert request.url.path == f"/v25.0/{ASTRO_META_PIXEL_ID}/events"
        form = parse_qs(request.content.decode())
        assert form["access_token"] == [TOKEN] and "access_token" not in request.url.params
        attempts.extend(json.loads(form["data"][0]))
        if len(attempts) == 1:
            raise httpx.ReadTimeout("simulated lost response", request=request)
        return httpx.Response(200, json={"events_received": int(len(attempts) >= 3)})

    client_class = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: client_class(transport=httpx.MockTransport(mock_meta), **kwargs))
    settings = Settings(database_url=postgres_url, astro_meta_capi_access_token=TOKEN)
    body = {"event_time": int(time.time()) - 10, "source_path": "/thai-landing/"}
    later_click = {"event_time": body["event_time"] + 5, "source_path": "/index.html"}
    with TestClient(create_app(settings)) as client:
        assert client.post(PATH, json=body, headers=HEADERS).status_code == 502
        assert client.post(PATH, json=later_click, headers=HEADERS).status_code == 502
        assert client.post(PATH, json=body, headers=HEADERS).status_code == 204
    with TestClient(create_app(settings)) as client:
        assert client.post(PATH, json=later_click, headers=HEADERS).status_code == 204
        assert client.post(PATH, json=body, headers=OTHER).status_code == 204

    assert len(attempts) == 4 and attempts[0] == attempts[1] == attempts[2]
    assert attempts[0]["event_id"] != attempts[3]["event_id"]
    assert attempts[0]["event_name"] == "AddToCart"
    assert attempts[0]["event_time"] == body["event_time"]
    assert attempts[0]["event_source_url"] == "http://testserver/thai-landing/"


def test_astro_meta_guards_source_and_serializes_concurrent_clicks(postgres_url, monkeypatch):
    entered, release = Event(), Event()
    attempts = []

    def send(pixel, token, event):
        attempts.append(event["event_id"])
        entered.set()
        assert release.wait(8)
        return True

    monkeypatch.setattr("backend.app.landing_features.send_meta_event", send)
    settings = Settings(database_url=postgres_url, astro_meta_capi_access_token=TOKEN)
    body = {"event_time": int(time.time()), "source_path": "/"}
    with TestClient(create_app(settings)) as client:
        assert client.post(PATH, json=body, headers={**HEADERS, "Origin": "https://example.com"}).status_code == 403
        assert client.post(PATH, json=body, headers={**HEADERS, "Sec-GPC": "1"}).status_code == 403
        assert client.post(PATH, json=body, headers={"Origin": "http://testserver"}).status_code == 422
        assert client.post(PATH, json={**body, "source_path": "/thai-landing/report.html"}, headers=HEADERS).status_code == 422
        stale = {**body, "event_time": body["event_time"] - ASTRO_META_RETRY_SECONDS}
        assert client.post(PATH, json=stale, headers=OTHER).status_code == 410

        with ThreadPoolExecutor(max_workers=2) as threads:
            first = threads.submit(client.post, PATH, json=body, headers=HEADERS)
            try:
                assert entered.wait(5)
                assert client.post(PATH, json=body, headers=HEADERS).status_code == 503
            finally:
                release.set()
            assert first.result(timeout=5).status_code == 204
        assert client.post(PATH, json=body, headers=HEADERS).status_code == 204
    assert len(attempts) == 1
