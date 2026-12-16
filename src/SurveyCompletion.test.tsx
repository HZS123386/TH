// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { ASTRO_COPY } from './astrology';
import { trackGenerateClick } from './campaign';
import { readReportSession, restoreReportView } from './reportSession';
import { useRemoteReport } from './useRemoteReport';

vi.mock('./components/CosmicBackground', () => ({ CosmicBackground: () => null }));
vi.mock('./campaign', () => ({
  track: vi.fn(), trackGenerateClick: vi.fn(), trackReport: vi.fn(), trackViewReportClick: vi.fn(),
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

it.each(['th', 'zh-CN'] as const)('returns to color at 7/8, submits once and restores a new %s report at 8/8', language => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  localStorage.setItem('lunamu-language', language);
  history.replaceState({ 'lunamu-survey': {
    page: 'report', birth: { year: 1992, month: 8, day: 9 }, time: null, city: null,
    gender: 'female', relationship: 'single', goals: ['career'], color: 'blue', element: 'water',
  } }, '');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const payload = () => JSON.parse(vi.mocked(useRemoteReport).mock.lastCall![0]!);
  try {
    act(() => root.render(<App />));
    expect(payload().lunamu.element).toBe('water');
    const back = document.querySelector<HTMLButtonElement>('.report-intro button')!;
    expect(back.title).toBe(ASTRO_COPY[language].colorReturn);
    act(() => back.click());
    const trail = () => document.querySelector('.star-trail [role=progressbar]')!;
    expect(trail().getAttribute('aria-valuemax')).toBe('8');
    expect(trail().getAttribute('aria-valuenow')).toBe('7');
    expect(document.querySelector('a[href*="privacy"]')).toBeNull();
    expect(document.body.textContent).toContain(ASTRO_COPY[language].skyDescription);
    act(() => document.querySelector<HTMLButtonElement>('button[data-color=green]')!.click());
    expect(trail().getAttribute('aria-valuenow')).toBe('8');
    expect(trackGenerateClick).toHaveBeenCalledOnce();
    expect(payload().lunamu).toEqual({gender: 'female', relationship: 'single', goals: ['career'], color: 'green'});
    expect(readReportSession()).toMatchObject({page: 'reveal', color: 'green'});
    expect(readReportSession()).not.toHaveProperty('element');
    const restored = restoreReportView({
      id: 'ZXtest-12345', points: [{ id: 'sun', sign_index: 0, longitude: 1 }],
      returnInput: payload(), full: null, brief: true, overview: '', headings: {}, passages: {},
    }, language);
    expect(restored?.reading).toMatchObject({ hasElementPreference: false, focus: { id: 'fire' } });
  } finally {
    act(() => root.unmount());
  }
});
