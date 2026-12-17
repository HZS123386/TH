import importlib.util
import json
import tarfile
from pathlib import Path

import pytest


@pytest.fixture
def release(tmp_path, monkeypatch):
    monkeypatch.delenv('FATE_INCLUDE_MIRA', raising=False)
    monkeypatch.setenv("FATE_DEPLOY_DATABASE_URL", "postgresql://test-example@db.example.test/fate_test")
    script = Path(__file__).resolve().parents[3] / 'western-astrology-h5 4/deploy/prepare_release.py'
    spec = importlib.util.spec_from_file_location('fate_prepare_release', script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.ROOT = tmp_path / 'h5'
    module.TH = tmp_path / 'TH'
    module.PRIVATE = tmp_path / 'output/deploy'
    for name in ('backend', 'h5_admin', 'scripts', 'src/content', 'src/locales', 'src/data', 'node_modules/thai-astrology'):
        folder = module.TH / name
        folder.mkdir(parents=True)
        (folder / 'fixture.txt').write_text('source fixture', encoding='utf-8')
    (module.TH / 'package.json').write_text('{}', encoding='utf-8')
    tarot_build = module.TH / 'backend/tarot_web/dist'
    tarot_build.mkdir(parents=True)
    for file in ('index.html', 'tarot-domain.js', 'content.js', 'core.js', 'reading.js'):
        (tarot_build / file).write_text('compiled Tarot fixture', encoding='utf-8')
    (module.ROOT / 'deploy').mkdir(parents=True)
    for name in ('Dockerfile', 'compose.yaml', 'Caddyfile.ip', 'Caddyfile.domain', 'Caddyfile.fatehoro'):
        (module.ROOT / 'deploy' / name).write_text('deployment fixture', encoding='utf-8')
    (module.ROOT / 'site').mkdir()
    (module.ROOT / 'site/index.html').write_text('compiled landing', encoding='utf-8')
    (module.TH / '.env').write_text(
        'QWEN_API_KEY=test-qwen-secret\nQWEN_BASE_URL=https://example.test/v1\nQWEN_MODEL=test-model\n'
        'ROXY_ENABLED=true\nROXY_API_KEY=test-roxy-secret\nLIFE_ASTROLOGY_PROVIDER=roxy\n', encoding='utf-8')
    return module


def test_fixed_output_rotates_and_removes_stale_build_files(release):
    release.main()
    latest, previous = release.PRIVATE / 'latest', release.PRIVATE / 'previous'
    assert latest.is_dir() and not previous.exists()
    (release.TH / 'backend/fixture.txt').unlink()
    (release.TH / 'backend/new.txt').write_text('new backend', encoding='utf-8')
    release.main()
    assert not (latest / 'context/TH/backend/fixture.txt').exists()
    assert (latest / 'context/TH/backend/new.txt').exists()
    assert (previous / 'context/TH/backend/fixture.txt').exists()
    release.main()
    assert {p.name for p in release.PRIVATE.iterdir()} == {'latest', 'previous', 'latest.json'}
    assert json.loads((release.PRIVATE / 'latest.json').read_text(encoding='utf-8'))['directory'] == str(latest)


def test_runtime_preserves_roxy_and_secrets_stay_outside_archive(release):
    with (release.TH / '.env').open('a', encoding='utf-8') as config:
        config.write('H5_NATAL_PROVIDER=pyephem-deepseek\nDEEPSEEK_MODEL=deepseek-flash\nDEEPSEEK_API_KEY=test-deepseek-secret\n')
    (release.TH / 'data').mkdir()
    (release.TH / 'data/sabai.db').write_bytes(b'private user data')
    preview = release.TH / 'backend/mira_web/dist'
    preview.mkdir(parents=True)
    (preview / 'index.html').write_text('local Mira preview', encoding='utf-8')
    release.main()
    latest = release.PRIVATE / 'latest'
    runtime = (latest / 'runtime.env').read_text()
    assert 'APP_ENV=production' in runtime and 'ROXY_ENABLED=true' in runtime
    assert 'LIFE_ASTROLOGY_PROVIDER=roxy' in runtime and 'ROXY_API_KEY=test-roxy-secret' in runtime
    assert 'H5_NATAL_PROVIDER=pyephem-deepseek' in runtime and 'DEEPSEEK_MODEL=deepseek-flash' in runtime
    with tarfile.open(latest / 'application.tar.gz') as archive:
        names = archive.getnames()
        assert 'TH/backend/tarot_web/dist/tarot-domain.js' in names
        assert 'TH/backend/tarot_web/dist/reading.js' in names
        assert not any(name.startswith('TH/backend/mira_web/') for name in names)
        assert not any('.env' in name or 'sabai.db' in name for name in names)
        for member in archive.getmembers():
            if member.isfile():
                body = archive.extractfile(member).read()
                assert all(s not in body for s in (b'test-roxy-secret', b'test-qwen-secret', b'test-deepseek-secret'))


def test_mira_opt_in_requires_build_and_only_packages_single_file(release, monkeypatch):
    monkeypatch.setenv('FATE_INCLUDE_MIRA', '1')
    with pytest.raises(RuntimeError, match='Build Mira'):
        release.main()
    dist = release.TH / 'backend/mira_web/dist'
    dist.mkdir(parents=True)
    (dist.parent / 'app.config.json').write_text('{}')
    (dist / 'debug.html').write_text('unrelated')
    (dist / 'index.html').write_text('compiled Mira')
    release.main()
    with tarfile.open(release.PRIVATE / 'latest/application.tar.gz') as archive:
        assert [m.name for m in archive if m.isfile() and m.name.startswith('TH/backend/mira_web/')] == [
            'TH/backend/mira_web/dist/index.html',
        ]


def test_update_packages_without_local_runtime_settings(release, monkeypatch):
    monkeypatch.delenv('FATE_DEPLOY_DATABASE_URL')
    (release.TH / '.env').unlink()
    backend = release.TH / 'backend'
    for name in ('.env', 'local.env', 'db.sqlite3', 'service.key'):
        (backend / name).write_text('private fixture', encoding='utf-8')

    release.main()

    latest = release.PRIVATE / 'latest'
    assert not (latest / 'runtime.env').exists()
    assert json.loads((latest / 'manifest.json').read_text(encoding='utf-8'))['runtime_env_included'] is False
    with tarfile.open(latest / 'application.tar.gz') as archive:
        assert 'TH/backend/fixture.txt' in archive.getnames()
        assert all(f'TH/backend/{name}' not in archive.getnames()
                   for name in ('.env', 'local.env', 'db.sqlite3', 'service.key'))


def test_runtime_carries_live_payment_and_configured_report_writers(release):
    with (release.TH / '.env').open('a', encoding='utf-8') as env:
        env.write('FORTUNE_PROVIDER=openai\nFORTUNE_FALLBACK_PROVIDER=qwen\n'
                  'OPENAI_API_KEY=test-openai-secret\nOPENAI_BASE_URL=https://example.test/v1\n'
                  'OPENAI_MODEL=test-writer\nOPENAI_REASONING_EFFORT=low\n'
                  'WESTERN_REVIEW_ENABLED=true\nWESTERN_REVIEW_PROVIDER=kimi\n'
                  'KIMI_API_KEY=test-kimi-secret\nKIMI_MODEL=test-review\n'
                  'SUNLANDS_PAYMENT_REQUIRED=true\nSUNLANDS_H5_RETURN_URL=https://fate.example.test/thai-landing/report.html\n'
                  'SUNLANDS_ORDER_ONLY=true\nSUNLANDS_BASE_URL=https://api-prod.sunlands.com\n'
                  'SUNLANDS_APP_SECRET=test-payment-secret\nSUNLANDS_PROVINCE_ID=4\n'
                  'TAROT_STATIC_LIBRARY_ENABLED=true\n'
                  'TAROT_PREPARE_ENABLED=false\nTAROT_PREPARE_PERCENT=1\nTAROT_GATEWAY_ORDERS_PER_MINUTE=60\n'
                  'H5_PAYMENT_PREPARE_ENABLED=true\n')
    release.main()
    latest = release.PRIVATE / 'latest'
    runtime = (latest / 'runtime.env').read_text()
    for setting in ('FORTUNE_PROVIDER=openai', 'FORTUNE_FALLBACK_PROVIDER=qwen',
                    'OPENAI_API_KEY=test-openai-secret', 'OPENAI_REASONING_EFFORT=low',
                    'WESTERN_REVIEW_ENABLED=true', 'KIMI_API_KEY=test-kimi-secret',
                    'SUNLANDS_PAYMENT_REQUIRED=true', 'SUNLANDS_H5_RETURN_URL=https://fate.example.test/thai-landing/report.html',
                    'SUNLANDS_ORDER_ONLY=true', 'SUNLANDS_APP_SECRET=test-payment-secret',
                    'TAROT_STATIC_LIBRARY_ENABLED=true',
                    'TAROT_PREPARE_ENABLED=false', 'TAROT_PREPARE_PERCENT=1', 'TAROT_GATEWAY_ORDERS_PER_MINUTE=60',
                    'H5_PAYMENT_PREPARE_ENABLED=true'):
        assert setting in runtime
    with tarfile.open(latest / 'application.tar.gz') as archive:
        for member in archive.getmembers():
            if member.isfile():
                body = archive.extractfile(member).read()
                assert all(secret not in body for secret in (
                    b'test-openai-secret', b'test-kimi-secret', b'test-payment-secret'))


def test_runtime_rejects_test_payment_gateway_in_production(release):
    with (release.TH / '.env').open('a', encoding='utf-8') as env:
        env.write('SUNLANDS_ORDER_ONLY=true\nSUNLANDS_BASE_URL=https://api-test.sunlands.com\n'
                  'SUNLANDS_APP_SECRET=test-payment-secret\nSUNLANDS_PROVINCE_ID=4\n')
    with pytest.raises(RuntimeError, match='Production Sunlands'):
        release.main()
    assert not (release.PRIVATE / 'latest').exists()


def test_unrecognized_existing_output_is_preserved(release):
    release.main()
    previous = release.PRIVATE / 'previous'
    previous.mkdir()
    sentinel = previous / 'keep.txt'
    sentinel.write_text('not a generated release', encoding='utf-8')
    with pytest.raises(RuntimeError, match='not a recognized'):
        release.main()
    assert sentinel.read_text() == 'not a generated release'
    assert (release.PRIVATE / 'latest/application.tar.gz').exists()
    assert not (release.PRIVATE / '.building').exists()


def test_secret_in_compiled_assets_rejects_package(release):
    (release.ROOT / 'site/index.html').write_text('test-roxy-secret', encoding='utf-8')
    with pytest.raises(RuntimeError, match='local secret'):
        release.main()
    assert not (release.PRIVATE / 'latest').exists()
    assert not (release.PRIVATE / '.building').exists()


def test_failed_publication_restores_the_existing_release(release, monkeypatch):
    release.main()
    latest = release.PRIVATE / 'latest'
    original = (latest / 'manifest.json').read_bytes()
    rename = Path.rename

    def fail_publish(path, target):
        if path == release.PRIVATE / '.building':
            raise OSError('simulated publication failure')
        return rename(path, target)

    monkeypatch.setattr(Path, 'rename', fail_publish)
    with pytest.raises(OSError, match='simulated publication failure'):
        release.main()
    assert (latest / 'manifest.json').read_bytes() == original
    assert not (release.PRIVATE / 'previous').exists()
    assert not (release.PRIVATE / '.building').exists()
