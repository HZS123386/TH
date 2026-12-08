import { COLOR_PLANETS } from './colorPlanets';
import { FUTURE_GOAL_IDS, MAX_FUTURE_GOALS } from './futureGoals';
import { NATURE_ELEMENT_IDS } from './natureElements';
import { getBirthDate, getThaiToday, type BirthDraft } from './reading';
import { RELATIONSHIP_STATUSES } from './relationship';
import { getCity, loadBirthplaceDirectory, selectedBirthplace, type City } from './regions';
import { reportInput, type Answers } from './reportService';
import { readEntry } from './session';

export type ReportSession = Answers & {
  page: 'report' | 'reveal'; birth: BirthDraft; time: number | null; city: string | null;
  birthplace?: City | null;
  reportYear?: number;
};

function validBirthplace(place: City, id: string | null) {
  if (!id || place.id !== id || !Number.isFinite(place.latitude) || Math.abs(place.latitude) > 90 ||
      !Number.isFinite(place.longitude) || Math.abs(place.longitude) > 180 ||
      !['CN', 'TH', 'US', 'other'].includes(place.country) || typeof place.zone !== 'string' ||
      !(['th', 'zh-CN'] as const).every(lang => typeof place.name?.[lang] === 'string' &&
        typeof place.pathLabels?.[lang] === 'string')) return false;
  try { new Intl.DateTimeFormat('en', {timeZone: place.zone}); return true; } catch { return false; }
}

// Older surveys stored only the city ID. Reuse the submitted coordinates when the
// city label and the rest of the saved request also match.
export async function restoreLegacyBirthplace(session: ReportSession) {
  if (!session.city) return null;
  const quick = getCity(session.city);
  const signature = readEntry<{signature: string}>('lunamu-job')?.signature;
  if (quick && signature) {
    try {
      const {profile, year} = JSON.parse(signature);
      const {gender, relationship, goals, color, element} = session;
      const place = { ...selectedBirthplace(quick), latitude: profile.latitude, longitude: profile.longitude, zone: profile.timezone };
      if (validBirthplace(place, session.city)) {
        const input = reportInput(getBirthDate(session.birth, getThaiToday())!, session.time, place,
          {gender, relationship, goals, color, element}, profile.language === 'zh' ? 'zh-CN' : 'th', year);
        if (JSON.stringify(input) === signature) return place;
      }
    } catch { /* Fall back to the original directory ID. */ }
  }
  await loadBirthplaceDirectory(session.city);
  const city = getCity(session.city);
  return city ? selectedBirthplace(city) : null;
}

export function readReportSession(): ReportSession | null {
  const value = readEntry<ReportSession>('lunamu-survey');
  if (!value || !['report', 'reveal'].includes(value.page) || !value.birth || !getBirthDate(value.birth, getThaiToday()) ||
      (value.time !== null && (!Number.isInteger(value.time) || value.time < 0 || value.time >= 1440)) ||
      (value.city !== null && typeof value.city !== 'string') || !['female', 'male', 'nonbinary'].includes(value.gender) ||
      !RELATIONSHIP_STATUSES.includes(value.relationship) || !NATURE_ELEMENT_IDS.includes(value.element) ||
      !COLOR_PLANETS.some((color) => color.id === value.color) || !Array.isArray(value.goals) || !value.goals.length ||
      value.goals.length > MAX_FUTURE_GOALS || new Set(value.goals).size !== value.goals.length ||
      !value.goals.every((goal) => FUTURE_GOAL_IDS.includes(goal))) return null;
  const restored = {...value};
  if (restored.birthplace && !validBirthplace(restored.birthplace, restored.city)) delete restored.birthplace;
  if (!Number.isInteger(restored.reportYear)) {
    delete restored.reportYear;
    try {
      const input = JSON.parse(readEntry<{signature: string}>('lunamu-job')?.signature ?? 'null');
      if (Number.isInteger(input?.year) && input.profile?.birth_date === getBirthDate(value.birth, getThaiToday())?.toISOString().slice(0, 10)) {
        restored.reportYear = input.year;
      }
    } catch { /* An older entry may only have the survey. */ }
  }
  return restored;
}
