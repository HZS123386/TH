import { describe, expect, it } from 'vitest';
import { formatBirthTime, getBirthPhase, getSkyPreview } from './astrology';
import { searchCities } from './regions';

describe('birth sky', () => {
  const birthday = new Date('2000-08-22T00:00:00.000Z');

  it('models midnight as a known time and recomputes positions for the chosen city', () => {
    const bangkok = getSkyPreview(birthday, 0, 'bangkok');
    const tokyo = getSkyPreview(birthday, 0, 'tokyo');
    expect(formatBirthTime(0)).toBe('00:00');
    expect(bangkok.approximate).toBe(false);
    expect(bangkok.positions.map(({ id }) => id)).toEqual(['moon', 'mars', 'saturn']);
    expect(bangkok.positions).not.toEqual(tokyo.positions);
  });

  it('gives an approximate phase when birth details are skipped and searches Bangkok in three languages', () => {
    expect(getSkyPreview(birthday, null, 'bangkok')).toMatchObject({ approximate: true, positions: [] });
    expect(getSkyPreview(birthday, 720, null)).toMatchObject({ approximate: true, positions: [] });
    for (const query of ['กรุงเทพฯ', '曼谷', ' BANGKOK ']) {
      expect(searchCities(query)[0]?.id).toBe('bangkok');
    }
  });

  it('uses the supplied hour for the phase and its reading when only the birthplace is skipped', () => {
    const date = new Date('2024-04-04T00:00:00Z');
    const midnight = getSkyPreview(date, 0, null);
    const noon = getSkyPreview(date, null, null);
    expect(midnight.phaseIndex).toBe(getSkyPreview(date, 0, 'bangkok').phaseIndex);
    for (const language of ['th', 'zh-CN'] as const) {
      const early = getBirthPhase(midnight, language);
      const late = getBirthPhase(noon, language);
      expect(early.name).not.toBe(late.name);
      expect(early.observation).not.toBe(late.observation);
    }
  });
});

