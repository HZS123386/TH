"""Synthetic DSNs only. These tests do not open connections or construct live gateways."""
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.app.config import Settings, TAROT_NOTIFY_PATH
from backend.app.tarot_receipts import PAYMENT_PATH, tarot_receipt_router


def uri(site, role):
    return f"postgresql://fate_tarot_{site}_{role}@{site}.example.invalid/fate_tarot_{site}?sslmode=verify-full"


@pytest.fixture
def release_env(monkeypatch):
    monkeypatch.setenv("PYTHON_DOTENV_DISABLED", "1")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("TAROT_SITE", "t32")
    monkeypatch.setenv("TAROT_WEB_COPY", "false")
    monkeypatch.setenv("DATABASE_URL", uri("t32", "app"))
    monkeypatch.setenv("TAROT_CHECKOUT_ENABLED", "true")
    monkeypatch.setenv("TAROT_SUNLANDS_RETURN_URL", "https://t32.example.invalid/tarot/")
    monkeypatch.setenv("SUNLANDS_MERCHANT_NOTIFY_URI", TAROT_NOTIFY_PATH)
    for site in ("line", "t59", "mira"):
        monkeypatch.setenv(f"ADMIN_TAROT_{site.upper()}_SUPPORT_DATABASE_URL", uri(site, "support"))
        monkeypatch.setenv(f"ADMIN_TAROT_{site.upper()}_DATABASE_URL", uri(site, "audit"))
    return monkeypatch


def test_release_env_has_distinct_analytics_and_support(release_env):
    cfg = Settings.from_env()
    assert cfg.tarot_site == "t32"
    assert cfg.sunlands_merchant_notify_uri == TAROT_NOTIFY_PATH
    for site, url in cfg.admin_tarot_support_urls.items():
        assert url == uri(site, "support")
        assert getattr(cfg, f"admin_tarot_{site}_database_url") == uri(site, "audit")


@pytest.mark.parametrize("key,value", [
    ("TAROT_SITE", ""), ("TAROT_SITE", "line"), ("TAROT_WEB_COPY", "true"),
    ("ADMIN_TAROT_T59_SUPPORT_DATABASE_URL", uri("mira", "support")),
    ("ADMIN_TAROT_LINE_SUPPORT_DATABASE_URL", uri("line", "audit")),
    ("ADMIN_TAROT_MIRA_SUPPORT_DATABASE_URL", ""),
    ("ADMIN_TAROT_MIRA_DATABASE_URL", uri("mira", "audit").replace("mira.example", "other.example")),
    ("DATABASE_URL", uri("t32", "app").replace("verify-full", "disable")),
    ("DATABASE_URL", uri("t32", "app") + "&hostaddr=127.0.0.1"),
    ("SUNLANDS_MERCHANT_NOTIFY_URI", "/api/life-reports/payment/sunlands/notify"),
    ("SUNLANDS_MERCHANT_NOTIFY_URI", ""), ("TAROT_SUNLANDS_RETURN_URL", ""),
])
def test_release_env_refuses_misdirected_connections(release_env, key, value):
    release_env.setenv(key, value)
    with pytest.raises(RuntimeError):
        Settings.from_env()


def test_line_requires_static_library_without_checkout():
    config = dict(app_env="production", tarot_site="line", database_url=uri("line", "app"))
    with pytest.raises(RuntimeError):
        Settings(**config, tarot_static_library_enabled=False)
    with pytest.raises(RuntimeError):
        Settings(**config, tarot_static_library_enabled=True, tarot_checkout_enabled=True)
    assert Settings(**config, tarot_static_library_enabled=True).tarot_site == "line"


def test_mira_line_pay_is_opt_in(release_env):
    release_env.delenv("MIRA_LINE_PAY_ENABLED", raising=False)
    release_env.setenv("TAROT_LINE_PAY_ENABLED", "true")
    assert not Settings.from_env().mira_line_pay_enabled
    release_env.setenv("MIRA_LINE_PAY_ENABLED", "true")
    release_env.setenv("TAROT_LINE_PAY_ENABLED", "false")
    cfg = Settings.from_env()
    assert cfg.mira_line_pay_enabled and not cfg.tarot_line_pay_enabled


