"""Build the offline US birthplace directory. Import-only dependencies:
timezonefinder==9.2.0 shapely==2.1.2 pyshp==2.3.1 opencc-python-reimplemented==0.1.7
"""
import csv
import io
import json
import math
import re
import unicodedata
import zipfile
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from xml.etree import ElementTree

import shapefile
from opencc import OpenCC
from shapely import Point, STRtree, box
from shapely.geometry import shape
from timezonefinder import TimezoneFinder

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".tmp/us-directory"
YEAR = 2026
GAZ = f"https://www2.census.gov/geo/docs/maps-data/data/gazetteer/{YEAR}_Gazetteer/{YEAR}_Gaz"
TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb"
GEONAMES = "https://download.geonames.org/export/dump"
CLDR = "https://raw.githubusercontent.com/unicode-org/cldr/release-48/common/subdivisions"
TERRITORIES = {
    "AS": ("美属萨摩亚", "อเมริกันซามัว", "Pacific/Pago_Pago"),
    "GU": ("关岛", "กวม", "Pacific/Guam"),
    "MP": ("北马里亚纳群岛", "หมู่เกาะนอร์เทิร์นมาเรียนา", "Pacific/Saipan"),
    "PR": ("波多黎各", "เปอร์โตริโก", "America/Puerto_Rico"),
    "VI": ("美属维尔京群岛", "หมู่เกาะเวอร์จินของสหรัฐอเมริกา", "America/St_Thomas"),
}
# Common search names which differ from the official Census or CLDR spelling.
EXTRAS = {
    "s01": ["阿拉巴马州"], "s06": ["加州"], "s09": ["康涅狄格州"], "s48": ["德州", "德克萨斯州"],
    "s12": ["佛州"], "s13": ["佐治亚州"], "s25": ["麻州", "马萨诸塞州"],
    "s42": ["宾州"], "s11": ["华盛顿特区", "Washington DC", "Washington D.C."],
    "c06037": ["洛杉矶县", "ลอสแอนเจลิสเคาน์ตี", "洛杉矶郡"],
    "c06075": ["旧金山县", "ซานฟรานซิสโกเคาน์ตี", "三藩市县"],
    "c36061": ["纽约县", "นิวยอร์กเคาน์ตี", "曼哈顿县"],
    "p3651000": ["纽约市", "นิวยอร์ก", "纽约", "New York City", "NYC"],
    "p0644000": ["洛杉矶", "ลอสแอนเจลิส", "LA", "L.A."],
    "p0667000": ["旧金山", "ซานฟรานซิสโก", "三藩市", "SF"],
    "p1150000": ["华盛顿特区", "วอชิงตัน ดี.ซี.", "Washington DC", "Washington D.C."],
    "p1571550": ["檀香山", "โฮโนลูลู", "Honolulu", "火奴鲁鲁"],
    "p0203000": ["安克雷奇", "แองเคอเรจ", "Anchorage"],
    "p1608830": ["博伊西", "บอยซี", "Boise"],
    "d3600508510": ["布朗克斯", "เดอะบร็องซ์", "The Bronx"],
    "d3604710022": ["布鲁克林", "บรุกลิน", "Brooklyn"],
    "d3606144919": ["曼哈顿", "แมนฮัตตัน", "Manhattan"],
    "d3608160323": ["皇后区", "ควีนส์", "Queens"],
    "d3608570915": ["史泰登岛", "สแตเทนไอแลนด์", "Staten Island"],
}
SIMPLIFY = OpenCC("t2s")
SCRIPTS = {"zh": re.compile(r"[\u3400-\u9fff]"), "th": re.compile(r"[ก-๛]")}
LEGAL_SUFFIX = re.compile(r"\s+(?:city and borough|unified government|metropolitan government|"
                          r"consolidated government|urban county|zona urbana|municipality|comunidad|"
                          r"municipio|village|borough|township|town|city|CDP|CCD|plantation|chapter)$", re.I)


def source(name, url):
    path = CACHE / name
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with urlopen(Request(url, headers={"User-Agent": "LUNAMU birthplace directory"}), timeout=150) as response:
            data = response.read()
        path.write_bytes(data)
    return path


def census_rows(kind):
    path = source(kind + ".zip", f"{GAZ}_{kind}_national.zip")
    with zipfile.ZipFile(path) as archive, archive.open(archive.namelist()[0]) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig"), delimiter="|")


