import { describe, expect, it } from 'vitest';
import { getBirthChart } from './birthChart';
import { createReading, getBirthDate, getBirthPickerState, getThaiToday, getZodiac } from './reading';
import { RELATIONSHIP_COPY, RELATIONSHIP_STATUSES } from './relationship';
import { FUTURE_GOALS_COPY, FUTURE_GOAL_IDS } from './futureGoals';
import { getNatureElement, NATURE_ELEMENT_IDS } from './natureElements';
import { COLOR_PLANETS } from './colorPlanets';

const today = new Date('2026-11-26T00:00:00Z');

describe('birth date', () => {
  it('uses the current calendar date in Thailand', () => {
    expect(getThaiToday(new Date('2026-11-26T17:05:00Z')).toISOString()).toBe('2026-11-27T00:00:00.000Z');
  });

  it('accepts leap day only in leap years and rejects future dates', () => {
    expect(getBirthDate({ day: 29, month: 2, year: 2000 }, today)?.toISOString()).toBe('2000-02-29T00:00:00.000Z');
    expect(getBirthDate({ day: 29, month: 2, year: 2001 }, today)).toBeNull();
    expect(getBirthDate({ day: 27, month: 11, year: 2026 }, today)).toBeNull();
    expect(getBirthDate({ day: '', month: 2, year: 2000 }, today)).toBeNull();
  });

  it('keeps Capricorn across the end of the calendar year', () => {
    expect(getZodiac(new Date('2000-12-22T00:00:00Z')).label).toBe('ราศีมังกร');
    expect(getZodiac(new Date('2001-01-19T00:00:00Z')).label).toBe('ราศีมังกร');
    expect(getZodiac(new Date('2001-01-20T00:00:00Z')).label).toBe('ราศีกุมภ์');
  });

  it('constrains the date wheels to valid days and to today', () => {
    expect(getBirthPickerState({ year: 2000, month: 2, day: 31 }, today)).toMatchObject({
      date: { year: 2000, month: 2, day: 29 }, dayCount: 29,
    });
    expect(getBirthPickerState({ year: 2001, month: 2, day: 29 }, today).date.day).toBe(28);
    expect(getBirthPickerState({ year: 2026, month: 12, day: 31 }, today)).toMatchObject({
      date: { year: 2026, month: 11, day: 26 }, monthCount: 11, dayCount: 26,
    });
  });
});

