"""Build the offline Thai region catalogue from pinned GeoThai sources (stdlib only)."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import tempfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(tempfile.gettempdir()) / "lunamu-thailand-data"
DATA_REVISION = "c2acd27908809b14442e3b5fce861448af3d3370"
BOUNDARY_REVISION = "5b0fc5e329f562152b2ffa6a3a597dd81d9a6adf"
DATA_BASE = f"https://raw.githubusercontent.com/GeoThai/data/{DATA_REVISION}/"
BOUNDARY_BASE = f"https://raw.githubusercontent.com/GeoThai/boundaries/{BOUNDARY_REVISION}/"

# Conventional Chinese province names, verified against the two vocabulary references
# listed in thailand-regions.sources.json. Lower-level names retain official English.
PROVINCES_ZH = {
    "10": "曼谷", "11": "北榄府", "12": "暖武里府", "13": "巴吞他尼府",
    "14": "大城府", "15": "红统府", "16": "华富里府", "17": "信武里府",
    "18": "猜纳府", "19": "北标府", "20": "春武里府", "21": "罗勇府",
    "22": "尖竹汶府", "23": "达叻府", "24": "北柳府", "25": "巴真府",
    "26": "那空那育府", "27": "沙缴府", "30": "呵叻府", "31": "武里南府",
    "32": "素辇府", "33": "四色菊府", "34": "乌汶府", "35": "益梭通府",
    "36": "猜也奔府", "37": "安纳乍能府", "38": "汶干府", "39": "廊磨喃蒲府",
    "40": "孔敬府", "41": "乌隆府", "42": "黎府", "43": "廊开府",
    "44": "玛哈沙拉堪府", "45": "黎逸府", "46": "加拉信府", "47": "色军府",
    "48": "那空帕侬府", "49": "莫拉限府", "50": "清迈府", "51": "南奔府",
    "52": "南邦府", "53": "程逸府", "54": "帕府", "55": "南府",
    "56": "帕夭府", "57": "清莱府", "58": "夜丰颂府", "60": "北榄坡府",
    "61": "乌泰他尼府", "62": "甘烹碧府", "63": "达府", "64": "素可泰府",
    "65": "彭世洛府", "66": "披集府", "67": "碧差汶府", "70": "叻丕府",
    "71": "北碧府", "72": "素攀武里府", "73": "佛统府", "74": "龙仔厝府",
    "75": "夜功府", "76": "佛丕府", "77": "巴蜀府", "80": "洛坤府",
    "81": "甲米府", "82": "攀牙府", "83": "普吉府", "84": "素叻他尼府",
    "85": "拉侬府", "86": "春蓬府", "90": "宋卡府", "91": "沙敦府",
    "92": "董里府", "93": "博他仑府", "94": "北大年府", "95": "也拉府",
    "96": "陶公府",
}
PROVINCE_ALIASES = {
    "10": ["กรุงเทพฯ", "กทม", "bkk", "曼谷直辖市"],
    "11": ["沙没巴干"], "14": ["Ayutthaya", "阿育他亚"],
    "19": ["沙拉武里"], "22": ["庄他武里"], "24": ["差春骚"],
    "30": ["Korat", "Nakhon Ratchasima"], "31": ["武里喃"], "32": ["素林"],
    "36": ["猜也蓬"], "37": ["安那乍愣", "安纳咋能"], "38": ["汶甘"],
    "39": ["农磨喃普", "侬布兰普"], "41": ["乌隆他尼"], "47": ["沙功那空"],
    "49": ["穆达汉"], "55": ["难府", "楠府"], "56": ["帕尧"], "84": ["素叻"],
    "93": ["高头廊"], "96": ["那拉提瓦"],
}
sources: list[dict] = []


def fetch(name: str, url: str) -> bytes:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / (hashlib.sha256(url.encode()).hexdigest()[:16] + "-" + name)
    if not path.exists():
        with urlopen(url, timeout=90) as response:
            path.write_bytes(response.read())
    content = path.read_bytes()
    sources.append({"url": url, "sha256": hashlib.sha256(content).hexdigest()})
    return content


def ring_area(ring: list) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])) / 2


def in_ring(point: tuple[float, float], ring: list) -> bool:
    x, y = point
    inside = False
    for a, b in zip(ring, ring[1:]):
        if (a[1] > y) != (b[1] > y):
            intersection = a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            if x < intersection:
                inside = not inside
    return inside


def in_polygon(point: tuple[float, float], polygon: list) -> bool:
    return in_ring(point, polygon[0]) and not any(in_ring(point, hole) for hole in polygon[1:])


def representative_point(geometry: dict) -> tuple[float, float]:
    """Use a largest-polygon centroid if inside; otherwise an interior scanline midpoint."""
    if geometry["type"] == "Polygon":
        polygons = [geometry["coordinates"]]
    elif geometry["type"] == "MultiPolygon":
        polygons = geometry["coordinates"]
    else:
        raise ValueError(f"Unexpected geometry {geometry['type']}")
    polygon = max(polygons, key=lambda p: abs(ring_area(p[0])) - sum(abs(ring_area(r)) for r in p[1:]))
    ring = polygon[0]
    area = ring_area(ring)
    if abs(area) > 1e-12:
        cx = cy = 0.0
        for a, b in zip(ring, ring[1:]):
            cross = a[0] * b[1] - b[0] * a[1]
            cx += (a[0] + b[0]) * cross
            cy += (a[1] + b[1]) * cross
        point = (cx / (6 * area), cy / (6 * area))
        if in_polygon(point, polygon):
            return point
    low, high = min(v[1] for v in ring), max(v[1] for v in ring)
    for fraction in [.5, .35, .65, .2, .8]:
        y = low + (high - low) * fraction
        intersections = sorted(
            a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            for boundary in polygon for a, b in zip(boundary, boundary[1:])
            if (a[1] > y) != (b[1] > y)
        )
        pairs = list(zip(intersections[::2], intersections[1::2]))
        if pairs:
            left, right = max(pairs, key=lambda pair: pair[1] - pair[0])
            point = ((left + right) / 2, y)
            if in_polygon(point, polygon):
                return point
    raise ValueError("Could not derive an interior reference point")


def build() -> None:
    output = []
    shared_codes = []
    counts = {}
    for entity, file_stem, level, expected in [
        ("province", "provinces", "province", 77),
        ("district", "districts", "city", 928),
        ("subdistrict", "subdistricts", "district", 7436),
    ]:
        rows = json.loads(fetch(f"gt-{entity}.json", DATA_BASE + f"json/{file_stem}.json"))
        collection = json.loads(fetch(f"boundaries-{file_stem}.geojson", BOUNDARY_BASE + f"{file_stem}.geojson"))
        points = {}
        for feature in collection["features"]:
            properties = feature["properties"]
            codes = properties.get("codes", [properties["code"]])
            longitude, latitude = representative_point(feature["geometry"])
            assert math.isfinite(latitude) and math.isfinite(longitude)
            assert 5 < latitude < 21 and 97 < longitude < 106
            geometry = feature["geometry"]
            polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
            # A centroid near a narrow boundary can cross it when rounded; retain
            # additional decimal places only where necessary to keep the point inside.
            for precision in range(5, 9):
                rounded = (round(longitude, precision), round(latitude, precision))
                if any(in_polygon(rounded, polygon) for polygon in polygons):
                    longitude, latitude = rounded
                    break
            accuracy = "shared-region-center" if len(codes) > 1 else "region-center"
            for code in codes:
                assert code not in points, f"Duplicate boundary code {code}"
                points[code] = (latitude, longitude, accuracy)
                if len(codes) > 1:
                    shared_codes.append(code)
        assert len(rows) == expected
        assert {row["code"] for row in rows} == points.keys(), f"Missing or extra {entity} shapes"
        counts[entity] = len(rows)
        for row in rows:
            code = row["code"]
            latitude, longitude, accuracy = points[code]
            canonical_th = row["name_th"]
            short_th = canonical_th.removeprefix("เขต") if entity == "district" else canonical_th
            name_zh = PROVINCES_ZH[code] if entity == "province" else row["name_en"]
            aliases = [code, canonical_th]
            if entity == "province":
                aliases += ["จังหวัด" + short_th, name_zh.removesuffix("府")] + PROVINCE_ALIASES.get(code, [])
            elif entity == "district":
                aliases += [("เขต" if row["province_code"] == "10" else "อำเภอ") + short_th]
            else:
                aliases += [("แขวง" if row["province_code"] == "10" else "ตำบล") + short_th]
                aliases += row["postal_codes"]
            item = {
                "id": "th-" + code, "name": {"zh-CN": name_zh, "th": short_th},
                "english": row["name_en"], "latitude": latitude, "longitude": longitude,
                "zone": "Asia/Bangkok", "country": "TH", "level": level,
                "coordinateAccuracy": accuracy,
            }
            if entity != "province":
                item["parentId"] = "th-" + row["province_code" if entity == "district" else "district_code"]
            item["aliases"] = list(dict.fromkeys(value for value in aliases if value and value not in [short_th, row["name_en"], name_zh]))
            output.append(item)
    assert len(output) == len({v["id"] for v in output}) == 8441
    ids = {row["id"] for row in output}
    assert all(row.get("parentId", row["id"]) in ids for row in output)
    assert len(shared_codes) == 18
    directory = ROOT / "src" / "data"
    directory.mkdir(exist_ok=True)
    (directory / "thailand-regions.json").write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    # Preserve both source attribution notices and complete upstream licence texts.
    registry_notice = fetch("registry-NOTICE", DATA_BASE + "NOTICE").decode()
    registry_license = fetch("registry-LICENSE", DATA_BASE + "LICENSE").decode()
    boundary_notice = fetch("boundaries-NOTICE", BOUNDARY_BASE + "NOTICE").decode()
    boundary_license = fetch("boundaries-LICENSE", BOUNDARY_BASE + "LICENSE").decode()
    notice = f"""LUNAMU Thai administrative region data

