"""Publish landing ingress routes with rollback; preserve existing domain sites."""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path('/opt/astro-life-report')
WEB = 'ipplay-web-1'
SOURCE = Path('/opt/ipplay/current/deploy/server/Caddyfile').resolve()
COMPOSE = SOURCE.with_name('compose.yaml')
COMPOSE_ENV = SOURCE.parents[2] / '.env'
SHARED = ROOT / 'shared' / 'Caddyfile'
MOUNT = f'{SHARED}:/etc/caddy/Caddyfile:ro'
PAYMENT_DOMAIN = 'pay.ipplay.top'
PAYMENT_ADMIN_DOMAIN = 'pay-admin.ipplay.top'


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def add_domain_routes(config: bytes, routes: bytes) -> bytes:
    """Place the landing routes inside the original public domain site."""
    newline = b'\r\n' if b'\r\n' in config else b'\n'
    routes = routes.replace(b'\r\n', b'\n').rstrip().replace(b'\n', newline) + newline
    headers = list(re.finditer(
        rb'(?m)^\{\$APP_DOMAIN:ipplay\.top\}(?:, www\.\{\$APP_DOMAIN:ipplay\.top\})? \{\r?\n', config))
    if len(headers) != 1:
        raise RuntimeError('Expected exactly one original public domain site')
    start = headers[0].end()
    end = config.index(b'\n}', start)
    site = config[start:end]
    routes = routes.strip(b'\r\n')
    if b'# BEGIN FATE landing routes' in site:
        if site.count(routes) != 1:
            raise RuntimeError('Existing domain landing routes differ; inspect before updating')
        return config
    anchor = b'    handle /api/v1/* {'
    if site.count(anchor) != 1:
        raise RuntimeError('Expected the original API route in the public domain site')
    changed = site.replace(anchor, routes + newline + anchor, 1)
    return config[:start] + changed + config[end:]


def update_ip_routes(config: bytes, block: bytes, previous_ip_routes: Path | None) -> bytes:
    if b'http://129.226.126.212 {' not in block:
        raise RuntimeError('Expected the FATE public IP site template')
    # Caddy's global options must precede site blocks. Do not replace unrelated
    # global settings: stop for inspection if this gateway acquires any others.
    marker = b'# Shared routes keep the existing HTTP entry available for credential migration.'
    global_options = b''
    if block.startswith(b'{\n'):
        offset = block.index(marker)
        global_options, block = block[:offset], block[offset:]
        if b'default_sni 129.226.126.212' not in global_options:
            raise RuntimeError('Unexpected global options')
        if config.startswith(global_options):
            sites = config[len(global_options):]
        elif config.lstrip().startswith(b'{') and not config.lstrip().startswith(b'{$'):
            raise RuntimeError('Inspect existing global options before changing them')
        else:
            sites = config
    else:
        sites = config
    if b'http://129.226.126.212 {' in config:
        if previous_ip_routes is None:
            raise RuntimeError('Updating an existing IP site requires its exact previous block')
        previous = previous_ip_routes.read_bytes().strip()
        if global_options and previous.startswith(global_options):
            previous = previous[len(global_options):].strip()
        if not previous or sites.count(previous) != 1:
            raise RuntimeError('Previous IP configuration does not match; leave the gateway unchanged')
        return global_options + sites.replace(previous, block.strip(), 1)
    return global_options + sites.rstrip() + b'\n\n' + block + b'\n'


def add_dedicated_site(config: bytes, site: bytes) -> tuple[bytes, str]:
    hosts = re.findall(rb'(?m)^([^#\s][^\r\n{]*?) \{[ \t]*$', site)
    if (not site.startswith(b'# BEGIN FATE dedicated domain\n')
            or not site.endswith(b'# END FATE dedicated domain')
            or hosts not in ([b'fatehoro.top', b'www.fatehoro.top'],
                             [PAYMENT_DOMAIN.encode(), PAYMENT_ADMIN_DOMAIN.encode()])):
        raise RuntimeError('Expected a dedicated FATE domain site template')
    if any(host in config for host in hosts):
        raise RuntimeError('Dedicated domain already exists; inspect its configuration before changing it')
    return config.rstrip() + b'\n\n' + site + b'\n', hosts[0].decode()


