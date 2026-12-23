"""Package the existing applications without local users or build-time secrets."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
TH = ROOT.parent / 'TH'
PRIVATE = ROOT.parent / 'output' / 'deploy'
SKIP = {'__pycache__', '.pytest_cache', '.ruff_cache', 'tests', 'node_modules', '.git', 'output', '.DS_Store', 'tmp', 'test-results'}
TAROT_PAGES = ('tarot_web', 'tarot_web_copy', 'tarot_web_line')
SUNLANDS_LIVE_URL = 'https://apigw.hillstg.com'


def copy_tree(source: Path, target: Path):
    # Vite preserves old chunks for open local tabs. Only ship the current page and its imports.
    assets = source / 'dist' / 'assets'
    omitted = set()
    if source.name in TAROT_PAGES:
        pattern = re.compile(r'tarot-(?:app|report)-[A-Za-z0-9_-]+\.(?:js|css)')
        pending = set(pattern.findall((source / 'dist/index.html').read_text('utf8')))
        current = set()
        while pending:
            name = pending.pop()
            current.add(name)
            pending.update(set(pattern.findall((assets / name).read_text('utf8'))) - current)
        if sum(name.startswith('tarot-app-') and name.endswith('.js') for name in current) != 1:
            raise RuntimeError('Missing or ambiguous Tarot entry')
        for file in assets.iterdir():
            raw = file.name.removesuffix('.br').removesuffix('.gz')
            if pattern.fullmatch(raw) and raw not in current:
                omitted.add(file.name)
    shutil.copytree(source, target, symlinks=False,
                    ignore=lambda directory, names: [
                        name for name in names if name in SKIP or name.startswith('.env')
                        or (name in omitted and Path(directory) == assets)
                        or (name in (*TAROT_PAGES, 'mira_web') and Path(directory) == TH / 'backend')
                        or name.lower().endswith(('.env', '.pyc', '.pyo', '.pem', '.key',
                                                 '.db', '.log', '.sqlite', '.sqlite3', '-wal', '-shm'))
                    ])


def offload_wasm(site: Path, release: Path, storage_base: str):
    if not storage_base:
        return []
    address = urlsplit(storage_base)
    if (address.scheme != 'https' or not address.hostname or address.username is not None
            or address.query or address.fragment or any(char.isspace() for char in storage_base)
            or '\\' in storage_base):
        raise ValueError('FATE_H5_WASM_BASE_URL must be a public HTTPS directory URL')
    prefix = unquote(address.path, errors='strict').strip('/')
    if '\\' in prefix or any(ord(char) < 32 for char in prefix) or {'.', '..'}.intersection(prefix.split('/')):
        raise ValueError('FATE_H5_WASM_BASE_URL has an invalid directory prefix')
    main = site / 'main.dart.wasm'
    renderers = list((site / 'engine').glob('*/skwasm.wasm'))
    if not main.is_file() or len(renderers) != 1 or not re.fullmatch(r'[a-f0-9]{40}', renderers[0].parent.name):
        raise RuntimeError('Build H5 before offloading its two startup Wasm files')

    # Only the release copy moves off-origin. Hash the uploaded bytes to pin the build.
    redirects, uploads = {}, []
    for wasm in (main, renderers[0]):
        destinations = {}
        brotli = wasm.with_suffix('.wasm.br')
        for encoding, payload in (('identity', wasm), ('br', brotli)):
            if not payload.is_file():
                continue
            digest = hashlib.sha256(payload.read_bytes()).hexdigest()
            relative_key = f'{digest}/{wasm.name}'
            key = f'{prefix}/{relative_key}' if prefix else relative_key
            target = release / 'wasm-objects' / relative_key
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(payload, target)
            destinations[encoding] = address._replace(path='/' + quote(key, safe='/')).geturl()
            uploads.append({'path': target.relative_to(release).as_posix(), 'object_key': key,
                            'content_type': 'application/wasm',
                            'content_encoding': 'br' if encoding == 'br' else None,
                            'cache_control': 'public, max-age=31536000, immutable'})
        redirects[wasm.relative_to(site).as_posix()] = destinations
        for variant in (wasm, brotli, wasm.with_suffix('.wasm.gz')):
            variant.unlink(missing_ok=True)
    (site / 'wasm-redirects.json').write_text(json.dumps(redirects), encoding='utf-8')
    return uploads


def read_local_settings():
    path = TH / '.env'
    env = {}
    if path.is_file():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if not line.strip() or line.lstrip().startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            env[key.strip()] = value.strip().strip('"').strip("'")
    return env


def write_bootstrap_settings(path: Path, database_url: str, env: dict[str, str]):
    if not database_url.startswith(('postgresql://', 'postgres://')) or any(char in database_url for char in '\r\n'):
        raise SystemExit('Set FATE_DEPLOY_DATABASE_URL to the migrated server PostgreSQL database.')
    if not all(env.get(key) for key in ('QWEN_API_KEY', 'QWEN_BASE_URL', 'QWEN_MODEL')):
        raise RuntimeError('The report model server configuration is incomplete')
    config = {
        'APP_ENV': 'production',
        'DATABASE_URL': database_url,
        'DEFAULT_PROVIDER': 'mock',
        'SESSION_HOURS': '168',
        'FORTUNE_PROVIDER': env.get('FORTUNE_PROVIDER', 'qwen'),
        **{key: env[key] for key in ('QWEN_API_KEY', 'QWEN_BASE_URL', 'QWEN_MODEL')},
        'BAZI_REPORT_PROVIDER': env.get('BAZI_REPORT_PROVIDER', 'qwen'),
        'BAZI_REPORTS_PER_MINUTE': env.get('BAZI_REPORTS_PER_MINUTE', '0'),
        'BAZI_REPORTS_PER_DAY': env.get('BAZI_REPORTS_PER_DAY', '0'),
        'ROXY_ENABLED': env.get('ROXY_ENABLED', 'false'),
        'BAZI_PROVIDER': env.get('BAZI_PROVIDER', 'github'),
        'LIFE_ASTROLOGY_PROVIDER': env.get('LIFE_ASTROLOGY_PROVIDER', 'thai'),
        'THAI_LANDING_DIR': '/app/western-astrology-h5 4/site',
        'FATE_SUPPORT_EMAIL': env.get('FATE_SUPPORT_EMAIL', ''),
    }
    # Carry the configured writers and live checkout separately from the application archive.
    optional = [
        'H5_NATAL_PROVIDER', 'H5_GEMINI_API_KEY', 'H5_GEMINI_MODEL',
        'FORTUNE_FALLBACK_PROVIDER', 'WESTERN_REPORT_PROVIDER', 'WESTERN_REPORT_MODEL',
        'WESTERN_REVIEW_ENABLED', 'WESTERN_REVIEW_PROVIDER', 'WESTERN_REVIEW_MODEL',
        'WESTERN_REVIEW_FALLBACK_PROVIDER', 'WESTERN_REVIEW_FALLBACK_MODEL',
        'TAROT_META_PIXEL_ID', 'TAROT_META_CAPI_ACCESS_TOKEN', 'TAROT_UNLOCK_META_CAPI_ACCESS_TOKEN',
        'TAROT_STATIC_LIBRARY_ENABLED', 'TAROT_REPORT_PROVIDER', 'LIFE_GENERATION_CONCURRENCY',
        'TAROT_CHECKOUT_ENABLED', 'TAROT_LINE_PAY_ENABLED', 'MIRA_LINE_PAY_ENABLED', 'TAROT_PREPARE_ENABLED', 'TAROT_PREPARE_PERCENT',
        'TAROT_GATEWAY_ORDERS_PER_MINUTE', 'TAROT_SITE', 'TAROT_WEB_COPY', 'TAROT_DATABASE_URL',
        'TAROT_SUNLANDS_NOTIFY_URI', 'ADMIN_NATAL_DATABASE_URL',
        *(f'ADMIN_TAROT_{site}_{kind}DATABASE_URL' for site in ('T59', 'LINE', 'MIRA') for kind in ('', 'SUPPORT_')),
        'TAROT_INTERNAL_VISITOR_HASHES', 'TAROT_SUNLANDS_RETURN_URL', 'TAROT_SUNLANDS_ITEM_NO',
        'TAROT_SUNLANDS_PRODUCT_NO', 'TAROT_SUNLANDS_AMOUNT',
        'H5_CHECKOUT_ENABLED', 'H5_PAYMENT_PREPARE_ENABLED', 'SUNLANDS_PAYMENT_REQUIRED', 'SUNLANDS_H5_RETURN_URL',
        'SUNLANDS_ORDER_ONLY', 'SUNLANDS_BASE_URL', 'SUNLANDS_APP_KEY', 'SUNLANDS_APP_SECRET',
        'SUNLANDS_CHANNEL_CODE', 'SUNLANDS_ITEM_NO', 'SUNLANDS_PRODUCT_NO', 'SUNLANDS_ITEM_TITLE',
        'SUNLANDS_PROVINCE_ID', 'SUNLANDS_MERCHANT_NOTIFY_URI',
        'SUNLANDS_ORDER_MOBILE', 'SUNLANDS_ORDER_NATION_CODE',
    ]
    for provider in ('OPENAI', 'QWEN', 'KIMI', 'DEEPSEEK'):
        optional.extend(f'{provider}_{suffix}' for suffix in (
            'API_KEY', 'BASE_URL', 'MODEL', 'PROXY_URL', 'REASONING_EFFORT'))
    config.update({key: env[key] for key in optional if env.get(key)})
    if config.get('SUNLANDS_ORDER_ONLY', '').lower() == 'true':
        if (config.get('SUNLANDS_BASE_URL', SUNLANDS_LIVE_URL) != SUNLANDS_LIVE_URL
                or not all(config.get(key) for key in ('SUNLANDS_APP_SECRET', 'SUNLANDS_PROVINCE_ID'))):
            raise RuntimeError('Production Sunlands requires the live gateway and complete credentials')
    if any('\n' in value or '\r' in value for value in config.values()):
        raise RuntimeError('Runtime settings must use single-line values')
    if config['ROXY_ENABLED'].lower() == 'true':
        if not env.get('ROXY_API_KEY'):
            raise RuntimeError('Roxy is enabled but its server-side key is missing')
        config['ROXY_API_KEY'] = env['ROXY_API_KEY']
    if config['LIFE_ASTROLOGY_PROVIDER'] == 'roxy' and config['ROXY_ENABLED'].lower() != 'true':
        raise RuntimeError('Western landing reports require Roxy to be enabled')
    # This file is transferred separately and never enters the Docker build context.
    path.write_text(''.join(f'{key}={value}\n' for key, value in config.items()), encoding='utf-8', newline='\n')


def include_mira():
    value = os.environ.get('FATE_INCLUDE_MIRA', '1')
    if value not in ('0', '1'):
        raise RuntimeError('FATE_INCLUDE_MIRA must be 0 or 1')
    return value == '1'


def prepare(release: Path, version: str, *, candidate=False):
    database_url = os.environ.get('FATE_DEPLOY_DATABASE_URL', '')
    if candidate and database_url:
        raise RuntimeError('Local candidates must not include runtime settings')
    offline = candidate and os.environ.get('PYTHON_DOTENV_DISABLED') == '1'
    env = {} if offline else read_local_settings()
    if database_url:
        if include_mira():
            if env.setdefault('TAROT_STATIC_LIBRARY_ENABLED', 'true').lower() != 'true':
                raise RuntimeError('Mira requires TAROT_STATIC_LIBRARY_ENABLED=true or use --without-mira')
        write_bootstrap_settings(release / 'runtime.env', database_url, env)

    fatecard = os.environ.get('TAROT_WEB_COPY', '').lower() == 'true'
    for page in TAROT_PAGES:
        dist = TH / 'backend' / page / 'dist'
        if not all((dist / file).is_file() for file in ('index.html', 'tarot-domain.js', 'content.js', 'core.js', 'reading.js')):
            raise RuntimeError(f'Missing {page} build. Run pnpm build:sites before packaging.')
    context = release / 'context'
    context.mkdir(parents=True)
    for name in ('Dockerfile', 'compose.yaml', 'Caddyfile.ip', 'Caddyfile.domain', 'Caddyfile.fatehoro'):
        shutil.copy2(ROOT / 'deploy' / name, context / name)
    if fatecard:
        # T59 keeps its versioned Compose file outside the application build context.
        shutil.copy2(ROOT / 'deploy' / 'stage_fatecard_audit.py', context / 'stage_fatecard_audit.py')
    gateway = (context / 'Caddyfile.fatehoro').read_text(encoding='utf-8')
    routes = {path for line in gateway.splitlines() if line.split()[:2] == ['@tarotApi', 'path']
              for path in line.partition('#')[0].split()[2:]}
    for path in ('payment', 'payment/prepare', 'payment/status', 'payment/handoff', 'payment/resume', 'payment/sunlands/notify', 'mira/chat'):
        if '/api/tarot/' + path not in routes:
            raise RuntimeError(f'Missing Tarot gateway route: {path}')
    copy_tree(TH / 'backend', context / 'TH' / 'backend')
    for page in TAROT_PAGES:
        copy_tree(TH / 'backend' / page, context / 'TH/backend' / page)
    required = ('alembic.ini', 'app/mira_chat.py', 'app/mira_cards.json', 'app/sunlands_audit.py',
                'tarot_web/checkout.json', 'tarot_web_copy/checkout.json', 'app/tarot_library/v9.py',
                *(f'app/tarot_library/v9_{name}.json' for name in
                  ('release', 'examples', 'headlines', 'positions', 'long_term_fit_th', 'long_term_fit_zh')),
                'migrations/versions/20261210_tarot_locked_draw.py',
                'migrations/versions/20261210_tarot_auxiliary_delivery.py',
                'app/tarot_library/__init__.py', 'migrations/versions/20261213_tarot_first_pick.py',
                'migrations/versions/20261214_mira_chat.py', 'migrations/versions/20261214_tarot_library_plan.py')
    for name in required:
        if not (context / 'TH/backend' / name).is_file():
            raise RuntimeError(f'Incomplete backend release: missing {name}')
    if include_mira():
        # Vite inlines all Mira resources. Keep its source, tests and local settings out of releases.
        entry = Path('backend/mira_web/dist/index.html')
        if not (TH / entry).is_file() or not (TH / entry).stat().st_size:
            raise RuntimeError('Build Mira with npm run build --prefix TH/backend/mira_web before packaging.')
        target = context / 'TH' / entry
        target.parent.mkdir(parents=True)
        shutil.copy2(TH / entry, target)
    copy_tree(TH / 'h5_admin', context / 'TH' / 'h5_admin')
    copy_tree(TH / 'scripts', context / 'TH' / 'scripts')
    for directory in ('content', 'locales', 'data'):
        copy_tree(TH / 'src' / directory, context / 'TH' / 'src' / directory)
    shutil.copy2(TH / 'package.json', context / 'TH' / 'package.json')
    copy_tree(TH / 'node_modules' / 'thai-astrology', context / 'TH' / 'node_modules' / 'thai-astrology')
    site = context / 'western-astrology-h5 4' / 'site'
    copy_tree(ROOT / 'site', site)
    wasm_objects = offload_wasm(site, release, os.environ.get('FATE_H5_WASM_BASE_URL', '').strip())
    (context / '.dockerignore').write_text('*.env\n.env*\ndata/\n*.pem\n*.key\n', encoding='utf-8')

    sensitive = [value for key, value in env.items() if value and
                 any(part in key for part in ('API_KEY', 'SECRET', 'PASSWORD', 'TOKEN', 'DATABASE_URL'))]
    if database_url:
        sensitive.append(database_url)
    manifest = []
    for path in sorted(context.rglob('*')):
        if not path.is_file():
            continue
        body = path.read_bytes()
        if (b'-----BEGIN PRIVATE KEY-----' in body or re.search(rb'postgres(?:ql)?://[^\s/]+:[^\s/]+@', body)
                or re.search(rb'\bsk-(?:proj-)?[A-Za-z0-9_-]{35,}\b', body)
                or any(secret.encode() in body for secret in sensitive)):
            raise RuntimeError('A local secret entered the build context')
        manifest.append({'path': path.relative_to(context).as_posix(), 'bytes': len(body), 'sha256': hashlib.sha256(body).hexdigest()})
    archive = release / 'application.tar.gz'
    with tarfile.open(archive, 'w:gz') as output:
        for path in sorted(context.iterdir()):
            output.add(path, arcname=path.name)
    destination = PRIVATE / 'candidates' / version if candidate else PRIVATE / 'latest'
    metadata = {'version': version, 'archive': str(destination / archive.name), 'archive_bytes': archive.stat().st_size,
                'mira_included': (context / 'TH/backend/mira_web/dist/index.html').is_file(),
                'files': len(manifest), 'manifest': manifest, 'wasm_objects': wasm_objects,
                'runtime_env_included': bool(database_url),
                'secrets_excluded_from_build': True, 'old_user_database_excluded': True,
                'image_source': 'astrologer-purple-stars.png'}
    (release / 'manifest.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding='utf-8')
    return metadata


def verified_generated_directory(path: Path):
    allowed = {PRIVATE.resolve() / name for name in ('latest', 'previous')}
    if path.is_symlink() or path.resolve() not in allowed:
        raise RuntimeError('Unexpected deployment output path')
    try:
        manifest = json.loads((path / 'manifest.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise RuntimeError('Existing output is not a recognized FATE release; leave it unchanged') from None
    if (manifest.get('secrets_excluded_from_build') is not True
            or manifest.get('old_user_database_excluded') is not True
            or not (path / 'application.tar.gz').is_file()):
        raise RuntimeError('Existing output is not a recognized FATE release; leave it unchanged')


def main(*, candidate=False):
    if candidate and os.environ.get('FATE_DEPLOY_DATABASE_URL'):
        raise RuntimeError('Local candidates must not include runtime settings')
    PRIVATE.mkdir(parents=True, exist_ok=True)
    staging, latest, previous = (PRIVATE / name for name in ('.building', 'latest', 'previous'))
    # A fixed staging directory prevents simultaneous runs from mixing releases.
    staging.mkdir()
    try:
        metadata = prepare(staging, datetime.now().strftime('%Y%m%d-%H%M%S'), candidate=candidate)
        if candidate:
            destination = Path(metadata['archive']).parent
            destination.parent.mkdir(exist_ok=True)
            staging.rename(destination)
            print(json.dumps({key: metadata[key] for key in ('version', 'archive', 'files', 'mira_included')}, ensure_ascii=False))
            return
        for path in (latest, previous):
            if path.exists():
                verified_generated_directory(path)
        if previous.exists():
            shutil.rmtree(previous)
        if latest.exists():
            latest.rename(previous)
        try:
            staging.rename(latest)
        except OSError:
            if previous.exists() and not latest.exists():
                previous.rename(latest)
            raise
        (PRIVATE / 'latest.json').write_text(
            json.dumps({'version': metadata['version'], 'directory': str(latest)}, ensure_ascii=False),
            encoding='utf-8')
        print(json.dumps({key: metadata[key] for key in ('version', 'archive', 'archive_bytes', 'files',
                                                       'runtime_env_included', 'secrets_excluded_from_build',
                                                       'old_user_database_excluded')}, ensure_ascii=False))
    finally:
        # Only remove the staging directory exclusively created by this run.
        if staging.exists() and not staging.is_symlink() and staging.resolve() == PRIVATE.resolve() / '.building':
            shutil.rmtree(staging)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidate', action='store_true', help='Keep latest and previous unchanged')
    mira = parser.add_mutually_exclusive_group()
    mira.add_argument('--with-mira', dest='mira', action='store_const', const='1', help='Include paid Mira (default)')
    mira.add_argument('--without-mira', dest='mira', action='store_const', const='0', help='Build a site without Mira')
    args = parser.parse_args()
    if args.mira is not None:
        os.environ['FATE_INCLUDE_MIRA'] = args.mira
    if include_mira():
        subprocess.run([shutil.which('npm') or 'npm', 'run', 'build'], cwd=TH / 'backend/mira_web', check=True)
    main(candidate=args.candidate)
