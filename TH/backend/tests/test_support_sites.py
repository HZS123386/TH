"""One authenticated support console, four independent PostgreSQL schemas, no remote services."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json

from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
import pytest

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.tests.postgres_fixture import isolated_database

SITES = ("t32", "t59", "line", "mira")
LOOKUP = "/api/admin/line-contacts/tarot-lookup"
STATUS = "/api/admin/line-contacts/tarot-status"
ORIGIN = "http://127.0.0.1"
PASSWORD = "offline-support-test"


def support_settings(urls):
    hashed = password_hash(PASSWORD)
    return Settings(database_url=urls["t32"], admin_tarot_support_urls={s: urls[s] for s in SITES[1:]},
                    admin_username="manager", admin_password_hash=hashed, report_support_username="operator",
                    report_support_password_hash=hashed, tarot_meta_pixel_id="")


def seed(store, site, code, reference=None, state="paid"):
    story = {"source": "word", "language": "zh", "summary": "offline " + site,
             "cards": [{"id": 0, "reversed": False, "meaning": "示例", "interpretation": "离线解读"}]}
    with store.connect() as db:
        db.execute("""INSERT INTO tarot_receipts
            (request_hash,claim_code,report_id,question,topic,spread_id,language,cards,checkout_requested,paid_reading)
            VALUES (%s,%s,%s,%s,'general','single','zh',%s,%s,%s)""",
                   (code, code, "MIRA-" + code, "offline " + site, Jsonb([{"id": 0, "reversed": False}]), bool(reference),
                    Jsonb(story) if reference and state in ("paid", "mismatch") else None))
        if not reference:
            return
        paid = state in ("paid", "waiting")
        details = {"state": "CREATED", "paymentStatus": "PAID" if paid else "UNPAID"}
        if state == "review":
            details.update(state="UNKNOWN", createdAt=123, tarotPaymentReview={"bankOrderNumbers": ["123"], "private": "omit"})
        db.execute("""INSERT INTO life_card_payments (reference,network,merchant,amount,tarot_receipt_hash,
            sunlands_gateway,sunlands_order_number,provider_order,sunlands_order)
            VALUES (%s,'offline','fixture',%s,%s,'offline',%s,%s,%s)""",
                   (reference, 5900 if site == "t59" else 3200, code, reference,
                    "offline/" + reference if paid or state == "mismatch" else None, json.dumps(details)))


@pytest.fixture(scope="module")
def databases():
    with ExitStack() as stack:
        urls = {key: stack.enter_context(isolated_database()) for key in SITES}
        for index, site in enumerate(SITES):
            seed(Storage(urls[site]), site, f"T1000{index}", None if site == "line" else f"12345678900{index}")
        yield urls


@pytest.fixture
def sites(databases):
    # Each scenario owns its session, connection pools and rate limits.
    app = create_app(support_settings(databases))
    return app, app.state.h5_admin.receipt_stores


@pytest.fixture
def client(sites):
    with TestClient(sites[0], base_url=ORIGIN) as http:
        yield http


def login(http, user="operator"):
    result = http.post("/api/admin/login", headers={"X-Admin-Request": "1", "Origin": ORIGIN},
                       json={"username": user, "password": PASSWORD})
    assert result.status_code == 200
    assert set(result.json()["receipt_sites"]) == set(SITES)
    assert http.get("/api/admin/session").json()["receipt_sites"] == result.json()["receipt_sites"]
    http.headers.update({"Origin": ORIGIN, "X-CSRF-Token": result.json()["csrf"]})


@pytest.mark.parametrize("index,site", enumerate(SITES))
def test_lookup_and_fulfillment(client, sites, index, site):
    login(client)
    code = f"T1000{index}"
    row = client.post(LOOKUP, json={"code": code}).json()
    assert row["site"] == site and row["question"] == "offline " + site
    if site != "line":
        order = client.post(LOOKUP, json={"code": f"12345678900{index}"}).json()
        assert order == row and "attempts" not in row["payment"] and not row["can_check_payment"]
        assert row["payment"]["state"] == "paid"
    else:
        assert "payment" not in row
    action = {"site": site, "code": code, "action": "mark_sent"}
    assert client.post(STATUS, json=action).status_code == 409
    accepted = client.post(STATUS, json={**action, "action": "accept"}).json()
    assert accepted["accepted_at"] and accepted["sent_at"] is None
    sent = client.post(STATUS, json=action).json()
    assert sent["sent_at"] >= sent["accepted_at"]
    assert client.post(STATUS, json=action).json() == sent
    assert client.post(LOOKUP, json={"code": code, "site": site}).json()["sent_at"] == sent["sent_at"]
    for source, store in sites[1].items():
        with store.connect() as db:
            events = db.execute("SELECT action FROM admin_audit WHERE report_id=%s AND actor='operator'", (code,)).fetchall()
            actions = [event["action"] for event in events]
            if site == source:
                assert actions.count("tarot_receipt_accept") == actions.count("tarot_receipt_mark_sent") == 1
            else:
                assert not actions


def test_collision_explicit_site_and_concurrent_delivery(client, sites):
    stores = sites[1]
    for site in ("t32", "t59"):
        seed(stores[site], site, "T20001", "123456789099")
    login(client)
    for code in ("T20001", "123456789099"):
        response = client.post(LOOKUP, json={"code": code})
        assert response.status_code == 409 and response.json()["code"] == "admin_tarot_receipt_ambiguous"
        assert client.post(LOOKUP, json={"code": code, "site": "t59"}).json()["payment"]["amount"] == 5900
    payload = {"code": "T20001", "action": "accept"}
    assert client.post(STATUS, json=payload).status_code == 422
    assert client.post(STATUS, json={**payload, "site": "line"}).status_code == 404
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: client.post(STATUS, json={**payload, "site": "t59"}), range(2)))
    assert all(r.status_code == 200 for r in responses)
    assert responses[0].json() == responses[1].json()
    assert client.post(LOOKUP, json={"code": "T20001", "site": "t32"}).json()["accepted_at"] is None
    with stores["t59"].connect() as db:
        assert db.execute("SELECT count(*) AS n FROM admin_audit WHERE action='tarot_receipt_accept' AND report_id='T20001'").fetchone()["n"] == 1


def test_missing_site_is_not_a_miss(client, sites):
    login(client)
    with sites[1]["line"].connect() as db:
        db.execute("ALTER TABLE alembic_version RENAME TO offline_version")
    try:
        for code in ("T10000", "T90000"):
            assert client.post(LOOKUP, json={"code": code}).status_code == 503
        assert client.post(LOOKUP, json={"code": "T10000", "site": "t32"}).status_code == 200
        assert client.post(STATUS, json={"code": "T10002", "site": "line", "action": "accept"}).status_code == 503
    finally:
        with sites[1]["line"].connect() as db:
            db.execute("ALTER TABLE offline_version RENAME TO alembic_version")
    assert client.post(LOOKUP, json={"code": "T90000"}).status_code == 404


def test_auth_and_unverified_orders(client, sites):
    assert client.post(LOOKUP, json={"code": "T10002"}).status_code == 401
    login(client)
    assert client.post(LOOKUP, json={"code": "T10002"}, headers={"X-CSRF-Token": "bad"}).status_code == 403
    assert client.post(STATUS, json={"code": "T10002", "site": "line", "action": "accept"},
                       headers={"Origin": "https://other.invalid"}).status_code == 403
    assert client.get("/api/admin/tarot-activity").status_code == 403
    assert client.post(LOOKUP, json={"code": "T10002", "site": "astrology"}).status_code == 422
    for i, state in enumerate(("pending", "review", "mismatch")):
        code, reference = f"T3000{i}", f"88888888888{i}"
        seed(sites[1]["mira"], "mira", code, reference, state)
        row = client.post(LOOKUP, json={"code": reference}).json()
        assert row["site"] == "mira" and row["payment"]["state"] != "paid" and "question" not in row
        if state == "review":
            assert row["payment"]["settlement_review"] == {"bankOrderNumbers": ["123"]}
        assert client.post(LOOKUP, json={"code": code}).status_code == 404
        assert client.post(STATUS, json={"code": code, "site": "mira", "action": "accept"}).status_code == 404
        assert client.post(LOOKUP, json={"code": reference, "site": "mira", "check_payment": True}).status_code == 409


def test_review_and_diagnostics_stay_in_selected_database(client, sites):
    login(client, "manager")
    stores = sites[1]
    seed(stores["t59"], "t59", "T40001", "444444444444", "waiting")
    for site in ("t32", "t59"):
        with stores[site].connect() as db:
            db.execute("""INSERT INTO report_model_usage (created,report_id,phase,stage,reading,provider,model,
                prompt_tokens,completion_tokens,cached_tokens,usage_received,validated)
                VALUES (1,'MIRA-T40001','test',%s,'tarot','offline','mock',0,0,0,0,1)""", (site,))
    query = {"code": "444444444444"}
    response = client.post(LOOKUP, json=query)
    assert response.status_code == 200
    payment = response.json()["payment"]
    assert payment["state"] == "paid_waiting_report" and payment["report_resolution"] == "manual_review"
    assert [x["stage"] for x in payment["attempts"]] == ["t59"]
    review = {"site": "t59", "code": "T40001", "action": "refund_review", "note": "offline case"}
    assert client.post(STATUS, json=review).status_code == 200
    assert client.post(LOOKUP, json=query).json()["payment"]["report_resolution"] == "refund_review"
    with stores["t32"].connect() as db:
        assert not db.execute("SELECT 1 FROM admin_audit WHERE report_id='T40001'").fetchone()


def test_support_rejects_untrusted_or_shared_databases():
    primary = "postgresql://127.0.0.1:55732/fate_local_tarot"
    urls = {s: f"postgresql://fate_local_{s}_support@127.0.0.1:55732/fate_local_{s}" for s in SITES[1:]}
    for invalid in (primary, urls["t59"], urls["line"].replace("127.0.0.1", "outside.invalid"),
                    urls["line"] + "?hostaddr=192.0.2.2", urls["line"].replace("55732", "55733")):
        with pytest.raises(RuntimeError):
            Settings(database_url=primary, admin_tarot_support_urls={**urls, "line": invalid})
    with pytest.raises(RuntimeError):
        Settings(database_url=primary, admin_tarot_support_urls={"line": urls["line"]})
    with pytest.raises(RuntimeError):
        Settings(database_url=primary, admin_tarot_support_urls=urls, app_env="production")