Attribution: GeoThai, from the Department of Provincial Administration (DOPA),
OCHA COD-AB and the Royal Thai Survey Department.

Names and codes: GeoThai/data, revision {DATA_REVISION}
https://github.com/GeoThai/data/tree/{DATA_REVISION}
Creative Commons Attribution 4.0 International
https://creativecommons.org/licenses/by/4.0/

Boundary-derived coordinates: GeoThai/boundaries, revision {BOUNDARY_REVISION}
https://github.com/GeoThai/boundaries/tree/{BOUNDARY_REVISION}
Creative Commons Attribution 3.0 IGO
https://creativecommons.org/licenses/by/3.0/igo/

Changes for LUNAMU: flattened the hierarchy; added language fields and aliases;
derived interior reference points from each region's largest polygon. Coordinates
are representative area locations, not birth addresses or administrative offices.
The boundary lines date from 2022. Seven shared source shapes cover 18 current
Bangkok subdistrict codes; those rows are marked shared-region-center and retain
the shared historical area's reference point. No fabricated coordinates were used.

The pinned active registry contains 77 province-level areas, 928 districts, and
7,436 subdistricts. Village and street addresses are outside this catalogue.
Chinese province names are conventional place names checked against:
https://www.mingyang.co.th/77changwat
https://pasajeen.com/province-in-thailand/
https://www.thailand.go.th/issue-focus-detail/5-hidden-gems-in-lesser-known-cities-in-thailand-await-your-exploration?hl=cn
Lower-level places without a curated Chinese name display their official English
name in the Chinese interface; their official Thai name remains searchable.

