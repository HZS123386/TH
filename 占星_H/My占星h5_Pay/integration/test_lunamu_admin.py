from unittest.mock import AsyncMock, Mock
from uuid import uuid4
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.main import create_app
from h5_admin import lunamu_admin
from h5_admin.service import COOKIE, H5Admin, admin_router, archived_document
from backend.app.landing_features import VisitInput, record_visit
from backend.app.storage import Storage


def test_visibility_markers_follow_observed_events_without_changing_the_funnel(postgres_url, monkeypatch):
    now = datetime.now(timezone.utc)
    monkeypatch.setattr("h5_admin.service.VISIT_FUNNEL_START", now - timedelta(days=1))
    store = Storage(postgres_url)
    admin = H5Admin(store, None, None)

    def visit(rows, tagged=True):
        visit_id, page_id = str(uuid4()), str(uuid4())
        events = [{"sequence": idx, "page_view_id": page_id, "page": "welcome", "state": state,
                   "kind": kind, "action": action, "occurred_at": now.timestamp() - 20 + offset, "visible_ms": 0}
                  for idx, (state, kind, action, offset) in enumerate(rows, 1)]
        body = VisitInput(id=visit_id, source="fb" if tagged else "", campaign="example" if tagged else "",
                          events=list(reversed(events)))
        with store.connect() as db:
            record_visit(db, body, "test:" + visit_id)
            record_visit(db, body, "test:" + visit_id)
        return visit_id

    hidden = ("hidden", "action", "view", 0)
    visible = ("visible", "action", "view", 0)
    quick = ("pagehide", "state", "view", 0.111)
    expected = {
        visit([hidden]): ["initial_hidden"],
        visit([hidden, quick]): ["initial_hidden", "quick_exit"],
        visit([("hidden", "action", "browser_prerender", 0), hidden, ("visible", "state", "view", 3)]): ["prerendered"],
        visit([visible, ("hidden", "state", "view", 4), ("visible", "state", "view", 8)]): ["backgrounded"],
        visit([visible, ("hidden", "state", "view", 0.5), ("pagehide", "state", "view", 2)]): ["quick_exit"],
        visit([hidden, quick], tagged=False): ["initial_hidden", "quick_exit"],
        visit([hidden, ("pagehide", "state", "view", 2.01)], tagged=False): ["initial_hidden"],
    }
    # A freshly hidden page may still produce pagehide. Keep this check independent of test runtime.
    for age, markers in ((-60, []), (15, ["backgrounded"])):
        visit_id = visit([visible, ("hidden", "state", "view", 1)], tagged=False)
        with store.connect() as db:
            db.execute("UPDATE landing_visit_activity SET received_at = EXTRACT(EPOCH FROM now()) - %s "
                       "WHERE visit_id = %s AND state = 'hidden'", (age, visit_id))
        expected[visit_id] = markers
    rows = admin.records("visits", 30, "", "", "", 1, 25)["items"]
    assert {row["id"]: row["visibility_markers"] for row in rows} == expected
    for visit_id, markers in expected.items():
        assert admin.visit_detail(visit_id, 1)["visit"]["visibility_markers"] == markers
    for summary in (True, False):
        totals = admin.visit_funnel(30, ad_summary=summary, include_visibility=True)
        assert totals.pop("visibility_markers") == {"prerendered": 1, "initial_hidden": 2, "quick_exit": 2, "backgrounded": 1}
        assert totals["entry_visits"] == 3
        assert totals == admin.visit_funnel(30, ad_summary=summary)


def test_local_pay_menu_session_and_roles(postgres_url, monkeypatch):
    monkeypatch.delenv("ADMIN_ZX_PAY_HOST", raising=False)
    password = "isolated-admin-test"
    hashed = password_hash(password)
    app = create_app(Settings(database_url=postgres_url, admin_username="operator", admin_password_hash=hashed,
                              report_support_username="support", report_support_password_hash=hashed))
    root = "/api/admin/zxpay"
    with TestClient(app) as client:
        web = client.get("/admin/admin.js").text
        assert "占星2.0（pay）" in web and "views['h5-payment']" in web
        assert client.get(root + "/overview").status_code == 401
        assert client.get(root + "/h5-payment").status_code == 401
        assert client.get(root + "/h5-payment/export").status_code == 401
        for username in ("operator", "support"):
            login = client.post("/api/admin/login", headers={"X-Admin-Request": "1"},
                                json={"username": username, "password": password})
            assert login.status_code == 200
            session = client.get("/api/admin/session").json()
            assert session == login.json()
            assert session["zxpay_project"] and session["standalone_project"] == "zxpay"
            assert "zx_project" not in session
            assert client.get(root + "/line-contacts").status_code == 200
            for path in ("/overview", "/records/orders", "/line-friends", "/line-friends/export",
                         "/h5-payment", "/h5-payment/export"):
                assert client.get(root + path).status_code == (200 if username == "operator" else 403)
            assert client.get("/api/admin/zx/overview").status_code == 404
            assert client.post("/api/admin/logout", headers={"X-CSRF-Token": session["csrf"]}).status_code == 200
            assert client.get(root + "/line-contacts").status_code == 401