def publish_mounted_sites(gateway: str, site: bytes, release: str):
    container_config = '/etc/caddy/Caddyfile'
    running = json.loads(run('docker', 'inspect', gateway))[0]
    shared = ROOT / 'shared'
    source = shared / 'Caddyfile'
    if not any(mount['Type'] == 'bind' and (
        (mount['Destination'] == container_config and Path(mount['Source']).resolve() == source.resolve())
        or (mount['Destination'] == '/etc/caddy' and Path(mount['Source']).resolve() == shared.resolve())
    ) for mount in running['Mounts']):
        raise RuntimeError('Expected the active gateway to mount its shared Caddyfile')

    original = source.read_bytes()
    if original != subprocess.check_output(['docker', 'exec', gateway, 'cat', container_config]):
        raise RuntimeError('The gateway Caddyfile differs from the mounted source')
    if site in original:
        candidate = original
    else:
        candidate, domain = add_dedicated_site(original, site)
        if domain != PAYMENT_DOMAIN:
            raise RuntimeError('Expected the two payment sites')
    backend = json.loads(run('docker', 'inspect', 'astro-life-report-pay'))[0]
    if backend['State']['Health']['Status'] != 'healthy':
        raise RuntimeError('The dedicated payment backend is not healthy')
    subprocess.run(['docker', 'exec', '-i', '-w', '/etc/caddy', gateway, 'caddy', 'validate',
                    '--config', '-', '--adapter', 'caddyfile'], input=candidate, check=True, capture_output=True)

    def fetch(host: str, path: str, *, retry: bool = False):
        retries = ('--retry', '8', '--retry-delay', '3', '--retry-all-errors', '--retry-max-time', '45') if retry else ()
        return run('curl', '--fail', '--silent', '--show-error', '--max-time', '12', *retries,
                   '--resolve', f'{host}:443:127.0.0.1', f'https://{host}{path}')

    existing_sites = (('ipplay.top', '/thai-landing/'), ('fatehoro.top', '/'))
    for host, path in existing_sites:
        fetch(host, path)
    backup = None
    if candidate != original:
        backup = shared / 'backups' / f'payment-ingress-{release}'
        backup.mkdir(parents=True, mode=0o700, exist_ok=False)
        (backup / 'Caddyfile').write_bytes(original)
    if source.read_bytes() != original:
        raise RuntimeError('The gateway changed during validation')
    reload = ('docker', 'exec', gateway, 'caddy', 'reload', '--config', container_config, '--adapter', 'caddyfile')
    try:
        if backup:
            source.write_bytes(candidate)
            run(*reload)
        report = fetch(PAYMENT_DOMAIN, '/thai-landing/report.html', retry=True)
        admin = fetch(PAYMENT_ADMIN_DOMAIN, '/admin/', retry=True)
        if '<base href="/thai-landing/">' not in report or '/admin/admin.js' not in admin:
            raise RuntimeError('The payment return page or admin page did not load')
        for host, path in existing_sites:
            fetch(host, path)
        if json.loads(run('docker', 'inspect', gateway))[0]['Id'] != running['Id']:
            raise RuntimeError('The gateway container changed during publication')
    except BaseException:
        if backup:
            source.write_bytes(original)
            run(*reload)
        raise
    print(json.dumps({'payment': f'https://{PAYMENT_DOMAIN}/',
                      'admin': f'https://{PAYMENT_ADMIN_DOMAIN}/admin/', 'backup': str(backup) if backup else None}))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('ip_routes', type=Path, nargs='?')
    parser.add_argument('previous_ip_routes', type=Path, nargs='?')
    parser.add_argument('--domain-routes', type=Path)
    parser.add_argument('--site-routes', type=Path, help='Dedicated FATE domain site block')
    parser.add_argument('--gateway', choices=('astro-life-gateway',),
                        help='Publish the two payment sites to the mounted gateway')
    parser.add_argument('--release')
    args = parser.parse_args()
    if not args.ip_routes and not args.site_routes:
        parser.error('Specify an IP route template or --site-routes')
    domain_update = bool(args.domain_routes or args.site_routes)
    if domain_update and not re.fullmatch(r'v\d{4}\.\d{2}\.\d{2}\.[1-9]\d*', args.release or ''):
        parser.error('Domain configuration updates require a new vYYYY.MM.DD.N release')
    if args.gateway:
        if not args.site_routes or args.ip_routes or args.domain_routes:
            parser.error('The mounted gateway update requires only --site-routes and --release')
        site = args.site_routes.read_bytes().replace(b'\r\n', b'\n').strip()
        publish_mounted_sites(args.gateway, site, args.release)
        return

    import yaml

    # The gateway is reloaded in place; existing containers are never recreated.
    before_id = run('docker', 'inspect', WEB, '--format', '{{.Id}}').strip()
    backup = (Path('/opt/ipplay/shared/config-releases') / args.release if domain_update else
              ROOT / 'shared' / 'backups' / datetime.datetime.now().strftime('ingress-%Y%m%d-%H%M%S'))
    backup.mkdir(parents=True, mode=0o700, exist_ok=False)
    run('docker', 'cp', f'{WEB}:/etc/caddy/Caddyfile', str(backup / 'Caddyfile.container'))
    original_source, original_compose = SOURCE.read_bytes(), COMPOSE.read_bytes()
    original_live = (backup / 'Caddyfile.container').read_bytes()
    if original_source != original_live:
        raise RuntimeError('Live gateway differs from its source; inspect before modifying it')
    (backup / 'Caddyfile.source').write_bytes(original_source)
    (backup / 'compose.yaml').write_bytes(original_compose)
    combined = original_live
    if args.ip_routes:
        combined = update_ip_routes(combined, args.ip_routes.read_bytes(), args.previous_ip_routes)
    if args.domain_routes:
        combined = add_domain_routes(combined, args.domain_routes.read_bytes())
    site_domain = None
    if args.site_routes:
        site = args.site_routes.read_bytes().replace(b'\r\n', b'\n').strip()
        combined, site_domain = add_dedicated_site(combined, site)
    text = original_compose.decode()
    newline = '\r\n' if '\r\n' in text else '\n'
    start = text.index('\n  web:')
    # Locate service boundaries, excluding its nested properties.
    boundaries = list(re.finditer(r'(?m)^  [A-Za-z][A-Za-z0-9_-]*:\s*$', text[start + 1:]))
    assert boundaries and boundaries[0].start() == 0
    end = start + 1 + boundaries[1].start() if len(boundaries) > 1 else len(text)
    section = text[start:end]
    marker = f'    volumes:{newline}'
    assert section.count(marker) == 1
    changed = section if MOUNT in text else section.replace(marker, marker + f'      - {MOUNT}{newline}', 1)
    patched = text[:start] + changed + text[end:]
    new_yaml = yaml.safe_load(patched)
    expected = yaml.safe_load(text)
    if MOUNT not in expected['services']['web']['volumes']:
        expected['services']['web']['volumes'].insert(0, MOUNT)
    assert expected == new_yaml, 'Only the gateway config mount may change'
    releases_file = SOURCE.with_name('releases.json')
    receipt = Path('/opt/ipplay/shared/releases') / f'{args.release}.json'
    release_history = None
    if domain_update:
        if receipt.exists():
            raise RuntimeError('Configuration release receipt already exists')
        release_history = json.loads(releases_file.read_text())
        if any(item['version'] == args.release for item in release_history['releases']):
            raise RuntimeError('Configuration release version already exists')
        (backup / 'releases.before.json').write_bytes(releases_file.read_bytes())

    candidate = backup / 'Caddyfile.candidate'
    candidate.write_bytes(combined)
    temporary = '/tmp/Caddyfile.astro-candidate'
    run('docker', 'cp', str(candidate), f'{WEB}:{temporary}')
    run('docker', 'exec', WEB, 'caddy', 'validate', '--config', temporary, '--adapter', 'caddyfile')
    published = (f'https://{site_domain}/' if site_domain else
                 'https://ipplay.top/thai-landing/' if args.domain_routes else 'https://129.226.126.212/')
    result = {'published': published,
              'existing_domain_ok': True, 'gateway_container_unchanged': True, 'backup': str(backup)}
    try:
        SHARED.write_bytes(combined)
        SHARED.chmod(0o644)
        SOURCE.write_bytes(combined)
        COMPOSE.write_text(patched)
        run('docker', 'compose', '--env-file', str(COMPOSE_ENV), '-f', str(COMPOSE), 'config', '--quiet')
        run('docker', 'cp', str(SHARED), f'{WEB}:/etc/caddy/Caddyfile')
        run('docker', 'exec', WEB, 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile')
        if args.ip_routes:
            run('curl', '--fail', '--silent', '--show-error', '--max-time', '10', '-H', 'Host: 129.226.126.212', 'http://127.0.0.1/health')
        run('curl', '--fail', '--silent', '--show-error', '--max-time', '10', '--resolve', 'ipplay.top:443:127.0.0.1', 'https://ipplay.top/')
        if args.domain_routes:
            html = run('curl', '--fail', '--silent', '--show-error', '--max-time', '15', '--resolve',
                       'ipplay.top:443:127.0.0.1', 'https://ipplay.top/thai-landing/')
            assert '<base href="/thai-landing/">' in html, 'Landing domain did not reach Flutter'
        if site_domain:
            # Certificate issuance may take a moment after the DNS records are saved.
            tarot_site = b'root * /data/fatespread-site/current' in site
            mounted_tarot = b'rewrite @fateTarotRoot /tarot{path}' in site
            entry = published if tarot_site or mounted_tarot else f'{published}thai-landing/'
            resolve = f'{site_domain}:443:127.0.0.1'
            html = run('curl', '--fail', '--silent', '--show-error', '--max-time', '10',
                       '--retry', '8', '--retry-delay', '3', '--retry-all-errors', '--retry-max-time', '45',
                       '--resolve', resolve, entry)
            if mounted_tarot:
                source_html = run('curl', '--fail', '--silent', '--show-error', '--max-time', '10',
                                  '--resolve', resolve, f'{published}tarot/')
                assert html == source_html, 'Dedicated domain did not serve the mounted Tarot page'
            elif tarot_site:
                source_html = run('curl', '--fail', '--silent', '--show-error', '--max-time', '10',
                                  '--resolve', 'fatespread.top:443:127.0.0.1', 'https://fatespread.top/')
                assert html == source_html, 'Dedicated domain did not serve the published Tarot page'
            else:
                assert '<base href="/thai-landing/">' in html, 'Dedicated domain did not reach Flutter'
            if site_domain == PAYMENT_DOMAIN:
                report = run('curl', '--fail', '--silent', '--show-error', '--max-time', '15',
                             '--resolve', resolve, f'{published}thai-landing/report.html')
                if '<base href="/thai-landing/">' not in report:
                    raise RuntimeError('Payment domain did not serve the report return page')
        assert before_id == run('docker', 'inspect', WEB, '--format', '{{.Id}}').strip()
        if domain_update:
            result.update(version=args.release, date=args.release[1:11].replace('.', '-'),
                          recordType='configuration-update', status='deployed',
                          deployedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                          scope='fate-dedicated-domain-only' if site_domain else 'fate-landing-domain-routes-only',
                          productionBase=SOURCE.parents[2].name,
                          applicationImagesUnchanged=True, databaseMigration=False,
                          previousConfigSha256=hashlib.sha256(original_source).hexdigest(),
                          activeConfigSha256=hashlib.sha256(combined).hexdigest(),
                          rollback={'baseRelease': SOURCE.parents[2].name, 'gatewayConfig': str(backup / 'Caddyfile.source')})
            receipt.parent.mkdir(parents=True, exist_ok=True)
            with receipt.open('x') as output:
                json.dump(result, output, ensure_ascii=False, indent=2)
            release_history['releases'].insert(0, {**result, 'evidence': str(receipt)})
            releases_file.write_text(json.dumps(release_history, ensure_ascii=False, indent=2) + '\n')
            (backup / 'deployment.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
    except BaseException:
        SHARED.write_bytes(original_live)
        SOURCE.write_bytes(original_source)
        COMPOSE.write_bytes(original_compose)
        run('docker', 'cp', str(backup / 'Caddyfile.container'), f'{WEB}:/etc/caddy/Caddyfile')
        run('docker', 'exec', WEB, 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile')
        if release_history is not None:
            releases_file.write_bytes((backup / 'releases.before.json').read_bytes())
            receipt.unlink(missing_ok=True)
        raise
    print(json.dumps(result))


if __name__ == '__main__':
    main()