def islands(kind, service, layer, fields):
    query = urlencode({"where": "STATE IN ('60','66','69','78')", "outFields": fields + ",INTPTLAT,INTPTLON",
                       "returnGeometry": "false", "orderByFields": "GEOID", "f": "json"})
    data = json.loads(source(f"island-{kind}.json", f"{TIGER}/{service}/MapServer/{layer}/query?{query}").read_bytes())
    if data.get("exceededTransferLimit"):
        raise ValueError("Truncated TIGERweb island layer: " + kind)
    for feature in data["features"]:
        row = feature["attributes"]
        yield {**row, "INTPTLONG": row["INTPTLON"], "USPS": row.get("STUSAB")}


def key(name):
    return "".join(c for c in unicodedata.normalize("NFKD", name.casefold()) if c.isalnum())


def short(name):
    return LEGAL_SUFFIX.sub("", name.removesuffix(" (balance)"))


def gazetteer_names():
    """Only borrow translations when the same name, state, feature type and coordinates agree."""
    names = defaultdict(list)
    for country in ["US", *TERRITORIES]:
        translated = defaultdict(lambda: defaultdict(list))
        filename = country + ".txt"
        with zipfile.ZipFile(source("names-" + country + ".zip", f"{GEONAMES}/alternatenames/{country}.zip")) as archive:
            for line in io.TextIOWrapper(archive.open(filename), encoding="utf-8"):
                _, gid, language, name, preferred, _, _, historic, *_ = line.rstrip("\n").split("\t")
                lang = "zh" if language in {"zh", "zh-CN", "zh-Hans", "zh-TW", "zh-Hant"} else language
                if lang in SCRIPTS and not historic and SCRIPTS[lang].search(name):
                    priority = (language in {"zh-CN", "zh-Hans"}, preferred == "1", language in {"zh", "th"})
                    translated[gid][lang].append((priority, name))
        with zipfile.ZipFile(source(country + ".zip", f"{GEONAMES}/{country}.zip")) as archive:
            for line in io.TextIOWrapper(archive.open(filename), encoding="utf-8"):
                gid, name, ascii_name, _, lat, lon, group, feature, _, _, state, *_ = line.split("\t")
                if gid not in translated or group not in {"A", "P"} or feature.endswith(("H", "Q")):
                    continue
                labels = {}
                for lang, values in translated[gid].items():
                    labels[lang] = max(values, key=lambda item: item[0])[1]
                if "zh" in labels:
                    labels["zh"] = SIMPLIFY.convert(labels["zh"])
                group = "county" if feature == "ADM2" else "place" if group == "P" else "subdivision"
                for variant in sorted({key(name), key(ascii_name)}):
                    names[(state if country == "US" else country, group, variant)].append((float(lat), float(lon), labels, feature))
    return names


class Counties:
    def __init__(self):
        path = source("county-shapes.zip", f"https://www2.census.gov/geo/tiger/TIGER{YEAR}/COUNTY/tl_{YEAR}_us_county.zip")
        self.reader = shapefile.Reader(str(path), encoding="latin1")
        self.ids = [r["GEOID"] for r in self.reader.iterRecords(fields=["GEOID"])]
        self.boxes = STRtree([box(*s.bbox) for s in self.reader.iterShapes()])

    @lru_cache(maxsize=32)
    def geometry(self, index):
        return shape(self.reader.shape(index).__geo_interface__)

    def at(self, state, lat, lon):
        point = Point(lon, lat)
        candidates = [int(i) for i in self.boxes.query(point) if self.ids[i].startswith(state)]
        if len(candidates) == 1:
            return self.ids[candidates[0]]
        return next((self.ids[i] for i in candidates if self.geometry(i).covers(point)), None)


