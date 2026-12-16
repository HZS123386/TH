"""Build the local China directory from the pinned sources listed in china-regions.sources.json.

Usage: python scripts/import-china-regions.py SOURCE_DIRECTORY
Source directory: extracted ok_data_level3.csv / ok_geo.csv, mumuy-list.json,
and taiwan-post.xml. The OSM supplement is frozen in scripts/data. Build-time only:
pip install opencc-python-reimplemented==0.1.7 pypinyin==0.55.0 wunsen==0.0.3 khanaa==0.1.1
"""
import csv
import hashlib
import json
import math
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

from opencc import OpenCC
from pypinyin import lazy_pinyin

from china_region_thai import thai_region_name

SOURCE = Path(sys.argv[1])
ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / 'src/data/china-regions.sources.json').read_text('utf-8'))
for filename, expected in manifest['buildInputs'].items():
    actual = hashlib.sha256((SOURCE / filename).read_bytes()).hexdigest()
    if actual != expected:
        raise ValueError(f'{filename}: source checksum changed; review source/version before importing')
csv.field_size_limit(100_000_000)
CC = OpenCC('t2s')
names = json.loads((SOURCE / 'mumuy-list.json').read_text('utf-8'))
rows = list(csv.DictReader((SOURCE / 'ok_data_level3.csv').open(encoding='utf-8-sig')))
geometry = {r['id']: r for r in csv.DictReader((SOURCE / 'ok_geo.csv').open(encoding='utf-8-sig'))}
osm_path = ROOT / 'scripts/data/china-osm-centers.json'
assert hashlib.sha256(osm_path.read_bytes()).hexdigest() == manifest['osmSupplement']['sha256']
osm = json.loads(osm_path.read_text('utf-8'))


def gcj_to_wgs(lon, lat):
    """Approximate inverse of GCJ-02 for regional centers, not surveyed addresses."""
    x, y = lon - 105, lat - 35
    dlat = -100 + 2*x + 3*y + .2*y*y + .1*x*y + .2*math.sqrt(abs(x))
    dlat += (20*math.sin(6*x*math.pi) + 20*math.sin(2*x*math.pi))*2/3
    dlat += (20*math.sin(y*math.pi) + 40*math.sin(y/3*math.pi))*2/3
    dlat += (160*math.sin(y/12*math.pi) + 320*math.sin(y*math.pi/30))*2/3
    dlon = 300 + x + 2*y + .1*x*x + .1*x*y + .1*math.sqrt(abs(x))
    dlon += (20*math.sin(6*x*math.pi) + 20*math.sin(2*x*math.pi))*2/3
    dlon += (20*math.sin(x*math.pi) + 40*math.sin(x/3*math.pi))*2/3
    dlon += (150*math.sin(x/12*math.pi) + 300*math.sin(x/30*math.pi))*2/3
    rad = lat / 180 * math.pi
    magic = 1 - .00669342162296594323 * math.sin(rad)**2
    dlat = dlat * 180 / ((6378245 * (1 - .00669342162296594323)) / (magic * math.sqrt(magic)) * math.pi)
    dlon = dlon * 180 / (6378245 / math.sqrt(magic) * math.cos(rad) * math.pi)
    return lon-dlon, lat-dlat


def romanize(text):
    return ' '.join(lazy_pinyin(text)).title()


def record(code, name, lon, lat, level, parent=None, english=None, aliases=(), accuracy='region-center'):
    region = {'id': code, 'name': {'zh-CN': name, 'th': thai_region_name(name, aliases)}, 'english': english or romanize(name),
              'latitude': round(lat, 5), 'longitude': round(lon, 5),
              'zone': 'Asia/Hong_Kong' if code.startswith('cn-81') else 'Asia/Macau' if code.startswith('cn-82') else 'Asia/Taipei' if code.startswith(('cn-83', 'cn-tw')) else 'Asia/Shanghai',
              'country': 'CN', 'level': level, 'coordinateAccuracy': accuracy}
    if parent:
        region['parentId'] = parent
    region['aliases'] = sorted(set(a for a in aliases if a and a != name))
    return region


# Use the latest names, and discard synthetic "city/district" filler rows.
source_by_code = {}
for row in rows:
    code = row['ext_id'][:6]
    if code not in source_by_code or int(row['deep']) < int(source_by_code[code]['deep']):
        source_by_code[code] = row
