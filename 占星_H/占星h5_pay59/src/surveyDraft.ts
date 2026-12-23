import { FUTURE_GOAL_IDS, MAX_FUTURE_GOALS, type FutureGoalId } from './futureGoals';
import { ASTROLOGY_STEPS, type JourneyStep } from './journey';
import type { GenderId } from './language';
import { getBirthDate, getThaiToday, type BirthDraft } from './reading';
import type { City } from './regions';
import { RELATIONSHIP_STATUSES, type RelationshipStatus } from './relationship';
import { validBirthplace } from './reportSession';
import { entryKey, uuid } from './session';

type Marker = { id: string; page: JourneyStep | 'home' };
type Draft = {
  gender: GenderId; birth: BirthDraft; time?: number | null; birthplace?: City | null;
  relationship: RelationshipStatus | null; goals: FutureGoalId[]; chartComplete: boolean;
};
const key = entryKey('questionnaire');
const lifetime = 30 * 60 * 1000;

// Only a random navigation marker goes into history. A fresh ad click cannot
// pick up answers from a previous visit, even with an identical landing URL.
export function surveyMarker(): Marker | undefined {
  try {
    const marker = history.state?.[key];
    return marker?.page === 'sky' ? { ...marker, page: 'futureGoals' } : marker;
  } catch { return undefined; }
}

export function advanceSurvey(step: JourneyStep) {
  try {
    let id = surveyMarker()?.id;
    if (step === 'birth') {
      id = uuid();
      history.replaceState({...history.state, [key]:{ id, page:'home' }}, '');
    }
    if (id) history.pushState({...history.state, [key]:{ id, page:step }}, '');
  } catch { /* A restricted WebView can still use the page controls. */ }
}

export function saveDraft(step: JourneyStep, draft: Draft) {
  try {
    const id = surveyMarker()?.id;
    if (!id) return;
    sessionStorage.setItem(key, JSON.stringify({ ...draft, page: step, id, expires:Date.now() + lifetime }));
  } catch { /* Session storage is optional. */ }
}

export function clearDraft() {
  try { sessionStorage.removeItem(key); } catch { /* Restricted storage. */ }
}

export function readDraft() {
  try {
    const marker = surveyMarker();
    if (!marker || new URLSearchParams(location.search).get('payment_return') === '1') return;
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    // An unfinished color question must return to the consent button, never auto-submit.
    if (saved?.page === 'sky') saved.page = 'futureGoals';
    const d = saved as (Draft & Marker & { expires:number }) | null;
    if (!d || d.id !== marker.id || d.page !== marker.page || d.page === 'home') return;
    const index = ASTROLOGY_STEPS.indexOf(d.page);
    if (index < 0 || !Number.isFinite(d.expires) || d.expires <= Date.now() || d.expires > Date.now() + lifetime ||
        !['female','male','nonbinary'].includes(d.gender) || !d.birth ||
        (!getBirthDate(d.birth, getThaiToday()) && !(index === 0 && d.birth.day === '' && d.birth.month === '' && d.birth.year === '')) ||
        (index >= 2 && d.time === undefined) ||
        (d.time != null && (!Number.isInteger(d.time) || d.time < 0 || d.time >= 1440)) ||
        (index >= 3 && d.birthplace === undefined) ||
        (d.birthplace != null && !validBirthplace(d.birthplace, d.birthplace.id)) ||
        (index >= 4 && d.chartComplete !== true) ||
        (index >= 5 && !d.relationship) ||
        (d.relationship !== null && !RELATIONSHIP_STATUSES.includes(d.relationship)) ||
        !Array.isArray(d.goals) || d.goals.length > MAX_FUTURE_GOALS ||
        new Set(d.goals).size !== d.goals.length || !d.goals.every(g => FUTURE_GOAL_IDS.includes(g))) return;
    return {...d, page:d.page};
  } catch { return undefined; }
}
