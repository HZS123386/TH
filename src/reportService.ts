import { formatBirthTime } from './astrology';
import type { BirthChartSnapshot } from './birthChart';
import { campaignVisit, trackReport } from './campaign';
import type { ColorPlanet } from './colorPlanets';
import type { FutureGoalId } from './futureGoals';
import type { GenderId, Language } from './language';
import type { ElementId } from './natureElements';
import type { FocusId } from './reading';
import { getRegionPath, type City } from './regions';
import type { RelationshipStatus } from './relationship';
import { readEntry, reportOwner, saveEntry, uuid } from './session';

export const LINE_CONTACT = 'https://line.me/R/ti/p/TrGGcMWmuV';
export const deliveryCopy = {
  'zh-CN': {
    consent: '选择元素即同意使用出生资料和问卷选择计算并解读星盘。', policy: '隐私政策',
    loading: '正在读取你的专属星盘解读…', failed: '专属解读暂时未能载入，你的选择已保留。', retry: '重新生成',
    claim: 'LINE 领取码', copy: '复制', copied: '已复制', select: '长按领取码可复制', qr: '二维码', scan: '用 LINE 扫码添加好友，将领取码发给对方。',
    chartSignal: '星盘中最鲜明的信号', currentFocus: '与你当下的关联',
  },
  th: {
    consent: 'เมื่อเลือกธาตุ คุณยินยอมให้ใช้ข้อมูลเกิดและคำตอบเพื่อคำนวณและอ่านดวงของคุณ', policy: 'นโยบายความเป็นส่วนตัว',
    loading: 'กำลังโหลดคำอ่านดวงเฉพาะคุณ…', failed: 'ยังโหลดคำอ่านไม่ได้ เราเก็บคำตอบของคุณไว้แล้ว', retry: 'ลองอีกครั้ง',
    claim: 'รหัสรับรายงานทาง LINE', copy: 'คัดลอก', copied: 'คัดลอกแล้ว', select: 'แตะรหัสค้างไว้เพื่อคัดลอก',
    qr: 'QR', scan: 'สแกนด้วย LINE เพื่อเพิ่มเพื่อน แล้วส่งรหัสรับรายงานในแชต',
    chartSignal: 'จุดเด่นในดวงกำเนิด', currentFocus: 'เรื่องที่คุณกำลังให้ความสำคัญ',
  },
};

export type Answers = { gender: GenderId; relationship: RelationshipStatus; goals: readonly FutureGoalId[];
  color: ColorPlanet['id']; element: ElementId };
export function reportInput(birth: Date, minutes: number | null, city: City | null,
  answers: Answers, language: Language, year: number) {
  const place = city ? [...getRegionPath(city, language).split(' · '), city.name[language]] : [];
  while (place.length > 1 && place.join(' · ').length > 100) place.shift();
  return {
    report_kind: 'fortune' as const, year,
    profile: { birth_date: birth.toISOString().slice(0, 10), birth_time: minutes === null ? null : formatBirthTime(minutes),
      timezone: city?.zone ?? 'Asia/Bangkok', birthplace: place.join(' · ').slice(0, 100),
      country_code: city && city.country !== 'other' ? city.territoryCode ?? city.country : null,
      latitude: city?.latitude ?? null, longitude: city?.longitude ?? null,
      gender: answers.gender === 'nonbinary' ? null : answers.gender, language: language === 'th' ? 'th' : 'zh' },
    lunamu: { ...answers, goals: [...answers.goals].sort() },
  };
}
type Payload = ReturnType<typeof reportInput>;
type Portrait = { title: string; text: string; lead?: string };
export type GeneratedDetail = {
  areas: Record<FocusId, { title: string; text: string; advice: string; question: string }>;
  week: { observe: string; act: string; review: string };
  goals: Record<string, string>;
};
type Section = { key: string; title: string; paragraphs: string[]; planet_paragraph_count?: number;
  lunamu_detail?: GeneratedDetail;
  lunamu_voice?: Portrait;
  lunamu?: { key: string; title: string; text: string }[] };
type ProviderPoint = { id: string; sign_index: number; longitude: number };
type ResponseReport = {
  id: string; claim_code: string; preview_state: string; full_state: string; access: string;
  format: string; method?: { name: string }; input?: { profile?: { language: string } };
  natal?: { preview: Section[] | null; full: Section[] | null; highlight?: string };
  chart?: { planets: ProviderPoint[]; precision: string };
};
export type OnlineReading = { id: string; claim: string; brief: boolean; overview: string; passages: Record<string, string>;
  portrait?: Portrait; highlight?: string; headings: Record<string, string>;
  points: ProviderPoint[]; full: Section[] | null };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(id);
