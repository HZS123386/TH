// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { entryKey } from './session';
import { App } from './App';
import { ASTRO_COPY } from './astrology';
import { FUTURE_GOALS_COPY } from './futureGoals';
import { COPY } from './language';
import { trackGenerateClick } from './campaign';
import { readReportSession, restoreReportView } from './reportSession';
import { useRemoteReport } from './useRemoteReport';

vi.mock('./components/CosmicBackground', () => ({ CosmicBackground: () => null }));
vi.mock('./campaign', () => ({
  track: vi.fn(), trackGenerateClick: vi.fn(), trackReport: vi.fn(),
}));
vi.mock('./useRemoteReport', () => ({
  useRemoteReport: vi.fn((signature: string | null) => ({
    reading: signature ? {
      id: 'ZXtest-12345', points: [{ id: 'sun', sign_index: 0, longitude: 1 }],
      full: null, brief: true, overview: 'Test', headings: {}, passages: {},
    } : null, progress: 100,
  })),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '');
});

it.each(['th', 'zh-CN'] as const)('opens an old report, returns to goals at 6/7, submits once and restores a new %s report at 7/7', language => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  localStorage.setItem('lunamu-language', language);
  history.replaceState({ [entryKey('lunamu-survey')]: {
    page: 'report', birth: { year: 1992, month: 8, day: 9 }, time: null, city: null,
    gender: 'female', relationship: 'single', goals: ['career'], color: 'blue', element: 'water',
  } }, '');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const payload = () => JSON.parse(vi.mocked(useRemoteReport).mock.lastCall![0]!);
  try {
    act(() => root.render(<App />));
    expect(payload().lunamu).toMatchObject({ element: 'water', color: 'blue' });
    expect(document.querySelector('.reading-meta')?.textContent).toContain(COPY[language].report.favoriteColor);
    const back = document.querySelector<HTMLButtonElement>('.report-intro button')!;
    expect(back.title).toBe(ASTRO_COPY[language].goalsReturn);
    act(() => back.click());
    const trail = () => document.querySelector('.star-trail [role=progressbar]')!;
    expect(trail().getAttribute('aria-valuemax')).toBe('7');
    expect(trail().getAttribute('aria-valuenow')).toBe('6');
    expect(document.querySelector('[data-color]')).toBeNull();
    const submit = document.querySelector<HTMLButtonElement>('button[data-btn=generate_report]')!;
    const goal = document.querySelector<HTMLInputElement>('input[value=career]')!;
    expect(submit.textContent).toBe(FUTURE_GOALS_COPY[language].submit);
    expect(document.getElementById(submit.getAttribute('aria-describedby')!)?.textContent).toBe(FUTURE_GOALS_COPY[language].notice);
    act(() => goal.click());
    expect(submit.disabled).toBe(true);
    act(() => submit.click());
    expect(trackGenerateClick).not.toHaveBeenCalled();
    act(() => goal.click());
    act(() => submit.click());
    expect(trail().getAttribute('aria-valuenow')).toBe('7');
    expect(trackGenerateClick).toHaveBeenCalledOnce();
    expect(payload().lunamu).toEqual({gender: 'female', relationship: 'single', goals: ['career']});
    expect(readReportSession()).toMatchObject({page: 'reveal'});
    expect(readReportSession()).not.toHaveProperty('element');
    expect(readReportSession()).not.toHaveProperty('color');
    const restored = restoreReportView({
      id: 'ZXtest-12345', points: [{ id: 'sun', sign_index: 0, longitude: 1 }],
      returnInput: payload(), full: null, brief: true, overview: '', headings: {}, passages: {},
    }, language);
    expect(restored?.reading.color).toBeUndefined();
    expect(restored?.reading.planet).toBeNull();
    expect(restored?.reading).toMatchObject({ hasElementPreference: false, focus: { id: 'fire' } });
  } finally {
    act(() => root.unmount());
  }
});