def main():
    state_service = "State_County"
    place_service = "Places_CouSub_ConCity_SubMCD"
    levels = {
        "s": [*census_rows("state"), *islands("states", state_service, 0, "GEOID,STUSAB,NAME")],
        "c": [*census_rows("counties"), *islands("counties", state_service, 1, "GEOID,NAME")],
        "p": [*census_rows("place"), *islands("incorporated", place_service, 4, "GEOID,NAME"),
              *islands("cdp", place_service, 5, "GEOID,NAME")],
        "d": [*census_rows("cousubs"), *islands("subdivisions", place_service, 1, "GEOID,NAME")],
    }
    codes = {row["GEOID"]: row["USPS"] for row in levels["s"]}
    state_names = {row["GEOID"]: row["NAME"] for row in levels["s"]}
    state_translations = {}
    state_labels = {}
    for lang in ("zh", "th"):
        root = ElementTree.parse(source(f"cldr{lang}.xml", f"{CLDR}/{lang}.xml"))
        state_labels[lang] = {n.get("type"): n.text for n in root.iter("subdivision") if not n.get("alt")}
    translations = gazetteer_names()
    county_ids = {(r["GEOID"][:2], r["NAME"]): r["GEOID"] for r in levels["c"]}
    crosswalk = source("place-relationship-2020.txt", "https://www2.census.gov/geo/docs/reference/codes2020/national_place2020.txt")
    with crosswalk.open(encoding="utf-8-sig") as f:
        old_counties = {(r["STATEFP"] + r["PLACEFP"], r["PLACENAME"]): r["COUNTIES"].split("~~~")
                        for r in csv.DictReader(f, delimiter="|")}
    boundaries = Counties()
    zones = TimezoneFinder(in_memory=True)
    known_zones = {}
    output = []
    for group, records in levels.items():
        for row in sorted(records, key=lambda r: r["GEOID"]):
            geoid, name = row["GEOID"], row["NAME"]
            if name == "County subdivisions not defined":
                continue
            state = geoid[:2]
            abbr = codes[state]
            uid = group + geoid
            lat, lon = float(row["INTPTLAT"]), float(row["INTPTLONG"])
            base = short(name)
            aliases = list(EXTRAS.get(uid, []))
            if base != name:
                aliases.append(base)
            parent, related, zh, th = "", [], "", ""
            if group == "s":
                if abbr in TERRITORIES:
                    zh, th = TERRITORIES[abbr][:2]
                else:
                    zh, th = (state_labels[lang]["us" + abbr.lower()] for lang in ("zh", "th"))
                zh = SIMPLIFY.convert(zh)
                state_translations[state] = (zh, th)
                aliases += [abbr, zh.removesuffix("州"), th.removeprefix("รัฐ")]
            else:
                parent = "s" + state
                if group == "d":
                    parent = "c" + geoid[:5]
                elif group == "p":
                    county = boundaries.at(state, lat, lon)
                    # Legal places may cross counties. The state is their common parent.
                    county_set = {county} if county else set()
                    for n in old_counties.get((geoid, name), []):
                        if (cid := county_ids.get((state, n))):
                            county_set.add(cid)
                    if len(county_set) == 1:
                        parent = "c" + county_set.pop()
                    else:
                        related = sorted("c" + cid for cid in county_set)
                category = {"c": "county", "d": "subdivision", "p": "place"}[group]
                variants = {key(name), key(base)}
                if group == "p" and base.startswith("Urban "):
                    variants.add(key(base[6:]))
                candidates = [candidate for v in sorted(variants) for candidate in translations.get((abbr, category, v), [])]
                if candidates:
                    def distance(item):
                        return math.hypot(lat - item[0], (lon - item[1]) * math.cos(math.radians(lat)))
                    nearest = min(candidates, key=distance)
                    if distance(nearest) < (0.6 if group == "c" or nearest[3].startswith("PPLA") else 0.25):
                        zh, th = nearest[2].get("zh", ""), nearest[2].get("th", "")
                        # A municipal representative point can be offshore (e.g. San Francisco).
                        if group == "p" and nearest[3] in {"PPL", "PPLC", "PPLA", "PPLA2", "PPLA3"}:
                            lat, lon = nearest[:2]
                if uid in EXTRAS:
                    zh, th = EXTRAS[uid][:2]
                elif group == "c" and name == state_names[state]:
                    zh, th = state_translations[state]
            if abbr in TERRITORIES:
                zone = TERRITORIES[abbr][2]
            else:
                zone = zones.timezone_at(lat=lat, lng=lon)
                if not zone or zone.startswith("Etc/"):
                    zone = known_zones.get(parent)
            if not zone:
                raise ValueError(f"No civil timezone for {name} ({uid})")
            known_zones[uid] = zone
            extras = list(dict.fromkeys(v for v in aliases if v and v not in {name, zh, th}))
            record = [uid, parent, name, round(lat, 5), round(lon, 5), zone, zh, th, ",".join(related), *extras]
            while record[-1] == "":
                record.pop()
            output.append(record)
    counts = Counter(row[0][0] for row in output)
    ids = {r[0] for r in output}
    assert counts["s"] == 56 and counts["c"] == 3235 and len(ids) == len(output)
    assert all(not r[1] or r[1] in ids for r in output)
    target = ROOT / "src/data/us-regions.json"
    with target.open("w", encoding="utf-8", newline="\n") as out:
        out.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in output) + "\n]\n")
    print("US directory:", dict(counts), "entries:", len(output), "bytes:", target.stat().st_size)


if __name__ == "__main__":
    main()
