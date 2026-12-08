from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.config import Settings
from backend.app.main import create_app
from backend.app.landing_features import landing_router


def test_cached_no_script_page_view_never_sends_payment_button_events():
    path = "/api/landing/pixel/page-view"
    app = FastAPI()
    app.include_router(landing_router(None))
    with TestClient(app, base_url="https://ipplay.top", follow_redirects=False) as client:
        response = client.get(path, headers={"Sec-Fetch-Site": "same-origin"})
        assert response.status_code == 204 and "location" not in response.headers
        assert response.headers["cache-control"] == "no-store"
        for headers in ({"DNT": "1"}, {"Sec-GPC": "1"}, {"Sec-Fetch-Site": "cross-site"}, {"Host": "fatehoro.top"}):
            skipped = client.get(path, headers=headers)
            assert skipped.status_code == 204 and "location" not in skipped.headers
        assert client.get("http://ipplay.top" + path).status_code == 204


def test_cached_reading_button_cannot_send_a_server_conversion(postgres_url, monkeypatch):
    monkeypatch.setenv("ASTRO_META_CAPI_ACCESS_TOKEN", "unused-test-token")
    with TestClient(create_app(Settings(database_url=postgres_url))) as client:
        response = client.post("/api/landing/pixel/add-to-cart", json={"event_time": 1, "source_path": "/"},
                               headers={"Origin": "http://testserver", "X-Report-Key": "a" * 40})
        assert response.status_code == 410 and not response.content
