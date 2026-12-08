"""A clean PostgreSQL schema for tests and synthetic evaluations."""

from contextlib import contextmanager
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


if __name__ == "__main__":
    import uvicorn
    from backend.app.config import Settings
    from backend.app.main import create_app

    # Explicit settings keep model, payment, and marketing credentials outside browser automation.
    with isolated_database() as database_url:
        uvicorn.run(create_app(Settings(database_url=database_url)), host="127.0.0.1", port=int(sys.argv[1]))
