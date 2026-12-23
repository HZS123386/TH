"""Run on the FATE host over SSH. Never replace or restart the shared gateway."""
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time

ROOT = Path('/opt/fateastra')
SHARED = ROOT / 'shared'
CURRENT = ROOT / 'current'
GATEWAY = 'astro-life-gateway'
CONFIG = Path('/opt/astro-life-report/shared/Caddyfile')
NAME = 'fateastra.top'
UP = ['docker', 'compose', '-p', 'fateastra']
TEMPLATE = re.compile(r'[0-9]{8}-[0-9]{6}-[0-9a-f]{6}')


def read(*args, data=None):
    return subprocess.check_output(args, input=data)


def edge(*args, data=None):
    return read('docker', 'exec', '-i', GATEWAY, *args, data=data)


def check_api(raw):
    info = json.loads(raw)
    if any(info.get(k) != v for k, v in {
        'ok': True, 'method': 'FM_ANTOM_TRUEMONEY', 'mode': 'live', 'currency': 'THB',
        'amount': 3200, 'returnOrigin': 'https://' + NAME,
    }.items()):
        raise RuntimeError('Unexpected payment configuration')


def check_private(release):
    def grab(path):
        return edge('wget', '-T', '8', '-qO-', 'http://fateastra-h5:8080/' + path)
    check_api(grab('api/health'))
    if (release / 'dist-admin').is_dir():
        for path in (release / 'dist-admin').rglob('*'):
            if path.is_file():
                route = path.relative_to(release / 'dist-admin').as_posix()
                if grab('admin/' + ('' if route == 'index.html' else route)) != path.read_bytes():
                    raise RuntimeError('Admin asset mismatch')
    for path in (release / 'dist').rglob('*'):
        if path.is_file():
            route = path.relative_to(release / 'dist').as_posix()
            if grab('' if route == 'index.html' else route) != path.read_bytes():
                raise RuntimeError('Mismatch on ' + route)
    print('Private gateway, static files and live API OK · ' + release.name, flush=True)


def public(path='', host=NAME):
    return read('curl', '-fsS', '--max-time', '8', '--resolve', host + ':443:127.0.0.1',
                'https://' + host + '/' + path)


def check_tls(release, wait=False):
    until = time.monotonic() + (90 if wait else 0)
    while True:
        try:
            check_api(public('api/health'))
            if public() != (release / 'dist/index.html').read_bytes():
                raise RuntimeError('Unexpected HTML over HTTPS')
            if (release / 'dist-admin').is_dir():
                if public('admin/') != (release / 'dist-admin/index.html').read_bytes():
                    raise RuntimeError('Unexpected admin over HTTPS')
                for route in ['session','lots/stats','lots/export']:
                    status = read('curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8',
                                  '--resolve', NAME + ':443:127.0.0.1', 'https://' + NAME + '/api/admin/' + route)
                    if status != b'401':
                        raise RuntimeError('Admin session check failed: ' + route + ' ' + status.decode())
            print('Gateway HTTPS and payment return origin verified.', flush=True)
            return
        except subprocess.CalledProcessError:
            if time.monotonic() >= until:
                raise
            time.sleep(4)