# These administrative management areas are useful real birthplace selections.
for code in ['232761', '632825']:
    names[code] = source_by_code[code]['ext_name']

regions = []
for code, name in sorted(names.items()):
    if code.startswith('83'):
        continue
    row = source_by_code.get(code)
    if code in osm:
        lon, lat = osm[code]['longitude'], osm[code]['latitude']
    else:
        assert row is not None, (code, name, 'missing source row')
        geo = geometry[row['id']]['geo']
        assert geo != 'EMPTY', (code, name, 'missing coordinates')
        lon, lat = map(float, geo.split())
        # HK/Macao geographic points are not GCJ-encrypted by map providers.
        if not code.startswith(('81', '82')):
            lon, lat = gcj_to_wgs(lon, lat)
    level = 'province' if code.endswith('0000') else 'city' if code.endswith('00') else 'district'
    parent = None if level == 'province' else code[:4]+'00' if level == 'district' and code[:4]+'00' in names else code[:2]+'0000'
    aliases = [row['name'], row['pinyin']] if row else []
    if code in osm:
        aliases.append(osm[code]['name'])
    english = row['pinyin'].title() if row else None
    regions.append(record('cn-'+code, name, lon, lat, level, 'cn-'+parent if parent else None,
                          english, aliases, 'representative-area' if code == '820109' else 'region-center'))

# Taiwan district center points are published directly in WGS84 by Chunghwa Post.
# Ignore three special postal island entries: they are not township/district units.
towns = []
for row in ET.parse(SOURCE / 'taiwan-post.xml').getroot():
    postal = row.findtext('_x0033_碼郵遞區號')
    if postal in ['290', '817', '819']:
        continue
    original = row.findtext('行政區名')
    normalized = CC.convert(original).replace('臺', '台')
    towns.append({'county': normalized[:3], 'name': normalized[3:], 'original': original,
                  'postal': postal, 'longitude': float(row.findtext('中心點經度')),
                  'latitude': float(row.findtext('中心點緯度'))})
assert len(towns) == 368
counties = sorted(set(t['county'] for t in towns))
assert len(counties) == 22
existing_counties = {name: code for code, name in names.items() if code.startswith('83') and code.endswith('00')}
county_ids = {name: 'cn-'+existing_counties[name] if name in existing_counties else 'cn-tw-county-'+'-'.join(lazy_pinyin(name)) for name in counties}
taiwan_geo = geometry['71']['geo'].split()
regions.append(record('cn-830000', '台湾省', float(taiwan_geo[0]), float(taiwan_geo[1]), 'province', english='Taiwan', aliases=['台灣', '台湾']))
for name in counties:
    children = [t for t in towns if t['county'] == name]
    regions.append(record(county_ids[name], name, sum(t['longitude'] for t in children)/len(children),
                          sum(t['latitude'] for t in children)/len(children), 'city', 'cn-830000',
                          aliases=[CC.convert(name), name.replace('台', '臺')], accuracy='district-centers-mean'))
    existing = {label: code for code, label in names.items() if name in existing_counties and code.startswith(existing_counties[name][:4]) and not code.endswith('00')}
    for town in children:
        code = 'cn-'+existing[town['name']] if town['name'] in existing else 'cn-tw-'+town['postal']
        regions.append(record(code, town['name'], town['longitude'], town['latitude'], 'district', county_ids[name],
                              aliases=[town['original'], town['postal']]))

regions.sort(key=lambda r: r['id'])
ids = {r['id'] for r in regions}
assert len(ids) == len(regions)
assert all('parentId' not in r or r['parentId'] in ids for r in regions)
assert all(70 < r['longitude'] < 140 and 5 < r['latitude'] < 55 for r in regions)
assert sum(r['level'] == 'province' for r in regions) == 34
destination = ROOT / 'src/data/china-regions.json'
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(regions, ensure_ascii=False, separators=(',', ':'))+'\n', encoding='utf-8')
(ROOT / 'public/china-osm-centers.json').write_text(osm_path.read_text('utf-8'), encoding='utf-8')
print(json.dumps({'records': len(regions), 'levels': {level: sum(r['level'] == level for r in regions) for level in ['province', 'city', 'district']},
                  'bytes': destination.stat().st_size, 'sha256': hashlib.sha256(destination.read_bytes()).hexdigest()}, ensure_ascii=False))
