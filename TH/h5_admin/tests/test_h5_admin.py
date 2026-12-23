"""Administrator boundaries and business metrics use isolated, synthetic records."""
import asyncio
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
import time
from uuid import uuid4
from xml.etree import ElementTree
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.landing_features import owner_for
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.app.tarot_analytics import tarot_browser
from backend.tests.postgres_fixture import isolated_database
from backend.tests import test_life_reports as life_fixtures
from h5_admin import service as admin_service

PROFILE, preview, finish = life_fixtures.PROFILE, life_fixtures.preview, life_fixtures.finish
client = life_fixtures.client
sunlands_settlement = life_fixtures.sunlands_settlement
sunlands_phone_response = life_fixtures.sunlands_phone_response

PASSWORD = "synthetic-admin-password"
HASH = password_hash(PASSWORD)


def login(http, username="admin-test"):
    result = http.post("/api/admin/login", headers={"X-Admin-Request": "1"},
                       json={"username": username, "password": PASSWORD})
    assert result.status_code == 200, result.text
    return {"X-CSRF-Token": result.json()["csrf"]}


def action(http, headers, report_id, name, **overrides):
    return http.post(f"/api/admin/reports/{report_id}/actions", headers=headers,
                     json={"request_id": str(uuid4()), "action": name, "note": "隔离测试", **overrides})


def seed(app):
    now = time.time()
    with app.state.store.connect() as db:
        for index in range(1, 8):
            db.execute("INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state,full_state,unlocked,lease_until) "
                       "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", (f"report-{index}", "life:" + "a" * 64, str(index),
                        json.dumps({"profile": PROFILE, "year": 2027}), "{}", now - 120, None if index == 6 else "{}",
                        "unavailable" if index == 6 else "ready", "generating" if index == 7 else "ready" if index in (1, 3, 4, 5) else "not_started",
                        int(index in (1, 3, 4, 5, 7)), now - 1 if index == 7 else 0))
        for index, (merchant, gateway, status, provider) in enumerate([
            ("sunlands:test", "https://api-prod.sunlands.com", "PAID", "verified-live"),
            ("sunlands:test", "https://apigw.hillstg.com", "NOT_CHECKED", None),
            ("local_demo", None, None, "simulation"),
            ("sunlands:test", "https://api-test.sunlands.com", "PAID", "verified-sandbox"),
        ], 1):
            receipt = {"state": "UNKNOWN" if index == 2 else "CREATED", "gateway": gateway, "paymentStatus": status,
                       "createdAt": now - 80, "failureStage": "business" if index == 2 else "", "payDirectUrl": "https://secret.invalid/checkout"}
            if status == "PAID":
                receipt["paidAt"] = now - 40
            platform_number = f"platform-{index}"
            if provider and gateway:
                provider = gateway + "/" + platform_number
            db.execute("INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,provider_order,sunlands_order,sunlands_gateway,sunlands_order_number) "
                       "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)", (f"{index:012}", f"report-{index}", "synthetic", merchant, 3000, provider, json.dumps(receipt), gateway, platform_number))
        for identifier, source, age in [("first", "facebook", 200), ("later", "tiktok", 100), ("blank", "", 10)]:
            db.execute("INSERT INTO landing_visits VALUES(%s,%s,%s,%s,%s,%s,%s)", (identifier, "life:" + "a" * 64, source, "campaign-test", now - age, now - 5, now - 3))
        db.execute("""
            INSERT INTO landing_visitors(owner,first_visit_date,last_visited_at)
            VALUES(%s,(to_timestamp(%s) AT TIME ZONE 'Asia/Shanghai')::date,%s)
        """, ("life:" + "a" * 64, now - 200, now - 10))
        db.execute("""
            UPDATE life_reports r SET landing_visitor_number=n.visitor_number,
                landing_source='facebook', landing_campaign='campaign-test', landing_region='TH'
            FROM landing_visitors n WHERE r.id='report-1' AND n.owner=r.owner
        """)
        db.cursor().executemany("INSERT INTO landing_visit_reports VALUES(%s,%s)", [("first", "report-1"), ("later", "report-1")])
        for report_id, validated, error in [("report-1", 0, "evidence_invalid"), ("report-1", 1, ""), ("", 0, "other_product")]:
            db.execute("INSERT INTO report_model_usage(created,report_id,phase,stage,reading,provider,model,prompt_tokens,completion_tokens,"
                       "cached_tokens,usage_received,validated,error_code) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                       (now - 10, report_id, "preview", "preview", "life-preview", "fake", "synthetic", 100, 50, 0, 1, validated, error))


@pytest.fixture
def admin(postgres_url):
    app = create_app(Settings(database_url=postgres_url, app_env="production",
                              admin_username="admin-test", admin_password_hash=HASH,
                              report_support_username="support-test", report_support_password_hash=HASH))
    with TestClient(app, base_url="https://testserver") as http:
        # Seeded snapshots exercise the admin classification of historical jobs.
        # Live queue and settlement paths use the working report fixtures below.
        http.portal.call(app.state.life_reports.close)
        seed(app)
        yield http, app


def test_admin_data_requires_separate_login_and_static_page_has_no_business_data(admin):
    http, _ = admin
    for path in ("/overview", "/visit-funnel", "/report-buttons", "/ad-funnel", "/page-diagnostics", "/tarot-activity", "/tarot-mira",
                 "/sources", "/records/reports", "/reports/report-1", "/visits/first"):
        assert http.get("/api/admin" + path).status_code == 401
    html = http.get("/admin/")
    assert html.status_code == 200 and "report-1" not in html.text
    assert html.headers["cache-control"] == "no-store"
    assert "frame-ancestors 'none'" in html.headers["content-security-policy"]
    assert http.get("/admin/config.py").status_code == 404
    login(http, "support-test")
    assert http.get("/api/admin/page-diagnostics").status_code == 403
    assert http.get("/api/admin/tarot-activity").status_code == 403
    assert http.get("/api/admin/tarot-mira").status_code == 403
    assert http.get("/api/admin/tarot-report-alerts?site=mira").status_code == 403
    assert http.get("/api/admin/report-buttons").status_code == 403


def test_report_buttons_count_clicks_and_dedupe_each_browser_across_visits(admin):
    http, app = admin
    yesterday = datetime.now(ZoneInfo("Asia/Shanghai")).date() - timedelta(days=1)
    start = datetime.combine(yesterday, datetime.min.time(), ZoneInfo("Asia/Shanghai")).timestamp()
    end = start + 86400

    def record(owner, buttons, stamp, *, visit_id=None):
        events = [{"sequence": i, "page_view_id": str(uuid4()), "page": "preview_report",
                   "action": "copy_claim_code" if button == "report_claim_copy" else "click_line",
                   "button_id": button, "kind": "action", "state": "visible", "occurred_at": stamp, "visible_ms": 0}
                  for i, button in enumerate(buttons, 1)]
        body = {"id": visit_id or str(uuid4()), "events": events}
        headers = {"X-Report-Key": owner * 32}
        for _ in range(2):
            result = http.post("/api/landing/visits", headers=headers, json=body)
            assert result.status_code == 200, result.text
        return body, headers

    body, headers = record("a", ["report_line_main", "report_line_main", "report_hook_1", "report_claim_copy"], start)
    record("a", ["report_line_main", "report_hook_2"], end - 1)
    record("b", ["report_line_main", "report_hook_1"], end)
    record("c", ["report_hook_5"], start - 1)
    # Old clients and visibility/dwell updates must not be assigned to a button.
    legacy = {**body, "id": str(uuid4()), "events": [
        {key: value for key, value in body["events"][0].items() if key != "button_id"},
        {**{key: value for key, value in body["events"][0].items() if key != "button_id"}, "sequence": 2, "kind": "state"},
        {**{key: value for key, value in body["events"][0].items() if key != "button_id"},
         "sequence": 3, "page": "report", "action": "report_ready"},
    ]}
    assert http.post("/api/landing/visits", headers=headers, json=legacy).status_code == 200
    for change in ({"button_id": "not-a-button"}, {"kind": "state"}, {"page": "birth_form"},
                   {"action": "copy_claim_code"}, {"action": "view"}):
        invalid = {**body, "events": [{**body["events"][0], **change}]}
        assert http.post("/api/landing/visits", headers=headers, json=invalid).status_code == 422
    assert http.post("/api/landing/visits", headers={"X-Report-Key": "z" * 32}, json=body).status_code == 404

    login(http)
    path = "/api/admin/report-buttons"
    day = yesterday.isoformat()
    result = http.get(path, params={"start_date": day, "end_date": day})
    assert result.status_code == 200
    items = {item["id"]: item for item in result.json()["items"]}
    from backend.app.landing_features import ALL_ASTRO_BUTTONS
    assert len(items) == len(ALL_ASTRO_BUTTONS)
    assert (items["report_line_main"]["clicks"], items["report_line_main"]["people"]) == (3, 1)
    assert (items["report_hook_1"]["clicks"], items["report_hook_1"]["people"]) == (1, 1)
    assert (items["report_hook_2"]["clicks"], items["report_hook_2"]["people"]) == (1, 1)
    assert (items["report_claim_copy"]["clicks"], items["report_claim_copy"]["people"]) == (1, 1)
    assert items["report_hook_5"]["clicks"] == items["report_hook_5"]["people"] == 0
    both = {item["id"]: item for item in http.get(path, params={"start_date": day,
            "end_date": (yesterday + timedelta(days=1)).isoformat()}).json()["items"]}
    assert (both["report_line_main"]["clicks"], both["report_line_main"]["people"]) == (4, 2)
    assert (both["report_hook_1"]["clicks"], both["report_hook_1"]["people"]) == (2, 2)
    assert http.get(path, params={"start_date": day}).status_code == 422
    assert http.get(path, params={"start_date": day, "end_date": (yesterday - timedelta(days=1)).isoformat()}).status_code == 422
    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS n FROM landing_visit_activity WHERE button_id IS NOT NULL").fetchone()["n"] == 9


def test_astrology_button_registry_counts_clicks_and_people_without_changing_funnel(admin):
    from backend.app.landing_features import ASTRO_BUTTONS

    http, app = admin
    stamp = time.time()
    visit = str(uuid4())
    headers = {"X-Report-Key": "a" * 32}
    buttons = {item["id"]: item for item in ASTRO_BUTTONS}
    assert len(buttons) == len(ASTRO_BUTTONS)

    def click(button, sequence):
        return {"sequence": sequence, "page_view_id": str(uuid4()), "page": buttons[button]["page"],
                "action": "button_click", "button_id": button, "kind": "action", "state": "visible",
                "occurred_at": stamp, "visible_ms": 0}

    events = [click(button, i) for i, button in enumerate(buttons, 1)]
    for offset in range(0, len(events), 20):
        body = {"id": visit, "events": events[offset:offset + 20]}
        for _ in range(2):
            response = http.post("/api/landing/visits", headers=headers, json=body)
            assert response.status_code == 200, response.text
    # Same browser in another visit is another click, but not another person.
    for owner in ("a", "b"):
        response = http.post("/api/landing/visits", headers={"X-Report-Key": owner * 32},
                             json={"id": str(uuid4()), "events": [click("payment_pay", 1)]})
        assert response.status_code == 200
    for changes in ({"button_id": "unknown"}, {"button_id": None}, {"page": "birth_form"},
                    {"kind": "state"}, {"kind": "dwell"}, {"action": "view"}):
        response = http.post("/api/landing/visits", headers=headers,
                             json={"id": visit, "events": [{**click("payment_pay", 999), **changes}]})
        assert response.status_code == 422
    login(http)
    totals = {item["id"]: item for item in http.get("/api/admin/report-buttons").json()["items"]}
    assert (totals["payment_pay"]["clicks"], totals["payment_pay"]["people"]) == (3, 2)
    for button in buttons.keys() - {"payment_pay"}:
        assert (totals[button]["clicks"], totals[button]["people"]) == (1, 1)
        assert totals[button]["group"] == buttons[button]["group"]
    assert totals["report_line_main"]["clicks"] == 0
    # Pay clicks are not report generation, successful payment, or LINE conversion events.
    with app.state.life_reports.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS n FROM landing_visit_activity WHERE visit_id=%s AND action IN "
                          "('click_generate_report','click_line','payment_result')", (visit,)).fetchone()["n"] == 0


def test_astrology_button_categories_do_not_add_page_entries_or_duplicate_dwell(admin):
    http, _ = admin
    visit, view = str(uuid4()), str(uuid4())
    event = {"page_view_id": view, "page": "full_report", "action": "view",
             "kind": "action", "state": "visible", "occurred_at": time.time(), "visible_ms": 0}
    response = http.post("/api/landing/visits", headers=life_fixtures.HEADERS, json={
        "id": visit, "events": [
            {**event, "sequence": 1},
            {**event, "sequence": 2, "kind": "dwell", "visible_ms": 15000},
            {**event, "sequence": 3, "page": "report", "action": "button_click",
             "button_id": "report_evidence", "visible_ms": 15000},
        ],
    })
    assert response.status_code == 200, response.text
    login(http)
    detail = http.get("/api/admin/visits/" + visit).json()
    assert detail["visit"]["visible_ms"] == 15000
    assert detail["visit"]["last_page"] == "full_report"
    assert detail["pages"] == [{"page": "full_report", "visible_ms": 15000, "entries": 1}]
    assert detail["events"][-1]["button_id"] == "report_evidence"
    assert http.get("/api/admin/page-diagnostics?days=7").json()["pages"] == [
        {"page": "full_report", "entries": 1, "visible_ms": 15000, "average_ms": 15000},
    ]
    button = next(row for row in http.get("/api/admin/report-buttons").json()["items"]
                  if row["id"] == "report_evidence")
    assert (button["clicks"], button["people"]) == (1, 1)


def test_tarot_activity_counts_browser_visits_and_checkpoints_separately_from_astrology(admin):
    http, _ = admin
    login(http)
    astrology_before = http.get("/api/admin/visit-funnel").json()
    view = {"id": str(uuid4()), "event": "draw", "visible_ms": 2400}
    card = {"id": str(uuid4()), "event": "card_selected"}

    def post(visitor, *observations, origin="https://testserver", agent="testclient", visit_total=None):
        response = http.post("/api/tarot/activity", headers={
            "X-Tarot-Visitor": visitor * 32, "Origin": origin, "User-Agent": agent,
        }, json={"observations": observations})
        assert response.headers.get("X-Tarot-Visit-Total") == visit_total
        return response.status_code

    assert post("a", view, card) == 204
    assert post("a", {**view, "visible_ms": 3600}, card) == 204
    assert post("a", view, card) == 204
    assert post("a", {**view, "id": str(uuid4()), "visible_ms": 1200}, {**card, "id": str(uuid4())}) == 204
    assert post("b", {**view, "id": str(uuid4()), "visible_ms": 2400}) == 204
    assert post("b", view, origin="https://outside.invalid") == 403
    assert post("a", {**view, "question": "private"}) == 422

    mobile = {"id": str(uuid4()), "event": "visit"}
    desktop = {"id": str(uuid4()), "event": "visit"}
    assert post("a", mobile, agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari",
                visit_total="198807") == 204
    assert post("a", mobile, agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64)", visit_total="198807") == 204
    assert post("b", desktop, agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64)", visit_total="198808") == 204

    stats = http.get("/api/admin/tarot-activity?page=999").json()
    assert stats["visits"]["total"] == 2 and stats["visits"]["page"] == stats["visits"]["last_page"] == 1
    assert {row["id"]: row["device_type"] for row in stats["visits"]["items"]} == {
        mobile["id"]: "mobile", desktop["id"]: "desktop",
    }
    pages = {row["event"]: row for row in stats["pages"]}
    assert pages["draw"] == {"event": "draw", "people": 2, "times": 3, "total_ms": 7200, "average_ms": 2400}
    assert pages["report"]["times"] == 0 and pages["report"]["total_ms"] is None
    action = next(row for row in stats["actions"] if row["event"] == "card_selected")
    assert (action["people"], action["times"]) == (1, 2)
    assert http.get("/api/admin/visit-funnel").json() == astrology_before
    assert post("a", {"id": str(uuid4()), "event": "visit"}, visit_total="198809") == 204


def test_visit_funnels_only_count_tagged_form_and_historical_welcome_entries(admin, monkeypatch):
    http, app = admin
    now = time.time()
    monkeypatch.setattr(admin_service, "VISIT_FUNNEL_START", datetime.fromtimestamp(now, ZoneInfo("Asia/Shanghai")) - timedelta(days=10))
    welcome = ("welcome", "view", "action", "visible")
    welcome_click = ("welcome", "click_welcome_start", "action", "visible")
    birth_form = ("birth_form", "view", "action", "visible")
    generate_click = ("birth_form", "click_generate_report", "action", "visible")
    generation_page = ("generating_preview", "view", "action", "visible")
    free_report = ("preview_report", "report_ready", "action", "visible")
    line_click = ("preview_report", "click_line", "action", "visible")
    phone = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Mobile/15E148 Instagram"}
    safari = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.6 Safari/605.1.15"}
    windows = {"Sec-CH-UA-Platform": '"Windows"', "Sec-CH-UA-Mobile": "?0"}
    tablet = {"Sec-CH-UA-Platform": '"Android"', "Sec-CH-UA-Mobile": "?0"}

    def visit(browser, events, *, source="meta", campaign="ad-funnel-test", device_headers=None):
        visit_id = str(uuid4())
        activity = []
        for seq, (page, action, kind, state) in enumerate(events, 1):
            if not activity or activity[-1]["page"] != page:
                page_view_id = str(uuid4())
            activity.append({"sequence": seq, "page_view_id": page_view_id, "page": page, "action": action,
                             "kind": kind, "state": state, "occurred_at": now, "visible_ms": 0})
        headers = {"X-Report-Key": browser * 32, **(device_headers or {})}
        result = http.post("/api/landing/visits", headers=headers, json={
            "id": visit_id, "source": source, "campaign": campaign, "events": activity,
        })
        assert result.status_code == 200, result.text
        return visit_id

    visit("a", [welcome, welcome_click, welcome_click, birth_form, ("birth_form", "view", "state", "visible"),
                ("history", "view", "action", "visible"), birth_form, generate_click, generate_click, generation_page,
                ("generating_preview", "view", "state", "visible"), free_report, line_click], device_headers=phone)
    visit("a", [("welcome", "view", "state", "visible"), birth_form, generate_click, generation_page, free_report,
                line_click, line_click], device_headers=phone)
    visit("b", [welcome, birth_form, ("generating_preview", "generate", "action", "visible"),
                ("preview_report", "report_ready", "action", "hidden"),
                ("preview_report", "click_line", "state", "visible"),
                ("preview_report", "open_line_contact", "action", "visible")], device_headers=safari)
    visit("c", [welcome, welcome_click, birth_form, generate_click, generation_page, free_report, line_click],
          campaign="", device_headers=windows)
    visit("d", [("welcome", "view", "action", "hidden"), birth_form, line_click])
    visit("g", [welcome, birth_form, generate_click, generation_page, free_report, line_click], source="", campaign="", device_headers=phone)
    visit("i", [birth_form, generate_click, line_click], source="", device_headers=windows)
    visit("h", [("birth_form", "view", "action", "hidden"),
                ("birth_form", "form_progress_empty", "state", "visible"), line_click, generate_click, generation_page], device_headers=tablet)
    older = visit("e", [welcome, line_click])
    expired = visit("f", [welcome, line_click])
    with app.state.store.connect() as db:
        db.cursor().executemany("UPDATE landing_visits SET visited_at=%s WHERE id=%s",
                                [(now - 8 * 86400, older), (now - 31 * 86400, expired)])

    login(http)
    path = "/api/admin/ad-funnel"
    week = {"entry_people": 4, "entry_visits": 5,
            "welcome_people": 2, "welcome_visits": 3, "welcome_click_people": 1,
            "birth_form_people": 4, "generate_click_people": 2, "line_click_people": 3}
    assert http.get(path, params={"days": 7}).json() == week
    assert http.get(path, params={"days": 0}).json() == {
        **week, "entry_people": 5, "entry_visits": 6,
        "welcome_people": 3, "welcome_visits": 4, "line_click_people": 4,
    }

    path = "/api/admin/visit-funnel"
    week = {"entry_people": 4, "entry_visits": 5,
            "welcome_people": 2, "welcome_visits": 3,
            "birth_form_people": 4, "birth_form_visits": 5, "birth_form_views": 6,
            "generate_click_people": 2, "generate_click_visits": 3, "generate_clicks": 4,
            "line_click_people": 3, "line_click_visits": 4, "line_clicks": 5,
            "report_flow": {"generation_page": {"people": 2, "visits": 3, "events": 3},
                            "free_report": {"people": 1, "visits": 2, "events": 2}, "line_after_generate_visits": 2},
            "devices": {"mobile": {"people": 2, "visits": 3, "events": 4},
                        "desktop": {"people": 1, "visits": 1, "events": 1},
                        "unknown": {"people": 1, "visits": 1, "events": 1}}}
    assert http.get(path, params={"days": 7}).json() == week
    assert http.get(path, params={"days": 0}).json() == {
        **week, "entry_people": 5, "entry_visits": 6,
        "welcome_people": 3, "welcome_visits": 4, "line_click_people": 4, "line_click_visits": 5, "line_clicks": 6,
    }

    login(http, "support-test")
    assert http.get(path).status_code == 403


