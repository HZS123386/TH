import pytest

from backend.tests.postgres_fixture import isolated_database


@pytest.fixture(autouse=True)
def payment_audit_dir(tmp_path, monkeypatch):
    from backend.app import sunlands_audit

    path = tmp_path / "sunlands-http"
    monkeypatch.setattr(sunlands_audit, "LOG_DIR", path)
    return path


@pytest.fixture
def postgres_url(request):
    with isolated_database(getattr(request, "param", "head")) as url:
        yield url