def test_shared_workspace_permissions_and_data_source(monkeypatch):
    # The free and paid projects can have different reports with the same id.
    host = "workspace.test"
    monkeypatch.setenv("ADMIN_ZX_PAY_HOST", host)
    reports = Mock()
    service = H5Admin(Mock(), Mock(), reports)
    service.detail = Mock(side_effect=lambda key: {"project": "zxpay"} if key == "same-id" else missing())
    service.line_contacts = Mock(return_value={"items": ["zxpay-only"]})
    service.line_contact_report = Mock(return_value={"project": "zxpay", "access": "full"})
    service.line_delivery_action = AsyncMock(return_value={"ok": True})
    service.action = AsyncMock(return_value={"code": "payment_pending"})
    sessions = {"a" * 43: "admin", "s" * 43: "report_support", "f" * 43: "admin"}

    def missing():
        raise HTTPException(404, "life_report_not_found")

    def authority(request):
        assert request.method == "GET" and request.url.path == "/api/admin/session"
        assert request.url == httpx.URL("https://astro-life-gateway/api/admin/session")
        assert request.headers["host"] == request.extensions["sni_hostname"] == host
        assert request.headers["cookie"].startswith(COOKIE + "=") and ";" not in request.headers["cookie"]
        token = request.headers["cookie"].split("=", 1)[1]
        role = sessions.get(token)
        if not role:
            return httpx.Response(401)
        return httpx.Response(200, json={"username": role, "role": role, "csrf": "central-csrf",
                                         "zx_project": True, "zxpay_project": token != "f" * 43})

    real_client = httpx.Client
    app = FastAPI()
    app.include_router(admin_router(service))
    with TestClient(app, base_url="https://" + host) as client:
        monkeypatch.setattr(lunamu_admin.httpx, "Client",
                            lambda **kwargs: real_client(transport=httpx.MockTransport(authority), **kwargs))
        root = "/api/admin/zxpay"
        assert client.get(root + "/reports/same-id").status_code == 401
        client.cookies.set(COOKIE, "f" * 43)
        assert client.get(root + "/reports/same-id").status_code == 403
        client.cookies.set(COOKIE, "a" * 43)
        client.cookies.set("unrelated", "do-not-forward")
        assert client.get("/api/admin/zx/reports/same-id").status_code == 404
        assert client.get(root + "/reports/same-id").json() == {"project": "zxpay"}
        assert client.get(root + "/reports/main-only").status_code == 404
        assert client.get(root + "/reports/same-id", headers={"Host": "wrong.test"}).status_code == 404
        assert client.get(root + "/tarot-activity").status_code == 404
        assert client.post(root + "/login").status_code == 404
        csrf = {"X-CSRF-Token": "central-csrf"}
        check = root + "/reports/same-id/actions"
        action = {"request_id": str(uuid4()), "action": "check_payment", "note": "核验本项目订单"}
        assert client.post(check, json=action, headers=csrf).json() == {"code": "payment_pending"}
        client.cookies.set(COOKIE, "s" * 43)
        assert client.get(root + "/reports/same-id").status_code == 403
        assert client.post(check, json=action, headers=csrf).status_code == 403
        service.action.assert_awaited_once()
        assert client.get(root + "/line-contacts").json() == {"items": ["zxpay-only"]}
        delivery = root + "/line-contacts/same-id/report"
        assert client.post(delivery).status_code == 403
        assert client.post(delivery, headers={**csrf, "Origin": "https://other.test"}).status_code == 403
        assert client.post(delivery, headers=csrf).json() == {"project": "zxpay", "access": "full"}
        actions = root + "/line-contacts/same-id/actions"
        assert client.post(actions, json={"action": "confirm"}).status_code == 403
        assert client.post(actions, json={"action": "confirm"}, headers=csrf).json() == {"ok": True}
        service.line_delivery_action.assert_awaited_once_with("same-id", "confirm", "report_support")
        sessions.clear()
        assert client.get(root + "/line-contacts").status_code == 401
        assert service.line_contact_report.call_count == 1


def test_shared_session_gateway_failure_does_not_grant_access_or_follow_redirects(monkeypatch):
    host = "workspace.test"
    monkeypatch.setenv("ADMIN_ZX_PAY_HOST", host)
    service = H5Admin(Mock(), Mock(), Mock())
    service.overview = Mock()
    app = FastAPI()
    app.include_router(admin_router(service))
    requests = []

    def authority(request):
        requests.append(str(request.url))
        if len(requests) == 1:
            return httpx.Response(302, headers={"Location": "https://other.test/"})
        raise httpx.ConnectError("gateway unavailable", request=request)

    real_client = httpx.Client
    with TestClient(app, base_url="https://" + host) as client:
        monkeypatch.setattr(lunamu_admin.httpx, "Client",
                            lambda **kwargs: real_client(transport=httpx.MockTransport(authority), **kwargs))
        client.cookies.set(COOKIE, "z" * 43)
        for _ in range(2):
            assert client.get("/api/admin/zxpay/overview").status_code == 503
        assert requests == ["https://astro-life-gateway/api/admin/session"] * 2
        service.overview.assert_not_called()


def test_archived_preview_keeps_prose_without_live_generation_fields():
    natal = {"preview": [{"key": "chart_overview", "paragraphs": ["已经保存的开场"]}]}
    report = {"format": "roxy-natal", "preview_state": "ready", "natal": natal,
              "preview_generation_progress": {"sections": [{"key": "lunamu_portrait", "percent": 100}]}}
    result = archived_document(report)
    assert result["natal"] == natal
    assert "preview_generation_progress" not in result
