"""Release on the FATE host. Build off the exact running image and keep the prior release intact."""
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import time

from integrate import apply, once

BASE = Path('/opt/astro-life-report')
CURRENT = BASE / 'current'
ARTIFACT = Path(__file__).resolve().parent
VERSION = ARTIFACT.name
HOST = 'fatehoro.top'
SITE = 'astro-life-report'
STATS = 'fateastra-stats-' + VERSION
RUN = ARTIFACT / 'run'
MOUNT = str(RUN) + ':/run/fateastra:ro'
NEW = BASE / 'releases' / VERSION
SUB = Path('TH/h5_admin')
FILES = ['service.py', 'lot_admin.py', 'web/admin.js', 'web/lots.js', 'web/lots.css']


def run(*args, cwd=None, data=None):
    return sp.check_output(args, cwd=cwd, input=data).strip()


def require(ok, name):
    if not ok:
        raise RuntimeError(name)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def verify_source(previous):
    require(CURRENT.is_symlink() and CURRENT.resolve() == previous and previous.parent == BASE / 'releases', 'FATE release changed')
    image = SITE + ':' + previous.name
    require(run('docker','inspect',SITE,'-f','{{.Config.Image}}').decode()==image, 'Image and release differ')
    require(run('docker','inspect',SITE,'-f','{{.Image}}') ==
            run('docker','image','inspect',image,'-f','{{.ID}}'), 'Image tag changed')
    for part in ('service.py','web/admin.js','web/index.html','web/admin.css'):
        checksum = run('docker','exec',SITE,'sha256sum','/app/TH/h5_admin/' + part).split()[0].decode()
        require(digest(previous / SUB / part) == checksum, 'Image has different ' + part)
    return image


def prepare(previous, base_image):
    shutil.copytree(previous, NEW, symlinks=True)
    apply(NEW / SUB, ARTIFACT)
    env, override = NEW / '.env', NEW / 'compose.override.yaml'
    require(not env.is_symlink() and not override.is_symlink(), 'Unexpected configuration links')
    env.write_text(once(env.read_text(), 'ASTRO_RELEASE=' + previous.name, 'ASTRO_RELEASE=' + VERSION))
    text = override.read_text()
    if 'ADMIN_LOTS_HOST:' in text:
        require("      ADMIN_LOTS_HOST: 'fatehoro.top'" in text, 'Unexpected host')
        text, n = re.subn(r'(?m)^      - /opt/fateastra/analytics/releases/[\d-]+/run:/run/fateastra:ro$', '      - '+MOUNT, text)
        require(n == 1,'Expected a single statistics reader mount')
    else:
        require('    volumes:' not in text, 'Review current app overrides')
        text = once(text, '    environment:\n', "    volumes:\n      - "+MOUNT+"\n    environment:\n      ADMIN_LOTS_HOST: 'fatehoro.top'\n")
    override.write_text(text)
    run('docker','compose','config','--quiet',cwd=NEW)
    manifest = NEW / 'manifest.json'
    m = json.loads(manifest.read_text())
    files = {row['path']:row for row in m['manifest']}
    context = ARTIFACT / 'image'
    for name in FILES:
        item = NEW / SUB / name
        require(item.resolve().is_relative_to(NEW / SUB), 'Bad file path')
        key = (SUB / name).as_posix()
        item.chmod(0o644)
        dest = context / name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(item,dest)
        files[key] = dict(path=key,bytes=item.stat().st_size,sha256=digest(item))
    for name in ('compose.override.yaml',):
        if name in files:
            files[name].update(bytes=(NEW/name).stat().st_size,sha256=digest(NEW/name))
    if m.get('archive'):
        m.update(parent_archive=m.pop('archive'),parent_archive_bytes=m.pop('archive_bytes',None))
    m.update(version=VERSION,previous_production_release=previous.name,manifest=list(files.values()),files=len(files),
             lots_reader=STATS,admin_update='Fateastra dashboard and read-only export')
    manifest.write_text(json.dumps(m,ensure_ascii=False,indent=2))
    recipe = 'FROM ' + base_image + '\nCOPY --chown=root:root . /app/TH/h5_admin/\n'
    run('docker','build','--network','none','-q','-t',SITE + ':' + VERSION,'-f','-',str(context),data=recipe.encode())
    print('Built FATE candidate from',previous.name,'only replacing five admin files',flush=True)


