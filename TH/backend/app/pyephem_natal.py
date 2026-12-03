"""PyEphem apparent geocentric tropical longitudes of date for the H5 natal reader."""
import math

import ephem

from .swiss_natal import calculate_chart, point

VERSION = "pyephem-deepseek-natal-1"
SOURCE = "https://github.com/brandon-rhodes/pyephem"
JULIAN_ORIGIN = ephem.julian_date(ephem.Date(0))


def longitude(body, instant):
    body.compute(instant)
    # g_ra/g_dec are apparent geocentric coordinates of date. The default
    # Ecliptic(body) conversion uses astrometric J2000 and shifts the zodiac.
    equatorial = ephem.Equatorial(body.g_ra, body.g_dec, epoch=instant)
    return math.degrees(ephem.Ecliptic(equatorial, epoch=instant).lon) % 360


def positions(jd, names):
    instant = ephem.Date(jd - JULIAN_ORIGIN)
    half_hour = ephem.hour / 2
    result = []
    for name in names:
        body = getattr(ephem, name)()
        position = point(name, longitude(body, instant))
        before = longitude(body, ephem.Date(instant - half_hour))
        after = longitude(body, ephem.Date(instant + half_hour))
        position["speed"] = ((after - before + 180) % 360 - 180) / ephem.hour
        result.append(position)
    return result


def calculate(profile, reference):
    return calculate_chart(profile, reference, positions, {
        "provider": "pyephem", "engine": "PyEphem", "version": VERSION, "source": SOURCE,
        "ephemeris": "libastro", "engine_version": ephem.__version__,
    })
