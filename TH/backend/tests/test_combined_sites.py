"""Combined H5 and Tarot routing with local PostgreSQL fixtures only."""
from contextlib import ExitStack
from dataclasses import replace

from fastapi.testclient import TestClient
import pytest

from backend.app.config import Settings, TAROT_NOTIFY_PATH
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.tests.postgres_fixture import isolated_database
from backend.tests.test_support_sites import LOOKUP, ORIGIN, SITES, STATUS, login, seed, support_settings


def test_shared_application_keeps_admin_and_payments_on_their_own_databases(tmp_path, monkeypatch):
    (tmp_path / "index.html").write_text("astrology fixture", encoding="utf-8")
    with ExitStack() as stack:
        main = stack.enter_context(isolated_database())
        urls = {site: stack.enter_context(isolated_database()) for site in SITES}
        settings = replace(support_settings(urls), database_url=main, tarot_database_url=urls["t32"],
                           tarot_site="t32", thai_landing_dir=str(tmp_path), sunlands_order_only=True,
                           sunlands_app_key="offline-combined")
        app = create_app(settings)
        tarot = app.state.tarot_payments
        astrology = app.state.life_reports.card_payments
        assert app.state.store is astrology.store and astrology.astrology_only
        assert tarot.tarot_only and app.state.h5_admin.tarot_store is tarot.store
        assert app.state.h5_admin.store is app.state.store
        seed(astrology.store, "legacy", "T19999", "123456789099")
        for i, site in enumerate(SITES):
            seed(Storage(urls[site]), site, f"T1100{i}", None if site == "line" else f"12345678901{i}")
        for payments in (tarot, astrology):
            with payments.store.connect() as db:
                gateway = payments._order_gateways[0]
                db.execute("""UPDATE life_card_payments SET sunlands_gateway=%s, merchant=%s,
                              provider_order=%s || '/' || sunlands_order_number""",
                           (gateway, "sunlands:" + settings.sunlands_app_key, gateway))

        checked = []

        async def confirm(order, notice):
            checked.append((order["reference"], notice["orderNumber"]))
            return False

        monkeypatch.setattr(tarot, "confirm_sunlands", confirm)
        with TestClient(app, base_url=ORIGIN) as http:
            assert http.get("/ready").json() == {"status": "ok"}
            assert http.get("/thai-landing/").text == "astrology fixture"
            assert http.get("/api/config").status_code == 200
            old = "/api/life-reports/payment/sunlands/notify"
            form = {"orderNumber": "123456789010"}
            assert http.post(old, data=form).status_code == 404
            assert http.post(old, data={"orderNumber": "123456789099"}).status_code == 404
            assert http.post(TAROT_NOTIFY_PATH, data={"orderNumber": "123456789099"}).status_code == 404
            assert http.post(TAROT_NOTIFY_PATH, data={"orderNumber": ["a", "b"]}).status_code == 400
            assert http.post(TAROT_NOTIFY_PATH, data=form).status_code == 409
            assert checked == [("123456789010", "123456789010")]
            login(http)
            for i, site in enumerate(SITES):
                body = {"code": f"T1100{i}"}
                found = http.post(LOOKUP, json=body)
                assert found.status_code == 200, (site, found.text[:160])
                assert found.json()["site"] == site
            assert http.post(LOOKUP, json={"code": "T19999"}).status_code == 404
            assert http.post(STATUS, json=dict(code="T11002", site="line", action="accept")).status_code == 200
            assert http.post(LOOKUP, json={"code": "T11002"}).json()["accepted_at"] is not None


@pytest.mark.parametrize("site", ["", "t32"])
def test_separate_storage_rejects_an_ambiguous_target(site):
    url = "postgresql://127.0.0.1:1/fate_test_main"
    with pytest.raises(RuntimeError, match="separate Tarot database"):
        Settings(database_url=url, tarot_database_url=url if site else url + "_tarot", tarot_site=site)
