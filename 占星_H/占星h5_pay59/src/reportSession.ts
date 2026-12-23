import { getSkyPreview } from './astrology';
import { getBirthChart } from './birthChart';
import { COLOR_PLANETS } from './colorPlanets';
import { FUTURE_GOAL_IDS, MAX_FUTURE_GOALS } from './futureGoals';
import type { Language } from './language';
import { NATURE_ELEMENT_IDS } from './natureElements';
import { createReading, getBirthDate, getThaiToday, type BirthDraft } from './reading';
import { RELATIONSHIP_STATUSES } from './relationship';
import { getCity, loadBirthplaceDirectory, selectedBirthplace, type City } from './regions';
import { reportChart, reportInput, type Answers, type OnlineReading } from './reportService';
import { readEntry } from './session';

export type ReportSession = Answers & {
  page: 'report' | 'reveal'; birth: BirthDraft; time: number | null; city: string | null;
  birthplace?: City | null;
  reportYear?: number;
};

export function validBirthplace(place: City, id: string | null) {
  if (!id || place.id !== id || !Number.isFinite(place.latitude) || Math.abs(place.latitude) > 90 ||
      !Number.isFinite(place.longitude) || Math.abs(place.longitude) > 180 ||
      !['CN', 'TH', 'US', 'other'].includes(place.country) || typeof place.zone !== 'string' ||
      !(['th', 'zh-CN'] as const).every(lang => typeof place.name?.[lang] === 'string' &&
        typeof place.pathLabels?.[lang] === 'string')) return false;
  try { new Intl.DateTimeFormat('en', {timeZone: place.zone}); return true; } catch { return false; }
}

function validAnswers(answers: Answers) {
  return ['female', 'male', 'nonbinary'].includes(answers.gender) && RELATIONSHIP_STATUSES.includes(answers.relationship) &&
    (answers.element == null || NATURE_ELEMENT_IDS.includes(answers.element)) &&
    (answers.color == null || COLOR_PLANETS.some(({ id }) => id === answers.color)) &&
    Array.isArray(answers.goals) && answers.goals.length > 0 && answers.goals.length <= MAX_FUTURE_GOALS &&
    new Set(answers.goals).size === answers.goals.length && answers.goals.every((goal) => FUTURE_GOAL_IDS.includes(goal));
}

// A gateway return can be a fresh navigation with no survey history entry.
export function restoreReportView(online: OnlineReading, language: Language) {
  const profile = online.returnInput?.profile;
  const answers = online.returnInput?.lunamu;
  if (!profile?.birth_date || !answers || !validAnswers(answers)) return null;
  const birthDate = new Date(profile.birth_date + 'T00:00:00Z');
  const color = COLOR_PLANETS.find(({ id }) => id === answers.color);
  if (!Number.isFinite(birthDate.getTime())) return null;

  const [hour, minute] = profile.birth_time?.split(':').map(Number) ?? [];
  const time = Number.isInteger(hour) && hour >= 0 && hour < 24 && Number.isInteger(minute) && minute >= 0 && minute < 60
    ? hour * 60 + minute : null;
  const path = profile.birthplace?.split(' · ') ?? [];
  const name = path.pop() ?? '';
  const region = path.join(' · ');
  const country = profile.country_code;
  const place: City | null = name && typeof profile.latitude === 'number' && typeof profile.longitude === 'number' && profile.timezone
    ? { id: online.id, name: { th: name, 'zh-CN': name }, pathLabels: { th: region, 'zh-CN': region }, english: name,
      latitude: profile.latitude, longitude: profile.longitude, zone: profile.timezone, level: 'city',
      country: country === 'CN' || country === 'TH' || country === 'US' ? country : 'other' }
    : null;
  const city = place && validBirthplace(place, online.id) ? place : null;
  const chart = reportChart(getBirthChart(birthDate, time, city), online.points);
  return {
    reading: createReading({ birthDate, chart, color, gender: answers.gender, relationship: answers.relationship,
      favoriteElement: answers.element, futureGoals: answers.goals }, language),
    sky: getSkyPreview(birthDate, time, city),
  };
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
      (value.city !== null && typeof value.city !== 'string') || !validAnswers(value)) return null;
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
