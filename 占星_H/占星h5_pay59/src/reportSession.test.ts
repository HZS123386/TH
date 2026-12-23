import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLanguage, saveLanguage } from './language';
import { getCity, getRegionPath, selectedBirthplace } from './regions';
import { reportInput } from './reportService';
import { entryKey, readEntry, saveEntry } from './session';
import { readReportSession, restoreLegacyBirthplace, type ReportSession } from './reportSession';

afterEach(() => { vi.unstubAllGlobals(); });

const answers = {gender: 'female', relationship: 'single', goals: ['career'], color: 'blue', element: 'water'} as const;
const session: ReportSession = {...answers, page: 'report', birth: {year: 1990, month: 6, day: 16}, time: 390, city: 'bangkok'};

describe('mobile report recovery', () => {
  it('keeps the pay59 identity isolated on the local site and on return', () => {
    const history = { state: { 'lunamu-visit': 'original' } as Record<string, unknown>,
      replaceState(next: Record<string, unknown>) { this.state = next; } };
    vi.stubGlobal('history', history);
    vi.stubGlobal('location', new URL('http://127.0.0.1:8059/zx/'));
    expect(readEntry('lunamu-visit')).toBeNull();
    saveEntry('lunamu-visit', 'paid');
    expect(readEntry('lunamu-visit')).toBe('paid');
    expect(history.state['lunamu-visit']).toBe('original');
    vi.stubGlobal('location', new URL('http://127.0.0.1:8059/zx/?id=old-report&payment_return=1'));
    expect(readEntry('lunamu-visit')).toBe('paid');
  });

  it('keeps the exact selected coordinates and bilingual region path even before the directory loads', () => {
    const selected = selectedBirthplace({...getCity('bangkok')!, latitude: 13.77182, longitude: 100.62355});
    vi.stubGlobal('history', {state: {[entryKey('lunamu-survey')]: {...session, birthplace: selected, reportYear: 2026}}});
    const restored = readReportSession()!;
    expect(restored.birthplace).toEqual(selected);
    expect(restored.reportYear).toBe(2026);
    expect(getRegionPath(restored.birthplace!, 'zh-CN')).toBe('泰国');
    expect(getRegionPath(restored.birthplace!, 'th')).toBe('ไทย');
    const input = reportInput(new Date('1990-06-16'), session.time, restored.birthplace!, answers, 'th', 2026);
    expect(input.profile).toMatchObject({latitude: 13.77182, longitude: 100.62355, birthplace: 'ไทย · กรุงเทพมหานคร'});
  });

  it('recovers an older quick-pick report, including its original year, without fetching the directory', async () => {
    const place = getCity('bangkok')!;
    const input = reportInput(new Date('1990-06-16'), session.time, place, answers, 'zh-CN', 2025);
    vi.stubGlobal('history', {state: {[entryKey('lunamu-survey')]: session, [entryKey('lunamu-job')]: {signature: JSON.stringify(input)}}});
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const restored = readReportSession()!;
    expect(restored.reportYear).toBe(2025);
    expect(await restoreLegacyBirthplace(restored)).toEqual(selectedBirthplace(place));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps an existing Bangkok report when its directory coordinates differ from the startup quick pick', async () => {
    const birth = new Date('1990-06-16');
    const quick = getCity('bangkok')!;
    const directoryPlace = {...quick, latitude: 13.77182, longitude: 100.62355};
    expect(directoryPlace.latitude).not.toBe(quick.latitude);
    const original = reportInput(birth, session.time, directoryPlace, answers, 'th', 2026);
    vi.stubGlobal('history', {state: {[entryKey('lunamu-survey')]: session, [entryKey('lunamu-job')]: {signature: JSON.stringify(original)}}});
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const place = await restoreLegacyBirthplace(readReportSession()!);
    expect(reportInput(birth, session.time, place, answers, 'th', 2026)).toEqual(original);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the directory ID if a persisted city contains an invalid time zone', () => {
    vi.stubGlobal('history', {state: {[entryKey('lunamu-survey')]: {...session,
      birthplace: {...selectedBirthplace(getCity('bangkok')!), zone: 'invalid/timezone'}}}});
    expect(readReportSession()).toMatchObject({city: 'bangkok'});
    expect(readReportSession()?.birthplace).toBeUndefined();
  });

  it('remembers a new language when a WebView silently ignores local storage writes', () => {
    vi.stubGlobal('window', {localStorage: {getItem: () => 'th', setItem: () => {}}});
    vi.stubGlobal('location', {protocol: 'https:', search: ''});
    vi.stubGlobal('document', {cookie: ''});
    expect(loadLanguage()).toBe('th');
    saveLanguage('zh-CN');
    expect(loadLanguage()).toBe('zh-CN');
  });
});
