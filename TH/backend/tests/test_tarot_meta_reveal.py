import json
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from backend.app.config import Settings
from backend.app.main import create_app
from backend.app.tarot_analytics import META_MAX_EVENT_AGE, META_REVEAL_PATH
from backend.tests.postgres_fixture import isolated_database


PIXEL_ID = "4517930138423951"
HEADERS = {"Origin": "http://testserver", "Sec-Fetch-Site": "same-origin"}


def reveal_data():
    return {
        "pixel_id": PIXEL_ID,
        "event_id": uuid4().hex,
        "event_time": int(time.time()),
        "source_path": "/tarot/",
    }


def mock_meta_client(monkeypatch, handler):
    real_client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: real_client(
        transport=httpx.MockTransport(handler), **kwargs,
    ))


def test_tarot_meta_retries_same_event_until_meta_confirms(monkeypatch):
    attempts = []

    def mock_meta(request):
        assert request.url.path == f"/v25.0/{PIXEL_ID}/events"
        form = parse_qs(request.content.decode())
        assert form["access_token"] == ["test-meta-token"]
        assert "access_token" not in request.url.params
        attempts.extend(json.loads(form["data"][0]))
        if len(attempts) == 1:
            raise httpx.ReadTimeout("simulated network failure", request=request)
        return httpx.Response(200, json={"events_received": int(len(attempts) >= 3)})

    mock_meta_client(monkeypatch, mock_meta)
    with isolated_database() as url:
        settings = Settings(database_url=url, tarot_meta_capi_access_token="test-meta-token")
        data = reveal_data()
        with TestClient(create_app(settings)) as client:
            statuses = [client.post(META_REVEAL_PATH, json=data, headers=HEADERS).status_code for _ in range(4)]
    assert statuses == [502, 502, 204, 204]
    assert len(attempts) == 3 and attempts[0] == attempts[1] == attempts[2]
    assert attempts[0]["event_id"] == data["event_id"]
    assert attempts[0]["event_time"] == data["event_time"]
    assert attempts[0]["event_name"] == "TarotReveal"
    assert attempts[0]["event_source_url"] == "http://testserver/tarot/"


def test_tarot_meta_serializes_duplicates_and_validates_source(monkeypatch):
    entered = Event()
    release = Event()
    attempts = []

    def mock_meta(request):
        attempts.append(request)
        entered.set()
        assert release.wait(8)
        return httpx.Response(200, json={"events_received": 1})

    mock_meta_client(monkeypatch, mock_meta)
    with isolated_database() as url:
        settings = Settings(database_url=url, tarot_meta_capi_access_token="test-meta-token")
        with TestClient(create_app(settings)) as client:
            data = reveal_data()

            def post(payload, headers=HEADERS):
                return client.post(META_REVEAL_PATH, json=payload, headers=headers).status_code

            assert post(data, {**HEADERS, "Origin": "https://elsewhere.example"}) == 403
            assert post(data, {**HEADERS, "Sec-GPC": "1"}) == 403
            assert post({**data, "pixel_id": "1130430653088165"}) == 503
            assert post({**data, "source_path": "/tarot/#report/example"}) == 422
            assert post({**data, "event_id": uuid4().hex, "event_time": int(time.time()) - META_MAX_EVENT_AGE}) == 410
            with ThreadPoolExecutor(max_workers=2) as pool:
                first = pool.submit(post, data)
                try:
                    assert entered.wait(5)
                    assert post(data) == 503
                finally:
                    release.set()
                assert first.result(timeout=5) == 204
            assert post(data) == 204
    assert len(attempts) == 1
