import importlib.util
import json
import shutil
import tarfile
from pathlib import Path

import pytest


@pytest.fixture
def release(tmp_path, monkeypatch):
    monkeypatch.delenv('FATE_INCLUDE_MIRA', raising=False)
    monkeypatch.delenv('TAROT_WEB_COPY', raising=False)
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
    for name in ('alembic.ini', 'app/mira_chat.py', 'app/mira_cards.json', 'app/sunlands_audit.py',
                 'tarot_web/checkout.json', 'app/tarot_library/v9.py',
                 *(f'app/tarot_library/v9_{name}.json' for name in
                   ('release', 'examples', 'headlines', 'positions', 'long_term_fit_th', 'long_term_fit_zh')),
                 'mira_web/dist/index.html', 'migrations/versions/20261210_tarot_locked_draw.py',
                 'migrations/versions/20261210_tarot_auxiliary_delivery.py',
                 'app/tarot_library/__init__.py', 'migrations/versions/20261213_tarot_first_pick.py',
                 'migrations/versions/20261214_mira_chat.py', 'migrations/versions/20261214_tarot_library_plan.py'):
        target = module.TH / 'backend' / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('fixture')
    tarot_build = module.TH / 'backend/tarot_web/dist'
    tarot_build.mkdir(parents=True)
    for file in ('index.html', 'tarot-domain.js', 'content.js', 'core.js', 'reading.js'):
        (tarot_build / file).write_text('compiled Tarot fixture', encoding='utf-8')
    assets = tarot_build / 'assets'
    assets.mkdir()
    (tarot_build / 'index.html').write_text('assets/tarot-app-current.js')
    (assets / 'tarot-app-current.js').write_text('tarot-report-current.css')
    (assets / 'tarot-report-current.css').write_text('fixture')
    (assets / 'tarot-app-old.js.br').write_text('stale')
    for name in ('tarot_web_copy', 'tarot_web_line'):
        shutil.copytree(tarot_build.parent, module.TH / 'backend' / name)
    (module.ROOT / 'deploy').mkdir(parents=True)
    for name in ('Dockerfile', 'compose.yaml', 'Caddyfile.ip', 'Caddyfile.domain'):
        (module.ROOT / 'deploy' / name).write_text('deployment fixture', encoding='utf-8')
    for name in ('Caddyfile.fatehoro', 'stage_fatecard_audit.py'):
        (module.ROOT / 'deploy' / name).write_bytes(script.with_name(name).read_bytes())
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
    assert not (latest / 'context/stage_fatecard_audit.py').exists()
    (release.TH / 'backend/fixture.txt').unlink()
    (release.TH / 'backend/new.txt').write_text('new backend', encoding='utf-8')
    release.main()
    assert not (latest / 'context/TH/backend/fixture.txt').exists()
    assert (latest / 'context/TH/backend/new.txt').exists()
    assert (previous / 'context/TH/backend/fixture.txt').exists()
    release.main()
    assert {p.name for p in release.PRIVATE.iterdir()} == {'latest', 'previous', 'latest.json'}
    assert json.loads((release.PRIVATE / 'latest.json').read_text(encoding='utf-8'))['directory'] == str(latest)


def test_fatecard_audit_staging_preserves_database_and_read_only_root(release, monkeypatch):
    monkeypatch.delenv('FATE_DEPLOY_DATABASE_URL')
    monkeypatch.setenv('TAROT_WEB_COPY', 'true')
    monkeypatch.setenv('FATE_INCLUDE_MIRA', '0')
    release.main(candidate=True)
    candidate, = (release.PRIVATE / 'candidates').iterdir()
    with tarfile.open(candidate / 'application.tar.gz') as archive:
        assert archive.getmember('stage_fatecard_audit.py').isfile()
    script = candidate / 'context/stage_fatecard_audit.py'
    spec = importlib.util.spec_from_file_location('stage_fatecard_audit', script)
    stage = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(stage)
    base = """name: fatecard
services:
  db:
    volumes:
      - database:/var/lib/postgresql/data
  fatecard-app-v132240:
    image: fatecard-app:20261222-132240
    env_file:
      - path: /opt/fatecard/shared/runtime.env
    volumes:
      - /opt/astro-life-report/shared/data/birth-locations.sqlite3:/app/TH/data/birth-locations.sqlite3:ro
    read_only: true
networks:
  private:
    internal: true
"""
    updated = stage.audit_compose(base)
    assert stage.audit_compose(updated) == updated
    assert updated[:updated.index('      - type: bind')] + updated[updated.index('    read_only:'):] == base
    for name in ('sunlands-http', '.sunlands-keys'):
        assert f'source: /opt/fatecard/shared/{name}\n        target: /app/TH/data/{name}\n' in updated
    assert updated.count('create_host_path: false') == 2
    for unsafe in (base.replace('name: fatecard', 'name: fatetarot'), base.replace(':ro', ':rw'),
                   updated.replace('/opt/fatecard/shared/.sunlands-keys', '/tmp/.sunlands-keys')):
        with pytest.raises(ValueError):
            stage.audit_compose(unsafe)


def test_runtime_preserves_roxy_and_secrets_stay_outside_archive(release, monkeypatch):
    monkeypatch.setenv('FATE_INCLUDE_MIRA', '0')
    with (release.TH / '.env').open('a', encoding='utf-8') as config:
        config.write('H5_NATAL_PROVIDER=pyephem-deepseek\nDEEPSEEK_MODEL=deepseek-flash\nDEEPSEEK_API_KEY=test-deepseek-secret\n')
    (release.TH / 'data').mkdir()
    (release.TH / 'data/sabai.db').write_bytes(b'private user data')
    preview = release.TH / 'backend/mira_web/dist'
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