def test_visit_funnel_keeps_tagged_downstream_events_when_arrival_is_missing(admin, monkeypatch):
    http, app = admin
    now = time.time()
    monkeypatch.setattr(admin_service, "VISIT_FUNNEL_START", datetime.fromtimestamp(now, ZoneInfo("Asia/Shanghai")) - timedelta(days=10))
    generate = ("birth_form", "click_generate_report", "action")
    generation_page = ("generating_preview", "view", "action")
    free_report = ("preview_report", "report_ready", "action")
    line = ("preview_report", "click_line", "action")

    def record(browser, events, *, source="facebook", campaign="missing-arrival-test"):
        activity = []
        for sequence, (page, action, kind) in enumerate(events, 1):
            if not activity or activity[-1]["page"] != page:
                page_view_id = str(uuid4())
            activity.append({"sequence": sequence, "page_view_id": page_view_id, "page": page,
                             "action": action, "kind": kind, "state": "visible", "occurred_at": now,
                             "visible_ms": 0})
        body = {"id": str(uuid4()), "source": source, "campaign": campaign, "events": activity}
        # A retried telemetry batch must not inflate either people or click totals.
        for _ in range(2):
            result = http.post("/api/landing/visits", headers={"X-Report-Key": browser * 32}, json=body)
            assert result.status_code == 200, result.text
        return body["id"]

    record("a", [generate, generate, generation_page, free_report, line, line])
    record("a", [generate, line])
    record("b", [free_report, line, ("preview_report", "click_line", "state"),
                 ("preview_report", "click_line", "dwell")])
    record("c", [generation_page])
    record("d", [generate, generation_page, free_report, line], campaign="")
    record("e", [generate, generation_page, free_report, line], source="")
    older = record("f", [generate, generation_page, free_report, line])
    expired = record("g", [generate, generation_page, free_report, line])
    with app.state.store.connect() as db:
        db.cursor().executemany("UPDATE landing_visits SET visited_at=%s WHERE id=%s",
                                [(now - 8 * 86400, older), (now - 31 * 86400, expired)])

    login(http)
    result = http.get("/api/admin/visit-funnel", params={"days": 7})
    assert result.status_code == 200
    assert result.json() == {
        "entry_people": 0, "entry_visits": 0, "welcome_people": 0, "welcome_visits": 0,
        "birth_form_people": 0, "birth_form_visits": 0, "birth_form_views": 0,
        "generate_click_people": 1, "generate_click_visits": 2, "generate_clicks": 3,
        "line_click_people": 2, "line_click_visits": 3, "line_clicks": 4,
        "report_flow": {"generation_page": {"people": 2, "visits": 2, "events": 2},
                        "free_report": {"people": 2, "visits": 2, "events": 2},
                        "line_after_generate_visits": 2},
        "devices": {},
    }
    assert http.get("/api/admin/ad-funnel", params={"days": 7}).json() == {
        "entry_people": 0, "entry_visits": 0, "welcome_people": 0, "welcome_visits": 0,
        "welcome_click_people": 0, "birth_form_people": 0, "generate_click_people": 1,
        "line_click_people": 2,
    }
    all_retained = http.get("/api/admin/visit-funnel", params={"days": 0}).json()
    assert (all_retained["entry_people"], all_retained["generate_click_people"],
            all_retained["generate_clicks"], all_retained["line_clicks"]) == (0, 2, 4, 5)


def test_visit_funnel_filters_inclusive_beijing_dates_and_start_time(admin, monkeypatch):
    http, app = admin
    zone = ZoneInfo("Asia/Shanghai")
    previous_day = datetime.now(zone).date() - timedelta(days=1)
    start = datetime.combine(previous_day, datetime.min.time(), zone).timestamp()
    midnight = datetime.combine(previous_day + timedelta(days=1), datetime.min.time(), zone).timestamp()
    first_visit = datetime.combine(previous_day, datetime.min.time(), zone).replace(hour=17, minute=5)
    monkeypatch.setattr(admin_service, "VISIT_FUNNEL_START", first_visit)
    cutoff = first_visit.timestamp()
    with app.state.store.connect() as db:
        visits = [(start - 1, "desktop", "promo"), (cutoff - 1, "desktop", "promo"), (cutoff, "mobile", "promo"),
                  (midnight - 1, "mobile", "promo"), (midnight, "desktop", "promo"), (cutoff, "desktop", "")]
        for index, (stamp, device, campaign) in enumerate(visits):
            identifier = f"range-{index}"
            db.execute("INSERT INTO landing_visits(id,owner,source,campaign,visited_at,device_type) VALUES(%s,%s,'meta',%s,%s,%s)",
                       (identifier, "range-owner", campaign, stamp, device))
            db.execute("""
                INSERT INTO landing_visit_activity(visit_id,sequence,page_view_id,page,action,state,kind,occurred_at,received_at,visible_ms)
                VALUES(%s,1,%s,'birth_form','view','visible','action',%s,%s,0)
            """, (identifier, uuid4(), midnight, midnight))
    login(http)
    path = "/api/admin/visit-funnel"
    chosen = previous_day.isoformat()
    response = http.get(path, params={"start_date": chosen, "end_date": chosen})
    assert response.status_code == 200
    metrics = response.json()
    assert (metrics["birth_form_people"], metrics["birth_form_visits"], metrics["birth_form_views"]) == (1, 2, 2)
    assert metrics["devices"] == {"mobile": {"people": 1, "visits": 2, "events": 2}}
    assert http.get(path, params={"days": 0}).json()["birth_form_views"] == 3
    assert http.get(path, params={"start_date": chosen}).status_code == 422
    invalid = http.get(path, params={"start_date": (previous_day + timedelta(days=1)).isoformat(), "end_date": chosen})
    assert invalid.status_code == 422 and invalid.json()["code"] == "admin_visit_range_invalid"


def test_line_metrics_count_each_popup_and_dedupe_clicks_across_visits(admin):
    http, app = admin
    owner_key = "synthetic-line-contact-owner-key-1234"
    visit_id = str(uuid4())
    headers = {"X-Report-Key": owner_key}
    with app.state.store.connect() as db:
        db.execute("UPDATE life_reports SET owner=%s WHERE id='report-1'", (owner_for(owner_key),))

    def visit(key, identifier, actions, *, occurred_at=None):
        page_view = str(uuid4())
        event_time = time.time() if occurred_at is None else occurred_at
        body = {"id": identifier, "events": [
            {"sequence": seq, "page_view_id": page_view, "page": "preview_report", "action": action,
             "kind": kind, "state": "visible", "occurred_at": event_time, "visible_ms": 0}
            for seq, (action, kind) in enumerate(actions, 1)
        ]}
        response = http.post("/api/landing/visits", headers={"X-Report-Key": key}, json=body)
        assert response.status_code == 200, response.text
        return body

    first = visit(owner_key, visit_id, [
        ("open_line_contact", "action"), ("line_qr_shown", "action"),
        ("open_line_contact", "action"), ("line_qr_shown", "action"), ("line_qr_shown", "dwell"),
    ])
    assert http.post("/api/landing/visits", headers=headers, json=first).status_code == 200
    later = str(uuid4())
    delayed = time.time() - 9 * 86400
    visit(owner_key, later, [("open_line_contact", "action"), ("line_qr_shown", "action")], occurred_at=delayed)
    visit("synthetic-line-contact-other-browser", str(uuid4()), [("click_line", "action")], occurred_at=delayed)
    event_path = f"/api/landing/visits/{visit_id}/events"
    assert http.post(event_path, headers=headers, json={"report_id": "report-2", "event": "line_contact"}).status_code == 404
    event = {"report_id": "report-1", "event": "line_contact"}
    assert http.post(event_path, headers=headers, json=event).json()["recorded"] is True
    assert http.post(event_path, headers=headers, json=event).json()["recorded"] is True
    with app.state.store.connect() as db:
        row = db.execute("SELECT submitted_at, seen_at FROM landing_visits WHERE id=%s", (visit_id,)).fetchone()
        assert row == {"submitted_at": None, "seen_at": None}
    csrf = login(http, "support-test")
    base = "/api/admin/line-contacts"
    contacts = http.get(base, params={"delivery": "unconfirmed"}).json()
    assert [row["id"] for row in contacts["items"]] == ["report-1"]
    assert contacts["metrics"] == {"qr_popups": 3, "click_visitors": 2, "line_sent": 0}
    assert contacts["activity_by_occurrence"] == {"qr_popups": 3, "click_visitors": 2}
    last_week = http.get(base, params={"days": 7}).json()
    assert last_week["metrics"] == contacts["metrics"]
    assert last_week["activity_by_occurrence"] == {"qr_popups": 2, "click_visitors": 1}
    assert http.get(base).json()["items"] == []
    first_contact = contacts["items"][0]["line_contact_at"]
    assert http.post(f"{base}/report-1/actions", headers=csrf,
                     json={"action": "confirm"}).status_code == 200
    confirmed, = http.get(base, params={"report_id": "report-1"}).json()["items"]
    assert confirmed["line_contact_at"] == first_contact


def test_line_delivery_counts_and_paginates_by_send_date_on_both_pages(admin):
    http, app = admin
    now = time.time()
    old = now - 40 * 86400
    with app.state.store.connect() as db:
        db.execute("UPDATE life_reports SET created=%s,line_contact_at=%s WHERE id IN ('report-1','report-3','report-4','report-7')",
                   (old, old))
        db.execute("UPDATE life_reports SET line_confirmed_at=%s WHERE id IN ('report-1','report-3','report-4')", (old,))
        db.execute("UPDATE life_reports SET line_sent_at=%s WHERE id='report-1'", (now,))
        old_code = db.execute("UPDATE life_reports SET line_sent_at=%s WHERE id='report-3' RETURNING claim_code", (old,)).fetchone()["claim_code"]

    login(http, "support-test")
    base = "/api/admin/line-contacts"
    for days, expected in ((7, ["report-1"]), (0, ["report-1", "report-3"])):
        data = http.get(base, params={"days": days, "delivery": "sent"}).json()
        assert data["metrics"]["line_sent"] == data["total"] == len(expected)
        assert [row["id"] for row in data["items"]] == expected
    later_page = http.get(base, params={"days": 7, "delivery": "sent", "page": 2}).json()
    assert later_page["total"] == 1 and not later_page["items"] and not later_page["has_more"]
    assert later_page["last_page"] == 1
    pending = http.get(base, params={"days": 7, "delivery": "pending"}).json()
    assert pending["total"] == 1 and pending["items"][0]["id"] == "report-4"
    unconfirmed = http.get(base, params={"days": 7, "delivery": "unconfirmed"}).json()
    assert unconfirmed["total"] == 1 and unconfirmed["items"][0]["id"] == "report-7"
    by_code = http.get(base, params={"days": 7, "delivery": "sent", "report_id": old_code}).json()
    assert by_code["total"] == 1 and by_code["items"][0]["id"] == "report-3"

    login(http)
    recent = http.get("/api/admin/overview", params={"days": 7}).json()["metrics"]
    all_time = http.get("/api/admin/overview", params={"days": 0}).json()["metrics"]
    assert (recent["reports"], recent["line_sent"]) == (3, 1)
    assert (all_time["reports"], all_time["line_sent"]) == (7, 2)


def test_line_delivery_lists_all_26_reports_across_two_pages(postgres_url):
    app = create_app(Settings(database_url=postgres_url, report_support_username="support-test",
                              report_support_password_hash=HASH))
    now = time.time()
    with app.state.store.connect() as db:
        db.execute("""
            INSERT INTO life_reports(id,owner,fingerprint,claim_code,input,chart,created,preview,preview_state,full_state,
                                     line_contact_at,line_confirmed_at,line_sent_at)
            SELECT 'delivery-' || n,'synthetic-owner','delivery-' || n,51000 + n,'{}','{}',%s,'{}','ready','ready',%s,%s,%s - n
            FROM generate_series(1,26) AS n
        """, (now - 90, now - 60, now - 50, now))

    with TestClient(app, base_url="https://testserver") as http:
        login(http, "support-test")
        path = "/api/admin/line-contacts"
        first = http.get(path, params={"delivery": "sent", "page": 1}).json()
        second = http.get(path, params={"delivery": "sent", "page": 2}).json()
    assert first["has_more"] is True and second["has_more"] is False
    assert first["total"] == second["total"] == 26
    assert first["last_page"] == second["last_page"] == 2
    assert [row["id"] for row in first["items"]] == [f"delivery-{n}" for n in range(1, 26)]
    assert [row["id"] for row in second["items"]] == ["delivery-26"]


def test_line_report_counts_filter_first_contact_and_group_current_status(admin):
    http, app = admin
    beijing = timezone(timedelta(hours=8))
    contact_day = datetime.now(beijing) - timedelta(days=10)
    midnight = int(contact_day.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    noon = midnight + 12 * 3600
    with app.state.store.connect() as db:
        db.cursor().executemany("UPDATE life_reports SET owner=%s WHERE id=%s", [
            (owner_for("pending-visitor"), "report-2"),
            (owner_for("sent-visitor"), "report-3"),
            (owner_for("earlier-visitor"), "report-5"),
        ])
        db.cursor().executemany(
            "UPDATE life_reports SET line_contact_at=%s, line_confirmed_at=%s, line_sent_at=%s WHERE id=%s",
            [
                (midnight, None, None, "report-1"),
                (noon - 1, noon + 60, None, "report-2"),
                (noon - 2, noon + 60, noon + 120, "report-3"),
                (noon, None, None, "report-4"),
                (midnight - 1, midnight + 60, midnight + 120, "report-5"),
                (None, midnight + 60, midnight + 120, "report-7"),
            ],
        )
        db.execute("""
            INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state,full_state,
                                     line_contact_at,line_confirmed_at,line_sent_at)
            SELECT 'report-repeat',owner,'repeat-click',input,chart,created,preview,preview_state,'ready',%s,%s,%s
            FROM life_reports WHERE id='report-1'
        """, (midnight + 1, noon + 60, noon + 120))
    path = "/api/admin/line-contacts"
    morning = {"contact_start": midnight, "contact_end": noon}
    assert http.get(path, params=morning).status_code == 401
    login(http, "support-test")

    result = http.get(path, params={**morning, "report_id": "report-7", "days": 7})
    assert result.status_code == 200
    assert result.json()["report_counts"] == {"total": 4, "unconfirmed": 1, "pending": 1, "sent": 2}
    assert result.json()["first_contact_visitor_counts"] == {"total": 3, "unconfirmed": 1, "pending": 1, "sent": 1}
    assert [row["id"] for row in result.json()["items"]] == ["report-7"]
    assert result.json()["total"] == 1 and result.json()["metrics"]["line_sent"] == 0
    result = http.get(path, params={"contact_start": noon, "contact_end": midnight + 86400})
    assert result.json()["report_counts"] == {"total": 1, "unconfirmed": 1, "pending": 0, "sent": 0}
    assert result.json()["first_contact_visitor_counts"] == {"total": 0, "unconfirmed": 0, "pending": 0, "sent": 0}
    assert http.get(path, params={"contact_start": midnight}).status_code == 422
    assert http.get(path, params={"contact_start": noon, "contact_end": noon}).status_code == 422


def test_tarot_registration_persists_cards_and_support_delivery(postgres_url):
    settings = Settings(database_url=postgres_url, report_support_username="support-test",
                        report_support_password_hash=HASH)
    app = create_app(settings)
    receipt_path = "/api/tarot/receipts"
    lookup = "/api/admin/line-contacts/tarot-lookup"
    status = "/api/admin/line-contacts/tarot-status"
    body = {
        "request_key": uuid4().hex, "report_id": "MIRA-TEST-RECEIPT",
        "question": "我应该怎样开启这次沟通？", "topic": "communication",
        "spread_id": "relationship", "language": "zh",
        "cards": [{"id": 21, "reversed": True}, {"id": 0, "reversed": False}, {"id": 8, "reversed": True}],
    }
    with TestClient(app) as http:
        assert http.post(receipt_path, json={**body, "cards": body["cards"][:1]}).status_code == 422
        registration = http.post(receipt_path, json=body)
        assert registration.status_code == 200
        assert registration.headers["Cache-Control"] == "no-store"
        code = registration.json()["claim_code"]
        assert len(code) == 6 and code[0] == "T" and code[1:].isdigit()
        assert http.post(receipt_path, json=body).json() == registration.json()
        assert http.post(receipt_path, json={**body, "language": "th"}).status_code == 409
        assert http.post(lookup, json={"code": code}).status_code == 401
        recheck = {"code": "000000000001", "check_payment": True}
        assert http.post(lookup, json=recheck).status_code == 401

        csrf = login(http, "support-test")
        assert http.post(lookup, json={"code": code}).status_code == 403
        assert http.post(lookup, json=recheck).status_code == 403
        assert http.post(lookup, headers=csrf, json=recheck).status_code == 404
        found = http.post(lookup, headers=csrf, json={"code": code})
        assert found.status_code == 200 and found.headers["Cache-Control"] == "no-store"
        assert found.json()["question"] == body["question"]
        assert found.json()["cards"] == body["cards"]
        assert "request_hash" not in found.json()
        assert found.json()["accepted_at"] is None and found.json()["sent_at"] is None
        sent = {"code": code, "action": "mark_sent"}
        assert http.post(status, headers=csrf, json=sent).status_code == 409
        accepted = http.post(status, headers=csrf, json={"code": code, "action": "accept"}).json()
        completed = http.post(status, headers=csrf, json=sent).json()
        assert completed["sent_at"] >= completed["accepted_at"] == accepted["accepted_at"]
        assert http.post(status, headers=csrf, json=sent).json() == completed

    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS count FROM tarot_receipts").fetchone()["count"] == 1
        audit = db.execute("SELECT action FROM admin_audit WHERE report_id=%s ORDER BY created", (code,)).fetchall()
        assert [row["action"] for row in audit] == [
            "tarot_receipt_lookup", "tarot_receipt_accept", "tarot_receipt_mark_sent",
        ]


@pytest.mark.parametrize("decision", ["replacement_consent", "refund_review", "original_pending", "frozen_quality", "recovery_exhausted"])
def test_paid_tarot_missing_source_requires_audited_customer_decision(postgres_url, monkeypatch, decision):
    from psycopg.types.json import Jsonb
    from backend.app.tarot_readings import FORMAL_RETRY_EXHAUSTED, TarotOverviewRequest, TarotReadings

    app = create_app(Settings(database_url=postgres_url, report_support_username="support-test",
                              report_support_password_hash=HASH, admin_username="admin-test", admin_password_hash=HASH))
    report_id, code, reference = "MIRA-ORIGINAL-MISSING", "T29416", "100000029416"
    key = {"request_key": uuid4().hex, "report_id": report_id}
    request_hash = app.state.store.hash(key["request_key"])
    gateway, number = "https://api-test.sunlands.com", "fixture-bank-order"
    reading = {"summary": "Synthetic replacement", "language": "zh"}
    writes = []

    async def generate(_readings, body, _network, _plan, **kwargs):
        writes.append((body.question, kwargs["report_id"]))
        return reading

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: decision != "original_pending"))
    monkeypatch.setattr(TarotReadings, "read", generate)
    if decision in ("original_pending", "frozen_quality", "recovery_exhausted"):
        service = app.state.h5_admin.tarot_readings
        body = TarotOverviewRequest(question="fixture question", topic="general", spread_id="single", language="zh",
                                    cards=[{"id": 0, "reversed": False}])
        formal_key = (report_id, service.preview_input_hash(body))
        service.formal_report(formal_key, body=body, recovery_network="fixture")
        if decision == "frozen_quality":
            service.save_formal_failure(formal_key, "tarot_frozen_review")
        elif decision == "recovery_exhausted":
            service.save_formal_failure(formal_key, FORMAL_RETRY_EXHAUSTED)
    with app.state.store.connect() as db:
        db.execute("""INSERT INTO tarot_receipts
                      (request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested)
                      VALUES (%s,%s,%s,'fixture question','general','single','zh',%s,true)""",
                   (request_hash, code, report_id, Jsonb([{"id": 0, "reversed": False}])))
        db.execute("""INSERT INTO life_card_payments(reference,network,merchant,amount,provider_order,sunlands_order,
                      sunlands_gateway,sunlands_order_number,tarot_receipt_hash)
                      VALUES (%s,'fixture','sunlands:fixture',3200,%s,%s,%s,%s,%s)""",
                   (reference, f"{gateway}/{number}", json.dumps({"state": "CREATED", "paymentStatus": "PAID"}),
                    gateway, number, request_hash))

    status = "/api/tarot/payment/status"
    staff = "/api/admin/line-contacts/tarot-status"
    lookup = "/api/admin/line-contacts/tarot-lookup"
    with TestClient(app) as http:
        if decision == "original_pending":
            for query in ("", "?retry_report=true"):
                result = http.post(status + query, json=key).json()
                assert result["state"] == "paid_generating" and "report_resolution" not in result
            csrf = login(http, "support-test")
            assert http.post(staff, headers=csrf, json={
                "code": code, "action": "replacement_consent", "note": "Fixture customer reply REF-28",
            }).status_code == 409
            assert not writes
            return
        for query in ("", "?retry_report=true"):
            result = http.post(status + query, json=key).json()
            assert result["state"] == "paid_report_failed" and result["report_resolution"] == "manual_review"
            assert result["order_reference"] == reference and "reading" not in result
        assert not writes
        resolution = "refund_review" if decision in ("frozen_quality", "recovery_exhausted") else decision
        payload = {"code": code, "action": resolution, "note": "Fixture customer reply REF-28"}
        assert http.post(staff, json=payload).status_code == 401
        if decision == "frozen_quality":
            csrf = login(http)
            admin_payment = http.post(lookup, headers=csrf, json={"code": reference}).json()["payment"]
            assert admin_payment["report_id"] == report_id and admin_payment["attempts"] == []
        csrf = login(http, "support-test")
        support = http.post(lookup, headers=csrf, json={"code": reference}).json()["payment"]
        assert support["report_resolution"] == "manual_review" and "attempts" not in support
        if decision == "frozen_quality":
            assert http.post(staff, headers=csrf, json={**payload, "action": "replacement_consent"}).status_code == 409
            assert http.post(staff, headers=csrf, json={
                **payload, "action": "frozen_review", "note": "Fixture verification REF-29",
            }).status_code == 200
        assert http.post(staff, headers=csrf, json={**payload, "note": ""}).status_code == 422
        assert http.post(staff, headers=csrf, json=payload).status_code == 200
        assert http.post(staff, headers=csrf, json=payload).status_code == 200
        other = "refund_review" if decision == "replacement_consent" else "replacement_consent"
        assert http.post(staff, headers=csrf, json={**payload, "action": other}).status_code == 409

        if decision == "replacement_consent":
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=3) as pool:
                results = list(pool.map(lambda _: http.post(status, json=key).json(), range(3)))
            assert all(result["state"] in ("paid", "paid_generating") for result in results)

            async def complete():
                service = app.state.h5_admin.tarot_readings
                await asyncio.wait_for(asyncio.gather(*tuple(service.checkout_tasks.values())), 5)

            http.portal.call(complete)
            paid = http.post(status, json=key).json()
            assert paid["state"] == "paid" and paid["reading"] == reading
            assert paid["report_resolution"] == "replacement"
            assert http.post(status + "?retry_report=true", json=key).json() == paid
            assert writes == [("fixture question", report_id)]
        else:
            result = http.post(status + "?retry_report=true", json=key).json()
            assert result["state"] == "paid_report_failed" and result["report_resolution"] == "refund_review"
            assert "reading" not in result
            assert not writes

    with app.state.store.connect() as db:
        actions = db.execute("SELECT action FROM admin_audit WHERE report_id=%s AND note=%s",
                             (code, payload["note"])).fetchall()
        assert actions == [{"action": f"tarot_report_{resolution}"}]
        order = db.execute("SELECT amount,provider_order FROM life_card_payments WHERE tarot_receipt_hash=%s",
                           (request_hash,)).fetchall()
        assert order == [{"amount": 3200, "provider_order": f"{gateway}/{number}"}]


