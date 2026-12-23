// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { entryKey } from './session';
import { advanceSurvey, clearDraft, readDraft, saveDraft } from './surveyDraft';
import { getCity, selectedBirthplace } from './regions';

const draft = {
  gender:'female' as const, birth:{year:1990,month:6,day:16}, time:null,
  relationship:null, goals:[], chartComplete:false,
};
afterEach(()=>{
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearDraft();
  history.replaceState({},'', '/zx/');
});

it('keeps unsubmitted answers scoped to the tab, step and visit',()=>{
  history.replaceState({other:'keep'},'', '/zx/?utm_source=ig');
  advanceSurvey('birth');
  advanceSurvey('time');
  advanceSurvey('origin');
  const birthplace=selectedBirthplace(getCity('bangkok')!);
  saveDraft('origin',{...draft,birthplace});
  expect(readDraft()).toMatchObject({page:'origin',time:null});
  expect(readDraft()?.birthplace).toEqual(birthplace);
  expect(history.state.other).toBe('keep');
  expect(JSON.stringify(history.state)).not.toContain('1990');
  expect(location.search).toBe('?utm_source=ig');
  history.replaceState(history.state,'','/zx/?payment_return=1&id=sample-test');
  expect(readDraft()).toBeUndefined();
  history.replaceState({},'', '/zx/?utm_source=ig');
  expect(readDraft()).toBeUndefined();
});

it('expires partial answers and rejects inconsistent or invalid steps',()=>{
  vi.useFakeTimers();
  advanceSurvey('birth');
  saveDraft('birth',draft);
  expect(readDraft()?.gender).toBe('female');
  vi.advanceTimersByTime(30*60*1000);
  expect(readDraft()).toBeUndefined();
  advanceSurvey('chart');
  saveDraft('chart',draft);
  expect(readDraft()).toBeUndefined();
  saveDraft('chart',{...draft,birthplace:null,time:1440});
  expect(readDraft()).toBeUndefined();
  saveDraft('chart',{...draft,birthplace:null});
  expect(readDraft()?.page).toBe('chart');
  clearDraft();
  expect(readDraft()).toBeUndefined();
});

it('restores the answers of an unfinished color step on the goals page for confirmation', () => {
  const key = entryKey('questionnaire');
  const marker = { id: 'unfinished', page: 'sky' };
  history.replaceState({ [key]: marker }, '');
  sessionStorage.setItem(key, JSON.stringify({ ...draft, ...marker, expires: Date.now() + 60000,
    relationship: 'single', goals: ['career'], birthplace: null, chartComplete: true }));
  expect(readDraft()).toMatchObject({ page: 'futureGoals', goals: ['career'] });
});

it('does not require history writes or storage in restricted browsers',()=>{
  vi.spyOn(history,'replaceState').mockImplementation(()=>{throw new Error('blocked');});
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('blocked');});
  expect(()=>{advanceSurvey('birth');saveDraft('birth',draft);}).not.toThrow();
  expect(readDraft()).toBeUndefined();
});
