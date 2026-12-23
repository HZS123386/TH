"""Test and collect only the independently deployed fateastra admin files."""
import os
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
LIB = ROOT / 'node_modules' / '.admin-qa'
LICENSE = LIB / 'xlsxwriter-3.2.5.dist-info' / 'LICENSE.txt'


def prepare():
    if not LICENSE.exists() or not (LIB / 'openpyxl').exists():
        subprocess.run([sys.executable,'-m','pip','install','--target',str(LIB),'--upgrade',
                        'xlsxwriter==3.2.5','openpyxl==3.1.5'],check=True)
    subprocess.run([sys.executable,'-X','utf8','-m','pytest','-q',str(HERE / 'tests')],cwd=ROOT,check=True,
                   env={**os.environ,'PYTHONPATH':str(LIB)})


def files():
    paths = {'reader/lingqian100.json': ROOT / 'src/data/lingqian100.json',
             'reader/xlsxwriter/LICENSE.txt': LICENSE,
             'dist-admin/index.html': ROOT / 'dist-admin/index.html'}
    for name in ('statistics_lots.py','workbook.py','worker.py','sessions.py','smoke.py'):
        p = HERE / 'backend' / name
        compile(p.read_bytes(), name, 'exec')
        paths['reader/'+name] = p
    for p in (LIB / 'xlsxwriter').glob('*.py'):
        paths['reader/xlsxwriter/'+p.name] = p
    if 'reader/xlsxwriter/__init__.py' not in paths:
        raise RuntimeError('Missing workbook dependency')
    html = paths['dist-admin/index.html'].read_text(encoding='utf8')
    assets = re.findall(r'/admin/(assets/index-[\w-]{8,}\.(?:js|css))"', html)
    if {Path(n).suffix for n in assets} != {'.js','.css'}:
        raise RuntimeError('Missing admin build')
    for asset in assets:
        paths['dist-admin/'+asset] = ROOT / 'dist-admin' / asset
    return paths


if __name__ == '__main__':
    prepare()
    if '--local' not in sys.argv:
        print('Local checks only. Run pnpm run deploy:fateastra to publish both builds.')