def test_support_can_deliver_full_report_without_unlocking_h5(client):
    http, app, _, _ = client
    http.base_url = httpx.URL("https://testserver")
    app.state.h5_admin.settings.report_support_username = "support-test"
    app.state.h5_admin.settings.report_support_password_hash = HASH
    app.state.life_reports.settings.h5_checkout_enabled = False
    report = preview(http)
    report_id = report["id"]
    claim_code = report["claim_code"]
    assert len(claim_code) == 5 and claim_code.isascii() and claim_code.isdigit()
    report_path = f"/api/life-reports/{report_id}"
    assert http.post(report_path + "/payment", headers=life_fixtures.HEADERS, json={}).status_code == 404
    assert http.get(report_path + "/payment", headers=life_fixtures.HEADERS).status_code == 404
    base = "/api/admin/line-contacts"
    actions = f"{base}/{report_id}/actions"
    export = f"{base}/{report_id}/report"
    assert http.get(base).status_code == 401
    assert http.post(export).status_code == 401
    assert http.post(actions, json={"action": "confirm"}).status_code == 401
    csrf = login(http, "support-test")
    assert http.get("/api/admin/session").json()["role"] == "report_support"
    for path in ("/overview", "/ad-funnel", "/sources", "/records/reports", "/reports/report-1", "/visits/first"):
        assert http.get("/api/admin" + path).status_code == 403
    assert http.get(f"/api/admin/reports/{report_id}/content", params={"edition": "preview"}).status_code == 403
    assert action(http, csrf, report_id, "note").status_code == 403
    assert http.post(export).status_code == 403
    assert http.post(export, headers=csrf).status_code == 404
    assert http.post(actions, headers=csrf, json={"action": "mark_sent"}).status_code == 409

    # An exact number from LINE is sufficient even when H5 analytics were unavailable.
    assert http.get(base, params={"delivery": "unconfirmed"}).json()["items"] == []
    item, = http.get(base, params={"report_id": claim_code}).json()["items"]
    assert item["id"] == report_id and item["line_contact_at"] is None
    assert item["claim_code"] == claim_code
    assert http.get(base, params={"report_id": report_id}).json()["items"] == [item]
    assert set(item) == {"id", "claim_code", "line_contact_at", "line_confirmed_at", "line_sent_at", "full_state"}
    assert http.post(actions, json={"action": "confirm"}).status_code == 403
    assert http.post(actions, headers=csrf, json={"action": "confirm"}).status_code == 200
    confirmed, = http.get(base, params={"report_id": claim_code}).json()["items"]
    assert confirmed["line_contact_at"] == confirmed["line_confirmed_at"]
    confirmed_day = datetime.fromtimestamp(confirmed["line_confirmed_at"], timezone(timedelta(hours=8)))
    midnight = int(confirmed_day.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    same_day = {"contact_start": midnight, "contact_end": midnight + 86400}
    assert http.get(base, params=same_day).json()["report_counts"] == {
        "total": 1, "unconfirmed": 0, "pending": 1, "sent": 0,
    }
    assert http.post(actions, headers=csrf, json={"action": "confirm"}).status_code == 200
    assert [row["id"] for row in http.get(base).json()["items"]] == [report_id]
    assert http.post(export, headers=csrf).status_code == 404
    assert http.post(report_path + "/unlock", headers=life_fixtures.HEADERS).status_code == 403

    finish(http, app)
    full = http.post(export, headers=csrf).json()
    assert full["id"] == report_id and full["access"] == "full" and full["full_state"] == "ready"
    assert full["claim_code"] == claim_code
    assert full["chapters"] and full["plan"]
    assert http.get(base).json()["metrics"]["line_sent"] == 0
    public = http.get(report_path, headers=life_fixtures.HEADERS).json()
    assert public["access"] == "preview" and public["full_state"] == "not_started"
    assert public["chapters"] == [] and public["plan"] is None and public["progress"]["completed"] == 0
    assert not any(item["ready"] for item in public["catalog"])
    history, = http.get("/api/life-reports", headers=life_fixtures.HEADERS).json()["items"]
    assert history["access"] == "preview" and history["full_state"] == "not_started"
    assert http.post(actions, headers=csrf, json={"action": "mark_sent"}).status_code == 200
    assert http.post(actions, headers=csrf, json={"action": "mark_sent"}).status_code == 200
    delivery = http.get(base, params={"delivery": "sent"}).json()
    assert delivery["metrics"]["line_sent"] == delivery["total"] == 1
    sent, = delivery["items"]
    assert sent["id"] == report_id and sent["line_sent_at"] >= sent["line_confirmed_at"]
    assert sent["line_contact_at"] == confirmed["line_confirmed_at"] == sent["line_confirmed_at"]
    assert http.get(base, params={**same_day, "delivery": "sent"}).json()["report_counts"] == {
        "total": 1, "unconfirmed": 0, "pending": 0, "sent": 1,
    }
    assert http.get(base).json()["items"] == []
    with app.state.store.connect() as db:
        assert not db.execute("SELECT 1 FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
        audit = db.execute("SELECT action FROM admin_audit WHERE report_id=%s ORDER BY created", (report_id,)).fetchall()
        assert [row["action"] for row in audit] == ["line_confirm", "line_mark_sent"]


def test_support_can_trace_an_expired_app_code_to_the_users_latest_report(client):
    http, app, _, _ = client
    http.base_url = httpx.URL("https://testserver")
    app.state.h5_admin.settings.report_support_username = "support-test"
    app.state.h5_admin.settings.report_support_password_hash = HASH
    first = preview(http)
    first_issue = f"/api/life-reports/{first['id']}/app-login-code"
    lookup = "/api/admin/line-contacts/app-code-lookup"
    redeem = "/api/auth/h5-code"
    headers = life_fixtures.HEADERS
    issued = http.post(first_issue, headers=headers).json()
    assert issued["expires_in"] == 600
    body = {"code": issued["code"].lower()}
    assert http.post(lookup, json=body).status_code == 401
    csrf = login(http, "support-test")
    assert http.post(lookup, json=body).status_code == 403
    assert http.post(lookup, headers=csrf, json=body).status_code == 404
    login_response = http.post(redeem, json=body)
    assert login_response.status_code == 200
    session = login_response.json()
    assert http.post(redeem, json=body).status_code == 401
    with app.state.store.connect() as db:
        db.execute("UPDATE h5_app_login_codes SET expires=%s WHERE report_id=%s", (time.time() - 1, first["id"]))
    assert http.post(redeem, json=body).status_code == 401

    generated = http.post("/api/life-reports", headers=headers, json={"profile": PROFILE, "year": 2028})
    assert generated.status_code == 200 and generated.json()["preview_state"] == "ready"
    latest = generated.json()
    latest_issue = f"/api/life-reports/{latest['id']}/app-login-code"
    assert http.post(latest_issue, headers=headers).status_code == 200
    app_list = http.get("/api/app/h5-reports", headers={"Authorization": f"Bearer {session['token']}"})
    assert app_list.json()["items"][0]["id"] == latest["id"] != first["id"]

    response = http.post(lookup, headers=csrf, json=body)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["user_id"] == session["user_id"]
    assert result["issued_claim_code"] == first["claim_code"]
    assert result["latest_report"]["id"] == latest["id"]
    assert result["latest_report"]["claim_code"] == latest["claim_code"]
    assert result["latest_report"]["preview_state"] == "ready"
    assert result["latest_report"]["full_state"] == "not_started"

    delivery = f"/api/admin/line-contacts/{latest['id']}/actions"
    assert http.post(delivery, headers=csrf, json={"action": "confirm"}).status_code == 200
    finish(http, app)
    assert http.post(lookup, headers=csrf, json=body).json()["latest_report"]["full_state"] == "ready"

    # Cross the seven-day boundary measured from issuance.
    with app.state.store.connect() as db:
        db.execute("UPDATE h5_app_login_codes SET expires=%s WHERE report_id=%s",
                   (time.time() - 7 * 86400 + 600 - 1, first["id"]))
    assert http.post(lookup, headers=csrf, json=body).status_code == 404
    with app.state.store.connect() as db:
        audit = db.execute("SELECT actor,report_id,status,note FROM admin_audit WHERE action='h5_code_lookup'").fetchall()
        assert any(row["report_id"] == latest["id"] and row["status"] == "succeeded" for row in audit)
        assert all(row["actor"] == "support-test" and issued["code"] not in row["note"] for row in audit)


def test_h5_login_code_cleanup_runs_without_issuing_any_codes(postgres_url, monkeypatch):
    monkeypatch.setattr("backend.app.main.H5_LOGIN_CODE_CLEANUP_INTERVAL", 0.05)
    app = create_app(Settings(database_url=postgres_url, app_env="development"))
    store = app.state.store
    cutoff = time.time() - 7 * 86400 + 600
    with store.connect() as db:
        db.execute("INSERT INTO h5_app_login_codes(owner,digest,expires) VALUES "
                   "('old-owner','old-digest',%s),('recent-owner','recent-digest',%s)", (cutoff, cutoff + 3600))

    def wait_for_codes(expected):
        deadline = time.monotonic() + 3
        while True:
            with store.connect() as db:
                remaining = {row["digest"] for row in db.execute("SELECT digest FROM h5_app_login_codes")}
            if remaining == expected:
                return
            assert time.monotonic() < deadline, remaining
            time.sleep(0.05)

    with TestClient(app):
        wait_for_codes({"recent-digest"})
        with store.connect() as db:
            db.execute("UPDATE h5_app_login_codes SET expires=%s", (cutoff,))
        wait_for_codes(set())


def test_visit_records_expose_observed_page_and_leave_history_unknown(admin):
    http, app = admin
    now = time.time()
    with app.state.store.connect() as db:
        db.execute("UPDATE landing_visits SET last_page='payment',last_action='open_cashier',"
                   "last_state='hidden',last_activity_at=%s,last_activity_sequence=10 WHERE id='later'", (now,))
    login(http)
    rows = {row["id"]: row for row in http.get("/api/admin/records/visits").json()["items"]}
    assert rows["later"]["last_page"] == "payment" and rows["later"]["last_action"] == "open_cashier"
    assert rows["later"]["last_state"] == "hidden" and rows["later"]["last_activity_at"] == now
    assert rows["first"]["last_page"] is None and rows["first"]["last_activity_at"] is None
    assert rows["later"]["status"] == "seen"
    assert any(item["name"] == "最后页面与操作" for item in http.get("/api/admin/sources").json()["items"])


def test_visit_detail_shows_form_progress_and_only_own_submitted_birth_fields(admin):
    http, app = admin
    visit_id, page_view_id = str(uuid4()), str(uuid4())
    owner_key = "synthetic-form-visitor-with-a-valid-key"
    headers = {"X-Report-Key": owner_key, "User-Agent": "Mozilla/5.0 (iPad; CPU OS 18_0)"}
    now = time.time()
    events = [
        {"sequence": seq, "page_view_id": page_view_id, "page": "birth_form", "action": action,
         "state": state, "kind": kind, "occurred_at": now, "visible_ms": 0}
        for seq, action, state, kind in (
            (2, "form_progress_complete", "visible", "action"),
            (3, "form_progress_complete", "pagehide", "state"),
            (1, "form_progress_time", "visible", "action"),
        )
    ]
    assert http.post("/api/landing/visits", headers=headers, json={"id": visit_id, "events": events}).status_code == 200
    new_visit_headers = {**headers, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
    assert http.post("/api/landing/visits", headers=new_visit_headers,
                     json={"id": visit_id, "events": events}).status_code == 200
    path = f"/api/admin/visits/{visit_id}"
    assert http.get(path).status_code == 401
    login(http)
    before = http.get(path).json()
    assert before["visit"]["form_progress"] == "form_progress_complete"
    assert before["visit"]["device_type"] == "mobile"
    assert before["visit"]["last_state"] == "pagehide" and before["visit"]["submitted_at"] is None
    assert before["submitted_profiles"] == []
    historical = http.get("/api/admin/visits/first").json()["visit"]
    assert historical["form_progress"] is None and historical["device_type"] is None

    profile = {**PROFILE, "birth_time": None, "birthplace": "Bangkok, TH"}
    with app.state.store.connect() as db:
        db.execute("INSERT INTO life_reports(id,owner,fingerprint,input,chart,created) VALUES(%s,%s,%s,%s,%s,%s)",
                   ("form-report", owner_for(owner_key), "form-fingerprint", json.dumps({"profile": profile, "user_question": "private"}),
                    "{}", now))
        db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,'report-1')", (visit_id,))
    assert http.post(f"/api/landing/visits/{visit_id}/events", headers=headers,
                     json={"report_id": "form-report", "event": "submitted"}).json()["recorded"] is True
    detail = http.get(path)
    assert detail.headers["cache-control"] == "no-store" and detail.json()["visit"]["submitted_at"] is not None
    assert detail.json()["submitted_profiles"] == [{
        "report_id": "form-report", "birth_date": profile["birth_date"], "birth_time": None,
        "birth_time_unknown": True, "birthplace": "Bangkok, TH",
    }]
    row = next(row for row in http.get("/api/admin/records/visits").json()["items"] if row["id"] == visit_id)
    assert row["form_progress"] == "form_progress_complete" and "submitted_profiles" not in row
    assert row["device_type"] == "mobile"


def test_login_cookie_csrf_logout_and_revocation(admin):
    http, app = admin
    body = {"username": "admin-test", "password": PASSWORD}
    assert http.post("/api/admin/login", json=body).status_code == 403
    assert http.post("/api/admin/login", json=body, headers={"X-Admin-Request": "1", "Origin": "https://evil.invalid"}).status_code == 403
    headers = login(http)
    cookie = http.cookies.get("fate_admin")
    assert cookie and http.get("/api/admin/session").json()["username"] == "admin-test"
    assert action(http, {}, "report-1", "note").status_code == 403
    assert action(http, {**headers, "Origin": "https://evil.invalid"}, "report-1", "note").status_code == 403
    assert action(http, headers, "report-1", "note").status_code == 200
    app.state.h5_admin.settings.admin_password_hash = password_hash("rotated-password")
    assert http.get("/api/admin/overview").status_code == 401
    app.state.h5_admin.settings.admin_password_hash = HASH
    assert http.post("/api/admin/logout", headers=headers).status_code == 200
    assert http.get("/api/admin/session").status_code == 401
    with app.state.store.connect() as db:
        assert not db.execute("SELECT 1 FROM admin_sessions").fetchone()


def test_login_failures_are_rate_limited_and_secure_cookie_is_used(admin):
    http, _ = admin
    response = http.post("/api/admin/login", json={"username": "admin-test", "password": PASSWORD}, headers={"X-Admin-Request": "1"})
    assert all(flag in response.headers["set-cookie"] for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/api/admin"))
    for _ in range(5):
        assert http.post("/api/admin/login", json={"username": "wrong", "password": "bad"}, headers={"X-Admin-Request": "1"}).status_code == 401
    assert http.post("/api/admin/login", json={"username": "admin-test", "password": PASSWORD}, headers={"X-Admin-Request": "1"}).status_code == 429


def test_metrics_separate_real_receipts_simulation_permissions_and_failed_attempts(admin):
    http, _ = admin
    login(http)
    data = http.get("/api/admin/overview?days=30").json()
    metrics = {key: value for key, value in data["metrics"].items() if key != "next_day_return_visitors"}
    assert metrics == {"visits": 3, "visitors": 1, "submitted": 3, "seen": 3, "reports": 7, "line_sent": 0,
                       "first_report_creators": 1, "report_failures": 2, "unlocked": 5, "orders": 4, "paid": 1, "revenue": 3000,
                       "order_issues": 1, "calls": 2, "failed_calls": 1, "missing_usage": 0, "tokens": 300}
    visits = http.get("/api/admin/records/visits?days=30").json()["items"]
    visitor_number = visits[0]["visitor_number"]
    matched = http.get("/api/admin/records/visits", params={"q": visitor_number}).json()
    assert matched["total"] == 3
    assert {item["visitor_number"] for item in matched["items"]} == {visitor_number}
    reports = http.get("/api/admin/records/reports?source=facebook").json()
    assert reports["total"] == 1 and reports["items"][0]["id"] == "report-1"
    assert http.get("/api/admin/records/reports?source=tiktok").json()["total"] == 0
    issues = http.get("/api/admin/records/issues").json()
    assert issues["total"] == 4
    assert next(row for row in issues["items"] if row["category"] == "model")["attribution"] == "tagged"
    assert next(row for row in issues["items"] if row["report_id"] == "report-6")["attribution"] == "unattributed"


def test_report_creation_counts_each_visitor_at_their_first_report(admin):
    http, app = admin
    now = time.time()
    with app.state.store.connect() as db:
        db.execute("UPDATE life_reports SET created=%s WHERE id='report-1'", (now - 40 * 86400,))
        db.execute("UPDATE life_reports SET owner=%s WHERE id IN ('report-2','report-3')", (owner_for("recent-visitor"),))
        db.execute("UPDATE life_reports SET landing_source='repeat-source' WHERE id='report-3'")
        db.execute("UPDATE life_reports SET owner=%s WHERE id='report-6'", (owner_for("first-failed-report"),))
        db.execute("UPDATE life_reports SET owner=%s,created=%s WHERE id='report-7'",
                   (owner_for("earlier-visitor"), now - 20 * 86400))

    login(http)
    for days, report_total, first_ids in (
        (7, 5, {"report-2", "report-6"}),
        (30, 6, {"report-2", "report-6", "report-7"}),
        (0, 7, {"report-1", "report-2", "report-6", "report-7"}),
    ):
        response = http.get("/api/admin/overview", params={"days": days})
        assert response.status_code == 200
        metrics = response.json()["metrics"]
        assert (metrics["reports"], metrics["first_report_creators"]) == (report_total, len(first_ids))
        response = http.get("/api/admin/records/reports", params={"days": days, "report_scope": "first"})
        assert response.status_code == 200
        records = response.json()
        assert records["total"] == metrics["first_report_creators"]
        assert {row["id"] for row in records["items"]} == first_ids
        assert "repeat-source" not in records["source_options"]

    for row in records["items"]:
        detail = http.get(f"/api/admin/reports/{row['id']}")
        assert detail.status_code == 200
        assert detail.json()["report"]["id"] == row["id"]

    scope = {"days": 7, "report_scope": "first"}
    for filters in ({"q": "report-3"}, {"status": "ready"}, {"source": "repeat-source"}):
        assert http.get("/api/admin/records/reports", params={**scope, **filters}).json()["total"] == 0
    second_page = http.get("/api/admin/records/reports", params={**scope, "page_size": 1, "page": 2}).json()
    assert second_page["total"] == 2 and [row["id"] for row in second_page["items"]] == ["report-2"]


def test_order_filter_distinguishes_prepared_order_from_payment_click(admin):
    http, app = admin
    login(http)
    with app.state.store.connect() as db:
        db.execute("""
            UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb ||
                '{"state":"CREATED","tarotPreparationOnly":true,"tarotWallet":null}'::jsonb)::text
            WHERE report_id='report-2'
        """)
    path = "/api/admin/records/orders"
    assert [row["report_id"] for row in http.get(path, params={"status": "unpaid"}).json()["items"]] == ["report-2"]
    assert http.get(path, params={"status": "pending"}).json()["total"] == 0
    with app.state.store.connect() as db:
        db.execute("""
            UPDATE life_card_payments SET sunlands_order=jsonb_set(
                sunlands_order::jsonb, '{checkoutStartedAt}', to_jsonb(%s::double precision)
            )::text WHERE report_id='report-2'
        """, (time.time(),))
    assert http.get(path, params={"status": "unpaid"}).json()["total"] == 0
    assert [row["report_id"] for row in http.get(path, params={"status": "pending"}).json()["items"]] == ["report-2"]
    assert "report-1" in [row["report_id"] for row in http.get(path, params={"status": "paid"}).json()["items"]]


def test_verified_revenue_and_its_detail_use_the_verification_date(admin):
    http, app = admin
    login(http)
    now = time.time()
    with app.state.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=(
            sunlands_order::jsonb || jsonb_build_object('createdAt',%s::double precision,'paidAt',%s::double precision)
        )::text WHERE report_id='report-1'""", (now - 8 * 86400, now - 60))
    metrics = http.get("/api/admin/overview?days=7").json()["metrics"]
    assert (metrics["orders"], metrics["paid"], metrics["revenue"]) == (3, 1, 3000)
    assert http.get("/api/admin/records/orders?days=7").json()["total"] == 3
    paid = http.get("/api/admin/records/orders?days=7&time_basis=verified").json()
    assert paid["total"] == 1
    assert (paid["items"][0]["report_id"], paid["items"][0]["paid_at"]) == ("report-1", now - 60)
    assert paid["items"][0]["source"] == "" and paid["items"][0]["attribution"] == "unattributed"
    assert paid["items"][0]["report_source"] == "facebook"

    with app.state.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb - 'paidAt')::text
                   WHERE report_id='report-1'""")
    assert http.get("/api/admin/overview?days=7").json()["metrics"]["revenue"] == 0
    assert http.get("/api/admin/overview?days=0").json()["metrics"]["revenue"] == 3000
    historical = http.get("/api/admin/records/orders?days=0&time_basis=verified").json()["items"]
    assert len(historical) == 1 and historical[0]["paid_at"] is None


@pytest.mark.parametrize("same_owner", [True, False], ids=["same-browser", "foreign-visit"])
def test_sunlands_order_saves_its_owned_visit_at_creation(client, monkeypatch, sunlands_phone_response, same_owner):
    http, app, _, _ = client
    calls = []

    def gateway(request):
        assert request.url.path == "/tradeApi/trade/externalCreateOrder"
        calls.append(request.url.path)
        return httpx.Response(200, content=sunlands_phone_response)

    life_fixtures.sunlands_order_only(app, monkeypatch, gateway)
    headers = life_fixtures.HEADERS
    first = {"id": str(uuid4()), "source": "facebook", "campaign": "initial", "region": "TH"}
    later = {"id": str(uuid4()), "source": "tiktok", "campaign": "return", "region": "VN"}
    created = http.post("/api/life-reports", headers=headers,
                        json={"profile": PROFILE, "year": 2027, "landing_visit": first})
    assert created.status_code == 200 and created.json()["preview_state"] == "ready"
    report_id = created.json()["id"]
    visitor = headers if same_owner else {**headers, "X-Report-Key": "z" * 48}
    assert http.post("/api/landing/visits", headers=visitor, json=later).status_code == 200
    payment_path = f"/api/life-reports/{report_id}/payment"
    contact = {"mobile": "13000000000", "nationCode": "86"}
    order = http.post(payment_path, headers={**headers, "X-Visit-Id": later["id"]}, json=contact)
    assert order.status_code == 200 and order.json()["amount"] == 3200
    repeat = http.post(payment_path, headers={**headers, "X-Visit-Id": first["id"]}, json=contact)
    assert repeat.json() == order.json()
    assert len(calls) == 1
    with app.state.store.connect() as db:
        db.execute("DELETE FROM landing_visits WHERE id=%s", (later["id"],))
    shown = app.state.h5_admin.detail(report_id)["payment"][0]
    assert shown["report_source"] == "facebook"
    if same_owner:
        assert (shown["landing_visit_id"], shown["source"], shown["campaign"], shown["region_code"]) == (
            later["id"], "tiktok", "return", "VN")
    else:
        assert shown["landing_visit_id"] is None and shown["attribution"] == "unattributed"


def test_next_day_returns_use_beijing_visit_days_and_count_each_browser_once(postgres_url):
    app = create_app(Settings(database_url=postgres_url, app_env="production",
                              admin_username="admin-test", admin_password_hash=HASH))
    today = datetime.now(timezone(timedelta(hours=8))).replace(hour=0, minute=0, second=0, microsecond=0)
    midnight = (today - timedelta(days=2)).timestamp()
    visits = [
        ("first", "browser-a", midnight - 1),
        ("return", "browser-a", midnight + 1),
        ("repeat", "browser-a", midnight + 60),
        ("third-day", "browser-a", midnight + 86401),
        ("restored-tab", "browser-b", midnight - 2),
        ("gap-first", "browser-c", midnight - 3),
        ("gap-later", "browser-c", midnight + 86402),
        ("idle-tab", "browser-d", midnight - 4),
        ("offline-first", "browser-e", midnight - 50),
        ("offline-upload", "browser-e", midnight + 8),
    ]
    events = [
        ("restored-tab", "state", "visible", "view", midnight, midnight + 86400),
        ("idle-tab", "dwell", "visible", "view", midnight + 5, midnight + 5),
        ("idle-tab", "state", "hidden", "view", midnight + 6, midnight + 6),
        ("idle-tab", "state", "visible", "leave_page", midnight + 7, midnight + 7),
        ("offline-upload", "action", "visible", "view", midnight - 10, midnight + 8),
    ]
    with app.state.store.connect() as db:
        db.cursor().executemany("INSERT INTO landing_visits(id,owner,visited_at,source,campaign) VALUES(%s,%s,%s,'','')", visits)
        db.cursor().executemany(
            "INSERT INTO landing_visit_activity(visit_id,sequence,page_view_id,kind,state,action,occurred_at,received_at,page,visible_ms) "
            "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'birth_form',0)",
            [(visit, sequence, uuid4(), *event) for sequence, (visit, *event) in enumerate(events, 1)],
        )
    with TestClient(app, base_url="https://testserver") as http:
        login(http)
        for days, count in ((0, 2), (3, 2), (2, 1), (1, 0)):
            response = http.get("/api/admin/overview", params={"days": days})
            assert response.status_code == 200, response.text
            assert response.json()["metrics"]["next_day_return_visitors"] == count


def test_visitor_lookup_and_active_report_links_cover_the_h5_chain(admin):
    http, app = admin
    login(http)
    with app.state.store.connect() as db:
        db.execute("INSERT INTO landing_visits VALUES(%s,%s,%s,%s,%s,%s,%s)",
                   ("expired", "life:" + "a" * 64, "old-source", "old", time.time() - 31 * 86400, None, None))
        db.execute("INSERT INTO landing_visit_report_removals(visit_id,report_id) VALUES(%s,%s)", ("first", "deleted-report"))
        for report_id in ("report-1", "deleted-report"):
            db.execute("INSERT INTO admin_audit(id,report_id,created,actor,action,status,note) VALUES(%s,%s,%s,%s,%s,%s,%s)",
                       (report_id, report_id, time.time(), "admin-test", "note", "succeeded", "隔离测试"))
        visitor_number = db.execute("SELECT visitor_number FROM landing_visitors").fetchone()["visitor_number"]

    overview = http.get("/api/admin/overview?days=90").json()
    assert overview["metrics"]["visits"] == 3
    assert overview["metrics"]["visitors"] == 1
    assert {row["source"] for row in overview["channels"]} == {"", "facebook", "tiktok"}
    for kind, count in (("visits", 3), ("reports", 7), ("orders", 4), ("calls", 2), ("issues", 4), ("audit", 1)):
        page = http.get(f"/api/admin/records/{kind}", params={"q": visitor_number}).json()
        assert page["total"] == count
        assert {row["visitor_number"] for row in page["items"]} == {visitor_number}
        if kind == "visits":
            first = next(row for row in page["items"] if row["id"] == "first")
            assert first["reports"] == 1
            assert json.loads(first["report_ids"]) == ["report-1"]
        if kind == "reports":
            assert page["source_options"] == ["", "facebook"]
    audit = http.get("/api/admin/records/audit", params={"q": "deleted-report"}).json()
    assert audit["items"][0]["report_exists"] is False
    detail = http.get("/api/admin/reports/report-1").json()
    assert detail["report"]["visitor_number"] == visitor_number
    with app.state.store.connect() as db:
        db.execute("UPDATE landing_visits SET visited_at=%s", (time.time() - 31 * 86400,))
        db.execute("UPDATE landing_visitors SET last_visited_at=%s", (time.time() - 31 * 86400,))
    archived = http.get("/api/admin/records/reports", params={"q": visitor_number}).json()
    assert archived["total"] == 1
    assert archived["items"][0]["source"] == "facebook" and archived["items"][0]["region_code"] == "TH"
    assert http.get("/api/admin/reports/report-2").json()["report"]["attribution"] == "unattributed"


def test_filters_pagination_and_unknown_history_are_explicit(admin):
    http, app = admin
    login(http)
    result = http.get("/api/admin/records/reports?page_size=2&page=2").json()
    assert result["total"] == 7 and len(result["items"]) == 2
    assert http.get("/api/admin/records/reports?status=stalled").json()["items"][0]["id"] == "report-7"
    assert http.get("/api/admin/records/reports?q=';DROP%20TABLE%20life_reports;--").json()["total"] == 0
    assert http.get("/api/admin/records/secrets").status_code == 404
    assert http.get("/api/admin/records/calls?page_size=101").status_code == 422
    with app.state.store.connect() as db:
        db.execute("UPDATE report_model_usage SET error_code='' WHERE validated=0")
    failed = http.get("/api/admin/records/calls?status=failed").json()["items"][0]
    assert failed["code"] == "historical_unknown" and failed["duration_ms"] is None


def test_detail_is_scoped_and_receipts_do_not_expose_checkout_or_credentials(admin):
    http, app = admin
    login(http)
    app.state.h5_admin.settings.sunlands_app_secret = "SECRET-SHOULD-NOT-LEAK"
    with app.state.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,'{responseSummary}',%s::jsonb)::text "
                   "WHERE report_id='report-1'",
                   (json.dumps({"message": "SECRET-SHOULD-NOT-LEAK"}),))
    response = http.get("/api/admin/reports/report-1")
    assert response.status_code == 200
    assert len(response.json()["calls"]) == 2
    assert "SECRET-SHOULD-NOT-LEAK" not in response.text and "secret.invalid" not in response.text
    assert "owner" not in response.json()["report"]


