import { describe, expect, it } from 'vitest';
import { fullGenerationFailed, publishedReading, reportChart, reportInput, type Answers } from './reportService';
import { getBirthChart } from './birthChart';
import { getCity } from './regions';

const answers: Answers = { gender: 'nonbinary', relationship: 'engaged', goals: ['travel', 'education'], color: 'green', element: 'water' };
const preview = [
  { key: 'chart_overview', title: '星盘', paragraphs: ['双子座太阳'] },
  { key: 'core_configurations', title: '核心', paragraphs: [], lunamu: [
    { key: 'relationship', title: '已订婚', text: '土星落点' },
    { key: 'color', title: '绿色', text: '绿色偏好' }, { key: 'element', title: '水', text: '月亮落点' },
  ] },
];
const response = { id: 'ZXtest-id01', claim_code: '10345', access: 'preview', preview_state: 'ready', full_state: 'not_started',
  format: 'roxy-natal', method: { name: 'RoxyAPI Western Astrology' }, input: { profile: { language: 'zh' } }, natal: { preview, full: preview },
  chart: { precision: 'estimated', planets: [{ id: 'sun', sign_index: 3, longitude: 91 }] } };

describe('shared report contract', () => {
  it('preserves local birth date, midnight, city timezone and all preferences', () => {
    const value = reportInput(new Date(Date.UTC(1990, 5, 15)), 0, getCity('bangkok')!, answers, 'th', 2026);
    expect(value.profile).toMatchObject({ birth_date: '1990-06-15', birth_time: '00:00', language: 'th', timezone: 'Asia/Bangkok',
      latitude: expect.any(Number), country_code: 'TH', gender: null });
    expect(value.lunamu).toEqual({ ...answers, goals: ['education', 'travel'] });
    expect(answers.goals).toEqual(['travel', 'education']);
  });
  it('retains skipped fields, the lower date limit and the selected language', () => {
    const value = reportInput(new Date(Date.UTC(1900, 0, 1)), null, null, answers, 'zh-CN', 2026);
    expect(value.profile).toMatchObject({ birth_date: '1900-01-01', birth_time: null, birthplace: '', country_code: null,
      latitude: null, longitude: null, language: 'zh' });
  });
  it('only exposes full content after backend authorization', () => {
    expect(publishedReading(response, 'zh')).toMatchObject({ full: null, claim: '10345', passages: { relationship: '土星落点' } });
    expect(publishedReading({ ...response, access: 'full', full_state: 'ready' }, 'zh').full).toEqual(preview);
    const gemini = { ...response, method: { name: 'Gemini 4 Hydrogen' } };
    expect(publishedReading(gemini, 'zh').full).toBeNull();
    expect(publishedReading({ ...gemini, access: 'full', full_state: 'ready' }, 'zh').full).toEqual(preview);
  });
  it('accepts a goal action in place of the historical color passage and requires actual advice', () => {
    const core = preview[1];
    const items = core.lunamu!.filter((p) => p.key !== 'color');
    const report = { ...response, natal: { preview: [preview[0], { ...core, lunamu: items }], full: null } };
    expect(() => publishedReading(report, 'zh')).toThrow('incomplete_report');
    items.push({ key: 'goal_action', title: '本周行动', text: '为旅行设定一个目标。' });
    const reading = publishedReading(report, 'zh');
    expect(reading.passages.goal_action).toBe(items[2].text);
    expect(reading.passages.color).toBeUndefined();
  });
  it('reads a locked preview without a claim code and keeps the paid receipt while waiting', () => {
    const waiting = publishedReading({ ...response, claim_code: undefined, line_delivery: 'payment_required',
      payment_prepare_enabled: true, price: { display: '฿59', currency: 'THB', amount: 5900 } }, 'zh');
    expect(waiting.claim).toBeUndefined();
    expect(waiting.payment).toEqual({ state: 'payment_required', prepare: true, price: '฿59', amountMinor: 5900 });
    const paid = publishedReading({ ...response, line_delivery: 'paid', price: { display: '฿59' } }, 'zh');
    expect(paid.claim).toBe('ZX10345');
    expect(paid.payment?.state).toBe('paid');
    expect(paid.full).toBeNull();
  });
  it.each(['ZX10345', 'zx10345', 'Z10345', 'z10345', '10345'])('shows one ZX prefix for a paid receipt %s on reload', (claim_code) => {
    const record = { ...response, claim_code, line_delivery: 'paid' as const, access: 'full', full_state: 'ready' };
    expect(publishedReading(record, 'zh').claim).toBe('ZX10345');
    expect(publishedReading({...record, line_delivery:'payment_required'}, 'zh').claim).toBeUndefined();
  });
  it('rejects malformed paid codes and leaves ordinary numeric claims unchanged', () => {
    for (const claim_code of ['ZXZX10345', 'ZZ10345', 'X10345', 'ZX1234', 'ZX123456']) {
      expect(() => publishedReading({ ...response, claim_code, line_delivery: 'paid' }, 'zh')).toThrow('invalid_report');
    }
    expect(publishedReading(response, 'zh').claim).toBe('10345');
  });
  it('keeps drafts private, caps progress below 100 and opens only an authorized, finished report', () => {
    const report = { ...response, line_delivery: 'paid' as const, access: 'full', full_state: 'generating',
      generation_progress: { percent: 54 } };
    const pending = publishedReading(report, 'zh');
    expect(pending.generation).toEqual({state: 'generating', percent: 54});
    expect(pending.full).toBeNull();
    expect(fullGenerationFailed(pending)).toBe(false);
    expect(publishedReading({...report, generation_progress: {percent: 100}}, 'zh').generation?.percent).toBe(99);
    const interrupted = publishedReading({...report, full_state: 'unavailable'}, 'zh');
    expect(fullGenerationFailed(interrupted)).toBe(true);
    const complete = publishedReading({...report, full_state: 'ready'}, 'zh');
    expect(complete.generation?.percent).toBe(100);
    expect(complete.full).toEqual(preview);
    const locked = publishedReading({...report, line_delivery: 'payment_required', full_state: 'ready'}, 'zh');
    expect(locked.generation).toBeUndefined();
    expect(locked.full).toBeNull();
    expect(locked.claim).toBeUndefined();
  });
  it('reads a short preview and switches to expanded passages only for a delivered report', () => {
    const portrait = { lead: '在你出生的那天，太阳落在巨蟹座。', title: '月亮的呼应', text: '你的星盘把目光拉回到亲密关系。' };
    const focus = { key: 'current_focus', title: '新的约定', text: '决定共同生活时，你希望先商量好什么？' };
    const brief = [{ ...preview[0], paragraphs: [portrait.lead, portrait.text], lunamu_voice: portrait },
      { ...preview[1], lunamu: [focus] }];
    const record = { ...response, method: { name: 'Gemini 4 Hydrogen' }, natal: { preview: brief, full: preview } };
    expect(publishedReading(record, 'zh')).toMatchObject({ brief: true, portrait, passages: { current_focus: focus.text }, full: null });
    expect(publishedReading(record, 'zh').passages.relationship).toBeUndefined();
    expect(publishedReading({ ...record, access: 'full', full_state: 'ready' }, 'zh')).toMatchObject({
      brief: false, passages: { relationship: '土星落点' }, full: preview,
    });
    expect(() => publishedReading({ ...record, natal: { preview: [preview[0], brief[1]], full: null } }, 'zh')).toThrow();
  });
  it('uses the same portrait and choice-specific headings the LINE reader receives', () => {
    const portrait = { title: '你留意到的停顿', text: '一次对话里的细节。' };
    const first = { ...preview[0], title: portrait.title, paragraphs: [portrait.text, '出生星盘依据'], lunamu_voice: portrait };
    const reading = publishedReading({ ...response, natal: { preview: [first, preview[1]], full: null } }, 'zh');
    expect(reading.portrait).toEqual(portrait);
    expect(reading.headings.relationship).toBe('已订婚');
    expect(reading.overview).toBe('出生星盘依据');
  });
  it('rejects the wrong language, legacy fallback and incomplete provider responses', () => {
    expect(() => publishedReading(response, 'th')).toThrow();
    expect(() => publishedReading({ ...response, method: { name: 'local' } }, 'zh')).toThrow();
    expect(() => publishedReading({ ...response, natal: { preview: preview.slice(0, 1), full: null } }, 'zh')).toThrow();
  });
  it('keeps the birthday opening and saved guide separate from the chart evidence', () => {
    const portrait = { lead: '1992年6月15日清晨7点30分，你在曼谷的天空下与这个世界初次相遇。那一刻，太阳落在双子座。其中，巨蟹座的水星尤其醒目。这份星盘展现出你好奇敏锐的性格。', title: '你的好奇心', text: '你总能听出不同之处。' };
    const highlight = '双子座的太阳格外鲜明，巨蟹座的水星也很醒目。';
    const first = { ...preview[0], lunamu_voice: portrait, paragraphs: [portrait.lead, portrait.text, '星盘依据'] };
    const fullPortrait = { ...portrait, lead: '在你出生那天的曼谷上空，太阳落在双子座。' };
    const complete = { ...first, lunamu_voice: fullPortrait, paragraphs: [fullPortrait.lead, portrait.text, '星盘依据'] };
    const editions = { ...response, natal: { preview: [first, preview[1]], full: [complete, preview[1]], highlight } };
    const reading = publishedReading(editions, 'zh');
    expect(reading).toMatchObject({ portrait, highlight, overview: '星盘依据' });
    expect(publishedReading({ ...editions, access: 'full', full_state: 'ready' }, 'zh').portrait).toEqual(fullPortrait);
    expect(publishedReading(response, 'zh').highlight).toBeUndefined();
  });
  it('uses the returned solar placement for the animated zodiac portrait and reading', () => {
    const local = getBirthChart(new Date(Date.UTC(1990, 5, 15)), null, null);
    const chart = reportChart(local, publishedReading(response, 'zh').points);
    expect(chart.sun).toEqual({ signIndex: 3, longitude: 91 });
    expect(chart.ascendant).toBeNull();
    expect(chart.approximate).toBe(true);
    expect(chart.planets.find((p) => p.id === 'sun')?.longitude).toBe(91);
  });
});
