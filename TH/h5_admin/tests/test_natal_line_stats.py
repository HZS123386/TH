"""Exercise the shared admin against an isolated free astrology data source."""
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.main import create_app
from backend.tests.postgres_fixture import isolated_database
from h5_admin.service import admin_router


def test_natal_line_host_permissions_paid_filters_and_distinct_clicks():
    origin = "http://127.0.0.1"
    password = "offline-admin-fixture"
    hashed = password_hash(password)
    endpoint = "/api/admin/natal/line-friends"
    with isolated_database() as main, isolated_database() as natal:
        settings = Settings(database_url=main, admin_username="manager", admin_password_hash=hashed,
                            report_support_username="operator", report_support_password_hash=hashed, tarot_meta_pixel_id="")
        application = create_app(settings)
        landing = create_app(Settings(database_url=natal, tarot_meta_pixel_id=""))
        portal = FastAPI()
        portal.include_router(admin_router(application.state.h5_admin, landing.state.h5_admin, natal_host="127.0.0.1"))
        with TestClient(landing, base_url=origin) as browser:
            for visitor, source, campaign, clicks in [("a", "fb", "123", 2), ("a", "ig", "456", 0),
                                                       ("b", "facebook", "organic", 1), ("c", "other", "789", 1)]:
                pages = {name: str(uuid4()) for name in ("birth_form", "preview_report")}
                events = [("birth_form", "view"), ("birth_form", "click_generate_report"),
                          ("birth_form", "generate"), ("preview_report", "report_ready")]
                events.extend([("preview_report", "click_line")] * clicks)
                body = {"id": str(uuid4()), "source": source, "campaign": campaign, "events": [
                    {"sequence": n, "page_view_id": pages[page], "page": page, "action": action,
                     "kind": "action", "state": "visible", "occurred_at": time.time(), "visible_ms": n * 100}
                    for n, (page, action) in enumerate(events, 1)
                ]}
                saved = browser.post("/api/landing/visits", headers={"X-Report-Key": visitor * 32}, json=body)
                assert saved.status_code == 200, saved.text

        for role in ("operator", "manager"):
            with TestClient(portal, base_url=origin) as http:
                assert http.get(endpoint).status_code == 401
                session = http.post("/api/admin/login", headers={"X-Admin-Request": "1", "Origin": origin},
                                    json={"username": role, "password": password})
                assert session.status_code == 200 and session.json()["natal_project"]
                if role == "operator":
                    assert http.get(endpoint).status_code == 403
                    continue
                assert http.get(endpoint, headers={"Host": "other.local"}).status_code == 404
                assert http.get("/api/admin/line-friends").status_code == 404
                assert http.get(endpoint, params={"source": "invalid"}).status_code == 422
                assert http.get(endpoint, params={"start_date": "2026-01-01"}).status_code == 422
                result = http.get(endpoint).json()
                assert result["total"] == 2
                assert result["summary"]["visitors"] == 1
                assert result["summary"]["line_people"] == 1
                assert result["summary"]["line_clicks"] == 2
                assert [step["reached"] for step in result["funnel"]] == [1, 1, 1, 1]
                assert http.get(endpoint, params={"conversion": "clicked"}).json()["total"] == 1
                assert http.get(endpoint, params={"source": "instagram"}).json()["summary"]["line_clicks"] == 0
                assert http.get("/api/admin/natal/ad-funnel").json()["entry_visits"] == 2
                assert http.get("/api/admin/ad-funnel").json()["entry_visits"] == 0