def test_note_is_audited_idempotent_and_does_not_change_entitlements(admin):
    http, app = admin
    headers = login(http)
    identifier = str(uuid4())
    result = action(http, headers, "report-2", "note", request_id=identifier, note="核查来源 <script>doNotRun()</script>", case_status="resolved")
    assert result.status_code == 200
    assert action(http, headers, "report-2", "note", request_id=identifier).status_code == 409
    detail = http.get("/api/admin/reports/report-2").json()
    assert detail["case"]["status"] == "resolved" and detail["report"]["unlocked"] == 0
    assert len(detail["audit"]) == 1 and detail["audit"][0]["actor"] == "admin-test"
    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM life_card_payments").fetchone()["count"] == 4


def test_retry_cannot_grant_free_access_even_in_development(admin):
    http, app = admin
    headers = login(http)
    app.state.life_reports.development = True
    result = action(http, headers, "report-2", "retry_report")
    assert result.status_code == 402
    detail = http.get("/api/admin/reports/report-2").json()
    assert detail["report"]["unlocked"] == 0 and detail["audit"][0]["code"] == "life_payment_required"
    assert action(http, headers, "report-1", "retry_report").status_code == 409
    assert action(http, headers, "report-5", "check_payment").status_code == 409


def test_astrology_order_states_distinguish_expiry_deferred_and_review(admin):
    http, app = admin
    login(http)
    for status, values, issues in (
        ("expired", {"paymentStatus": "EXPIRED"}, 0),
        ("check_retrying", {"paymentStatus": "PENDING", "checkRetry": True}, 0),
        ("check_failed", {"paymentStatus": "CHECK_FAILED"}, 1),
        ("create_failed", {"state": "NOT_SENT"}, 1),
        ("needs_review", {"state": "UNKNOWN", "failureStage": "product"}, 1),
    ):
        with app.state.store.connect() as db:
            db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE report_id='report-2'",
                       (json.dumps({"createdAt": time.time()-60, "state": "CREATED", **values}),))
        row = http.get("/api/admin/reports/report-2").json()["payment"][0]
        assert row["status"] == status
        metrics = http.get("/api/admin/overview?days=30").json()["metrics"]
        assert metrics["order_issues"] == issues and metrics["paid"] == 1 and metrics["revenue"] == 3000
        items = http.get("/api/admin/records/issues?days=30").json()["items"]
        assert sum(item["category"] == "payment" for item in items) == issues


def test_check_uses_existing_order_and_original_confirmation_without_order_creation(admin, monkeypatch):
    http, app = admin
    headers = login(http)
    seen = []
    async def confirm(order, notification=None, *, line_delivery=False, gateway=None):
        seen.append(order["reference"])
        return False
    monkeypatch.setattr(app.state.life_reports.card_payments, "confirm_sunlands", confirm)
    result = action(http, headers, "report-2", "check_payment")
    assert result.status_code == 200 and result.json()["code"] == "payment_pending"
    assert seen == ["000000000002"]
    assert http.get("/api/admin/reports/report-2").json()["report"]["unlocked"] == 0
    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM life_card_payments").fetchone()["count"] == 4


def test_admin_reads_saved_report_editions_without_restarting_generation(client):
    http, app, calls, _ = client
    report = preview(http)
    identifier = report["id"]
    path = f"/api/admin/reports/{identifier}"
    public_path = f"/api/life-reports/{identifier}"
    settings = app.state.h5_admin.settings
    settings.admin_username, settings.admin_password_hash, settings.app_env = "admin-test", HASH, "development"

    assert http.get(path + "/content?edition=preview", headers=life_fixtures.HEADERS).status_code == 401
    login(http)
    assert http.get(path).json()["content_editions"] == ["preview"]
    assert http.get(path + "/content?edition=full").status_code == 409
    http.post(public_path + "/unlock", json={}, headers=life_fixtures.HEADERS).raise_for_status()
    assert http.get(path + "/content?edition=full").status_code == 409
    finish(http, app)
    call_count = len(calls)

    assert http.get(path).json()["content_editions"] == ["preview", "full"]
    response = http.get(path + "/content?edition=full")
    assert response.headers["cache-control"] == "no-store"
    full = response.json()
    assert full["access"] == "full" and full["full_state"] == "ready" and full["chapters"]
    assert full == http.get(public_path, headers=life_fixtures.HEADERS).json()
    free = http.get(path + "/content?edition=preview").json()
    assert free["preview"] == full["preview"]
    assert free["access"] == "preview" and free["chapters"] == [] and free["plan"] is None
    assert len(calls) == call_count


def test_admin_retry_reuses_real_preview_and_full_generation_pipeline(client):
    import asyncio

    http, app, calls, mode = client
    app.state.h5_admin.settings.admin_username = "admin-test"
    app.state.h5_admin.settings.admin_password_hash = HASH
    app.state.h5_admin.settings.app_env = "development"
    headers = login(http)
    original = preview(http)
    identifier = original["id"]
    with app.state.store.connect() as db:
        db.execute("UPDATE life_reports SET preview=NULL,preview_state='generating',preview_network='',"
                   "lease='legacy-worker',lease_until=%s WHERE id=%s", (time.time() - 1, identifier))
    retried = action(http, headers, identifier, "retry_report")
    assert retried.status_code == 200 and retried.json() == {"ok": True, "code": "queued"}

    async def wait_preview():
        async with asyncio.timeout(8):
            while True:
                with app.state.store.connect() as db:
                    row = db.execute("SELECT preview_state FROM life_reports WHERE id=%s", (identifier,)).fetchone()
                if row["preview_state"] == "ready":
                    return
                await asyncio.sleep(0.05)

    http.portal.call(wait_preview)
    detail = http.get(f"/api/admin/reports/{identifier}").json()
    assert detail["report"]["preview_state"] == "ready" and detail["report"]["unlocked"] == 0
    assert detail["audit"][0]["status"] == "succeeded" and detail["audit"][0]["code"] == "queued"
    with app.state.store.connect() as db:
        db.execute("UPDATE life_reports SET unlocked=1,full_state='unavailable' WHERE id=%s", (identifier,))
    retried = action(http, headers, identifier, "retry_report")
    assert retried.status_code == 200 and retried.json() == {"ok": True, "code": "queued"}
    finish(http, app)
    assert http.get(f"/api/admin/reports/{identifier}").json()["report"]["full_state"] == "ready"
    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM life_reports").fetchone()["count"] == 1
        assert db.execute("SELECT COUNT(*) FROM life_card_payments").fetchone()["count"] == 0


def test_request_failures_before_report_creation_are_categorized_without_private_inputs(admin):
    http, app = admin
    response = http.post("/api/life-reports?secret=DO-NOT-STORE", json={"phone": "13000000000", "secret": "PRIVATE-BODY"})
    assert response.status_code == 422
    login(http)
    result = http.get("/api/admin/records/issues?category=request").json()
    assert result["total"] == 1
    row = result["items"][0]
    assert row["http_status"] == 422 and row["path"] == "POST /api/life-reports" and row["report_id"] is None
    assert "PRIVATE-BODY" not in json.dumps(result) and "13000000000" not in json.dumps(result)
    with app.state.store.connect() as db:
        assert "DO-NOT-STORE" not in str(dict(db.execute("SELECT * FROM h5_request_failures").fetchone()))


def test_only_accepted_submission_removes_its_lookup_misses_from_request_issues(client, monkeypatch):
    http, app, _, _ = client
    admin = app.state.h5_admin
    http.base_url = httpx.URL("https://testserver")
    admin.settings.admin_username, admin.settings.admin_password_hash = "admin-test", HASH
    login(http)
    submission, visit = str(uuid4()), str(uuid4())
    headers = {**life_fixtures.HEADERS, "X-Visit-Id": visit}
    retry_headers = {**headers, "Idempotency-Key": submission}
    lookup = "/api/life-reports/submissions/" + submission
    issues = "/api/admin/records/issues?category=request"
    http.post("/api/landing/visits", json={"id": visit}, headers=headers).raise_for_status()

    assert http.get(lookup, headers=headers).status_code == 404
    initial = http.get(issues).json()
    assert initial["total"] == 1
    assert http.get(lookup, headers={"X-Report-Key": "another-synthetic-device-" + "b" * 32}).status_code == 404
    assert http.get("/api/life-reports/submissions/" + str(uuid4()), headers=headers).status_code == 404
    assert http.post("/api/life-reports?wait=false", json={}, headers=retry_headers).status_code == 422
    before = http.get(issues).json()
    assert before["total"] == 4

    # An original request can commit after the lookup but before its 404 is logged.
    late = []
    with monkeypatch.context() as patch:
        patch.setattr(admin, "record_failure", lambda *args: late.append(args))
        assert http.get(lookup, headers=life_fixtures.HEADERS).status_code == 404
    report = http.post("/api/life-reports?wait=false", json={"profile": PROFILE, "year": 2027}, headers=retry_headers)
    report.raise_for_status()
    assert len(late) == 1
    admin.record_failure(*late[0])
    after = http.get(issues).json()
    assert after["total"] == 3
    removed = {row["id"] for row in before["items"]} - {row["id"] for row in after["items"]}
    assert removed == {initial["items"][0]["id"]}
    assert sorted(row["http_status"] for row in after["items"]) == [404, 404, 422]
    detail = http.get("/api/admin/visits/" + visit).json()
    assert sorted(row["http_status"] for row in detail["failures"]) == [404, 422]
    diagnostics = http.get("/api/admin/page-diagnostics").json()["errors"]
    assert sorted(row["http_status"] for row in diagnostics if row["category"] == "request") == [404, 404, 422]
    with app.state.store.connect() as db:
        assert db.execute("SELECT count(*) AS n FROM h5_request_failures WHERE recovery_key IS NOT NULL AND report_id=%s",
                          (report.json()["id"],)).fetchone()["n"] == 2


def test_failure_links_to_visitor_even_when_visit_upload_arrives_later(admin):
    http, app = admin
    visit_id = str(uuid4())
    headers = {**life_fixtures.HEADERS, "X-Visit-Id": visit_id}
    assert http.post("/api/life-reports", json={}, headers=headers).status_code == 422
    assert http.post("/api/landing/visits", json={"id": visit_id, "source": "synthetic"}, headers=headers).status_code == 200
    assert http.get("/api/thai-locations?level=invalid", headers=headers).status_code >= 400
    login(http)
    detail = http.get("/api/admin/visits/" + visit_id).json()
    assert len(detail["failures"]) == 2
    for failure in detail["failures"]:
        assert failure["visitor_number"] == detail["visit"]["visitor_number"]
        assert failure["visit_id"] == visit_id and failure["source"] == "synthetic"
    foreign = {"X-Report-Key": "different-synthetic-visitor-" + "b" * 32, "X-Visit-Id": visit_id}
    assert http.get("/api/life-reports/report-1", headers=foreign).status_code == 404
    failures = http.get("/api/admin/records/issues?category=request").json()["items"]
    assert failures[0]["visit_id"] is None and failures[0]["report_id"] is None
    assert failures[0]["visitor_number"] is None
    assert headers["X-Report-Key"] not in json.dumps(failures)


def test_page_diagnostics_combines_page_stays_and_observed_errors(admin, monkeypatch):
    http, app = admin
    visit, view1, view2 = (str(uuid4()) for _ in range(3))
    batch = {"id": visit, "events": [
        {"sequence": seq, "page_view_id": view, "page": "birth_form", "action": action,
         "kind": kind, "visible_ms": ms, "occurred_at": time.time(), "state": "visible"}
        for seq, view, action, kind, ms in [
            (1, view1, "view", "action", 0), (2, view1, "view", "dwell", 10000),
            (3, view1, "runtime_js_type", "action", 12000), (4, view2, "view", "action", 0),
        ]
    ]}
    for _ in range(2):
        http.post("/api/landing/visits", json=batch, headers=life_fixtures.HEADERS).raise_for_status()
    def fail_read(*args):
        raise TimeoutError("synthetic private exception text")
    monkeypatch.setattr(app.state.life_reports, "get", fail_read)
    with pytest.raises(TimeoutError):
        http.get("/api/life-reports/report-1", headers={**life_fixtures.HEADERS, "X-Visit-Id": visit})
    login(http)
    result = http.get("/api/admin/page-diagnostics?days=7").json()
    assert result["pages"] == [{"page": "birth_form", "entries": 2, "visible_ms": 12000, "average_ms": 6000}]
    runtime, = (row for row in result["errors"] if row["category"] == "runtime")
    assert (runtime["path"], runtime["code"], runtime["visit_id"]) == ("birth_form", "runtime_js_type", visit)
    assert any(row["category"] == "model" and row["code"] == "evidence_invalid" for row in result["errors"])
    assert any(row["code"] == "server_TimeoutError" and row["http_status"] == 500 for row in result["errors"])
    assert "synthetic private exception text" not in str(result)
    detail = http.get("/api/admin/visits/" + visit).json()
    assert detail["pages"][0]["visible_ms"] == 12000
    assert {row["category"] for row in detail["failures"]} == {"runtime", "request"}
    with app.state.store.connect() as db:
        old = time.time() - 8 * 86400
        db.execute("UPDATE landing_visits SET visited_at=%s WHERE id=%s", (old, visit))
        db.execute("UPDATE landing_visit_activity SET received_at=%s WHERE visit_id=%s", (old, visit))
    result = http.get("/api/admin/page-diagnostics?days=7").json()
    assert result["pages"] == [] and not any(row["category"] == "runtime" for row in result["errors"])