def reader():
    RUN.mkdir(mode=0o750)
    os.chown(RUN,1000,10001)
    run('docker','run','-d','--name',STATS,'--restart','unless-stopped','--network','none','--read-only',
        '--user','1000:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true',
        '--pids-limit','64','--memory','384m','--log-opt','max-size=5m','--log-opt','max-file=2',
        '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=160m,mode=1777',
        '-v',str(ARTIFACT/'reader')+':/app:ro','-v',str(RUN)+':/run/fateastra',
        '-v','/opt/fateastra/shared/orders:/orders:ro','-w','/app','python:3.12-slim-bookworm','python','-B','worker.py')
    for _ in range(40):
        if (RUN/'stats.sock').is_socket():
            return
        time.sleep(.25)
    raise RuntimeError('Reader failed to start')


def preview():
    sp.run(['docker','run','--rm','-i','--read-only','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges:true',
            '-v',MOUNT,'-e','ADMIN_LOTS_HOST='+HOST,'--entrypoint','python',SITE+':'+VERSION,'-B','-'],
            input=(ARTIFACT/'check_image.py').read_bytes(),check=True)


def gateway(path):
    return run('curl','--silent','--show-error','--max-time','12','--resolve',HOST+':443:127.0.0.1',
               '-w','\n%{http_code}','https://'+HOST+path).rsplit(b'\n',1)


def verify_active(release):
    for name in ('admin.js','admin.css','lots.js','lots.css'):
        data, status = gateway('/admin/' + name)
        require(status==b'200' and data==(release/SUB/'web'/name).read_bytes(), 'Check admin asset ' + name)
    require(gateway('/admin/')[1] == b'200', 'Admin unavailable')
    for path in ('lots/stats','lots/export','session'):
        require(gateway('/api/admin/'+path)[1] == b'401','Anonymous access must fail ' + path)
    run('docker','exec',SITE,'python','-B','-c',"""
import httpx, os
assert os.environ['ADMIN_LOTS_HOST'] == 'fatehoro.top'
with httpx.Client(transport=httpx.HTTPTransport(uds='/run/fateastra/stats.sock'),timeout=25) as c:
    r=c.get('http://localhost/stats?unit=week')
    assert r.status_code==200 and len(r.json()['lots'])==100
    x=c.get('http://localhost/export?unit=month')
    assert x.status_code==200 and x.content[:2]==b'PK'
""")
    print('Gateway, protected routes, live data and workbook verified',flush=True)


def activate(folder):
    sp.run(['docker','compose','up','-d','--no-deps','--no-build','--wait','--wait-timeout','150','app'],
           cwd=folder,check=True)


def release():
    require(re.fullmatch(r'\d{8}-\d{6}',VERSION) and ARTIFACT.parent == Path('/opt/fateastra/analytics/releases'), 'Bad release location')
    previous = CURRENT.resolve()
    base_image = verify_source(previous)
    config = [digest(previous/name) for name in ('.env','compose.yaml','compose.override.yaml')]
    prepare(previous,base_image)
    try:
        reader()
        preview()
        verify_source(previous)
        require(config == [digest(previous/name) for name in ('.env','compose.yaml','compose.override.yaml')], 'Configuration changed')
        print('Preflight passed. Updating only the shared FATE app.',flush=True)
        try:
            activate(NEW)
            verify_active(NEW)
            link = BASE / ('.current-lots-' + VERSION)
            link.symlink_to(NEW)
            os.replace(link,CURRENT)
        except BaseException:
            print('Restoring previous FATE release',flush=True)
            activate(previous)
            raise
    except BaseException:
        sp.run(['docker','rm','-f',STATS],stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        raise
    print('Published',VERSION,'previous',previous.name, flush=True)
    old = json.loads((previous/'manifest.json').read_text()).get('lots_reader','')
    if re.fullmatch(r'fateastra-stats-\d{8}-\d{6}',old):
        sp.run(['docker','stop',old],stdout=sp.DEVNULL)


if __name__ == '__main__':
    with open(BASE / 'shared' / 'lots-admin.lock','w') as fp:
        fcntl.flock(fp,fcntl.LOCK_EX | fcntl.LOCK_NB)
        release()