--- GeoThai data notice ---
{registry_notice}
--- GeoThai boundary notice ---
{boundary_notice}
--- GeoThai data licence ---
{registry_license}
--- GeoThai boundary licence ---
{boundary_license}
"""
    (ROOT / "public" / "thailand-data-notice.txt").write_text(notice, encoding="utf-8")
    provenance = {
        "snapshot": "2026.10.23", "importedAt": "2026-11-27",
        "counts": counts, "total": len(output), "sharedRegionCodes": sorted(shared_codes),
        "coordinates": "WGS84 representative interior point; centroid where inside, otherwise scanline midpoint of largest polygon",
        "boundaryVintage": "2022", "dataRevision": DATA_REVISION, "boundaryRevision": BOUNDARY_REVISION,
        "chineseProvinceNameReferences": ["https://www.mingyang.co.th/77changwat", "https://pasajeen.com/province-in-thailand/", "https://www.thailand.go.th/issue-focus-detail/5-hidden-gems-in-lesser-known-cities-in-thailand-await-your-exploration?hl=cn"],
        "sources": sources,
    }
    (directory / "thailand-regions.sources.json").write_text(json.dumps(provenance, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"total": len(output), "counts": counts, "sharedRegionCoordinates": len(shared_codes)}, ensure_ascii=True))


if __name__ == "__main__":
    build()