def test_client_network_failure_is_linked_once_and_labeled_separately(admin):
    http, _ = admin
    visit_id = str(uuid4())
    event = {"sequence": 1, "page_view_id": str(uuid4()), "page": "birth_form", "action": "request_failed",
             "state": "visible", "occurred_at": time.time(), "visible_ms": 1200,
             "failure_path": "/api/life-reports", "failure_code": "network", "failure_method": "POST"}
    for _ in range(2):
        assert http.post("/api/landing/visits", json={"id": visit_id, "events": [event]}, headers=life_fixtures.HEADERS).status_code == 200
    login(http)
    detail = http.get("/api/admin/visits/" + visit_id).json()
    assert detail["total"] == 1 and detail["visit"]["visible_ms"] == 1200
    assert len(detail["failures"]) == 1
    assert detail["failures"][0]["code"] == "client_network" and detail["failures"][0]["http_status"] == 0
    assert detail["failures"][0]["visitor_number"] == detail["visit"]["visitor_number"]


def test_case_status_filter_preserves_business_failure_classification(admin):
    http, _ = admin
    headers = login(http)
    assert action(http, headers, "report-6", "note", case_status="resolved").status_code == 200
    data = http.get("/api/admin/records/issues?category=report&case_status=resolved").json()
    assert data["total"] == 1 and data["items"][0]["report_id"] == "report-6"
    assert data["items"][0]["status"] == "failed"


def test_oversized_h5_requests_are_logged_without_reading_payload_into_admin(admin):
    http, _ = admin
    assert http.post("/api/life-reports", content="PRIVATE-" * 10000).status_code == 413
    login(http)
    rows = http.get("/api/admin/records/issues?category=request").json()["items"]
    assert len(rows) == 1 and rows[0]["code"] == "request_too_large"
    assert rows[0]["http_status"] == 413 and "PRIVATE" not in json.dumps(rows)


def test_paid_label_with_mismatched_receipt_is_not_counted_as_revenue(admin):
    http, app = admin
    login(http)
    with app.state.store.connect() as db:
        db.execute("UPDATE life_card_payments SET provider_order='another-order' WHERE report_id='report-1'")
    metrics = http.get("/api/admin/overview").json()["metrics"]
    assert metrics["revenue"] == 0 and metrics["paid"] == 0
    assert http.get("/api/admin/reports/report-1").json()["payment"][0]["status"] == "needs_review"


def test_admin_settlement_runs_original_server_validation_and_preserves_receipts(sunlands_settlement):
    http, app, payments, report, _, state, calls, _ = sunlands_settlement
    app.state.h5_admin.settings.admin_username = "admin-test"
    app.state.h5_admin.settings.admin_password_hash = HASH
    app.state.h5_admin.settings.app_env = "development"
    headers = login(http)
    count_before = len(calls)
    result = action(http, headers, report["id"], "check_payment")
    assert result.status_code == 200 and result.json()["code"] == "payment_verified"
    assert len(calls) == count_before + 1
    receipt = json.loads(payments.order_for(report["id"])["sunlands_order"])
    assert receipt["paymentStatus"] == "PAID" and len(receipt["attempts"]) == 1
    finish(http, app)
    detail = http.get(f"/api/admin/reports/{report['id']}").json()
    assert detail["report"]["full_state"] == "ready" and detail["report"]["unlocked"] == 1
    assert detail["audit"][0]["code"] == "payment_verified"


@pytest.mark.parametrize("agent, expected", [
    ("Mozilla/5.0 (Linux; Android 14; wv) Chrome/136.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0;]", "Facebook 内置浏览器"),
    ("Mozilla/5.0 (iPhone) Mobile/15E148 [FBAN/FBIOS;FBAV/501.0;]", "Facebook 内置浏览器"),
    ("Mozilla/5.0 (iPhone) Mobile/15E148 Instagram 355.0.0 Safari/605.1", "Instagram 内置浏览器"),
    ("Mozilla/5.0 (Android; wv) Chrome/135 Mobile Safari/537.36 Instagram 307.0", "Instagram 内置浏览器"),
    ("Mozilla/5.0 (Android; wv) Chrome/135 Mobile Safari/537.36", "其他内置浏览器"),
    ("Mozilla/5.0 (iPhone) [FBAN/MessengerForiOS;FBAV/499.0;]", "其他内置浏览器"),
    ("Mozilla/5.0 (iPhone) Version/18.0 Mobile/15E148 Safari/604.1", "Safari"),
    ("Mozilla/5.0 (iPhone) CriOS/135 Mobile/15E148 Safari/604.1", "Chrome"),
    ("Mozilla/5.0 (Android) Chrome/135 Mobile Safari/537.36", "Chrome"),
    ("Mozilla/5.0 (Android) SamsungBrowser/28.0 Chrome/135 Mobile Safari/537.36", "Samsung Internet"),
    ("Mozilla/5.0 (iPhone) AppleWebKit/605.1 Mobile/15E148", "未识别"),
    ("", "未识别"),
])
def test_tarot_browser_prioritizes_app_markers(agent, expected):
    assert tarot_browser(agent) == expected


def test_tarot_mira_visit_delivery_and_verified_ledger(admin):
    http, app = admin
    login(http)
    api = "/api/admin/tarot-mira"
    assert http.get(api + "?period=custom").status_code == 422
    assert http.get(api).json()["summary"]["visitors"] == 0
    now = time.time()
    yesterday = int((now - 86400) * 1000)
    visitor, visit = uuid4().hex, uuid4().hex
    headers = {"X-Tarot-Visitor": visitor}
    report = "MIRA-DRAW1"
    template = {"entry": "mira", "session_id": visit, "opened_ms": yesterday,
                "page_id": uuid4().hex, "sent_ms": int(now * 1000),
                "attribution": {"source": "ig", "medium": "paid_social"}}

    def item(seq, event):
        return {"id": uuid4().hex, "event": event, "timestamp_ms": yesterday, "sequence": seq, "report_id": report}

    def send(batch, status=204):
        result = http.post("/api/tarot/activity", headers=headers, json=batch)
        assert result.status_code == status, result.text

    later = {**template, "observations": [item(3, "preview_visible"), item(4, "payment_submit"), item(5, "payment_submit")]}
    send(later)
    send(later)
    send({**later, "observations": [{**later["observations"][0], "event": "first_pick"}]}, 409)
    send({**later, "observations": [item(6, "paid")]}, 422)
    send({**later, "observations": [{**item(6, "free_reply"), "question": "private"}]}, 422)
    assert http.get(api).json()["gaps"] == 2
    send({**template, "observations": [item(1, "page_open"), item(2, "first_pick")]})
    send({**template, "session_id": uuid4().hex, "page_id": uuid4().hex, "observations": [item(1, "page_open")]})
    with app.state.store.connect() as db:
        for i in range(7):
            key = "synthetic-" + str(i)
            db.execute("""
                INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested)
                VALUES(%s,%s,%s,'测试','general','universal','zh','[]',true)
            """, (key, f"T4820{i}", report if not i else f"MIRA-DRAW{i+1}"))
            if i == 0:
                db.execute("INSERT INTO mira_chats(request_hash,turns) VALUES(%s,'[{},{}]')", (key,))
            gateway = "https://api-prod.sunlands.com" if i != 6 else "https://api-test.sunlands.com"
            if i in (0, 3):
                gateway = "https://apigw.hillstg.com"
            details = {"paymentStatus": "PAID", "paidAt": now}
            if i in (0, 1, 2, 6):
                details.update(miraChatLimit=5, miraVisit={"id": visit, "visitor": app.state.store.hash(visitor), "test": i == 2})
            elif i != 3:
                details.update(requestSummary={"returnUrl": "https://testserver/tarot/mira/?id=test"})
            if i == 5:
                del details["paidAt"]
            db.execute("""
                INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,provider_order,
                                               sunlands_order,sunlands_gateway,sunlands_order_number)
                VALUES(%s,%s,'synthetic','sunlands:test',3200,%s,%s,%s,%s)
            """, (f"01234567891{i}", key, None if i == 1 else gateway + "/" + key, json.dumps(details), gateway, key))
    data = http.get(api + "?period=yesterday").json()
    m = data["summary"]
    assert m["visitors"] == 1 and m["visits"] == 2 and m["orders"] == 2
    assert (m["buyers"], m["paid"], m["amount"], m["chatters"], m["turns"], m["no_click"]) == (1, 1, 3200, 1, 2, 1)
    assert data["ledger"]["paid"] == 0 and data["sources"][0]["source"] == "instagram"
    assert data["events"]["payment_submit"] == {"action": "payment_submit", "people": 1, "times": 2}
    assert data["gaps"] == 0 and data["delayed"] == 6
    today = http.get(api + "?period=today").json()
    assert today["summary"]["visitors"] == 0
    assert today["ledger"] == {"paid": 2, "amount": 6400, "unmatched": 1, "undated": 1,
                              "review": ["012345678914", "012345678915"]}
    assert http.get(api + "?exclude_test=false").json()["ledger"]["paid"] == 4
    legacy = http.get("/api/admin/tarot-journeys?mode=h5_payment").json()
    assert legacy["unattributed_payments"]["references"] == ["012345678913"]
    assert legacy["summary"]["visits"] == legacy["unknown_visits"] == 0
    assert http.get("/api/admin/tarot-activity").json()["visits"]["total"] == 0
    alerts = "/api/admin/tarot-report-alerts?site="
    assert http.get(alerts + "mira").json()["orders"] == []
    with app.state.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                      '{paidAt}', to_jsonb(%s::double precision))::text WHERE network='synthetic'""", (now-610,))
    assert {p["suffix"] for p in http.get(alerts + "mira").json()["orders"]} == {"678910", "678914", "678915"}
    assert [p["suffix"] for p in http.get(alerts + "t32").json()["orders"]] == ["678913"]
    with app.state.store.connect() as db:
        db.execute("UPDATE tarot_receipts SET paid_reading='{}' WHERE request_hash='synthetic-0'")
    assert {p["suffix"] for p in http.get(alerts + "mira").json()["orders"]} == {"678914", "678915"}


def test_tarot_draw_save_failure_replayed_once_without_a_payment_click(admin):
    http, app = admin
    login(http)
    payments = app.state.life_reports.card_payments
    payments.settings.tarot_checkout_enabled = True
    payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    session, measurement, event_id, start = (str(uuid4()) for _ in range(4))
    report = "MIRA-" + uuid4().hex.upper()
    code = "picks:http_409:tarot_draw_plan_conflict"
    payload = {
        "session_id": session,
        "observations": [{"id": str(uuid4()), "event": "visit"},
                         {"id": start, "event": "measurement_start", "path": "question_first"},
                         {"id": event_id, "event": "draw_save_error", "code": code, "duration_ms": 765}],
        "event_context": {start: {"measurement_id": measurement, "timestamp_ms": round(time.time() * 1000)},
                          event_id: {"measurement_id": measurement, "report_id": report,
                                     "timestamp_ms": round(time.time() * 1000), "page": "draw"}},
    }
    headers = {"X-Tarot-Visitor": uuid4().hex, "Origin": "https://testserver",
               "User-Agent": "Mozilla/5.0 (iPhone) Version/18.0 Safari/604.1"}
    for _ in range(2):
        assert http.post("https://testserver/api/tarot/activity", headers=headers, json=payload).status_code == 204
    with app.state.store.connect() as db:
        rows = db.execute("""SELECT event FROM tarot_activity WHERE session_id=%s
                             AND event IN ('draw_save_error','wallet_error','button:payment_open')""", (session,)).fetchall()
        assert [row["event"] for row in rows] == ["draw_save_error"]
    response = http.get(f"/api/admin/tarot-journeys/{session}?mode=h5_payment")
    assert response.status_code == 200, response.text
    detail = response.json()
    failures = [event for event in detail["timeline"] if event["event"] == "draw_save_error"]
    assert len(failures) == 1 and failures[0]["report_id"] == report
    assert failures[0]["context"]["code"] == code and failures[0]["context"]["duration_ms"] == 765
    assert all(row["payment_clicks"] == 0 for row in detail["visits"])


def test_mira_button_audit_and_payment_checks(admin):
    http, _ = admin
    login(http)
    ms = int(time.time() * 1000)
    headers = {"X-Tarot-Visitor": uuid4().hex}
    batch = {"entry": "mira", "session_id": uuid4().hex, "page_id": uuid4().hex, "attribution": {},
             "sent_ms": ms, "opened_ms": ms}
    path = "/api/tarot/activity"

    def observation(seq, event, **fields):
        return {"id": uuid4().hex, "event": event, "timestamp_ms": ms, "sequence": seq, **fields}

    def post(*items):
        return http.post(path, headers=headers, json={**batch, "observations": items}).status_code

    report = "MIRA-TEST"
    support = observation(2, "line_link", report_id=report, button="line-support")
    items = [observation(1, "line_link", report_id=report), support,
             observation(3, "payment_check", report_id=report),
             observation(4, "payment_check_error", report_id=report),
             observation(5, "payment_auto_check_error", report_id=report),
             observation(6, "button_missing", button="line-support")]
    assert post(*items) == post(*items) == 204
    assert post({**support, "button": "line-direct"}) == 409
    assert post(observation(7, "button_missing")) == 422
    assert post(observation(7, "button_missing", button="arbitrary text")) == 422
    assert post(observation(7, "payment_check_error")) == 422
    assert post(observation(7, "payment_submit", report_id=report, button="line-support")) == 422
    stats = http.get("/api/admin/tarot-mira").json()
    events = stats["events"]
    assert events["line_link"]["times"] == 2 and events["line_link"]["people"] == 1
    assert stats["support_clicks"] == 1
    assert stats["missing_buttons"] == {"line-support": 1}
    assert stats["gaps"] == stats["repeated"] == stats["summary"]["submitted"] == stats["ledger"]["paid"] == 0
    assert "payment_error" not in events
    for name in ("payment_check", "payment_check_error", "payment_auto_check_error", "button_missing"):
        assert events[name]["times"] == events[name]["people"] == 1


def test_mira_preview_failures_and_retries_are_independent_and_idempotent(admin):
    http, _ = admin
    login(http)
    ms = int(time.time() * 1000)
    headers = {"X-Tarot-Visitor": uuid4().hex}
    batch = {"entry": "mira", "session_id": uuid4().hex, "page_id": uuid4().hex,
             "attribution": {}, "opened_ms": ms, "sent_ms": ms}
    items = []
    for key in ("question_submitted", "preview_error", "preview_retry", "preview_error", "preview_retry",
                "preview_error", "preview_retry", "preview_visible", "button_missing"):
        items.append({"id": uuid4().hex, "event": key, "report_id": "MIRA-Q", "timestamp_ms": ms,
                      "sequence": len(items)+1})
    items[1]["reason"] = "validation"
    items[3]["reason"] = "rate_limit"
    items[-1]["button"] = "retry-preview"

    def post(*observations):
        return http.post("/api/tarot/activity", headers=headers, json={**batch, "observations": observations}).status_code

    assert post(*items) == post(*reversed(items)) == 204
    assert post({**items[1], "reason": "upstream"}) == 409
    assert post({**items[1], "reason": "arbitrary text"}) == 422
    assert post({**items[2], "reason": "timeout"}) == 422
    assert post({**items[2], "report_id": None}) == 422
    stats = http.get("/api/admin/tarot-mira").json()
    assert stats["preview_failures"] == {"rate_limit": 1, "validation": 1, "unknown": 1}
    assert stats["missing_buttons"] == {"retry-preview": 1}
    for event in ("preview_retry", "preview_error"):
        assert stats["events"][event]["times"] == 3 and stats["events"][event]["people"] == 1
    assert stats["events"]["question_submitted"]["times"] == stats["summary"]["preview"] == 1
    assert stats["summary"]["submitted"] == stats["ledger"]["paid"] == stats["gaps"] == stats["repeated"] == 0


def test_mira_activity_midnight_clock_correction_and_rejections(admin):
    http, app = admin
    login(http)
    visitor = uuid4().hex
    headers = {"X-Tarot-Visitor": visitor}
    today = datetime.now(ZoneInfo("Asia/Shanghai")).replace(hour=0, minute=0, second=0, microsecond=0)
    api = "/api/admin/tarot-mira"
    batch = {"entry": "mira", "session_id": uuid4().hex, "page_id": uuid4().hex, "attribution": {},
             "sent_ms": int(time.time()*1000), "opened_ms": int(today.timestamp()*1000)-1}
    event = {"id": uuid4().hex, "timestamp_ms": batch["sent_ms"], "sequence": 1, "event": "delivery_rejected"}
    batch["observations"] = [event]
    path = "/api/tarot/activity"
    assert http.post(path, headers={**headers, "Origin": "https://other.invalid"}, json=batch).status_code == 403
    assert http.post(path, headers=headers, json=batch).status_code == 204
    assert http.post(path, headers={"X-Tarot-Visitor": uuid4().hex}, json=batch).status_code == 409
    assert http.get(api + "?period=today").json()["summary"]["visitors"] == 0
    day = (today.date() - timedelta(days=1)).isoformat()
    stats = http.get(api, params={"period": "custom", "start_date": day, "end_date": day}).json()
    assert stats["summary"]["visitors"] == stats["events"]["delivery_rejected"]["times"] == 1
    assert stats["gaps"] == 0 and stats["ledger"]["paid"] == 0
    future = int((time.time()+86400)*1000)
    batch.update(session_id=uuid4().hex, page_id=uuid4().hex, sent_ms=future, opened_ms=future)
    event.update(id=uuid4().hex, timestamp_ms=future, event="page_open")
    assert http.post(path, headers=headers, json=batch).status_code == 204
    stats = http.get(api + "?period=today").json()
    assert stats["corrected"] == stats["summary"]["visitors"] == 1
    with app.state.store.connect() as db:
        db.execute("UPDATE tarot_activity SET context=context || '{\"test\":true}'::jsonb WHERE event='mira:visit'")
    assert http.get(api).json()["summary"]["visitors"] == 0
    assert http.get(api + "?exclude_test=false").json()["summary"]["visits"] == 2


def test_paid_tarot_products_separate_visits_revenue_exports_and_meta(admin, postgres_url, monkeypatch):
    original, app = admin
    login(original)
    # Both preview services use the same isolated wallet database.
    monkeypatch.setattr(app.state.h5_admin.settings, "tarot_payment_test_mode", True)
    copy_app = create_app(Settings(database_url=postgres_url, app_env="production", tarot_web_copy=True,
                                   tarot_meta_capi_access_token="synthetic"))
    monkeypatch.setattr("backend.app.tarot_analytics.send_meta_event", lambda *_: pytest.fail("T59 reveal"))
    origin = "https://fatecard.top"
    headers = {"X-Tarot-Visitor": uuid4().hex, "Origin": origin}
    visits = {}
    now = time.time()
    with TestClient(copy_app, base_url=origin) as copy:
        response = copy.post("/api/tarot/pixel/reveal", headers=headers, json={
            "pixel_id": "4517930138423951", "event_id": uuid4().hex, "source_path": "/tarot/"})
        assert response.status_code == 410
        for price, client in [(32, original), (59, copy)]:
            origin = "https://fatehoro.top" if price == 32 else "https://fatecard.top"
            headers["Origin"] = origin
            other = copy if price == 32 else original
            assert other.post(origin + "/api/tarot/activity", headers=headers, json={
                "session_id": uuid4().hex, "observations": [{"id": uuid4().hex, "event": "visit"}]
            }).status_code == 403
            report = f"MIRA-PRODUCT-{price}"
            session, measurement = uuid4().hex, uuid4().hex
            visits[price] = session
            events = [{"event": "visit"}, {"event": "measurement_start", "path": "question_first"},
                      {"event": "question_submitted", "question": f"question-{price}"},
                      {"event": "report_requested"}, {"event": "preview_visible", "report_id": report, "duration_ms": price},
                      {"event": "button:payment_open"}, {"event": "wallet_navigation"}]
            for event in events:
                event["id"] = uuid4().hex
            body = {"session_id": session, "observations": events, "event_context": {
                event["id"]: {"measurement_id": measurement, "report_id": report,
                              "timestamp_ms": round((now - 60 + i)*1000), "meta_event_ids": ["mock-click"]}
                for i, event in enumerate(events[1:])}}
            for _ in range(2):
                stored = client.post(origin + "/api/tarot/activity", headers=headers, json=body)
                assert stored.status_code == 204, stored.text
            # Visits without orders must also be counted in the correct product.
            for _ in range(1 if price == 32 else 2):
                assert client.post(origin + "/api/tarot/activity", headers=headers, json={
                    "session_id": uuid4().hex, "observations": [{"id": uuid4().hex, "event": "visit"}]
                }).status_code == 204
            with app.state.store.connect() as db:
                db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,
                              language,cards,checkout_requested) VALUES(%s,%s,%s,'test','general','universal','zh','[]',true)
                           """, (report, f"T482{price}", report))
                db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,
                              provider_order,sunlands_order,sunlands_gateway,sunlands_order_number)
                              VALUES(%s,%s,'test','sunlands:test',%s,%s,%s,'https://api-prod.sunlands.com',%s)""",
                           (f"{price:012d}", report, price*100, "https://api-prod.sunlands.com/" + report,
                            json.dumps({"productNo": "1932612160015" if price == 59 else "1932612160016",
                                        "paymentStatus": "PAID", "paidAt": now, "tarotWallet": {"metaPurchase": {
                                "userData": {"client_user_agent": "fixture"}, "sourceUrl": origin + "/tarot/"}}}), report))
    url = "/api/admin/tarot-journeys"
    for price, other, count in [(32, 59, 2), (59, 32, 3)]:
        params = {"mode": "h5_payment", "product": f"t{price}"}
        data = original.get(url, params=params).json()
        assert data["summary"]["visits"] == count and data["summary"]["visitors"] == 1
        assert data["summary"]["paid_amount"] == price*100 and data["summary"]["paid"] == 1
        assert data["payment_delivery"]["clicks"] == 1
        assert data["payment_delivery"]["meta_linked"] == int(price == 32)
        assert data["unattributed_payments"]["count"] == 0
        assert original.get(url + "/" + visits[other], params=params).status_code == 404
        detail = original.get(url + "/" + visits[price], params=params).json()
        assert detail["visits"][0]["question"] == f"question-{price}"
        assert detail["visits"][0]["visit_info"]["site_origin"] == (
            "https://fatehoro.top" if price == 32 else "https://fatecard.top")
        assert any(e["event"] == "payment_verified" for e in detail["timeline"])
        totals = original.get("/api/admin/tarot-activity", params={"product": f"t{price}"}).json()
        assert totals["visits"]["total"] == count
        assert next(b["times"] for b in totals["buttons"] if b["id"] == "payment_open") == 1
        excel = original.get(url + "/export", params=params)
        assert f"-t{price}.xlsx" in excel.headers["content-disposition"]
        with ZipFile(BytesIO(excel.content)) as workbook:
            sheet = workbook.read("xl/worksheets/sheet1.xml").decode()
            assert f"question-{price}" in sheet and f"question-{other}" not in sheet
    assert original.get(url + "?mode=line_friend&product=t59").status_code == 422
    assert original.get(url + "?mode=h5_payment&product=t99").status_code == 422
    assert original.get(url + "?mode=h5_payment").json()["summary"]["paid_amount"] == 3200
    with app.state.store.connect() as db:
        db.execute("UPDATE tarot_activity SET context=context-'product' WHERE context ? 'product'")
    assert original.get(url + "?mode=h5_payment&product=unknown").status_code == 422
    assert original.get(url + "?mode=h5_payment&product=all").status_code == 422
    for price in (32, 59):
        old = original.get(url + f"?mode=h5_payment&product=t{price}").json()
        assert old["summary"]["visits"] == 1 and old["summary"]["paid_amount"] == price*100
    payments = app.state.life_reports.card_payments
    monkeypatch.setattr(payments.settings, "sunlands_app_key", "test")
    assert payments.settings.sunlands_base_url == "https://apigw.hillstg.com"
    assert [o["amount"] for o in payments._claim_tarot_purchases()] == [3200]


def test_tarot_site_databases_isolate_historical_visits_without_orders(admin, monkeypatch):
    client, app = admin
    login(client)
    settings = app.state.h5_admin.settings
    target = "/api/admin/tarot-journeys"
    query = "?mode=h5_payment&product=t59"
    for url in ("", settings.database_url):
        monkeypatch.setattr(settings, "admin_tarot_t59_database_url", url)
        for endpoint in (target + query, target + "/export" + query, "/api/admin/tarot-activity?product=t59"):
            assert client.get(endpoint).status_code == 503
    # Separate PostgreSQL schemas exercise the same read-only queries as independent databases.
    with isolated_database() as t59_url:
        monkeypatch.setattr(settings, "admin_tarot_t59_database_url", t59_url)
        assert client.get(target + query).status_code == 503  # production requires the dedicated database name
        monkeypatch.setattr(settings, "app_env", "development")
        sessions = {}
        for price, store in [(32, app.state.store), (59, Storage(t59_url))]:
            sessions[price] = uuid4()
            with store.connect() as db:
                for event in ("session_opened", "visit", "measurement_start", "question_submitted", "button:payment_open"):
                    db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,conversion_mode,
                                  context,occurred_at) VALUES(%s,'same-browser',%s,%s,%s,'h5_payment',%s,now())""",
                               (sessions[price] if event == "session_opened" else uuid4(), event, sessions[price],
                                sessions[price], json.dumps({"test": False, "question": f"old-{price}", "path": "draw_first"})))
        for price, other in [(32, 59), (59, 32)]:
            query = f"?mode=h5_payment&product=t{price}"
            data = client.get(target + query).json()
            assert data["summary"]["visits"] == data["payment_delivery"]["clicks"] == 1
            assert data["items"][0]["question"] == f"old-{price}"
            assert client.get(f"{target}/{sessions[other]}" + query).status_code == 404
            assert client.get(f"{target}/{sessions[price]}" + query).status_code == 200
            assert client.get(f"/api/admin/tarot-activity?product=t{price}").json()["visits"]["total"] == 1
            with ZipFile(BytesIO(client.get(target + "/export" + query).content)) as workbook:
                sheet = workbook.read("xl/worksheets/sheet1.xml").decode()
                assert f"old-{price}" in sheet and f"old-{other}" not in sheet