def test_mira_default_requires_build_and_only_packages_single_file(release):
    dist = release.TH / 'backend/mira_web/dist'
    (dist / 'index.html').unlink()
    with pytest.raises(RuntimeError, match='Build Mira'):
        release.main()
    (dist.parent / 'app.config.json').write_text('{}')
    (dist / 'debug.html').write_text('unrelated')
    (dist / 'index.html').write_text('compiled Mira')
    release.main()
    assert 'TAROT_STATIC_LIBRARY_ENABLED=true' in (release.PRIVATE / 'latest/runtime.env').read_text()
    with tarfile.open(release.PRIVATE / 'latest/application.tar.gz') as archive:
        assert [m.name for m in archive if m.isfile() and m.name.startswith('TH/backend/mira_web/')] == [
            'TH/backend/mira_web/dist/index.html',
        ]


@pytest.mark.parametrize('path', ['payment/prepare', 'payment/status', 'payment/resume', 'payment/handoff', 'payment/sunlands/notify', 'mira/chat'])
def test_missing_gateway_path_stops_release_before_rotation(release, path):
    gateway = release.ROOT / 'deploy/Caddyfile.fatehoro'
    token = '/api/tarot/' + path
    gateway.write_text(gateway.read_text(encoding='utf-8').replace(token, '') + '\n# ' + token, encoding='utf-8')
    with pytest.raises(RuntimeError, match='Missing Tarot gateway route'):
        release.main()
    assert not (release.PRIVATE / 'latest').exists()


def test_mira_bootstrap_rejects_disabled_library_and_missing_catalog(release):
    with (release.TH / '.env').open('a', encoding='utf-8') as env:
        env.write('TAROT_STATIC_LIBRARY_ENABLED=false\n')
    with pytest.raises(RuntimeError, match='TAROT_STATIC_LIBRARY_ENABLED'):
        release.main()
    (release.TH / '.env').write_text('QWEN_API_KEY=fixture-secret\nQWEN_BASE_URL=https://test.test\nQWEN_MODEL=test-model\n')
    (release.TH / 'backend/app/tarot_library/v9_long_term_fit_th.json').unlink()
    with pytest.raises(RuntimeError, match='v9_long_term_fit_th'):
        release.main()


def test_candidate_keeps_existing_packages_and_rejects_missing_migrations(release, monkeypatch):
    with pytest.raises(RuntimeError, match='must not include'):
        release.main(candidate=True)
    monkeypatch.delenv('FATE_DEPLOY_DATABASE_URL')
    release.main()
    release.main()
    keep = [release.PRIVATE / name for name in ('latest/manifest.json', 'previous/manifest.json', 'latest.json')]
    before = [p.read_bytes() for p in keep]
    output = release.TH / 'backend/tarot_web/output'
    output.mkdir()
    (output / 'private-test.txt').write_text('private')
    release.main(candidate=True)
    candidate, = (release.PRIVATE / 'candidates').iterdir()
    info = json.loads((candidate / 'manifest.json').read_text(encoding='utf-8'))
    assert Path(info['archive']).is_file() and not info['runtime_env_included']
    assert not any('private-test' in f['path'] for f in info['manifest'])
    (release.TH / 'backend/migrations/versions/20261214_mira_chat.py').unlink()
    with pytest.raises(RuntimeError, match='20261214_mira_chat'):
        release.main(candidate=True)
    assert [p.read_bytes() for p in keep] == before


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
                  'SUNLANDS_ORDER_ONLY=true\nSUNLANDS_BASE_URL=https://apigw.hillstg.com\n'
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
                    'SUNLANDS_ORDER_ONLY=true', 'SUNLANDS_BASE_URL=https://apigw.hillstg.com',
                    'SUNLANDS_APP_SECRET=test-payment-secret',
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


@pytest.mark.parametrize('host', ['api-test.sunlands.com', 'api-prod.sunlands.com', 'apigw.hillstg.com.example.test'])
def test_runtime_rejects_noncurrent_payment_gateway_in_production(release, host):
    with (release.TH / '.env').open('a', encoding='utf-8') as env:
        env.write(f'SUNLANDS_ORDER_ONLY=true\nSUNLANDS_BASE_URL=https://{host}\n'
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


def test_offline_candidate_contains_three_current_builds_and_no_local_environment(release, monkeypatch):
    monkeypatch.delenv('FATE_DEPLOY_DATABASE_URL')
    monkeypatch.setenv('PYTHON_DOTENV_DISABLED', '1')
    monkeypatch.setattr(release, 'read_local_settings', lambda: pytest.fail("read local credentials"))
    release.main(candidate=True)
    candidate, = (release.PRIVATE / 'candidates').iterdir()
    assert not (candidate / 'runtime.env').exists()
    with tarfile.open(candidate / 'application.tar.gz') as archive:
        names = archive.getnames()
        for name in release.TAROT_PAGES:
            base = f'TH/backend/{name}/dist/assets/'
            assert base + 'tarot-app-current.js' in names
            assert base + 'tarot-report-current.css' in names
            assert base + 'tarot-app-old.js.br' not in names
    (release.ROOT / 'site/index.html').write_text('postgresql://fake:fake@localhost/offline')
    with pytest.raises(RuntimeError, match='local secret'):
        release.main(candidate=True)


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