export function publishedReading(record: ResponseReport, language: string): OnlineReading {
  const supported = record.method?.name === 'RoxyAPI Western Astrology' || record.method?.name === 'Gemini 4 Hydrogen';
  if (!validId(record.id) || !supported || record.format !== 'roxy-natal' ||
      record.preview_state !== 'ready' || record.input?.profile?.language !== language || !/^\d+$/.test(record.claim_code)) {
    throw Error('invalid_report');
  }
  const full = record.access === 'full' && record.full_state === 'ready' && Array.isArray(record.natal?.full) ? record.natal.full : null;
  const opening = full?.find((s) => s.key === 'chart_overview') ?? record.natal?.preview?.find((s) => s.key === 'chart_overview');
  const overview = opening?.paragraphs;
  const items = full?.find((s) => s.key === 'core_configurations')?.lunamu
    ?? record.natal?.preview?.find((s) => s.key === 'core_configurations')?.lunamu;
  const portrait = opening?.lunamu_voice;
  const hasPortrait = typeof portrait?.title === 'string' && !!portrait.title.trim() && typeof portrait.text === 'string' && !!portrait.text.trim();
  const lead = typeof portrait?.lead === 'string' ? portrait.lead.trim() : '';
  const brief = items?.length === 1 && items[0].key === 'current_focus';
  if (!Array.isArray(overview) || !overview.length || !overview.every((p) => typeof p === 'string' && p.trim()) ||
      !Array.isArray(items) || !(brief ? hasPortrait && lead && items[0].title?.trim() :
        ['relationship', 'element', 'color'].every((key) => items.some((p) => p.key === key))) ||
      !items.every((p) => typeof p.text === 'string' && p.text.trim())) {
    throw Error('incomplete_report');
  }
  const points = record.chart?.planets;
  if (!Array.isArray(points) || !points.some((p) => p.id === 'sun') || !points.every((p) =>
    Number.isInteger(p.sign_index) && p.sign_index >= 0 && p.sign_index < 12 && Number.isFinite(p.longitude))) throw Error('missing_chart');
  const highlight = record.natal?.highlight;
  return { id: record.id, claim: record.claim_code, brief, overview: (hasPortrait ? overview.filter((p) => p !== lead && p !== portrait.text) : overview).join(' '), points,
    portrait: hasPortrait ? { title: portrait.title, text: portrait.text, ...(lead && { lead }) } : undefined,
    highlight: typeof highlight === 'string' && highlight.trim() ? highlight.trim() : undefined,
    headings: Object.fromEntries(items.map((p) => [p.key, p.title])),
    passages: Object.fromEntries(items.map((p) => [p.key, p.text])),
    full };
}

export function reportChart(local: BirthChartSnapshot, points: ProviderPoint[]): BirthChartSnapshot {
  const positions = new Map(points.map((p) => [p.id, { signIndex: p.sign_index, longitude: p.longitude }]));
  return { ...local, sun: positions.get('sun')!, moon: positions.get('moon') ?? local.moon,
    ascendant: positions.get('ascendant') ?? null,
    // The original folio also displays a labelled date-only estimate when an input was skipped.
    planets: local.planets.map((planet) => ({ ...planet, ...positions.get(planet.id) })) };
}

class RequestError extends Error {
  constructor(readonly status: number) { super('report_request'); }
}
async function request<T>(path: string, signal: AbortSignal, language: string, body?: unknown, key?: string, timeoutMs = 15000): Promise<T> {
  const headers: Record<string, string> = { 'X-Report-Key': reportOwner(), 'Accept-Language': language };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(path, { headers, method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new RequestError(response.status);
    return await response.json() as T;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

export async function requestHighlight(id: string, language: string, signal: AbortSignal): Promise<string> {
  const result = await request<{ text: string }>('/api/life-reports/' + id + '/lunamu-highlight', signal, language, {}, undefined, 30000);
  if (typeof result.text !== 'string' || !result.text.trim()) throw Error('missing_highlight');
  return result.text.trim();
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(Error('aborted')); return; }
    const cancel = () => { clearTimeout(timer); reject(Error('aborted')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}
type Job = { owner: string; signature: string; key: string; id?: string; consent?: boolean };
let job: Job | null = null;
export function clearReportJob() { job = null; saveEntry('lunamu-job', null); }

export async function generateReading(payload: Payload, signal: AbortSignal, retry: boolean): Promise<OnlineReading> {
  const signature = JSON.stringify(payload);
  job ??= readEntry<Job>('lunamu-job');
  const owner = reportOwner();
  if (job?.signature !== signature || job.owner !== owner) job = { signature, owner, key: uuid() };
  const current = job;
  const keep = () => { if (current === job && !signal.aborted) saveEntry('lunamu-job', current); };
  keep();
  const language = payload.profile.language;
  if (!current.consent) {
    // This is the notice displayed at the element the user chose to submit the report.
    const version = 'h5-data-use-3';
    const config = await request<{ notice_version: string }>('/api/landing/config', signal, language);
    if (config.notice_version !== version) throw Error('notice_changed');
    const receipt = await request<{ accepted: boolean; notice_version: string }>('/api/landing/consents', signal, language,
      { notice_version: version, granted: true });
    if (receipt.accepted !== true || receipt.notice_version !== version) throw Error('consent');
    current.consent = true;
    keep();
  }
  const visit = campaignVisit();
  let submit = retry || !current.id;
  let failures = 0;
  let missingRecordRecovered = false;
  const deadline = Date.now() + 120000;
  while (!signal.aborted && Date.now() < deadline) {
    let report: ResponseReport;
    try {
      report = submit
        ? await request<ResponseReport>('/api/life-reports?wait=false', signal, language,
            { ...payload, ...(visit ? { landing_visit: visit } : {}) }, current.key)
        : await request<ResponseReport>('/api/life-reports/' + current.id + '?wait_preview=true', signal, language);
      failures = 0;
    } catch (error) {
      if (!signal.aborted && !submit && !missingRecordRecovered && error instanceof RequestError && error.status === 404) {
        missingRecordRecovered = true;
        delete current.id;
        keep();
        submit = true;
        continue;
      }
      if (signal.aborted || ++failures > 2 || (error instanceof RequestError && error.status < 500 && error.status !== 429)) throw error;
      await delay(failures * 650, signal);
      continue;
    }
    if (!validId(report.id) || (current.id && current.id !== report.id)) throw Error('bad_id');
    const first = !current.id;
    current.id = report.id;
    keep();
    if (first && !signal.aborted) trackReport(current.id, 'submitted');
    if (report.preview_state === 'ready') return publishedReading(report, language);
    if (!['queued', 'generating', 'pending'].includes(report.preview_state)) throw Error('generation_failed');
    submit = false;
    await delay(700, signal);
  }
  throw Error('generation_timeout');
}