def test_tarot_journey_modes_filters_and_excel_share_the_same_cohort(admin):
    http, app = admin
    assert http.get("/api/admin/tarot-journeys?mode=line_friend").status_code == 401
    login(http)
    payments = app.state.life_reports.card_payments
    payments.settings.tarot_checkout_enabled = True
    payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    assert http.get("https://testserver/api/tarot/payment").json()["enabled"] is True
    assert http.get("https://fatespread.top/api/tarot/payment").json() == {"enabled": False, "amount": 0}
    receipt_input = {"report_id": "MIRA-LINE-SYNTHETIC", "request_key": uuid4().hex,"question": "测试问题",
                     "language": "zh", "topic": "general", "spread_id": "universal",
                     "cards": [{"id": i, "reversed": False} for i in range(3)]}
    assert http.post("https://testserver/api/tarot/receipts", json=receipt_input).status_code == 403
    assert http.post("https://fatespread.top/api/tarot/receipts", json=receipt_input).status_code == 200
    for host, origin in (("testserver", "https://fatespread.top"), ("fatespread.top", "https://testserver")):
        cross_site = http.post(f"https://{host}/api/tarot/activity", headers={
            "Origin": origin, "Sec-Fetch-Site": "cross-site", "X-Tarot-Visitor": uuid4().hex,
        }, json={"observations": [{"id": str(uuid4()), "event": "visit"}]})
        assert cross_site.status_code == 403
        assert "access-control-allow-origin" not in cross_site.headers
    now = time.time()
    visits = {}
    for mode, origin, visitor in [
        ("h5_payment", "https://testserver", uuid4().hex),
        ("line_friend", "https://fatespread.top", uuid4().hex),
    ]:
        for path in ("draw_first", "question_first"):
            session, measurement = uuid4(), uuid4()
            report_id = "MIRA-" + uuid4().hex.upper()
            ids = [uuid4() for _ in range(9)]
            events = [
                {"id": str(ids[0]), "event": "visit"},
                {"id": str(ids[1]), "event": "measurement_start", "path": path},
                {"id": str(ids[2]), "event": "draw_start"},
                {"id": str(ids[3]), "event": "draw_complete",
                 "cards": [{"id": i, "reversed": False} for i in range(3)]},
                {"id": str(ids[4]), "event": "question_submitted", "question": "未来感情会怎样？", "topic": "love"},
                {"id": str(ids[5]), "event": "report_requested"},
                {"id": str(ids[6]), "event": "preview_visible", "report_id": report_id, "duration_ms": 1250},
                {"id": str(ids[7]), "event": "button:payment_open" if mode == "h5_payment" else "button:line_open"},
                {"id": str(ids[8]), "event": "wallet_link_ready" if mode == "h5_payment" else "button:line_open"},
            ]
            if mode == "h5_payment" and path == "draw_first":
                events.insert(6, {"id": uuid4().hex, "event": "button:payment_open"})
                events.append({"id": uuid4().hex, "event": "preview_visible", "report_id": report_id, "duration_ms": 120})
            if mode == "line_friend":
                events.insert(6, events.pop(7))
            if path == "question_first":
                events.insert(2, events.pop(4))
            request = {
                "session_id": str(session),
                "observations": events,
                "attribution": {"entry": "ad", "source": "fb"},
                "event_context": {
                    event["id"]: {"measurement_id": str(measurement), "report_id": report_id,
                                  "timestamp_ms": round((now - 60 + pos) * 1000), "page": "report"}
                    for pos, event in enumerate(events[1:])
                },
            }
            h = {"X-Tarot-Visitor": visitor, "Origin": origin, "User-Agent": "Mozilla/5.0 (iPhone) Version/18.0 Safari/604.1"}
            assert http.post(origin + "/api/tarot/activity", headers=h, json=request).status_code == 204
            assert http.post(origin + "/api/tarot/activity", headers=h, json=request).status_code == 204
            visits[mode, path] = session, report_id

    with app.state.store.connect() as db:
        for _, report in visits.values():
            db.execute("""
                INSERT INTO tarot_activity(id,visitor_hash,event,report_id,context)
                VALUES(%s,'server','generation_succeeded',%s,%s::jsonb)
            """, (uuid4(), report, json.dumps({"phase": "preview", "duration_ms": 840})))
        report = visits["h5_payment", "draw_first"][1]
        db.execute("""
            INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested)
            VALUES('synthetic-payment','T48203',%s,'测试','general','universal','zh','[]',true)
        """, (report,))
        db.execute("""
            INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,provider_order,sunlands_order,
                                           sunlands_gateway,sunlands_order_number)
            VALUES('012345678912','synthetic-payment','synthetic','sunlands:test',3200,'https://api-prod.sunlands.com/synthetic',%s,
                   'https://api-prod.sunlands.com','synthetic')
        """, (json.dumps({"state": "CREATED", "paymentStatus": "PAID", "paidAt": now}),))
    legacy = http.post("/api/tarot/activity", headers={"X-Tarot-Visitor": uuid4().hex}, json={
        "observations": [{"id": str(uuid4()), "event": "visit"}],
    })
    assert legacy.status_code == 204

    h5 = http.get("/api/admin/tarot-journeys", params={"mode": "h5_payment", "source": "ad"})
    assert h5.status_code == 200, h5.text
    assert h5.json()["summary"]["visits"] == 2
    assert h5.json()["summary"]["visitors"] == 1
    assert h5.json()["summary"]["paid"] == 1
    assert h5.json()["summary"]["paid_amount"] == 3200
    assert h5.json()["summary"]["pay_clicked"] == h5.json()["summary"]["pay_clicked_paid"] == 1
    assert h5.json()["payment_browsers"] == [{"payment_browser": "Safari", "clicked": 2, "paid": 1}]
    h5_draw = next(row for row in h5.json()["items"] if row["path"] == "draw_first")
    assert h5_draw["payment_browser"] == h5_draw["visit_info"]["browser"] == "Safari"
    assert h5_draw["visit_info"]["attribution"]["source"] == "fb"
    assert "Safari/604.1" not in h5.text
    assert h5_draw["payment_clicks"] == 2 and h5_draw["waiting_ms"] == 1250
    assert {stage["step"]: stage["reached"] for stage in h5.json()["funnel"]}["paid"] == 1
    assert h5.json()["unknown_visits"] == 1
    assert len(h5.json()["paths"]) == 2
    paid = http.get("/api/admin/tarot-journeys?mode=h5_payment&path=draw_first&conversion=paid").json()
    assert paid["payment_browsers"] == [{"payment_browser": "Safari", "clicked": 1, "paid": 1}]
    excel = http.get("/api/admin/tarot-journeys/export?mode=h5_payment&path=draw_first")
    with ZipFile(BytesIO(excel.content)) as workbook:
        sheet = workbook.read("xl/worksheets/sheet1.xml").decode()
        assert "首次点击支付的浏览器" in sheet and "Safari" in sheet

    line = http.get("/api/admin/tarot-journeys", params={"mode": "line_friend", "path": "draw_first", "device": "mobile"})
    assert line.status_code == 200, line.text
    assert "payment_browsers" not in line.json()
    assert line.json()["summary"]["line_clicked"] == 1
    assert line.json()["summary"]["paid"] == 0
    assert line.json()["items"][0]["line_clicks"] == 2
    assert {stage["step"]: stage["reached"] for stage in line.json()["funnel"]}["line"] == 1
    assert [step["step"] for step in line.json()["funnel"]][2:4] == ["draw", "question"]
    visit = visits["line_friend", "draw_first"][0]
    assert http.get(f"/api/admin/tarot-journeys/{visit}?mode=h5_payment").status_code == 404
    detail = http.get(f"/api/admin/tarot-journeys/{visit}?mode=line_friend")
    assert detail.status_code == 200, detail.text
    assert detail.json()["visits"][0]["question"] == "未来感情会怎样？"
    assert len([e for e in detail.json()["timeline"] if e["event"] == "button:line_open"]) == 2
    excel = http.get("/api/admin/tarot-journeys/export?mode=line_friend&path=draw_first")
    assert excel.status_code == 200 and excel.content.startswith(b"PK")
    assert "spreadsheetml" in excel.headers["content-type"]
    login(http, "support-test")
    for tail in ("?mode=line_friend", "/export?mode=line_friend", f"/{visit}?mode=line_friend"):
        assert http.get("/api/admin/tarot-journeys" + tail).status_code == 403


@pytest.mark.parametrize("prefetched", [False, True])
def test_tarot_prepared_order_counts_as_pending_only_after_payment_click(admin, prefetched):
    http, app = admin
    login(http)
    origin = "https://fatehoro.top"
    visitor = uuid4().hex
    original_visit, returned_visit, measurement = uuid4(), uuid4(), uuid4()
    report_id = "MIRA-" + uuid4().hex.upper()
    start = round(time.time() * 1000) - 3000

    def post(session, names, timestamp, agent="Chrome/135.0 Mobile Safari/537.36", actor=visitor):
        events = [{"id": uuid4().hex, "event": name} for name in names]
        headers = {"X-Tarot-Visitor": actor, "Origin": origin, "User-Agent": agent}
        response = http.post(origin + "/api/tarot/activity", headers=headers, json={
            "session_id": str(session), "observations": events,
            "event_context": {event["id"]: {"measurement_id": str(measurement), "report_id": report_id,
                                           "timestamp_ms": timestamp + index, "page": "report"}
                              for index, event in enumerate(events) if event["event"] != "visit"},
        })
        assert response.status_code == 204, response.text

    def dashboard(conversion="all"):
        result = http.get("/api/admin/tarot-journeys", params={"mode": "h5_payment", "conversion": conversion})
        assert result.status_code == 200, result.text
        return result.json()

    post(original_visit, ["visit", "report_requested"], start)
    gateway, order = "https://api-prod.sunlands.com", "PREPARED-SYNTHETIC"
    reference = "012345678913"
    details = {"state": "CREATED", "paymentStatus": "NOT_CHECKED", "tarotPreparationOnly": True}
    if prefetched:
        details.pop("tarotPreparationOnly")
        details["tarotWallet"] = {"method": "FM_ANTOM_TRUEMONEY", "prefetched": True}
    with app.state.store.connect() as db:
        db.execute("""
            INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested)
            VALUES('prepared-synthetic','T48204',%s,'测试','general','universal','zh','[]',true)
        """, (report_id,))
        db.execute("""
            INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,sunlands_order,
                                           sunlands_gateway,sunlands_order_number)
            VALUES(%s,'prepared-synthetic','synthetic','sunlands:test',3200,%s,%s,%s)
        """, (reference, json.dumps(details), gateway, order))

    prepared = dashboard("prepared")
    assert prepared["payment_browsers"] == []
    assert prepared["items"][0]["payment_state"] == "prepared"
    assert not prepared["items"][0]["payment_clicked"]
    assert prepared["items"][0]["first_payment"] is None
    assert prepared["summary"]["pay_clicked"] == prepared["summary"]["paid"] == 0
    assert dashboard("pending")["total"] == 0

    post(returned_visit, ["visit", "button:payment_open", "button:payment_open"], start + 1000,
         "Mozilla/5.0 (iPhone) Instagram 355.0.0 Mobile Safari/604.1")
    first_click = (start + 1001) / 1000
    pending = dashboard("pending")
    assert pending["items"][0]["first_payment"] == first_click
    assert pending["items"][0]["payment_clicks"] == 0
    assert pending["items"][0]["visit_info"]["browser"] == "Chrome"
    assert pending["items"][0]["payment_browser"] == "Instagram 内置浏览器"
    assert pending["payment_browsers"] == [{"payment_browser": "Instagram 内置浏览器", "clicked": 1, "paid": 0}]
    assert pending["items"][0]["payment_state"] == "pending" and pending["items"][0]["payment_clicked"]
    assert pending["items"][0]["reference"] == reference
    assert pending["summary"]["pay_clicked"] == 1 and pending["summary"]["pay_clicked_paid"] == 0
    assert dashboard("prepared")["total"] == 0

    post(original_visit, ["button:payment_open"], start + 2000, "Mozilla/5.0 [FBAN/FBIOS;FBAV/501.0;]")
    details.update(paymentStatus="PAID", paidAt=time.time())
    with app.state.store.connect() as db:
        db.execute("UPDATE life_card_payments SET provider_order=%s,sunlands_order=%s WHERE reference=%s",
                   ("other/receipt", json.dumps(details), reference))
    unverified = dashboard()
    assert unverified["summary"]["paid"] == 0
    assert unverified["payment_browsers"] == pending["payment_browsers"]
    with app.state.store.connect() as db:
        db.execute("UPDATE life_card_payments SET provider_order=%s WHERE reference=%s", (f"{gateway}/{order}", reference))
    verified = dashboard()
    assert verified["payment_browsers"] == [{"payment_browser": "Instagram 内置浏览器", "clicked": 1, "paid": 1}]
    summary = verified["summary"]
    assert summary["pay_clicked"] == summary["pay_clicked_paid"] == summary["paid"] == 1
    assert summary["paid_amount"] == 3200
    # An earlier click reported by a different visitor cannot take over this report.
    post(uuid4(), ["visit", "button:payment_open"], start + 500, actor=uuid4().hex)
    other = dashboard()
    assert other["summary"]["pay_clicked"] == 2
    assert other["payment_browsers"] == verified["payment_browsers"]
    detail = http.get(f"/api/admin/tarot-journeys/{original_visit}?mode=h5_payment")
    assert detail.status_code == 200, detail.text
    original = detail.json()["visits"][0]
    assert original["first_payment"] == first_click and original["payment_browser"] == "Instagram 内置浏览器"
    assert original["payment_clicks"] == 1
    with app.state.store.connect() as db:
        db.execute("UPDATE tarot_activity SET context=context-'browser' WHERE session_id=%s AND event='button:payment_open'",
                   (returned_visit,))
    legacy = dashboard("paid")
    assert legacy["payment_browsers"] == [{"payment_browser": "历史未区分", "clicked": 1, "paid": 1}]
    assert legacy["items"][0]["first_payment"] == first_click


def test_tarot_pages_recover_missing_visit_without_duplicate_or_visitor_merge(admin):
    http, app = admin
    login(http)
    app.state.life_reports.card_payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    session, page = str(uuid4()), str(uuid4())
    now = round(time.time() * 1000)
    headers = {"X-Tarot-Visitor": uuid4().hex, "Origin": "https://testserver"}
    first = {"session_id": session, "observations": [{"id": page, "event": "guide", "active": True, "visible_ms": 324}],
             "event_context": {page: {"timestamp_ms": now, "checkpoint_ms": now, "page": "guide"}}}
    assert http.post("/api/tarot/activity", headers=headers, json=first).status_code == 204
    detail = "/api/admin/tarot-journeys/" + session + "?mode=h5_payment"
    assert http.get(detail).json()["visits"][0]["visible_ms"] == 324
    assert http.post("/api/tarot/activity", headers=headers, json={
        "session_id": session, "observations": [{"id": str(uuid4()), "event": "visit"}]}).status_code == 204
    first["observations"][0].update(id=str(uuid4()), visible_ms=10000)
    assert http.post("/api/tarot/activity", headers={**headers,"X-Tarot-Visitor":uuid4().hex}, json=first).status_code == 204
    assert http.get(detail).json()["visits"][0]["visible_ms"] == 324
    with app.state.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS n FROM tarot_activity WHERE session_id=%s AND event='visit'",
                          (session,)).fetchone()["n"] == 1


