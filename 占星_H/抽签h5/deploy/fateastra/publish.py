"""Build output goes over verified SSH. Only the first installation sends runtime.env."""
import argparse
import errno
import hashlib
import io
import json
from pathlib import Path
import re
import secrets
import shlex
import subprocess
import sys
import tarfile
import time
from datetime import datetime, timezone
from urllib.request import urlopen
from urllib.error import HTTPError

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
from admin.deploy import files as admin_files
DOMAIN = 'https://fateastra.top'
SSH = ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
       '-o', 'ConnectionAttempts=3', '-o', 'IPQoS=none',
       '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ConnectTimeout=15',
       '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
       '-o', 'HostName=43.152.247.82', '-o', 'User=ubuntu', '-p', '22', 'fatenatal-prod']


def remote(command, body=b'', capture=False):
    return subprocess.run([*SSH, 'sudo -n ' + command], input=body, check=True,
                          stdout=subprocess.PIPE if capture else None).stdout


# Retry transport only. Starting a release or changing any settings must never
# be repeated automatically after losing the final acknowledgement.
RECEIVER = """import fcntl,hashlib,io,os,re,sys,tarfile
from pathlib import Path
root=Path('/opt/fateastra')
stamp,digest,size=sys.argv[1:]
if not re.fullmatch('[0-9]{8}-[0-9]{6}-[0-9a-f]{6}', stamp): raise ValueError('Invalid version')
size=int(size)
release=root/'releases'/stamp
temp=root/'shared'/('upload-'+stamp+'.tmp')
os.umask(0o077)
with temp.open('a+b',buffering=0) as stream:
    fcntl.flock(stream,fcntl.LOCK_EX)
    if release.exists(): raise RuntimeError('Review existing release before continuing')
    stream.seek(0,os.SEEK_END)
    print(stream.tell(),flush=True)
    while stream.tell()<size:
        data=sys.stdin.buffer.read1(min(32768,size-stream.tell()))
        if not data: sys.exit(10)
        stream.write(data)
    stream.seek(0)
    raw=stream.read()
    if hashlib.sha256(raw).hexdigest()!=digest: raise RuntimeError('Upload checksum mismatch')
    os.umask(0o022)
    release.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tf:
        if any(not m.isfile() for m in tf): raise RuntimeError('Unexpected archive entry')
        tf.extractall(release,filter='data')
temp.unlink()
"""


def upload(stamp, blob):
    digest = hashlib.sha256(blob).hexdigest()
    command = 'sudo -n python3 -c ' + shlex.quote(RECEIVER) + f' {stamp} {digest} {len(blob)}'
    for attempt in range(4):
        with subprocess.Popen([*SSH,command], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            reply = proc.stdout.readline().strip()
            if reply.isdigit() and 0 <= int(reply) <= len(blob):
                offset = int(reply)
                print(f'Uploading verified build from byte {offset} of {len(blob)}.',flush=True)
                try:
                    for pos in range(offset,len(blob),24576):
                        proc.stdin.write(blob[pos:pos+24576])
                        proc.stdin.flush()
                        time.sleep(.08)
                except OSError as exc:
                    # Windows reports a closed SSH pipe as EINVAL on some writes.
                    if not isinstance(exc, BrokenPipeError) and not (sys.platform == 'win32' and exc.errno == errno.EINVAL):
                        raise
            proc.communicate()
            if proc.returncode == 0 and reply.isdigit():
                return
            if proc.returncode not in (10,255) or attempt == 3:
                raise RuntimeError('Upload interrupted. Site activation has not started.')
        time.sleep(2 ** attempt)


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
    paths.update(admin_files())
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
    if not re.search(r'^(?:XINGLUO|OPENAI)_API_KEY=.+$', data, re.M):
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


def verify_public(expected_index):
    with urlopen(DOMAIN + '/api/health', timeout=15) as response:
        info = json.load(response)
        if response.url != DOMAIN + '/api/health' or any(info.get(k) != v for k, v in {
            'ok': True, 'mode': 'live', 'method': 'FM_ANTOM_TRUEMONEY', 'currency': 'THB',
            'amount': 3200, 'returnOrigin': DOMAIN}.items()):
            raise RuntimeError('Unexpected public payment endpoint')
    with urlopen(DOMAIN + '/', timeout=15) as response:
        if response.url != DOMAIN + '/' or response.read() != expected_index:
            raise RuntimeError('Unexpected public page')
    print(f"Public HTTPS OK · {DOMAIN}/ · TrueMoney · {info['amount'] / 100:g} THB")
    admin_index = remote('cat /opt/fateastra/current/dist-admin/index.html', capture=True)
    with urlopen(DOMAIN + '/admin/', timeout=15) as response:
        if response.url != DOMAIN + '/admin/' or response.read() != admin_index:
            raise RuntimeError('Unexpected admin page')
    for path in ('session', 'lots/stats', 'lots/export'):
        try:
            with urlopen(DOMAIN + '/api/admin/' + path, timeout=15) as response:
                raise RuntimeError('Unexpected unauthenticated admin access')
        except HTTPError as error:
            if error.code != 401 or 'no-store' not in error.headers.get('Cache-Control', ''):
                raise
    print('Admin HTTPS and authentication boundary OK.', flush=True)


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
        expected_index = remote('cat /opt/fateastra/current/dist/index.html', capture=True)
    else:
        expected_index = (ROOT / 'dist' / 'index.html').read_bytes()
        blob = archive()
        stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S') + '-' + secrets.token_hex(3)
        print('Publishing fateastra.top · ' + stamp, flush=True)
        install_settings_once()
        upload(stamp, blob)
        action = 'stage' if args.stage else 'publish'
        remote('python3 - ' + action + ' ' + stamp, (HERE / 'release.py').read_bytes())
    if not args.stage:
        verify_public(expected_index)


if __name__ == '__main__':
    main()
