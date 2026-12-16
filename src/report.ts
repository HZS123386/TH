import type { Reading, Topic } from './fortune';

export const reportPath = '/api/report';
export const reportHash = '#/report';
export const questionLimit = 120;

export type Language = 'zh' | 'th';
export interface ReportRequest {
  number: number;
  question: string;
  topic: Topic;
  language: Language;
}

export const aspects = ['work', 'money', 'love', 'study', 'friends', 'health'] as const;
const core = ['lead', 'meaning', 'overall', 'insight', ...aspects, 'favor', 'avoid', 'action', 'closing'] as const;
const translations = ['thaiTitle', 'thaiVerse', 'thaiStory', 'thaiLesson', 'thaiBackground'] as const;
type RequiredKey = typeof core[number];
type OptionalKey = 'answer' | typeof translations[number];
export type ReportKey = RequiredKey | OptionalKey;
export type Report = Record<RequiredKey, string> & Partial<Record<OptionalKey, string>>;

export function requestFor(reading: Reading, locale: string): ReportRequest {
  const { lot, topic, question } = reading;
  const thai = /[ก-๛]/.test(question) || (!question && /^th(?:-|$)/i.test(locale));
  return { number: lot.number, topic, question, language: thai ? 'th' : 'zh' };
}

// The order also determines which section the live progress indicator names.
export function fieldsFor(input: ReportRequest): ReportKey[] {
  const fields: ReportKey[] = [...core];
  if (input.question || input.topic !== 'general') fields.splice(4, 0, 'answer');
  if (input.language === 'th') fields.unshift(...translations);
  return fields;
}

export function isReport(value: unknown, input: ReportRequest): value is Report {
  if (!value || typeof value !== 'object') return false;
  const report = value as Record<string, unknown>;
  const fields = fieldsFor(input);
  if (Object.keys(report).length !== fields.length) return false;
  const script = input.language === 'th' ? /[ก-๛]/ : /[\u3400-\u9fff]/;
  const seen = new Set<string>();
  return fields.every(field => {
    const content = report[field];
    if (typeof content !== 'string' || !script.test(content) || content.length > 1800) return false;
    const text = content.trim();
    if (text.length < 4 || seen.has(text)) return false;
    if (field === 'thaiVerse' && text.split(/\r?\n/).filter(line => line.trim()).length !== 4) return false;
    seen.add(text);
    return true;
  });
}

export type ReportEvent =
  | { type: 'progress'; completed: number }
  | { type: 'done'; number: number; report: Report }
  | { type: 'error'; code: 'timeout' | 'busy' | 'unavailable' | 'incomplete' };
