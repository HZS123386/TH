#!/usr/bin/env bash
set -euo pipefail
release=${1:?release version required}
expected=${2:?location index SHA256 required}
[[ "$release" =~ ^[0-9]{8}-[0-9]{6}$ && "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || exit 2
root=/opt/astro-life-report
target="$root/shared/data/birth-locations.sqlite3"
if [[ -f "$target" ]]; then
    actual=$(sha256sum "$target" | cut -d ' ' -f 1)
    [[ "${actual,,}" == "${expected,,}" ]] || { echo 'Existing location index differs' >&2; exit 4; }
else
    source="/home/ubuntu/astro-upload/$release/birth-locations.sqlite3"
    actual=$(sha256sum "$source" | cut -d ' ' -f 1)
    [[ "${actual,,}" == "${expected,,}" ]] || { echo 'Location index verification failed' >&2; exit 3; }
    install -o 10001 -g 10001 -m 644 "$source" "$target"
fi
cd "$root/releases/$release"
# Validate the new image against the existing settings and database before replacing the running app.
docker compose run --rm --no-deps -T app python - <<'PY'
from pathlib import Path
from backend.app.config import Settings
from backend.app.main import create_app

s = Settings.from_env()
app = create_app(s)
if s.app_env != 'production':
    raise RuntimeError('Production settings required')
has_mira = Path('backend/mira_web/dist/index.html').is_file()
if has_mira and not any(getattr(route, 'path', '') == '/tarot/mira' for route in app.routes):
    raise RuntimeError('Mira is packaged but disabled. Check TAROT_STATIC_LIBRARY_ENABLED and the site variant.')
if s.h5_natal_provider == 'roxy-openai' or (s.h5_checkout_enabled and s.life_astrology_provider == 'roxy'):
    if not (s.roxy_enabled and s.roxy_api_key):
        raise RuntimeError('Missing Roxy settings for astrology')
if s.h5_natal_provider == 'roxy-openai' and not s.providers['openai'].enabled:
    raise RuntimeError('Missing OpenAI settings for astrology')
if s.h5_natal_provider == 'pyephem-deepseek' and not s.providers['deepseek'].enabled:
    raise RuntimeError('Missing DeepSeek settings for astrology')
if s.h5_checkout_enabled and not (s.h5_natal_provider in ('roxy-openai','pyephem-deepseek')
                                   or s.life_astrology_provider == 'roxy' or s.h5_gemini_api_key):
    raise RuntimeError('Missing natal reading provider for H5')
primary = s.providers.get(s.fortune_provider)
if not (primary and primary.enabled):
    raise RuntimeError('Missing primary report provider settings')
tarot = s.providers.get(s.tarot_report_provider or s.bazi_report_provider)
if (s.tarot_checkout_enabled or has_mira) and not (tarot and tarot.enabled):
    raise RuntimeError('Missing paid Tarot provider settings')
print('APP_PREFLIGHT_PASSED')
PY
docker compose up -d --wait --wait-timeout 90
docker exec astro-life-report python -m pip check
docker exec astro-life-report node --version
docker exec -i astro-life-report python - <<'PY'
import json,urllib.request
from backend.app.config import Settings
s=Settings.from_env()
c=s.providers[s.fortune_provider]
for country in ('CN','TH'):
    url='http://127.0.0.1:8000/api/thai-locations?level=province&country='+country
    with urllib.request.urlopen(url) as response:
        value=json.load(response)
    assert value['items'], 'Empty province list'
    print(json.dumps({'country':country,'province_count':len(value['items'])}))
print(json.dumps({'app_env':s.app_env,'provider':s.fortune_provider,'model':c.model,'configured':c.enabled}))
PY
ln -sfn "$root/releases/$release" "$root/current"
printf 'INTERNAL_CHECKS_PASSED\n'
