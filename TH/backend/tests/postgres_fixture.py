"""A clean PostgreSQL schema for tests and synthetic evaluations."""

from contextlib import contextmanager, ExitStack
import os
from pathlib import Path
import sys
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import uuid4

from alembic import command
from alembic.config import Config
from dotenv import dotenv_values
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict


ROOT = Path(__file__).resolve().parents[2]


def test_database_name(name):
    return name == "fate_test" or name.startswith("fate_test_")


@contextmanager
def isolated_database(revision="head"):
    url = os.environ.get("FATE_TEST_DATABASE_URL") or dotenv_values(ROOT / "data/.postgres-test.env").get("FATE_TEST_DATABASE_URL")
    if not url or not url.startswith(("postgresql://", "postgres://")):
        raise RuntimeError("Set FATE_TEST_DATABASE_URL to a dedicated PostgreSQL test database.")
    parts = urlsplit(url)
    # Refuse the target before opening any socket, including libpq connection-parameter overrides.
    try:
        conn = conninfo_to_dict(url)
        host = conn.get("host")
        if (host not in ("localhost", "127.0.0.1", "::1") or not test_database_name(conn.get("dbname", ""))
                or conn.get("service") or (conn.get("hostaddr") and conn["hostaddr"] not in ("127.0.0.1", "::1"))):
            raise ValueError
    except (psycopg.Error, ValueError):
        raise RuntimeError("Port and database must address a local dedicated fate_test PostgreSQL instance.") from None
    schema = "test_" + uuid4().hex
    params = dict(parse_qsl(parts.query))
    params["hostaddr"] = "::1" if host == "::1" else "127.0.0.1"
    url = parts._replace(query=urlencode(params)).geturl()
    params["options"] = (params.get("options", "") + f" -csearch_path={schema}").strip()
    test_url = parts._replace(query=urlencode(params)).geturl()
    with psycopg.connect(url, autocommit=True, connect_timeout=5) as db:
        name, = db.execute("SELECT current_database()").fetchone()
        if not test_database_name(name):
            raise RuntimeError("Test schemas require a dedicated fate_test PostgreSQL database.")
        db.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        try:
            config = Config(str(ROOT / "backend/alembic.ini"))
            config.attributes["database_url"] = test_url
            command.upgrade(config, revision)
            yield test_url
        finally:
            db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def mira_settings(database_url, *, ai_report=False, wallet_port=None):
    from backend.app.config import PROVIDER_URLS, ProviderConfig, Settings

    wallet = {} if wallet_port is None else dict(
        tarot_checkout_enabled=True, tarot_payment_test_mode=True, tarot_line_pay_enabled=True,
        sunlands_order_only=True, sunlands_app_secret="local-payment-test-only", sunlands_app_key="local_payment_test",
        sunlands_order_mobile="13000000000", sunlands_province_id="4",
        tarot_sunlands_return_url=f"http://127.0.0.1:{wallet_port}/tarot/",
    )
    settings = Settings(database_url=database_url, tarot_static_library_enabled=True,
                        tarot_full_report_test=wallet_port is None, **wallet)
    if ai_report:
        # Only the selected writer is shared with the regular site. Keep business and checkout settings isolated.
        env = {**dotenv_values(ROOT / ".env"), **os.environ}
        provider = (env.get("TAROT_REPORT_PROVIDER") or env.get("BAZI_REPORT_PROVIDER") or "qwen").strip().lower()
        if provider not in PROVIDER_URLS or not (config := ProviderConfig.from_mapping(provider, env)).enabled:
            raise RuntimeError("Configure the selected Tarot report provider before starting Mira with --ai-report.")
        settings.tarot_report_provider = provider
        settings.providers = {provider: config}
    return settings


if __name__ == "__main__":
    import uvicorn
    from backend.app.config import Settings
    from backend.app.main import create_app

    # Browser automation runs without real credentials.
    with isolated_database() as database_url, ExitStack() as fixtures:
        settings = (mira_settings(database_url, ai_report="--ai-report" in sys.argv[2:],
                                  wallet_port=int(sys.argv[1]) if "--local-payment-test" in sys.argv[2:] else None)
                    if "--mira" in sys.argv[2:] else Settings(database_url=database_url))
        if "--mira" in sys.argv and "--ai-report" not in sys.argv:
            from backend.tests.mira_model_fixture import simulated_mira_model
            fixtures.enter_context(simulated_mira_model(settings))
        uvicorn.run(create_app(settings), host="127.0.0.1", port=int(sys.argv[1]))