@pytest.mark.parametrize("tarot", [False, True])
@pytest.mark.parametrize("mira", [False, True])
def test_independent_wallets_before_any_order(tarot, mira):
    origin = "http://127.0.0.1"
    settings = Settings(database_url=uri("t32", "app"), tarot_checkout_enabled=True,
                        tarot_line_pay_enabled=tarot, mira_line_pay_enabled=mira, tarot_prepare_enabled=True)
    readings = SimpleNamespace(settings=settings, store=SimpleNamespace(hash=lambda _: "0" * 64),
                               enabled=True, mira_writer=SimpleNamespace(enabled=True), library_enabled=True)
    payments = SimpleNamespace(tarot_conversion_mode=lambda _: "h5_payment", tarot_amount=5900,
                               merchant_tarot_product=(None, None, None, 3200), tarot_return_pages={origin: origin + "/tarot/"})
    app = FastAPI()
    app.include_router(tarot_receipt_router(readings, payments))
    form = {"report_id": "MIRA-MENU", "request_key": "a" * 32, "language": "zh", "topic": "general",
            "question": "Synthetic question", "spread_id": "single", "cards": [{"id": 0, "reversed": False}],
            "draw_reference": {"report_id": "MIRA-MENU", "request_key": "b" * 32, "revision": 1}}
    single = ["FM_ANTOM_TRUEMONEY"]
    dual = single + ["FM_ANTOM_LINEPAY"]
    with TestClient(app, base_url=origin) as client:
        main = client.get(PAYMENT_PATH + "?report_id=MIRA-MENU").json()
        chat = client.get(PAYMENT_PATH + "?entry=mira&report_id=MIRA-MENU").json()
        assert main["methods"] == (dual if tarot else single) and "mira_line_pay_enabled" not in main
        assert chat["methods"] == (dual if mira else single) and chat.get("mira_line_pay_enabled", False) is mira
        assert main["amount"] == 5900 and chat["amount"] == 3200
        assert main["prepare_enabled"] and bool(main.get("wallet_prefetch_enabled")) is not tarot
        assert bool(chat.get("prepare_enabled")) is not mira
        # Shared hosts already offering multiple wallets must keep their existing status-first flow.
        for flag in ("wallet_prefetch_enabled", "wallet_resume_enabled"):
            assert bool(chat.get(flag)) == (not tarot and not mira)
        if mira:
            assert client.post(PAYMENT_PATH + "/prepare?entry=mira", json=form).status_code == 404
            blocked = client.post(PAYMENT_PATH + "?entry=mira", json=dict(form, prefetch=True, method=single[0]))
            assert blocked.status_code == 409 and blocked.json()["detail"] == "tarot_prepare_unavailable"
        else:
            blocked = client.post(PAYMENT_PATH + "?entry=mira", json=dict(form, method=dual[1]))
            assert blocked.status_code == 409 and blocked.json()["detail"] == "life_checkout_method_unavailable"


@pytest.mark.parametrize("site", ["t59", "mira"])
def test_wrong_checkout_entry_rejected_before_order_creation(site):
    origin = "https://127.0.0.1"
    settings = Settings(app_env="production", tarot_site=site, database_url=uri(site, "app"),
                        tarot_web_copy=site == "t59", tarot_static_library_enabled=site == "mira",
                        tarot_checkout_enabled=True, tarot_prepare_enabled=True,
                        tarot_sunlands_return_url=origin + "/tarot/", sunlands_merchant_notify_uri=TAROT_NOTIFY_PATH)
    readings = SimpleNamespace(settings=settings, store=SimpleNamespace(hash=lambda _: "0" * 64),
                               enabled=True, mira_writer=SimpleNamespace(enabled=True), library_enabled=site == "mira")
    payments = SimpleNamespace(tarot_conversion_mode=lambda _: "h5_payment", tarot_amount=59,
                               merchant_tarot_product=(None, None, None, 32), tarot_return_pages={origin: origin + "/tarot/"})
    app = FastAPI()
    app.include_router(tarot_receipt_router(readings, payments))
    form = {"report_id": "MIRA-ENTRY-CHECK", "request_key": "a" * 32, "language": "zh", "topic": "general",
            "question": "Synthetic question", "spread_id": "single", "cards": [{"id": 0, "reversed": False}]}
    right, wrong = ("?entry=mira", "") if site == "mira" else ("", "?entry=mira")
    with TestClient(app, base_url=origin) as client:
        assert client.get(PAYMENT_PATH + right).json()["enabled"] is True
        assert client.get(PAYMENT_PATH + wrong).status_code == 404
        assert client.post("/api/tarot/receipts?line_claim=true", json=form).status_code == 403
        for path in (PAYMENT_PATH, PAYMENT_PATH + "/prepare"):
            rejected = client.post(path + wrong, json=form)
            assert rejected.status_code == 404 and rejected.json()["detail"] == "tarot_checkout_unavailable"