describe('individual reading', () => {
  const answers = { favoriteElement: 'water', color: COLOR_PLANETS[2] } as const;

  it('uses the birthday, color and nature element to produce the astrology reading', () => {
    const leo = new Date('2000-08-10T00:00:00Z');
    const pisces = new Date('2000-02-29T00:00:00Z');
    const selection = { ...answers, birthDate: leo } as const;
    const reading = createReading(selection);
    expect(reading).toMatchObject({
      birthLabel: '10 สิงหาคม 2543',
      zodiac: { label: 'ราศีสิงห์' },
      element: { label: 'ธาตุไฟ' },
      focus: { label: 'น้ำ' },
      planet: { id: 'moon' },
    });
    expect(reading).not.toHaveProperty('card');
    const piscesReading = createReading({ ...selection, birthDate: pisces });
    expect(piscesReading.zodiac.label).toBe('ราศีมีน');
    expect(piscesReading.areas.find(({ id }) => id === 'love')?.advice)
      .toBe('เลือกความรู้สึกหนึ่งอย่างที่อยากบอกกับคนที่ไว้ใจ');
  });

  it('localizes the astrology report and Gregorian birth date in Simplified Chinese', () => {
    const birth = new Date('2000-02-29T00:00:00Z');
    const chinese = createReading({ ...answers, birthDate: birth }, 'zh-CN');

    expect(chinese).toMatchObject({
      birthLabel: '2000年2月29日',
      zodiac: { label: '双鱼座', glyph: '♓︎', element: 'water' },
      element: { label: '水象' },
      focus: { label: '水' },
    });
    expect(chinese.areas.find(({ id }) => id === 'work')?.advice)
      .toBe('留意哪些工作让你有劲、哪些让你疲惫。把最重要的事排到自己状态最好的时候。');
  });

  it('keeps the full reading in sync with the calculated chart at a sign boundary', () => {
    const birthDate = new Date('2024-03-20T00:00:00Z');
    const chart = getBirthChart(birthDate, 16 * 60, 'bangkok');
    const selection = { ...answers, birthDate } as const;
    expect(getZodiac(birthDate, 'zh-CN').label).toBe('双鱼座');
    expect(createReading({ ...selection, sunSignIndex: chart.sun.signIndex }, 'zh-CN')).toMatchObject({
      zodiac: { label: '白羊座' }, element: { label: '火象' }, focus: { id: 'water' },
    });
  });

  it.each(['th', 'zh-CN'] as const)('uses the selected relationship status in the love reading in %s', (language) => {
    const base = { ...answers, birthDate: today } as const;
    for (const relationship of RELATIONSHIP_STATUSES) {
      const expected = RELATIONSHIP_COPY[language].options[relationship].reading;
      const reading = createReading({ ...base, relationship }, language);
      expect(reading.relationship?.reading).toBe(expected);
      expect(reading.areas.find(({ id }) => id === 'love')?.text).toBe(expected);
      expect(reading.focus.reading).toBe(getNatureElement('water', language).reading);
    }
  });

  it('personalizes the expanded areas and week plan from the chosen inputs', () => {
    const astrology = createReading({
      ...answers, birthDate: new Date('2000-02-29T00:00:00Z'),
    }, 'zh-CN');
    const career = createReading({
      birthDate: new Date('2000-08-10T00:00:00Z'),
      favoriteElement: 'fire', color: COLOR_PLANETS[0], futureGoals: ['career'],
    }, 'zh-CN');

    expect(astrology.areas.map((area) => area.id)).toEqual(['love', 'work', 'money', 'self']);
    expect(astrology.areas.find((area) => area.id === 'money')?.advice).not.toBe(career.areas.find((area) => area.id === 'money')?.advice);
    expect(career.focus.weekStep).toBe(getNatureElement('fire', 'zh-CN').weekStep);
    expect(career.futureGoals[0].firstStep).toBe(FUTURE_GOALS_COPY['zh-CN'].options.career.firstStep);
    expect(career.planet?.id).toBe('mars');
    expect(career.planet?.reading).toContain('红色');
    expect(career.question.weekReview).toContain('重新读一遍给自己的问题');
  });

  it.each(['th', 'zh-CN'] as const)('includes exactly the selected future goals in the %s plan', (language) => {
    const base = { ...answers, birthDate: today } as const;
    const selected = createReading({ ...base, futureGoals: ['travel', 'health', 'travel'] }, language).futureGoals;
    expect(selected).toEqual([
      { id: 'health', ...FUTURE_GOALS_COPY[language].options.health },
      { id: 'travel', ...FUTURE_GOALS_COPY[language].options.travel },
    ]);
    expect(createReading({ ...base, futureGoals: FUTURE_GOAL_IDS }, language).futureGoals).toHaveLength(8);
    expect(createReading(base, language).futureGoals).toEqual([]);
  });

  it.each(['th', 'zh-CN'] as const)('reads the chosen nature element separately from the birth element in %s', (language) => {
    const birthDate = new Date('2000-08-10T00:00:00Z');
    for (const favoriteElement of NATURE_ELEMENT_IDS) {
      const chosen = getNatureElement(favoriteElement, language);
      const reading = createReading({ ...answers, birthDate, favoriteElement }, language);
      expect(reading.zodiac.element).toBe('fire');
      expect(reading.element.label).toBe(language === 'th' ? 'ธาตุไฟ' : '火象');
      expect(reading.focus).toMatchObject({ id: favoriteElement, label: chosen.label, weekStep: chosen.weekStep });
      expect(reading.question.prompt).toBe(chosen.prompt);
      expect(reading.focusAdvice).toBe(chosen.advice);
    }
  });

  it.each(['th', 'zh-CN'] as const)('uses the individual color even when two colors share a planet in %s', (language) => {
    const texts = COLOR_PLANETS.map((color) => {
      const reading = createReading({ birthDate: today, favoriteElement: 'earth', color }, language);
      expect(reading.planet?.id).toBe(color.readingPlanet);
      expect(reading.planet?.reading).toContain(color.label[language]);
      return reading.planet?.reading;
    });
    expect(new Set(texts).size).toBe(COLOR_PLANETS.length);
  });

  it.each(['th', 'zh-CN'] as const)('connects relationship and element advice to the actual goals in %s', (language) => {
    const base = {
      birthDate: today, favoriteElement: 'earth', color: COLOR_PLANETS[3],
      relationship: 'engaged', futureGoals: ['education', 'friends', 'children'],
    } as const;
    const reading = createReading(base, language);
    for (const goal of base.futureGoals) {
      expect(reading.relationship?.reading).toContain(FUTURE_GOALS_COPY[language].options[goal].label);
    }
    const questions = reading.areas.flatMap((area) => area.goalQuestions.map((q) => [area.id, q.id]));
    expect(questions).toEqual([['love', 'friends'], ['love', 'children'], ['work', 'education']]);
    const statusReadings = RELATIONSHIP_STATUSES.map((relationship) => createReading({ ...base, relationship }, language).relationship?.reading);
    expect(new Set(statusReadings).size).toBe(RELATIONSHIP_STATUSES.length);
    const advice = NATURE_ELEMENT_IDS.map((favoriteElement) => createReading({ ...base, favoriteElement }, language).focusAdvice);
    expect(new Set(advice).size).toBe(4);
    for (const text of advice) expect(text).toContain(FUTURE_GOALS_COPY[language].options.education.label);
    const changed = createReading({ ...base, futureGoals: ['travel'] }, language);
    expect(changed.focusAdvice).toContain(FUTURE_GOALS_COPY[language].options.travel.label);
    expect(changed.relationship?.reading).not.toContain(FUTURE_GOALS_COPY[language].options.education.label);
  });

  it('interprets the actual natal placements and omits precise positions for an approximate chart', () => {
    function read(year: number, time: number | null, city: string | null, gender: 'male' | 'female' | 'nonbinary') {
      const birthDate = new Date(Date.UTC(year, 5, 15));
      return createReading({
        birthDate, chart: getBirthChart(birthDate, time, city), gender,
        favoriteElement: 'earth', color: COLOR_PLANETS[3],
      }, 'zh-CN');
    }
    const original = read(1990, 390, 'bangkok', 'female');
    const otherYear = read(1991, 390, 'bangkok', 'female');
    expect(otherYear.zodiac.label).toBe(original.zodiac.label);
    expect(otherYear.natal?.reading).not.toBe(original.natal?.reading);
    expect(original.natal?.reading).toMatch(/月亮在.+°，金星在.+°/);
    expect(read(1990, 390, 'bangkok', 'male').natal?.reading).toMatch(/太阳在.+火星在/);
    expect(read(1990, 390, 'bangkok', 'nonbinary').natal?.reading).toMatch(/太阳在.+月亮在/);
    expect(original.natal?.rising).toContain('上升星座');
    expect(read(1990, 990, 'bangkok', 'female').natal?.rising).not.toBe(original.natal?.rising);
    for (const result of [read(1990, null, 'bangkok', 'female'), read(1990, 390, null, 'female')]) {
      expect(result.natal?.reading).toContain('估算');
      expect(result.natal?.reading).not.toContain('°');
      expect(result.natal?.rising).toBeNull();
    }
  });
});
