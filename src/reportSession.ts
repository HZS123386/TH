import { COLOR_PLANETS } from './colorPlanets';
import { FUTURE_GOAL_IDS, MAX_FUTURE_GOALS } from './futureGoals';
import { NATURE_ELEMENT_IDS } from './natureElements';
import { getBirthDate, getThaiToday, type BirthDraft } from './reading';
import { RELATIONSHIP_STATUSES } from './relationship';
import type { Answers } from './reportService';
import { readEntry } from './session';

export type ReportSession = Answers & {
  page: 'report' | 'reveal'; birth: BirthDraft; time: number | null; city: string | null;
};

export function readReportSession(): ReportSession | null {
  const value = readEntry<ReportSession>('lunamu-survey');
  if (!value || !['report', 'reveal'].includes(value.page) || !value.birth || !getBirthDate(value.birth, getThaiToday()) ||
      (value.time !== null && (!Number.isInteger(value.time) || value.time < 0 || value.time >= 1440)) ||
      (value.city !== null && typeof value.city !== 'string') || !['female', 'male', 'nonbinary'].includes(value.gender) ||
      !RELATIONSHIP_STATUSES.includes(value.relationship) || !NATURE_ELEMENT_IDS.includes(value.element) ||
      !COLOR_PLANETS.some((color) => color.id === value.color) || !Array.isArray(value.goals) || !value.goals.length ||
      value.goals.length > MAX_FUTURE_GOALS || new Set(value.goals).size !== value.goals.length ||
      !value.goals.every((goal) => FUTURE_GOAL_IDS.includes(goal))) return null;
  return value;
}
