import { describe, expect, it } from 'vitest';
import {
  EquatorFromVector, Horizon, MakeTime, Observer, RotateVector, Rotation_ECT_EQD, Vector,
} from 'astronomy-engine';
import { localTimeAt } from './astrology';
import { getBirthChart } from './birthChart';
import { getCity } from './regions';

describe('birth chart calculations', () => {
  const birthday = new Date('2000-08-22T00:00:00Z');

  it('matches the Sun/Moon conjunction published for the April 2024 eclipse', () => {
    // NASA gives ecliptic conjunction at 2024-04-08 18:20:46.8 UT (Bangkok: Apr 9, 01:21).
    // https://eclipse.gsfc.nasa.gov/SEhistory/SEplot/SE2024Apr08T.pdf
    const chart = getBirthChart(new Date('2024-04-09T00:00:00Z'), 81, 'bangkok');
    expect(chart.sun.signIndex).toBe(0);
    expect(chart.moon.signIndex).toBe(0);
    expect(chart.sun.longitude).toBeGreaterThan(19);
    expect(chart.sun.longitude).toBeLessThan(20);
    expect(Math.abs(chart.sun.longitude - chart.moon.longitude)).toBeLessThan(0.02);
    expect(chart.planets.map(({ id }) => id)).toEqual([
      'sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
    ]);
    for (const position of [...chart.planets, chart.ascendant!]) {
      expect(position.longitude).toBeGreaterThanOrEqual(0);
      expect(position.longitude).toBeLessThan(360);
      expect(position.signIndex).toBe(Math.floor(position.longitude / 30));
    }
  });

  it.each(['bangkok', 'beijing', 'tokyo'])('places the ascendant on the eastern horizon in %s throughout the day', (cityId) => {
    const city = getCity(cityId)!;
    const observer = new Observer(city.latitude, city.longitude, 0);
    for (const minutes of [0, 360, 720, 1080]) {
      const chart = getBirthChart(birthday, minutes, cityId);
      const instant = localTimeAt(birthday, minutes, city.zone);
      const time = MakeTime(instant);
      const longitude = chart.ascendant!.longitude * Math.PI / 180;
      const equatorial = EquatorFromVector(RotateVector(Rotation_ECT_EQD(time),
        new Vector(Math.cos(longitude), Math.sin(longitude), 0, time)));
      const horizon = Horizon(instant, observer, equatorial.ra, equatorial.dec);
      expect(Math.abs(horizon.altitude)).toBeLessThan(0.00001);
      expect(horizon.azimuth).toBeGreaterThan(0);
      expect(horizon.azimuth).toBeLessThan(180);
      expect(chart.approximate).toBe(false);
    }
  });

  it('treats midnight as known and gives the same geocentric chart for the same UTC instant', () => {
    const bangkok = getBirthChart(birthday, 0, 'bangkok');
    const beijing = getBirthChart(birthday, 60, 'beijing');
    expect(localTimeAt(birthday, 0, 'Asia/Bangkok').toISOString()).toBe('2000-08-21T17:00:00.000Z');
    expect(bangkok).toMatchObject({ approximate: false, missingBirthTime: false });
    expect(bangkok.planets).toEqual(beijing.planets);
    expect(bangkok.ascendant).not.toEqual(beijing.ascendant);
    expect(bangkok.moon).not.toEqual(getBirthChart(birthday, 720, 'bangkok').moon);
  });

  it('preserves historical time-zone offsets including Chinese summer time and Bangkok local mean time', () => {
    const summer = new Date('1990-07-01T00:00:00Z');
    expect(localTimeAt(summer, 0, 'Asia/Shanghai').toISOString()).toBe('1990-06-30T15:00:00.000Z');
    expect(getBirthChart(summer, 9 * 60, 'beijing').planets)
      .toEqual(getBirthChart(summer, 7 * 60, 'bangkok').planets);
    expect(localTimeAt(new Date('1900-01-01T00:00:00Z'), 0, 'Asia/Bangkok').toISOString())
      .toBe('1899-12-31T17:17:56.000Z');
  });

  it('marks missing details as approximate and never invents an ascendant', () => {
    const noTime = getBirthChart(birthday, null, 'bangkok');
    expect(noTime).toMatchObject({ approximate: true, missingBirthTime: true, missingBirthplace: false, ascendant: null });
    expect(noTime.planets).toEqual(getBirthChart(birthday, 720, 'bangkok').planets);
    for (const city of [null, undefined, 'unknown-city']) {
      expect(getBirthChart(birthday, 0, city)).toMatchObject({
        approximate: true, missingBirthTime: false, missingBirthplace: true, ascendant: null,
      });
    }
    expect(getBirthChart(birthday, undefined, undefined)).toMatchObject({
      approximate: true, missingBirthTime: true, missingBirthplace: true, ascendant: null,
    });
  });
});
