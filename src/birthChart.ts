import {
  Body, Ecliptic, GeoVector, MakeTime, RotateVector, Rotation_EQD_ECT, SiderealTime, Vector,
} from 'astronomy-engine';
import { localTimeAt } from './astrology';
import { getCity } from './regions';
import type { City, CityId } from './regions';

const BODIES = [
  ['sun', Body.Sun], ['moon', Body.Moon], ['mercury', Body.Mercury], ['venus', Body.Venus],
  ['mars', Body.Mars], ['jupiter', Body.Jupiter], ['saturn', Body.Saturn],
  ['uranus', Body.Uranus], ['neptune', Body.Neptune], ['pluto', Body.Pluto],
] as const;

type ZodiacPosition = { longitude: number; signIndex: number };

export type BirthChartSnapshot = {
  sun: ZodiacPosition;
  moon: ZodiacPosition;
  ascendant: ZodiacPosition | null;
  planets: Array<ZodiacPosition & { id: (typeof BODIES)[number][0] }>;
  approximate: boolean;
  missingBirthTime: boolean;
  missingBirthplace: boolean;
};

function zodiacPosition(degrees: number): ZodiacPosition {
  const longitude = ((degrees % 360) + 360) % 360;
  return { longitude, signIndex: Math.floor(longitude / 30) };
}

function risingPosition(instant: Date, city: City): ZodiacPosition {
  const time = MakeTime(instant);
  const radians = Math.PI / 180;
  const sidereal = (SiderealTime(time) * 15 + city.longitude) * radians;
  const latitude = city.latitude * radians;
  const rotation = Rotation_EQD_ECT(time);
  const zenith = RotateVector(rotation, new Vector(
    Math.cos(latitude) * Math.cos(sidereal),
    Math.cos(latitude) * Math.sin(sidereal), Math.sin(latitude), time,
  ));
  const east = RotateVector(rotation, new Vector(-Math.sin(sidereal), Math.cos(sidereal), 0, time));

  // The horizon/ecliptic intersection is perpendicular to the zenith and ecliptic pole.
  // Select its east-facing end: the opposite point is the descendant.
  const x = -zenith.y;
  const y = zenith.x;
  const direction = x * east.x + y * east.y >= 0 ? 1 : -1;
  return zodiacPosition(Math.atan2(direction * y, direction * x) / radians);
}

/** Tropical, geocentric positions in the true ecliptic/equinox of the birth date. */
export function getBirthChart(
  birthday: Date, time: number | null | undefined, cityId: City | CityId | null | undefined,
): BirthChartSnapshot {
  const city = getCity(cityId);
  const missingBirthTime = time == null;
  const missingBirthplace = !city;
  // Match the existing birth-date convention: UTC midnight represents a local calendar day.
  // Unknown time uses local noon; unknown place uses the app's Bangkok default zone.
  const instant = localTimeAt(birthday, time ?? 12 * 60, city?.zone ?? 'Asia/Bangkok');
  // GeoVector accounts for light travel time/aberration; Ecliptic includes precession/nutation.
  // https://github.com/cosinekitty/astronomy/blob/master/source/js/README.md
  const planets = BODIES.map(([id, body]) => ({
    id, ...zodiacPosition(Ecliptic(GeoVector(body, instant, true)).elon),
  }));
  return {
    sun: { longitude: planets[0].longitude, signIndex: planets[0].signIndex },
    moon: { longitude: planets[1].longitude, signIndex: planets[1].signIndex },
    ascendant: city && !missingBirthTime ? risingPosition(instant, city) : null,
    planets,
    approximate: missingBirthTime || missingBirthplace,
    missingBirthTime,
    missingBirthplace,
  };
}
