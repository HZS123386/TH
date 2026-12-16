"""Build output goes over verified SSH. Only the first installation sends runtime.env."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import secrets
import shlex
import subprocess
import tarfile
from datetime import datetime, timezone
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DOMAIN = 'https://fateastra.top'
SSH = ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
       '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ConnectTimeout=15',
       '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
       '-o', 'HostName=43.152.247.82', '-o', 'User=ubuntu', '-p', '22', 'fatenatal-prod']


def remote(command, body=b'', capture=False):
    return subprocess.run([*SSH, 'sudo -n ' + command], input=body, check=True,
                          stdout=subprocess.PIPE if capture else None).stdout


def archive():
    paths = {name: HERE / name for name in ['compose.yaml', 'Sitefile', 'Caddyfile']}
    for name in ['dist-server/main.js', 'scripts/order-stats.mjs', 'package.json']:
        paths[name] = ROOT / name
    for p in (ROOT / 'dist').rglob('*'):
        if p.is_file():
            name = p.relative_to(ROOT).as_posix()
            if not re.fullmatch(r'dist/(?:index\.html|(?:assets|licenses)/[\w.-]+\.(?:js|css|woff2|webp|jpg|txt|svg))', name):
                raise ValueError('Unexpected static file: ' + name)
            paths[name] = p
    if 'dist/index.html' not in paths:
        raise RuntimeError('Missing frontend build')
    payload = io.BytesIO()
    with tarfile.open(fileobj=payload, mode='w:gz') as tar:
        for name, path in paths.items():
            if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
                raise ValueError('Unsafe path: ' + name)
            data = path.read_bytes()
            if name in {'Caddyfile', 'Sitefile', 'compose.yaml'}:
                data = data.replace(b'\r\n', b'\n')
            if re.search(rb'(?:sk-(?:proj-)?[A-Za-z0-9_-]{32,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)', data):
                raise ValueError('Possible credential in ' + name)
            item = tarfile.TarInfo(name)
            item.size, item.mode = len(data), 0o644
            tar.addfile(item, io.BytesIO(data))
    return payload.getvalue()


def install_settings_once():
    settings = '/opt/fateastra/shared/runtime.env'
    exists = remote(f"sh -c 'if test -s {settings}; then echo yes; else echo no; fi'", capture=True)
    if exists.strip() == b'yes':
        return
    if exists.strip() != b'no':
        raise RuntimeError('Unexpected remote configuration status')
    path = ROOT / 'deploy' / '.env.production'
    subprocess.run(['node', '--env-file=' + str(path), 'dist-server/main.js', '--check-production'],
                   check=True, cwd=ROOT)
    data = path.read_text(encoding='utf-8-sig')
    if not {'H5_DOMAIN=fateastra.top', 'SUNLANDS_H5_RETURN_URL=' + DOMAIN + '/',
            'PAYMENT_MODE=live', 'PAYMENT_AMOUNT_SATANG=3200'} <= set(data.splitlines()):
        raise RuntimeError('Unexpected live site configuration')
    if not re.search(r'^OPENAI_API_KEY=.+$', data, re.M):
        raise RuntimeError('First installation needs a server-side model key')
    script = """from pathlib import Path
import os,sys
os.umask(0o077)
d=Path('/opt/fateastra/shared')
d.mkdir(parents=True,exist_ok=True)
b=sys.stdin.buffer.read()
if len(b)!=int(sys.argv[1]): raise RuntimeError('Incomplete settings upload')
with (d/'runtime.env').open('xb') as f: f.write(b)
"""
    raw = data.encode()
    remote('python3 -c ' + shlex.quote(script) + ' ' + str(len(raw)), raw)
    print('Installed server settings separately with restricted permissions.', flush=True)


def verify_public():
    with urlopen(DOMAIN + '/api/health', timeout=15) as response:
        info = json.load(response)
        if response.url != DOMAIN + '/api/health' or any(info.get(k) != v for k, v in {
            'ok': True, 'mode': 'live', 'method': 'FM_ANTOM_TRUEMONEY', 'currency': 'THB',
            'returnOrigin': DOMAIN}.items()):
            raise RuntimeError('Unexpected public payment endpoint')
    with urlopen(DOMAIN + '/', timeout=15) as response:
        if response.url != DOMAIN + '/' or '黄大仙灵签' not in response.read().decode():
            raise RuntimeError('Unexpected public page')
    print(f"Public HTTPS OK · {DOMAIN}/ · TrueMoney · {info['amount'] / 100:g} THB")


def main():
    parser = argparse.ArgumentParser()
    settings = parser.add_mutually_exclusive_group()
    settings.add_argument('--stage', action='store_true', help='Install only the private service before DNS is ready')
    settings.add_argument('--connect', action='store_true', help='Connect the current release to the shared gateway')
    settings.add_argument('--check', action='store_true', help='Check deployed files and HTTPS without publishing')
    args = parser.parse_args()
    if args.check or args.connect:
        action = 'connect' if args.connect else 'check'
        remote('python3 - ' + action, (HERE / 'release.py').read_bytes())
    else:
        blob = archive()
        digest = hashlib.sha256(blob).hexdigest()
        stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S') + '-' + secrets.token_hex(3)
        print('Publishing fateastra.top · ' + stamp, flush=True)
        install_settings_once()
        unpack = """import hashlib,tarfile,sys,io,os
from pathlib import Path
os.umask(0o022)
raw=sys.stdin.buffer.read()
if hashlib.sha256(raw).hexdigest()!=sys.argv[2]: raise RuntimeError('Incomplete upload')
release=Path('/opt/fateastra/releases')/sys.argv[1]
release.mkdir(parents=True)
with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tf:
    if any(not m.isfile() for m in tf): raise RuntimeError('Unexpected archive entry')
    tf.extractall(release,filter='data')
"""
        remote('python3 -c ' + shlex.quote(unpack) + ' ' + stamp + ' ' + digest, blob)
        action = 'stage' if args.stage else 'publish'
        remote('python3 - ' + action + ' ' + stamp, (HERE / 'release.py').read_bytes())
    if not args.stage:
        verify_public()


if __name__ == '__main__':
    main()