def same_config():
    generated = json.loads(edge('caddy', 'adapt', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile'))
    live = json.loads(edge('wget', '-qO-', 'http://127.0.0.1:2019/config/'))
    if generated != live or CONFIG.read_bytes() != edge('cat', '/etc/caddy/Caddyfile'):
        raise RuntimeError('Gateway file and live configuration differ, refusing to overwrite')


def reload_config(content):
    # The shared Caddyfile is a single-file bind mount. Keep its inode and permissions.
    with CONFIG.open('r+b') as stream:
        stream.write(content)
        stream.truncate()
        stream.flush()
        os.fsync(stream.fileno())
    edge('caddy', 'reload', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile')


def connect(release):
    block = (release / 'Caddyfile').read_bytes().strip()
    if not block.startswith(b'# BEGIN FATEASTRA H5\nfateastra.top {') or not block.endswith(b'# END FATEASTRA H5'):
        raise RuntimeError('Unexpected site template')
    with (CONFIG.parent / 'fateluma-gateway.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        prior = CONFIG.read_bytes()
        if block in prior:
            return
        if b'fateastra.top' in prior or b'FATEASTRA H5' in prior:
            raise RuntimeError('An existing domain block differs. Inspect it before editing.')
        same_config()
        candidate = prior.rstrip(b'\n') + b'\n\n' + block + b'\n'
        edge('caddy', 'validate', '--adapter', 'caddyfile', '--config', '-', data=candidate)
        backup = SHARED / 'backups' / ('Caddyfile-' + str(time.time_ns()))
        backup.write_bytes(prior)
        with backup.open('rb') as source:
            os.fsync(source.fileno())
        if CONFIG.read_bytes() != prior:
            raise RuntimeError('Gateway changed during validation')
        try:
            reload_config(candidate)
            same_config()
            for sibling in ['ipplay.top', 'fatehoro.top', 'fatescope.top']:
                public(host=sibling)
        except Exception:
            if CONFIG.read_bytes() == candidate:
                reload_config(prior)
            raise
        print('Added fateastra.top · shared gateway reloaded and existing sites verified.', flush=True)


def start(release):
    subprocess.run([*UP, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '100'], cwd=release, check=True)
    check_private(release)


def save_orders(label):
    for db in (SHARED / 'orders').glob('live-*.sqlite'):
        copy = SHARED / 'backups' / (label + '-' + db.name)
        with sqlite3.connect(db.as_uri() + '?mode=ro', uri=True) as original, sqlite3.connect(copy) as backup:
            original.backup(backup)
            if backup.execute('PRAGMA quick_check').fetchone() != ('ok',):
                raise RuntimeError('Order backup failed')
        print('Saved a verified SQLite backup.', flush=True)


def install_admin():
    run = SHARED / 'admin-run'
    if run.is_symlink():
        raise RuntimeError('Unexpected admin run path')
    run.mkdir(mode=0o700, exist_ok=True)
    os.chown(run, 1000, 1000)
    run.chmod(0o700)
    credentials = SHARED / 'admin.json'
    if credentials.is_symlink():
        raise RuntimeError('Unexpected admin credentials path')
    if not credentials.exists():
        if (CURRENT / 'dist-admin').is_dir():
            raise RuntimeError('Restore independent administrator settings before updating')
        # One-time transfer on this host only. No FATE session, plaintext password or shared signing key.
        names = read('docker','ps','--format','{{.Names}}').decode().splitlines()
        sources = [n for n in names if re.fullmatch(r'astro-life-report-v[0-9]+', n)]
        if len(sources) != 1:
            raise RuntimeError('Cannot identify the initial administrator source')
        source = sources[0]
        mounts = json.loads(read('docker','inspect','-f','{{json .Mounts}}',source))
        if not any(d['Destination'] == '/run/fateastra' and not d['RW'] and
                   d['Source'].startswith('/opt/fateastra/analytics/releases/') for d in mounts):
            raise RuntimeError('Unexpected initial administrator source')
        script = ("import os,json;print(json.dumps(dict(username=os.environ['ADMIN_USERNAME'],"
                  "verifier=os.environ['ADMIN_PASSWORD_HASH'])))")
        account = json.loads(read('docker','exec',source,'python','-c',script))
        if not account['username'] or not re.fullmatch(r'scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{128}',account['verifier']):
            raise RuntimeError('Invalid administrator verifier format')
        with credentials.open('x',encoding='utf8') as out:
            json.dump(account, out)
            out.flush()
            os.fsync(out.fileno())
            os.fchmod(out.fileno(), 0o400)
            os.fchown(out.fileno(),1000,1000)
    if not credentials.is_file() or credentials.stat().st_uid != 1000 or credentials.stat().st_mode & 0o377:
        raise RuntimeError('Check administrator file permissions')


def preflight(release):
    standalone = ['docker','run','--rm','--read-only','--network','none','--user','1000:1000',
                  '--cap-drop','ALL','--security-opt','no-new-privileges:true']
    subprocess.run([*standalone,'-v',str(release/'Sitefile')+':/etc/caddy/Caddyfile:ro',
                    'caddy:2-alpine','caddy','validate','--adapter','caddyfile','--config','/etc/caddy/Caddyfile'],check=True)
    subprocess.run([*standalone,'--cpus','0.65','--memory','384m','--tmpfs','/tmp:size=96m,mode=1777,noexec,nosuid,nodev',
                    '-v',str(release/'reader')+':/app:ro','-v',str(SHARED/'orders')+':/orders:ro',
                    '-v',str(SHARED/'admin.json')+':/run/secrets/admin.json:ro',
                    'python:3.12-slim-bookworm','python','-B','/app/smoke.py'], check=True)


def publish(action):
    name = sys.argv[2]
    if not TEMPLATE.fullmatch(name):
        raise ValueError('Invalid release')
    release = ROOT / 'releases' / name
    if release.resolve() != release:
        raise ValueError('Unexpected target')
    previous = CURRENT.resolve(strict=True) if CURRENT.is_symlink() else None
    if action == 'publish' and (release / 'Caddyfile').read_bytes().strip() not in CONFIG.read_bytes():
        raise RuntimeError('Shared gateway differs. Existing site left intact.')
    if previous and previous.parent != ROOT / 'releases':
        raise RuntimeError('Invalid release pointer')
    for container in ('fateastra-h5', 'fateastra-api', 'fateastra-admin'):
        existing = read('docker', 'ps', '-a', '--filter', 'name=^/' + container + '$', '--format', '{{.Names}}')
        if existing and read('docker', 'inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}',
                             container).strip() != b'fateastra':
            raise RuntimeError('Conflicting container name')
    if not (SHARED / 'runtime.env').is_file() or (SHARED / 'runtime.env').stat().st_mode & 0o077:
        raise RuntimeError('Check the server settings file permissions')
    orders = SHARED / 'orders'
    orders.mkdir(mode=0o700, exist_ok=True)
    os.chown(orders, 1000, 1000)
    subprocess.run([*UP, 'config', '--quiet'], cwd=release, check=True)
    subprocess.run(['docker', 'run', '--rm', '--network', 'none', '--read-only', '--user', 'node',
                    '--env-file', str(SHARED / 'runtime.env'), '-v', str(release) + ':/app:ro',
                    'node:24-bookworm-slim', 'node', '/app/dist-server/main.js', '--check-production'], check=True)
    save_orders(name)
    if (release / 'dist-admin').is_dir():
        install_admin()
        preflight(release)
    try:
        start(release)
        if action == 'publish':
            if (release / 'Caddyfile').read_bytes().strip() not in CONFIG.read_bytes():
                raise RuntimeError('Existing shared site route required. Shared gateway not changed.')
            check_tls(release, wait=True)
        pointer = ROOT / ('current-' + name)
        pointer.symlink_to(release)
        pointer.replace(CURRENT)
    except Exception:
        if previous:
            print('Restoring previous release. Orders are left intact.', flush=True)
            if not (previous / 'dist-admin').exists() and (release / 'dist-admin').exists():
                subprocess.run([*UP, 'stop', 'admin'],cwd=release,check=False)
            start(previous)
        raise


if __name__ == '__main__':
    os.umask(0o077)
    (SHARED / 'backups').mkdir(exist_ok=True)
    with (SHARED / 'release.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        action = sys.argv[1]
        if action in ['check', 'connect']:
            current = CURRENT.resolve(strict=True)
            check_private(current)
            if action == 'connect':
                connect(current)
            check_tls(current, wait=action == 'connect')
        elif action in ['stage', 'publish']:
            publish(action)
        else:
            raise ValueError('Invalid operation')
