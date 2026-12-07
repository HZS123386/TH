"""Start the payment deployment with its own database and the existing gateway."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess

from publish_proxy import publish_mounted_sites


ROOT = Path('/opt/astro-life-report-pay')
GATEWAY = 'astro-life-gateway'
SOURCE_APP = 'astro-life-report'
SOURCE_INDEX = Path('/opt/astro-life-report/shared/data/birth-locations.sqlite3')
PAYMENT_RETURN = 'https://pay.ipplay.top/thai-landing/report.html'
DATABASE_NAME = 'astro_pay'


def inspect(container: str) -> dict:
    return json.loads(subprocess.check_output(['docker', 'inspect', container]))[0]


def write_private_env(path: Path, values: dict[str, str]):
    if any('\r' in value or '\n' in value for value in values.values()):
        raise RuntimeError('Runtime settings must use single-line values')
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as output:
        output.writelines(f'{key}={value}\n' for key, value in values.items())


def read_env(path: Path) -> dict[str, str]:
    return dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line)


def prepare_runtime(shared: Path, source_env: dict[str, str]):
    gateway = 'https://api-prod.sunlands.com'
    required = ('SUNLANDS_APP_KEY', 'SUNLANDS_APP_SECRET', 'SUNLANDS_PROVINCE_ID', 'SUNLANDS_ORDER_MOBILE',
                'ADMIN_USERNAME', 'ADMIN_PASSWORD_HASH', 'QWEN_API_KEY', 'QWEN_BASE_URL', 'QWEN_MODEL')
    if not all(source_env.get(key) for key in required) or source_env.get('SUNLANDS_BASE_URL', gateway) != gateway:
        raise RuntimeError('The source service must have production Sunlands, admin and reporting settings')

    postgres = shared / 'postgres.env'
    if not postgres.exists():
        write_private_env(postgres, {'POSTGRES_USER': DATABASE_NAME, 'POSTGRES_DB': DATABASE_NAME,
                                    'POSTGRES_PASSWORD': secrets.token_hex(32)})
    database = read_env(postgres)
    if (database.get('POSTGRES_USER') != DATABASE_NAME or database.get('POSTGRES_DB') != DATABASE_NAME
            or not re.fullmatch(r'[a-f0-9]{64}', database.get('POSTGRES_PASSWORD', ''))):
        raise RuntimeError('Unexpected payment database configuration')
    dsn = f"postgresql://{DATABASE_NAME}:{database['POSTGRES_PASSWORD']}@astro-pay-db:5432/{DATABASE_NAME}"
    runtime = shared / 'runtime.env'
    if runtime.exists():
        current = read_env(runtime)
        if current.get('DATABASE_URL') != dsn or current.get('SUNLANDS_H5_RETURN_URL') != PAYMENT_RETURN:
            raise RuntimeError('The payment deployment already has different runtime settings')
        return

    prefixes = ('QWEN_', 'OPENAI_', 'KIMI_', 'DEEPSEEK_', 'FORTUNE_', 'WESTERN_', 'ROXY_', 'BAZI_',
                'ADMIN_', 'REPORT_SUPPORT_', 'SUNLANDS_')
    env = {key: value for key, value in source_env.items() if key.startswith(prefixes)}
    env.update({key: source_env[key] for key in ('DEFAULT_PROVIDER', 'LIFE_ASTROLOGY_PROVIDER',
                                                'H5_NATAL_PROVIDER', 'FATE_SUPPORT_EMAIL') if key in source_env})
    env.update(APP_ENV='production', DATABASE_URL=dsn, H5_CHECKOUT_ENABLED='true',
               SUNLANDS_PAYMENT_REQUIRED='true', SUNLANDS_ORDER_ONLY='true', SUNLANDS_BASE_URL=gateway,
               SUNLANDS_H5_RETURN_URL=PAYMENT_RETURN, TAROT_CHECKOUT_ENABLED='false',
               THAI_LANDING_DIR='/app/western-astrology-h5 4/site')
    write_private_env(runtime, env)


def start(release: Path):
    shared = ROOT / 'shared'
    shared.mkdir(mode=0o700, exist_ok=True)
    previous = inspect(SOURCE_APP)
    gateway_networks = inspect(GATEWAY)['NetworkSettings']['Networks']
    networks = gateway_networks.keys() & previous['NetworkSettings']['Networks'].keys()
    if len(networks) != 1:
        raise RuntimeError('Expected one existing shared gateway network')
    network, = networks
    source_env = dict(setting.split('=', 1) for setting in previous['Config']['Env'])
    prepare_runtime(shared, source_env)

    data = shared / 'data'
    data.mkdir(mode=0o750, exist_ok=True)
    os.chown(data, 10001, 10001)
    location_index = data / SOURCE_INDEX.name
    if not location_index.exists():
        pending = data / (location_index.name + '.copy')
        shutil.copyfile(SOURCE_INDEX, pending)
        pending.chmod(0o644)
        pending.replace(location_index)

    variables = {'ASTRO_RELEASE': release.name, 'ASTRO_GATEWAY_NETWORK': network,
                 'ASTRO_GATEWAY_IP': gateway_networks[network]['IPAddress']}
    if not variables['ASTRO_GATEWAY_IP']:
        raise RuntimeError('Could not determine the trusted gateway address')
    (release / '.env').write_text(''.join(f'{key}={value}\n' for key, value in variables.items()))
    compose = ['docker', 'compose', '-f', 'compose.pay.yaml']
    for command in (
        ('config', '--quiet'),
        ('build', 'astro-life-report-pay'),
        ('up', '-d', '--wait', '--wait-timeout', '100', 'astro-pay-db'),
        ('run', '--rm', '--no-deps', 'astro-life-report-pay', 'python', '-m', 'alembic', '-c', 'backend/alembic.ini',
         'upgrade', 'head'),
        ('up', '-d', '--no-deps', '--wait', '--wait-timeout', '100', 'astro-life-report-pay'),
    ):
        subprocess.run([*compose, *command], cwd=release, check=True)

    release_tag = f'v{release.name[:4]}.{release.name[4:6]}.{release.name[6:8]}.{int(release.name[9:])}'
    publish_mounted_sites(GATEWAY, (release / 'Caddyfile.pay').read_bytes().strip(), release_tag)
    pending = ROOT / '.current-pay-release'
    pending.unlink(missing_ok=True)
    pending.symlink_to(release, target_is_directory=True)
    pending.replace(ROOT / 'current')


if __name__ == '__main__':
    release = Path(__file__).resolve().parent
    if release.parent != ROOT / 'releases' or not re.fullmatch(r'\d{8}-\d{6}', release.name):
        raise SystemExit('Run this script from an extracted payment release')
    with (ROOT / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        start(release)