def test_tarot_generation_samples_and_order_diagnostics(admin):
    http, app = admin
    login(http)
    now = time.time() - 90
    sessions = [uuid4() for _ in range(5)]
    with app.state.store.connect() as db:
        def event(name, report, offset, session=None, measurement=None, **fields):
            db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,
                          conversion_mode,occurred_at,context) VALUES(%s,%s,%s,%s,%s,%s,'h5_payment',to_timestamp(%s),%s::jsonb)""",
                       (session if name == "session_opened" else uuid4(), "visitor" if session else "server", name,
                        session,measurement,report,now + offset,json.dumps(fields)))
        for i, report in enumerate(["MIRA-LIB", "MIRA-LIB", "MIRA-AI", "MIRA-FAILED", "MIRA-OLD"]):
            session, measurement = sessions[i], uuid4()
            event("session_opened", None, i, session, test=False)
            event("measurement_start", None, i + 1, session, measurement, path="draw_first")
            event("report_requested", report, i + 2, session, measurement)
            if i != 3:
                event("preview_visible", report, 40, session, measurement, duration_ms=1250)
            if i == 0:
                for n, action in enumerate(("button:payment_open","wallet_link_ready","wallet_navigation","wallet_returned")):
                    event(action, report, 42 + n, session, measurement)
            if i == 1:
                event("full_visible", report, 51, session, measurement)
        event("library_assembled", "MIRA-LIB", 9, phase="preview", duration_ms=20)
        event("report_response_succeeded", "MIRA-LIB", 10, phase="preview", duration_ms=85)
        event("generation_succeeded", "MIRA-AI", 15, phase="preview", duration_ms=800)
        event("generation_succeeded", "MIRA-FAILED", 12, phase="preview", duration_ms=3300)
        event("report_response_failed", "MIRA-FAILED", 25, phase="preview", code="upstream_unavailable")
        event("report_response_succeeded", "MIRA-OLD", 20, phase="preview")
        db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,
                      checkout_requested,paid_reading) VALUES('synthetic','T48203','MIRA-LIB','测试','general','universal',
                      'zh','[]',true,'{}')""")
        db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,provider_order,
                      sunlands_order,sunlands_gateway,sunlands_order_number)
                      VALUES('012345678912','synthetic','fixture','sunlands:fixture',3200,'test/123',%s,'test','123')""",
                   (json.dumps({"paymentStatus":"PAID","paidAt":now+49}),))
        for code in ("tarot_prose", "tarot_grounding"):
            uid = db.execute("""INSERT INTO report_model_usage(created,report_id,phase,stage,reading,provider,model,
                    prompt_tokens,completion_tokens,cached_tokens,usage_received,validated,error_code,duration_ms,request_id)
                    VALUES(%s,'MIRA-LIB','checkout','reading','tarot','fake','test',0,0,0,0,0,%s,810,'hidden') RETURNING id""",
                    (now+48,code)).fetchone()["id"]
        issue = {"field":"cards.1.interpretation","sentence":2,"type":"unsupported_fact"}
        event("model_attempt", "MIRA-LIB", 48, usage_id=uid, issues=[issue])
    url = "/api/admin/tarot-journeys"
    response = http.get(url + "?mode=h5_payment").json()
    metrics = response["summary"]
    assert (metrics["ready_reports"],metrics["timed_reports"],metrics["average_ms"]) == (3,2,410)
    assert (metrics["library_ms"],metrics["ai_ms"],metrics["waiting_ms"]) == (20,800,1250)
    assert all(metrics[key] == 1 for key in ("linked","navigated","returned","paid_orders","delivered_orders","seen_orders"))
    detail = http.get(f"{url}/{sessions[0]}?mode=h5_payment").json()
    assert detail["visits"][0]["response_ms"] == 85
    attempts = [e["context"] for e in detail["timeline"] if e["event"] == "model_attempt"]
    assert len(attempts) == 2 and attempts[0]["issues"] is None and attempts[1]["issues"] == [issue]
    assert "hidden" not in str(attempts)


def test_tarot_wallet_recovery_belongs_to_one_visitor_and_report(admin):
    http, app = admin
    login(http)
    url = "/api/admin/tarot-journeys"
    original, reopened, other, anonymous, testing, line = (uuid4() for _ in range(6))
    with app.state.store.connect() as db:
        def event(session, name, report=None, measurement=None, **context):
            visitor = {other: "other", anonymous: "anonymous"}.get(session, "owner")
            mode = "line_friend" if session == line else "h5_payment"
            db.execute("""
                INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,conversion_mode,context)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s::jsonb)
            """, (session if name == "session_opened" else uuid4(), visitor, name, session, measurement,
                  report, mode, json.dumps(context)))

        def trial(session, report, path):
            measurement = uuid4()
            event(session, "measurement_start", measurement=measurement, path=path)
            event(session, "report_requested", report, measurement)

        for session in (original, reopened, other, anonymous, testing, line):
            event(session, "session_opened", test=session == testing)
        trial(original, "MIRA-A", "draw_first")
        event(reopened, "wallet_returned", "MIRA-A")
        event(reopened, "wallet_returned", "MIRA-A")
        trial(reopened, "MIRA-B", "question_first")
        trial(other, "MIRA-A", "question_first")
        event(anonymous, "wallet_returned")
        trial(anonymous, "MIRA-C", "question_first")
        event(testing, "wallet_returned", "MIRA-B")
        event(line, "wallet_returned", "MIRA-B")

    dashboard = http.get(url + "?mode=h5_payment").json()
    metrics = dashboard["summary"]
    assert (metrics["visitors"], metrics["visits"], metrics["measurements"], metrics["returned"]) == (3, 4, 4, 1)
    assert metrics["paid_orders"] == metrics["pay_clicked"] == 0
    assert {p["path"]: p["returned"] for p in dashboard["paths"]} == {"draw_first": 1, "question_first": 0}
    returns = [s for s in dashboard["existing_stats"] if s["event"] == "wallet_returned"]
    assert [(s["people"], s["times"]) for s in returns] == [(1, 1)]
    rows = {(r["visit_id"], r["report_id"]): r for r in dashboard["items"]}
    assert rows[str(original), "MIRA-A"]["wallet_returned"] is True
    assert rows[str(original), "MIRA-A"]["returned_elsewhere"] is True
    original_detail = http.get(f"{url}/{original}?mode=h5_payment").json()
    assert original_detail["visits"][0]["returned_elsewhere"] is True
    assert not any(e["event"] == "wallet_returned" for e in original_detail["timeline"])
    assert rows[str(other), "MIRA-A"]["wallet_returned"] is False
    assert rows[str(anonymous), None]["return_only"] and rows[str(anonymous), None]["wallet_returned"] is None
    assert rows[str(anonymous), "MIRA-C"]["wallet_returned"] is False
    detail = http.get(f"{url}/{reopened}?mode=h5_payment").json()
    assert {(r["report_id"], r["return_only"], r["wallet_returned"]) for r in detail["visits"]} == {
        ("MIRA-A", True, True), ("MIRA-B", False, False)}
    assert [e["report_id"] for e in detail["timeline"] if e["event"] == "wallet_returned"] == ["MIRA-A"]
    for suffix, key in (("", "existing_stats"), (f"/{reopened}", "timeline")):
        filtered = http.get(url + suffix + "?mode=h5_payment&path=question_first").json()
        assert not any(e["event"] == "wallet_returned" for e in filtered[key])
    with ZipFile(BytesIO(http.get(url + "/export?mode=h5_payment").content)) as workbook:
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        headers, *values = [["".join(c.itertext()) for c in row] for row in sheet.iterfind(".//{*}row")]
        exported = [dict(zip(headers, row)) for row in values]
        assert sorted((r["报告编号"], r["返回"]) for r in exported) == sorted([
            ("MIRA-A", "是"), ("MIRA-A", "是"), ("MIRA-A", "否"), ("MIRA-B", "否"), ("MIRA-C", "否"), ("—", "—")])
        assert any(r["测算路径"] == "钱包返回（未关联报告）" for r in exported)
        assert sorted(r["钱包返回来源"] for r in exported if r["返回"] == "是") == sorted(["本次访问", "同访客其他访问"])

    # When the original report subsequently loads in this visit, merge only its own recovery row.
    with app.state.store.connect() as db:
        trial(reopened, "MIRA-A", "draw_first")
    refreshed = http.get(f"{url}/{reopened}?mode=h5_payment").json()
    assert len(refreshed["visits"]) == 2 and not any(r["return_only"] for r in refreshed["visits"])
    assert {r["report_id"]: r["wallet_returned"] for r in refreshed["visits"]} == {"MIRA-A": True, "MIRA-B": False}
    measured = next(r for r in refreshed["visits"] if r["report_id"] == "MIRA-A")
    assert measured["returned_elsewhere"] is False
    with app.state.store.connect() as db:
        event(reopened, "wallet_returned", "MIRA-A", measured["measurement_id"])
    both = http.get(f"{url}/{reopened}?mode=h5_payment").json()
    assert [e["report_id"] for e in both["timeline"] if e["event"] == "wallet_returned"] == ["MIRA-A"]


def test_tarot_verified_checkout_survives_missing_report_request(admin):
    http, app = admin
    login(http)
    url = "/api/admin/tarot-journeys"
    report, reference = "MIRA-LOST-REQUEST", "012345678931"
    mid, original, reopened = uuid4(), uuid4(), uuid4()

    def dashboard(**filters):
        result = http.get(url, params={"mode": "h5_payment", **filters})
        assert result.status_code == 200, result.text
        return result.json()

    def record(db, visit, name, **context):
        db.execute("""
            INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,
                                       conversion_mode,context,occurred_at)
            VALUES(%s,'owner',%s,%s,%s,%s,'h5_payment',%s::jsonb,
                   CURRENT_TIMESTAMP - %s * INTERVAL '1 day')
        """, (visit if name == "session_opened" else uuid4(), name, visit,
              None if name == "session_opened" else mid,
              None if name in ("session_opened", "measurement_start") else report,
              json.dumps(context), int(visit == original)))

    with app.state.store.connect() as db:
        record(db, original, "session_opened", test=False, attribution={"entry": "ad"})
        record(db, original, "measurement_start", path="question_first")
        record(db, original, "preview_visible")
        record(db, original, "button:payment_open", browser="Chrome")
        record(db, original, "wallet_link_ready")
        record(db, original, "full_visible")
        record(db, reopened, "session_opened", test=False, attribution={"entry": "direct"})
        record(db, reopened, "preview_visible")
        db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,
                                                 language,cards,checkout_requested,paid_reading)
                      VALUES('lost-request','T48203',%s,'测试','general','universal','zh','[]',true,'{}')""", (report,))
        db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,
                       provider_order,sunlands_order,sunlands_gateway,sunlands_order_number)
                      VALUES(%s,'lost-request','fixture','sunlands:fixture',3200,'test/123',%s,'test','123')""",
                   (reference, json.dumps({"paymentStatus": "PAID", "paidAt": time.time()})))

    for result in (dashboard(), dashboard(conversion="paid"), dashboard(source="ad"),
                   dashboard(period="yesterday", path="question_first")):
        summary = result["summary"]
        assert (summary["paid_orders"], summary["paid_amount"], summary["paid"]) == (1, 3200, 1)
        assert summary["pay_clicked_paid"] == summary["pay_clicked"] == 1
        assert summary["delivered_orders"] == summary["seen_orders"] == 1
        assert result["payment_browsers"] == [{"payment_browser": "Chrome", "clicked": 1, "paid": 1}]
        assert [r["visit_id"] for r in result["items"] if r["reference"]] == [str(original)]
        assert not any(e["event"] == "report_requested" for e in result["existing_stats"])
    assert dashboard(period="today")["summary"]["paid_orders"] == 0
    assert dashboard(period="today")["unattributed_payments"]["count"] == 0
    assert dashboard(source="direct")["summary"]["paid_orders"] == 0
    detail = http.get(f"{url}/{original}?mode=h5_payment").json()
    assert detail["visits"][0]["reference"] == reference
    assert sum(e["event"] == "payment_verified" for e in detail["timeline"]) == 1
    with ZipFile(BytesIO(http.get(url + "/export?mode=h5_payment&conversion=paid").content)) as workbook:
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        headers, values = [["".join(c.itertext()) for c in row] for row in sheet.iterfind(".//{*}row")]
        row = dict(zip(headers, values))
        assert (row["订单号"], row["报告编号"], float(row["到账泰铢"])) == (reference, report, 32)

    with app.state.store.connect() as db:
        # A later successful upload on reopening must not steal yesterday's conversion.
        record(db, reopened, "report_requested")
        db.execute("DELETE FROM tarot_activity WHERE event='button:payment_open'")
    no_click = dashboard()
    assert no_click["summary"]["paid_orders"] == 1
    assert dashboard(period="yesterday")["summary"]["paid_orders"] == 1
    assert no_click["summary"]["pay_clicked"] == no_click["summary"]["pay_clicked_paid"] == 0
    assert no_click["payment_browsers"] == []
    with app.state.store.connect() as db:
        db.execute("UPDATE life_card_payments SET provider_order='wrong/123' WHERE reference=%s", (reference,))
    unverified = dashboard()
    assert unverified["summary"]["paid_orders"] == unverified["unattributed_payments"]["count"] == 0


def test_tarot_unattributed_orders_do_not_create_conversions(admin):
    http, app = admin
    login(http)
    url = "/api/admin/tarot-journeys"

    def dashboard(**filters):
        result = http.get(url, params={"mode": "h5_payment", **filters})
        assert result.status_code == 200, result.text
        return result.json()

    with app.state.store.connect() as db:
        def order(i, status="PAID", **details):
            report = f"MIRA-UNKNOWN-{i}"
            db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,
                                                     language,cards,checkout_requested)
                          VALUES(%s,%s,%s,'测试','general','universal','zh','[]',true)""",
                       (report, f"T4820{i}", report))
            db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,
                           provider_order,sunlands_order,sunlands_gateway,sunlands_order_number)
                          VALUES(%s,%s,'fixture','sunlands:fixture',3200,%s,%s,'test',%s)""",
                       (f"01234567893{i}", report, f"test/{i}",
                        json.dumps(dict(paymentStatus=status, **details)), str(i)))
            return report

        def visit(report, event, *, test=False):
            key, visitor = uuid4(), uuid4().hex
            db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,conversion_mode,context)
                          VALUES(%s,%s,'session_opened',%s,'h5_payment',%s::jsonb)""",
                       (key, visitor, key, json.dumps({"test": test})))
            db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id)
                          VALUES(%s,%s,%s,%s,%s,%s)""", (uuid4(), visitor, event, key, uuid4(), report))

        order(1, paidAt=time.time())  # No browser data.
        conflict = order(2, paidAt=time.time())
        visit(conflict, "preview_visible")
        visit(conflict, "wallet_link_ready")
        visit(order(3), "wallet_returned")  # Receipt date is available, verification time is not.
        order(4, status="PENDING")
        visit(order(5), "preview_visible", test=True)
        order(6, paidAt=time.time() - 10 * 86400)
        visit(order(7, paidAt=time.time()), "full_visible")
        db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id)
                      SELECT %s,visitor_hash,'preview_visible',session_id,measurement_id,'MIRA-CONFLICT'
                      FROM tarot_activity WHERE report_id='MIRA-UNKNOWN-7'""", (uuid4(),))

    data = dashboard()
    assert data["summary"]["paid_orders"] == data["summary"]["paid_amount"] == data["summary"]["paid"] == 0
    assert data["summary"]["visits"] == 4
    assert all(r["reference"] is None for r in data["items"])
    unresolved = data["unattributed_payments"]
    assert (unresolved["count"], unresolved["amount"], unresolved["missing_paid_at"]) == (4, 12800, 1)
    assert sorted(unresolved["references"]) == ["012345678931", "012345678932", "012345678933", "012345678937"]
    paid = dashboard(conversion="paid")
    assert paid["total"] == 0 and paid["unattributed_payments"] == unresolved
    for filters in ({"source": "direct"}, {"device": "mobile"}, {"path": "draw_first"}, {"conversion": "pending"}):
        assert dashboard(**filters)["unattributed_payments"]["count"] == 0
    assert dashboard(exclude_test=False)["summary"]["paid_orders"] == 1
    assert "unattributed_payments" not in http.get(url + "?mode=line_friend").json()


