"""Run through pnpm deploy:admin. Upload only approved code, catalog and workbook dependency."""
from datetime import datetime, timezone
import io
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TH = ROOT.parent / 'FATE' / 'TH'
LIB = ROOT / 'node_modules' / '.admin-qa'
sys.path.insert(0, str(ROOT / 'deploy' / 'fateastra'))
from publish import remote
from integration.integrate import apply


def prepare():
    python = TH / '.venv' / 'Scripts' / 'python.exe'
    if not (LIB / 'xlsxwriter-3.2.5.dist-info' / 'LICENSE.txt').exists() or not (LIB / 'openpyxl').exists():
        subprocess.run([sys.executable,'-m','pip','install','--target',str(LIB),'--upgrade',
                        'xlsxwriter==3.2.5','openpyxl==3.1.5'],check=True)
    subprocess.run([str(python),'-X','utf8','-m','pytest','-q',str(HERE / 'tests')],cwd=ROOT,check=True,
                   env={**os.environ,'PYTHONPATH':str(LIB)})
    apply(TH / 'h5_admin', ROOT / 'dist-admin')
    subprocess.run(['node','--check',str(TH/'h5_admin'/'web'/'admin.js')],check=True)


def package():
    paths = {n: HERE / 'integration' / n for n in ('release.py','integrate.py','lot_admin.py','check_image.py')}
    for n in ('statistics_lots.py','workbook.py','worker.py'):
        paths['reader/'+n] = HERE / 'backend' / n
    paths['reader/lingqian100.json'] = ROOT / 'src/data/lingqian100.json'
    for n in ['lots.js','lots.css']:
        paths[n] = ROOT / 'dist-admin' / n
    for p in (LIB/'xlsxwriter').glob('*.py'):
        paths['reader/xlsxwriter/'+p.name] = p
    paths['reader/xlsxwriter/LICENSE.txt'] = LIB / 'xlsxwriter-3.2.5.dist-info' / 'LICENSE.txt'
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w:gz') as archive:
        for name,path in paths.items():
            if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
                raise ValueError('Unexpected source path: ' + name)
            b = path.read_bytes()
            if path.suffix=='.py':
                compile(b,name,'exec')
            info = tarfile.TarInfo(name)
            info.size,info.mode = len(b),0o644
            archive.addfile(info,io.BytesIO(b))
    return stream.getvalue()


BOOT = """import os,sys,tarfile,io,re
from pathlib import Path
version=sys.argv[1]
assert re.fullmatch(r'[0-9]{8}-[0-9]{6}',version)
root=Path('/opt/fateastra/analytics/releases')/version
root.mkdir(mode=0o750,parents=True)
os.umask(0o022)
with tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read()),mode='r:gz') as tg:
    assert all(m.isfile() for m in tg)
    tg.extractall(root,filter='data')
os.execv(sys.executable,[sys.executable,'-B',str(root/'release.py')])
"""


if __name__ == '__main__':
    prepare()
    if '--local' not in sys.argv:
        version = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        remote('python3 -c ' + shlex.quote(BOOT) + ' ' + version,package())
