"""Tropical, geocentric natal positions and a dated transit snapshot for H5 readings."""
from datetime import date, datetime, time, timedelta, timezone
from itertools import combinations
from zoneinfo import ZoneInfo

import swisseph as swe

from .astrology import ASPECT_ANGLES, MAJOR_PLANETS, NATAL_REPORT_FORMAT, SIGNS, natal_birthplace
from .bazi import localize

VERSION = "swiss-gemini-natal-3"
ENGINE = "Swiss Ephemeris"
SOURCE = "https://www.astro.com/swisseph/"
BODIES = dict(zip(MAJOR_PLANETS, (swe.SUN, swe.MOON, swe.MERCURY, swe.VENUS, swe.MARS,
                                  swe.JUPITER, swe.SATURN, swe.URANUS, swe.NEPTUNE, swe.PLUTO), strict=True))


def julian_day(instant):
    utc = instant.astimezone(timezone.utc)
    hour = utc.hour + utc.minute / 60 + utc.second / 3600
    return swe.julday(utc.year, utc.month, utc.day, hour)


def point(name, longitude):
    longitude %= 360
    return {"name": name, "sign": SIGNS[int(longitude // 30)], "longitude": longitude, "degree": longitude % 30}


def positions(jd, names):
    result = []
    for name in names:
        # The library's self-contained Moshier ephemeris covers the entire supported birth-date range.
        vector, flags, _ = swe.calc_ut(jd, BODIES[name], swe.FLG_MOSEPH | swe.FLG_SPEED)
        if not flags & swe.FLG_MOSEPH:
            raise ValueError("unexpected_ephemeris")
        result.append({**point(name, vector[0]), "speed": vector[3]})
    return result


def aspects(pairs, limit):
    result = []
    for first, second in pairs:
        separation = abs((first["longitude"] - second["longitude"] + 180) % 360 - 180)
        kind = min(ASPECT_ANGLES, key=lambda key: abs(ASPECT_ANGLES[key] - separation))
        orb = abs(separation - ASPECT_ANGLES[kind])
        if orb <= limit:
            result.append({"planet1": first["name"], "planet2": second["name"], "type": kind, "orb": round(orb, 3)})
    return sorted(result, key=lambda item: item["orb"])


def calculate(profile, reference: date):
    return calculate_chart(profile, reference, positions, {
        "provider": "swiss", "engine": ENGINE, "version": VERSION, "source": SOURCE,
        "ephemeris": "Moshier", "engine_version": swe.version,
    })


def calculate_chart(profile, reference, positions_at, engine):
    """Assemble a tropical chart from geocentric longitudes, with the same time and house conventions."""
    place = natal_birthplace(profile)
    zone = ZoneInfo(profile.timezone)
    known = bool(profile.birth_time)
    clock = time.fromisoformat(profile.birth_time or "12:00")
    jd = julian_day(localize(datetime.combine(profile.birth_date, clock), zone))
    planets = positions_at(jd, MAJOR_PLANETS)
    raw = {"planets": planets, "houses": [], "aspects": []}
    house_system = None
    if known:
        lat, lon = place["latitude"], place["longitude"]
        house_system = "placidus"
        try:
            cusps, angles = swe.houses_ex(jd, lat, lon, b"P")
        except swe.Error:
            # Placidus can be undefined within the polar circles.
            house_system = "equal"
            cusps, angles = swe.houses_ex(jd, lat, lon, b"E")
        # pysweph indexes the 12 cusps from 1 (index 0 is a sentinel).
        cusps = cusps[1:]
        raw.update(houses=[{"number": i, "longitude": v} for i, v in enumerate(cusps, 1)],
                   ascendant=point("Ascendant", angles[0]), midheaven=point("Midheaven", angles[1]),
                   aspects=aspects(combinations(planets, 2), 6))
        for planet in planets:
            planet["house"] = next(i + 1 for i, cusp in enumerate(cusps)
                                   if (planet["longitude"] - cusp) % 360 < (cusps[(i + 1) % 12] - cusp) % 360)
    else:
        # Only expose signs that stay the same across the entire local birth day.
        start = datetime.combine(profile.birth_date, time.min, zone)
        stop = datetime.combine(profile.birth_date + timedelta(days=1), time.min, zone)
        bounds = zip(positions_at(julian_day(start), MAJOR_PLANETS), planets, positions_at(julian_day(stop), MAJOR_PLANETS), strict=True)
        raw["planets"] = [p for a, p, b in bounds if p["name"] != "Moon" and a["sign"] == p["sign"] == b["sign"]]

    # Freeze the same reference instant for calculation, writing, recovery and subsequent full access.
    current = positions_at(julian_day(datetime.combine(reference, time.min, timezone.utc)), ("Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"))
    contacts = aspects(((p, q) for p in current for q in planets), 3) if known else []
    return {"status": "ready", "domain": "astrology", "presentation": NATAL_REPORT_FORMAT, **engine,
            "house_system": house_system, "location": place, "time_known": known, "reference_date": reference.isoformat(),
            "raw": raw, "transits": {"at_utc": f"{reference}T00:00:00Z", "planets": current, "contacts": contacts[:3]}}