@pytest.mark.parametrize("mode", ["h5_payment", "line_friend"])
def test_tarot_first_view_wait_excludes_reopens_across_filters(admin, mode):
    http, app = admin
    login(http)
    url = "/api/admin/tarot-journeys"
    first, again, measurement = uuid4(), uuid4(), uuid4()
    today = datetime.now(timezone(timedelta(hours=8))).replace(hour=0, minute=0, second=0, microsecond=0)

    def insert(db, session, when, event, *, visitor="owner", mid=measurement, report=None, **context):
        opening = event == "session_opened"
        db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,
                                                  conversion_mode,occurred_at,context)
                      VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb)""",
                   (session if opening else uuid4(), visitor, event, session, None if opening else mid,
                    report, mode, when, json.dumps(context)))

    def dashboard(**filters):
        response = http.get(url, params={"mode": mode, **filters})
        assert response.status_code == 200, response.text
        return response.json()

    with app.state.store.connect() as db:
        # The earlier display arrives late. A return must not become the first view under a date or source filter.
        insert(db, again, today, "session_opened", test=False, attribution={"entry": "direct"})
        insert(db, again, today, "preview_visible", report="MIRA-REOPEN", duration_ms=100)
        start = today - timedelta(minutes=5)
        insert(db, first, start, "session_opened", test=False, attribution={"entry": "ad"})
        insert(db, first, start, "measurement_start", path="question_first")
        insert(db, first, start + timedelta(seconds=4), "preview_visible", report="MIRA-REOPEN", duration_ms=4000)
        insert(db, first, start + timedelta(seconds=6), "preview_visible", report="MIRA-REOPEN", duration_ms=150)

    data = dashboard()
    summary = data["summary"]
    assert (summary["visits"], summary["measurements"], summary["waiting_ms"]) == (2, 1, 4000)
    assert data["paths"][0]["waiting_ms"] == 4000
    assert {r["visit_id"]: r["waiting_ms"] for r in data["items"]} == {str(first): 4000, str(again): None}
    assert next(e["times"] for e in data["existing_stats"] if e["event"] == "preview_visible") == 3
    for filters in ({"period": "today"}, {"source": "direct"}):
        repeat = dashboard(**filters)["summary"]
        assert (repeat["visits"], repeat["viewed"], repeat["measurements"], repeat["waiting_ms"]) == (1, 1, 0, None)
    detail = http.get(f"{url}/{again}", params={"mode": mode}).json()
    assert detail["visits"][0]["waiting_ms"] is None
    assert any(e["event"] == "preview_visible" for e in detail["timeline"])
    with ZipFile(BytesIO(http.get(url + "/export", params={"mode": mode, "sort": "oldest"}).content)) as workbook:
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        headers, original, reopen = [["".join(c.itertext()) for c in row] for row in sheet.iterfind(".//{*}row")]
        wait = headers.index("用户等待毫秒")
        assert (original[wait], reopen[wait]) == ("4000", "—")

    with app.state.store.connect() as db:
        # A second report and a separate browser have independent first views, even for equal durations.
        second, other = uuid4(), uuid4()
        insert(db, again, today, "draw_start", mid=second)
        insert(db, again, today, "preview_visible", mid=second, report="MIRA-TWO", duration_ms=1000)
        insert(db, other, today, "session_opened", visitor="other", test=False)
        insert(db, other, today, "measurement_start", visitor="other", path="draw_first")
        insert(db, other, today, "preview_visible", visitor="other", report="MIRA-REOPEN", duration_ms=1000)
    totals = dashboard()["summary"]
    assert (totals["measurements"], totals["waiting_ms"]) == (3, 2000)


def test_tarot_all_deck_buttons_are_last_actions(admin):
    http, app = admin
    login(http)
    origin = "https://testserver"
    payments = app.state.life_reports.card_payments
    payments.settings.tarot_checkout_enabled = True
    payments.tarot_return_pages[origin] = origin + "/tarot/"
    expected = {f"button:draw_card_{i}" for i in range(1, 23)}
    start = round(time.time() * 1000) - 3000
    for button in sorted(expected):
        mid = uuid4().hex
        events = [{"id": uuid4().hex, "event": name} for name in ("visit", "draw_start", button)]
        result = http.post("/api/tarot/activity", headers={"Origin": origin, "X-Tarot-Visitor": uuid4().hex},
                           json={"session_id": uuid4().hex, "observations": events,
                                 "event_context": {e["id"]: {"timestamp_ms": start + i, "measurement_id": mid}
                                                   for i, e in enumerate(events)}})
        assert result.status_code == 204, result.text
    url = "/api/admin/tarot-journeys?mode=h5_payment"
    first = http.get(url).json()
    rows = first["items"] + http.get(url + "&page=2").json()["items"]
    assert len(rows) == len(expected)
    assert {r["last_action"] for r in rows} == expected
    assert {r["last_action_at"] for r in rows} == {(start + 2) / 1000}
    assert {e["event"] for e in first["existing_stats"] if e["times"] == 1} >= expected


def test_tarot_paid_report_reopened_with_original_measurement(admin):
    http, app = admin
    login(http)
    url = "/api/admin/tarot-journeys"
    original, reopened, other, measurement = (uuid4() for _ in range(4))
    report = "MIRA-REOPENED"
    with app.state.store.connect() as db:
        def record(visit, name, report_id=None, mid=measurement, **context):
            db.execute("""
                INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,
                                           conversion_mode,context)
                VALUES(%s,%s,%s,%s,%s,%s,'h5_payment',%s::jsonb)
            """, (visit if name == "session_opened" else uuid4(), "other" if visit == other else "owner",
                  name, visit, mid, report_id, json.dumps(context)))

        record(original, "session_opened", mid=None, test=False)
        record(original, "measurement_start", path="draw_first")
        record(original, "report_requested", report)
        record(original, "preview_visible", report)
        record(original, "button:payment_open", report)
        record(reopened, "session_opened", mid=None, test=False)
        record(reopened, "wallet_returned", report)
        record(reopened, "wallet_returned", report)
        db.execute("UPDATE tarot_activity SET occurred_at=recorded_at - INTERVAL '1 day' WHERE session_id=%s",
                   (original,))
        db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,
                                                 language,cards,checkout_requested,paid_reading)
                      VALUES('synthetic','T48203',%s,'测试','general','universal','zh','[]',true,'{}')""", (report,))
        db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,
                       provider_order,sunlands_order,sunlands_gateway,sunlands_order_number)
                      VALUES('012345678912','synthetic','fixture','sunlands:fixture',3200,
                             'test/123','{"paymentStatus":"PAID"}','test','123')""")

    def dashboard(**filters):
        response = http.get(url, params={"mode": "h5_payment", **filters})
        assert response.status_code == 200, response.text
        return response.json()

    # A return can arrive before the report renders. Its report ID must still be retained.
    early = dashboard()
    assert next(r for r in early["items"] if r["visit_id"] == str(reopened))["report_id"] == report
    assert [s["times"] for s in early["existing_stats"] if s["event"] == "wallet_returned"] == [1]
    with app.state.store.connect() as db:
        record(reopened, "preview_visible", report)
    all_visits = dashboard()
    paid = dashboard(conversion="paid")
    assert all_visits["summary"]["visits"] == 2
    today = dashboard(period="today")["summary"]
    assert (today["visits"], today["measurements"], today["returned"]) == (1, 0, 1)
    for result in (all_visits, paid, dashboard(path="draw_first"), dashboard(period="yesterday", conversion="paid")):
        metrics = result["summary"]
        assert (metrics["measurements"], metrics["returned"], metrics["paid_orders"], metrics["paid_amount"]) == (1, 1, 1, 3200)
        assert [s["times"] for s in result["existing_stats"] if s["event"] == "wallet_returned"] == [1]
    assert paid["total"] == 1 and paid["items"][0]["visit_id"] == str(original)
    assert paid["items"][0]["returned_elsewhere"] is True
    for visit, expected in ((original, 0), (reopened, 1)):
        detail = http.get(f"{url}/{visit}?mode=h5_payment").json()
        assert len(detail["visits"]) == 1 and detail["visits"][0]["wallet_returned"] is True
        assert sum(e["event"] == "wallet_returned" for e in detail["timeline"]) == expected
    with ZipFile(BytesIO(http.get(url + "/export?mode=h5_payment&conversion=paid").content)) as workbook:
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        headers, values = [["".join(c.itertext()) for c in row] for row in sheet.iterfind(".//{*}row")]
        row = dict(zip(headers, values))
        assert (row["报告编号"], row["返回"], row["钱包返回来源"]) == (report, "是", "同访客其他访问")

    with app.state.store.connect() as db:
        record(reopened, "measurement_start", path="draw_first")  # Replayed with the original ID.
        record(reopened, "draw_complete", mid=uuid4())  # A new draw with a missing start event.
        record(other, "session_opened", mid=None, test=False)
        record(other, "measurement_start", path="draw_first")
        record(other, "report_requested", report)
    separate = dashboard()
    assert separate["summary"]["measurements"] == 3
    assert next(r for r in separate["items"] if r["visit_id"] == str(other))["wallet_returned"] is False


def test_tarot_report_display_resolves_clock_skew_without_hiding_retries(admin):
    http, app = admin
    login(http)
    session, measurement = uuid4(), uuid4()
    report = "MIRA-" + uuid4().hex.upper()
    start = time.time() - 30

    def record(*events):
        with app.state.store.connect() as db:
            db.cursor().executemany("""
                INSERT INTO tarot_activity(id,visitor_hash,event,session_id,measurement_id,report_id,
                                           conversion_mode,occurred_at,context)
                VALUES(%s,%s,%s,%s,%s,%s,'h5_payment',to_timestamp(%s),%s::jsonb)
            """, [(session if event == "session_opened" else uuid4(), "server" if server else "browser", event,
                   None if server else session, None if server or event == "session_opened" else measurement,
                   None if event == "session_opened" else report, start + offset,
                   json.dumps({"phase": "preview"} if server else {"test": False}))
                  for event, offset, server in events])

    def status():
        response = http.get(f"/api/admin/tarot-journeys/{session}?mode=h5_payment")
        assert response.status_code == 200, response.text
        return response.json()["visits"][0]["report_state"]

    record(("session_opened", 0, False), ("report_requested", 1, False),
           ("report_response_succeeded", 0.8, True), ("preview_visible", 1.1, False))
    assert status() == "ready"

    record(("report_requested", 2, False))
    assert status() == "generating"
    record(("report_client_error", 2.2, False))
    assert status() == "failed"

    record(("report_requested", 3, False), ("report_response_succeeded", 2.8, True), ("preview_visible", 3.1, False))
    assert status() == "ready"
    record(("report_response_failed", 3.2, True))
    assert status() == "failed"


def test_line_dashboard_reads_legacy_and_new_activity_from_its_own_database(admin):
    http, app = admin
    login(http)
    session, measurement = uuid4(), uuid4()
    start = datetime.now(timezone.utc) - timedelta(seconds=30)
    with isolated_database("20261208_tarot_frozen_reading") as line_url:
        line_store = Storage(line_url)
        app.state.h5_admin.tarot_line_store = line_store
        with line_store.connect() as db:
            legacy = [(uuid4(), "legacy-browser", event, start) for event in
                      ("visit", "visit", "reveal", "line_open_clicked")]
            db.cursor().executemany("""
                INSERT INTO tarot_activity (id,visitor_hash,event,recorded_at) VALUES (%s,%s,%s,%s)
            """, legacy)
            db.execute("""
                INSERT INTO tarot_activity (id,visitor_hash,event,session_id,conversion_mode,occurred_at,context)
                VALUES (%s,'new-browser','session_opened',%s,'line_friend',%s,%s::jsonb)
            """, (session, session, start, json.dumps({"test": False, "attribution": {"entry": "ad", "source": "fb"}})))
            for source, entry, internal in (("Facebook", "ad", False), ("IG", "ad", False),
                                            ("instagram", "organic", False), ("ig", "ad", True)):
                other = uuid4()
                db.execute("""
                    INSERT INTO tarot_activity (id,visitor_hash,event,session_id,conversion_mode,occurred_at,context)
                    VALUES (%s,'new-browser','session_opened',%s,'line_friend',%s,%s::jsonb)
                """, (other, other, start, json.dumps({"test": internal, "attribution": {"entry": entry, "source": source}})))
            events = ("measurement_start", "question_submitted", "draw_complete", "report_requested",
                      "preview_received", "preview_visible", "button:line_open")
            db.cursor().executemany("""
                INSERT INTO tarot_activity (id,visitor_hash,event,session_id,measurement_id,report_id,occurred_at,context)
                VALUES (%s,'new-browser',%s,%s,%s,'MIRA-SYNTHETIC',%s,%s::jsonb)
            """, [(uuid4(), event, session, measurement, start + timedelta(seconds=index + 1),
                   json.dumps({"path": "question_first"}) if event == "measurement_start" else None)
                  for index, event in enumerate(events)])

        url = "/api/admin/tarot-journeys"
        line = http.get(url, params={"mode": "line_friend", "source": "ad"})
        assert line.status_code == 200, line.text
        data = line.json()
        assert data["summary"]["visits"] == 3
        assert data["summary"]["visitors"] == data["summary"]["line_clicked"] == 1
        assert data["ad_platforms"] == [
            {"platform": "facebook", "visits": 2, "visitors": 1, "draws": 1, "drawn_visitors": 1,
             "reports": 1, "report_visitors": 1, "line_clicks": 1, "line_visitors": 1},
            {"platform": "instagram", "visits": 1, "visitors": 1, "draws": 0, "drawn_visitors": 0,
             "reports": 0, "report_visitors": 0, "line_clicks": 0, "line_visitors": 0},
        ]
        assert {step["step"]: step["reached"] for step in data["funnel"]}["line"] == 1
        assert {row["event"]: (row["people"], row["times"]) for row in data["line_history"]} == {
            "visit": (1, 2), "reveal": (1, 1), "line_open_clicked": (1, 1),
        }
        assert http.get(f"{url}/{session}?mode=line_friend").json()["visits"][0]["report_state"] == "ready"
        for platform in ("facebook", "instagram"):
            selected = http.get(url, params={"mode": "line_friend", "source": platform})
            assert selected.status_code == 200, selected.text
            row = next(row for row in data["ad_platforms"] if row["platform"] == platform)
            assert selected.json()["ad_platforms"] == [row]
            assert selected.json()["summary"]["visits"] == row["visits"]
            assert "line_history" not in selected.json()
        assert http.get(f"{url}/{session}?mode=line_friend&source=instagram").status_code == 404
        with_test = http.get(url, params={"mode": "line_friend", "source": "instagram", "exclude_test": "false"})
        assert with_test.json()["summary"]["visits"] == 2
        paid = http.get(url, params={"mode": "h5_payment"})
        assert paid.status_code == 200, paid.text
        assert paid.json()["summary"]["visits"] == 0 and "line_history" not in paid.json() and "ad_platforms" not in paid.json()


def test_tarot_domains_keep_their_analytics_mode_when_checkout_is_disabled(admin):
    http, app = admin
    payments = app.state.life_reports.card_payments
    h5 = "https://fatehoro.top"
    receipts = {"report_id": "MIRA-DISABLED-CHECKOUT", "request_key": uuid4().hex, "question": "测试",
                "language": "zh", "topic": "general", "spread_id": "universal",
                "cards": [{"id": index, "reversed": False} for index in range(3)]}
    assert not payments.settings.tarot_checkout_enabled
    assert http.post(h5 + "/api/tarot/payment", json={**receipts, "method": "FM_ANTOM_TRUEMONEY"}).status_code == 404
    assert http.post(h5 + "/api/tarot/receipts", json=receipts).status_code == 403
    for enabled in (False, True):
        payments.settings.tarot_checkout_enabled = enabled
        if enabled:
            payments.tarot_return_pages[h5] = h5 + "/tarot/"
        for host, mode in (("fatehoro.top", "h5_payment"), ("www.fatehoro.top", "h5_payment"),
                           ("fatespread.top", "line_friend"), ("www.fatespread.top", "line_friend")):
            origin = "https://" + host
            options = http.get(origin + "/api/tarot/payment").json()
            assert options["enabled"] == (enabled and origin == h5)
            if not enabled and mode == "h5_payment":
                assert options["reason"] == "checkout_disabled"
            if mode == "line_friend":
                assert options == {"enabled": False, "amount": 0}
            visit = uuid4()
            response = http.post(origin + "/api/tarot/activity", headers={"Origin": origin, "X-Tarot-Visitor": uuid4().hex},
                                 json={"session_id": visit.hex, "observations": [{"event": "visit", "id": uuid4().hex}]})
            assert response.status_code == 204, response.text
            with app.state.store.connect() as db:
                row = db.execute("SELECT conversion_mode FROM tarot_activity WHERE id=%s", (visit,)).fetchone()
            assert row["conversion_mode"] == mode


def test_tarot_activity_network_budget_is_separate_from_visitor_ids(admin, monkeypatch):
    from backend.app import main as backend_main

    http, app = admin
    monkeypatch.setattr(backend_main, "TAROT_ACTIVITY_NETWORK_LIMIT", 2)

    def visit(client):
        return client.post("/api/tarot/activity", headers={"X-Tarot-Visitor": uuid4().hex},
                           json={"observations": [{"id": uuid4().hex, "event": "visit"}]})

    assert visit(http).status_code == 204
    assert visit(http).status_code == 204
    limited = visit(http)
    assert limited.status_code == 429
    assert 1 <= int(limited.headers["Retry-After"]) <= 60
    assert http.get("/api/tarot/payment").status_code == 200
    independent = TestClient(app, base_url="https://testserver", client=("127.0.0.2", 50000))
    assert visit(independent).status_code == 204


def test_tarot_attribution_uses_ad_evidence_and_preserves_the_first_source(admin):
    http, app = admin
    login(http)
    cases = [
        ({"medium": "organic", "content": "โปรไฟล์", "click_tag": "fbclid"}, "organic"),
        ({"referrer_origin": "https://www.facebook.com", "click_tag": "fbclid"}, "organic"),
        ({"referrer_origin": "https://www.google.co.th"}, "organic"),
        ({"source": "facebook", "medium": "paid-social", "content": "variant-a"}, "ad"),
        ({"click_tag": "gclid"}, "ad"),
        ({}, "direct"),
        ({"campaign": "shared-link", "click_tag": "fbclid"}, "unknown"),
    ]
    visits = {}
    for raw, classification in cases:
        session = uuid4()
        headers = {"X-Tarot-Visitor": uuid4().hex}
        attribution = {"referrer_origin": "", **raw}
        for data in (attribution, {"referrer_origin": "", "medium": "cpc"}):
            response = http.post("/api/tarot/activity", headers=headers, json={
                "session_id": str(session), "attribution": data,
                "observations": [{"id": str(uuid4()), "event": "visit"}],
            })
            assert response.status_code == 204, response.text
        visits[session] = classification, attribution
    with app.state.store.connect() as db:
        rows = db.execute("SELECT id,context->'attribution' AS tags FROM tarot_activity "
                          "WHERE event='session_opened'").fetchall()
    assert len(rows) == len(cases)
    for row in rows:
        classification, original = visits[row["id"]]
        assert row["tags"]["entry"] == classification
        assert {key: row["tags"][key] for key in original} == original
    for source, expected in (("organic", 3), ("ad", 2), ("direct", 1), ("unknown", 1)):
        result = http.get("/api/admin/tarot-journeys", params={"mode": "line_friend", "source": source})
        assert result.status_code == 200, result.text
        assert result.json()["summary"]["visits"] == expected


def test_tarot_click_delivery_keeps_separate_visitor_quotas(admin):
    http, _ = admin
    session, visitor = uuid4().hex, uuid4().hex

    def post(*items):
        return http.post("/api/tarot/activity", headers={"X-Tarot-Visitor": visitor, "Origin": "https://testserver"},
                         json={"session_id": session, "observations": list(items)})

    visit = {"event": "visit", "id": uuid4().hex}
    click = {"event": "button:payment_open", "id": uuid4().hex}
    audit = {"event": "payment_click_audit", "id": uuid4().hex, "click_id": click["id"], "attempts": 1, "failures": 0}
    for _ in range(30):
        assert post(visit).status_code == 204
    assert post(visit, click).status_code == 429
    for _ in range(30):
        assert post(click).status_code == 204
    limited = post(click)
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) > 0
    assert post(audit, {**audit, "id": uuid4().hex, "click_id": uuid4().hex}).status_code == 204


def test_tarot_click_delivery_missing_visit_then_bad_referrer_recovers_source(admin):
    http, app = admin
    login(http)
    app.state.life_reports.card_payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    visitor, session = uuid4().hex, uuid4().hex
    headers = {"X-Tarot-Visitor": visitor, "Origin": "https://testserver"}

    def post(entry):
        response = http.post("/api/tarot/activity", headers=headers, json={
            "session_id": session, "observations": [entry],
            "attribution": {"medium": "cpc", "source": "ig", "referrer_origin": "https://my_ad.example"}})
        assert response.status_code == 204, response.text

    def delivery(**filters):
        response = http.get("/api/admin/tarot-journeys", params={"mode": "h5_payment", **filters})
        assert response.status_code == 200, response.text
        return response.json()["payment_delivery"]

    click = {"event": "button:payment_open", "id": uuid4().hex}
    post(click)
    post({"event": "payment_click_audit", "click_id": click["id"], "id": uuid4().hex, "attempts": 1, "failures": 0})
    first = delivery()
    assert first["unlinked"] == first["received"] == first["clicks"] == first["audited"] == 1
    assert delivery(source="unknown") == first
    assert delivery(source="ad")["clicks"] == delivery(path="draw_first")["clicks"] == 0
    post({"event": "visit", "id": uuid4().hex})
    assert delivery()["unlinked"] == delivery(source="unknown")["clicks"] == 0
    assert delivery()["clicks"] == delivery(source="ad")["clicks"] == 1
    with app.state.store.connect() as db:
        tags = db.execute("SELECT context->'attribution' AS tags FROM tarot_activity WHERE id=%s",
                          (session,)).fetchone()["tags"]
        assert tags["source"] == "ig" and tags["medium"] == "cpc" and "referrer_origin" not in tags


def test_tarot_click_delivery_counts_receipts_replays_and_missing_clicks(admin):
    http, app = admin
    login(http)
    app.state.life_reports.card_payments.settings.tarot_checkout_enabled = True
    app.state.life_reports.card_payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    visitor, session, measurement = (uuid4().hex for _ in range(3))
    now = int(time.time() * 1000)

    def send(entry, expected=204, **context):
        metadata = {"timestamp_ms": now, "measurement_id": measurement, "page": "report", **context}
        response = http.post("/api/tarot/activity", headers={"X-Tarot-Visitor": visitor, "Origin": "https://testserver"},
                             json={"session_id": session, "observations": [entry],
                                   "attribution": {"source": "ig", "medium": "cpc"},
                                   "event_context": {entry["id"]: metadata}})
        assert response.status_code == expected, response.text

    def delivery(source="ad"):
        response = http.get("/api/admin/tarot-journeys", params={"mode": "h5_payment", "source": source})
        assert response.status_code == 200, response.text
        return response.json()

    send({"event": "visit", "id": uuid4().hex})
    send({"event": "measurement_start", "path": "draw_first", "id": uuid4().hex})
    click = {"event": "button:payment_open", "id": uuid4().hex}
    audit = {"event": "payment_click_audit", "id": uuid4().hex, "click_id": click["id"], "attempts": 1, "failures": 0}
    script = dict(click_trigger="script", meta_event_ids=["ob3_plugin-set_123", "ob3_plugin-set_123"])
    send(audit, **script)
    send(click, 422, page="invalid", click_trigger="script")
    send({**audit, "failures": 1, "last_error": 422}, **script)
    failed = delivery()
    assert failed["summary"]["pay_clicked"] == 0
    assert failed["payment_delivery"] == dict(clicks=1, received=0, unconfirmed=1, audited=1, unlinked=0,
                                             failures=1, retries=0, recovered=0, script_clicks=1, browser_clicks=0,
                                             meta_linked=1, meta_multiple=0)
    send(click, **script)
    send(click, **script)
    send({**audit, "attempts": 2, "failures": 1, "last_error": 422}, **script)
    send(audit, click_trigger="script")  # A late first attempt cannot reset counters.
    send({**audit, "failures": 2, "last_error": 422}, 422)
    send({**audit, "id": click["id"]}, 422)
    send({"event": "button:payment_open", "id": uuid4().hex})  # Earlier clients have no audit.
    send({"event": "button:payment_open", "id": uuid4().hex}, 422, click_trigger="invalid")
    for invalid in (["https://example.com/report"], ["x" * 129], ["e"] * 6):
        send({"event": "button:payment_open", "id": uuid4().hex}, 422, meta_event_ids=invalid)
    send({"event": "button:payment_open", "id": uuid4().hex}, click_trigger="browser", meta_event_ids=["atc_1", "atc_2"])
    result = delivery()
    assert result["payment_delivery"] == dict(clicks=3, received=3, unconfirmed=0, audited=1, unlinked=0,
                                             failures=1, retries=1, recovered=1, script_clicks=1, browser_clicks=1,
                                             meta_linked=2, meta_multiple=1)
    detail = http.get(f"/api/admin/tarot-journeys/{session}?mode=h5_payment").json()
    linked = next(e for e in detail["timeline"] if e.get("click_id", "") and e["click_id"].replace("-", "") == click["id"])
    assert linked["context"]["meta_event_ids"] == ["ob3_plugin-set_123"]
    assert result["summary"]["pay_clicked"] == 1
    assert result["summary"]["paid"] == 0
    assert delivery("organic")["payment_delivery"]["clicks"] == 0
    # The independent record can arrive before every other observation for a measurement.
    send({**audit, "id": uuid4().hex, "click_id": uuid4().hex}, measurement_id=uuid4().hex)
    orphan = delivery()
    assert orphan["summary"]["measurements"] == result["summary"]["measurements"] == 1
    assert orphan["payment_delivery"]["unconfirmed"] == 1
    with app.state.store.connect() as db:
        assert db.execute("SELECT context->>'click_trigger' AS trigger FROM tarot_activity WHERE id=%s",
                          (click["id"],)).fetchone()["trigger"] == "script"
        row = db.execute("SELECT context FROM tarot_activity WHERE id=%s", (audit["id"],)).fetchone()
        assert row["context"]["last_error"] == 422
        assert row["context"]["attempts"] == 2


def test_tarot_checkpoints_correct_loss_without_becoming_user_actions(admin):
    http, app = admin
    login(http)
    payments = app.state.life_reports.card_payments
    payments.settings.tarot_checkout_enabled = True
    payments.tarot_return_pages["https://testserver"] = "https://testserver/tarot/"
    origin = "https://testserver"
    session, measurement, page = uuid4(), uuid4(), uuid4()
    report = "MIRA-" + uuid4().hex.upper()
    visitor = uuid4().hex
    now = round(time.time() * 1000)
    started = now - 41 * 60000
    params = {"mode": "h5_payment", "path": "draw_first"}

    def post(entries):
        response = http.post(origin + "/api/tarot/activity", headers={"X-Tarot-Visitor": visitor, "Origin": origin},
                             json={"session_id": str(session), "observations": [entry for entry, _ in entries],
                                   "event_context": {entry["id"]: context for entry, context in entries}})
        assert response.status_code == 204, response.text

    def event(name, timestamp, *, event_id=None, checkpoint=None, **fields):
        context = {"timestamp_ms": timestamp, "measurement_id": str(measurement),
                   "report_id": report, "page": "report"}
        if checkpoint is not None:
            context["checkpoint_ms"] = checkpoint
        return {"id": str(event_id or uuid4()), "event": name, **fields}, context

    def detail():
        result = http.get(f"/api/admin/tarot-journeys/{session}", params=params)
        assert result.status_code == 200, result.text
        return result.json()["visits"][0], result.json()["timeline"]

    def lost_at_view():
        response = http.get("/api/admin/tarot-journeys", params=params)
        assert response.status_code == 200, response.text
        return next(row["lost"] for row in response.json()["funnel"] if row["step"] == "view")

    post([event("visit", started - 1), event("measurement_start", started, path="draw_first"),
          event("draw_complete", started + 1), event("question_skipped", started + 2),
          event("report_requested", started + 3),
          event("preview_visible", started + 5, duration_ms=5, report_id=report),
          event("report", started + 5, event_id=page, checkpoint=started + 10, visible_ms=3000, active=False)])
    with app.state.store.connect() as db:
        db.execute("INSERT INTO tarot_activity(id,visitor_hash,event,report_id,occurred_at,context) "
                   "VALUES(%s,'server','generation_succeeded',%s,to_timestamp(%s),%s::jsonb)",
                   (uuid4(), report, (started + 4) / 1000, json.dumps({"phase": "preview", "duration_ms": 5})))
        db.execute("INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested) "
                   "VALUES('visibility-receipt','T48500',%s,'测试','general','universal','zh','[]',true)", (report,))
        db.execute("INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,sunlands_order) "
                   "VALUES('012345678910','visibility-receipt','synthetic','sunlands:test',3200,%s)",
                   (json.dumps({"paymentStatus": "PENDING", "paymentChecks": [
                       {"source": "reconciliation", "status": "PENDING", "checkedAt": now / 1000}]}),))
    row, timeline = detail()
    assert row["visit_state"] == "lost" and row["lost_after"] == "view"
    assert row["last_action"] == "preview_visible" and lost_at_view() == 1
    assert timeline[-1]["event"] == "payment_check" and timeline[-1]["context"]["source"] == "reconciliation"
    assert row["last_action_at"] == (started + 5) / 1000
    assert row["visible_ms"] == 3000

    post([event("report", started + 5, event_id=page, checkpoint=now - 500, visible_ms=18000, active=True)])
    post([event("report", started + 5, event_id=page, checkpoint=now - 1000, visible_ms=10000, active=False)])
    row, _ = detail()
    assert row["visit_state"] == "reading" and row["lost_after"] is None and lost_at_view() == 0
    assert row["visible_ms"] == 18000 and row["last_action"] == "preview_visible"
    post([event("report", started + 5, event_id=page, checkpoint=now - 250, visible_ms=18000, active=False)])
    assert detail()[0]["visit_state"] == "away"
    post([event("report", started + 5, event_id=page, checkpoint=now, visible_ms=18000, active=True)])
    assert detail()[0]["visit_state"] == "reading"

    clicks = [event("button:payment_open", now + ms) for ms in (2, 3)]
    post(clicks)
    post(clicks)
    row, _ = detail()
    assert row["last_action"] == "button:payment_open"
    assert row["first_payment"] == (now + 2) / 1000
    assert row["payment_clicks"] == 2 and row["payment_state"] == "pending" and row["paid_amount"] is None
    with app.state.store.connect() as db:
        assert db.execute("SELECT event,visible_ms,context->>'active' AS active FROM tarot_activity WHERE id=%s", (page,)).fetchone() == {
            "event": "report", "visible_ms": 18000, "active": "true",
        }
        assert db.execute("SELECT COUNT(*) AS total FROM tarot_activity WHERE session_id=%s AND event='button:payment_open'",
                          (session,)).fetchone()["total"] == row["payment_clicks"]
