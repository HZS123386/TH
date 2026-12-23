import { createServer } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadBook } from './localizedLot';
import { chatPayload, modelPayload, readReport } from '../server/interpret';
import { createApi } from '../server/api';
import { drawLot, interpretationFor, lots } from './fortune';
import { fieldsFor, isReport, requestFor, type Report, type ReportRequest } from './report';
import { publicText, savedReport } from './reportText';
import { receiveReport } from './useReport';
import { env, fixtureWallet, testGateway } from './test/SunlandsFixture';

beforeAll(async () => { await Promise.all([loadBook('th'), loadBook('en')]); });
const dream = drawLot('', 'auto', undefined, () => 0.225);
const offer = drawLot('我适合接受这份新工作吗？', 'auto', undefined, () => 0.045);
const input = requestFor(dream, 'zh');
const withQuestion = requestFor(offer, 'zh');
function fixture(data: ReportRequest): Report {
  const body = Object.fromEntries(fieldsFor(data).map(key => [key, (data.language === 'th' ? 'ตัวอย่าง' : data.language === 'en' ? 'English version of ' : '举例说明') + key]));
  if (data.language === 'en') body.englishVerse = 'First line\nSecond line\nThird line\nFourth line';
  if (data.language === 'th') body.thaiVerse = 'วรรคหนึ่ง\nวรรคสอง\nวรรคสาม\nวรรคสี่';
  return body as Report;
}
const complete = JSON.stringify({ type: 'response.completed', response: { status: 'completed' } });
const delta = (text: string) => 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: text });

describe('按本签生成报告', () => {
  it('一百签逐签核对签诗、签级、三段典故与主题指引', () => {
    expect(lots).toHaveLength(100);
    for (const lot of lots) {
      const note = interpretationFor(lot);
      const payload = modelPayload({ ...input, number: lot.number, topic: 'career' }, lot);
      const source = JSON.parse(payload.input);
      expect(source.lot).toEqual(lot);
      expect(source.story).toHaveLength(3);
      expect(source.story.join('\n')).toBe(note.diangu);
      expect(source.focus).toBe(note.focus.career);
    }
  });

  it('空白随心不假定个人遭遇，指定问题或主题有单独回应，泰文版要求译文', () => {
    expect(fieldsFor(input)).not.toContain('answer');
    expect(fieldsFor({ ...input, topic: 'money' })).toContain('answer');
    expect(fieldsFor(withQuestion)).toContain('answer');
    expect(requestFor(offer).language).toBe('th');
    expect(requestFor(offer, 'en').language).toBe('en');
    expect(requestFor({ ...offer, question: 'งานใหม่จะเป็นอย่างไร' }, 'zh').language).toBe('zh');
    expect(fieldsFor(requestFor(dream, 'th'))).toContain('thaiStory');
    const payload = modelPayload(withQuestion, offer.lot);
    expect(payload.model).toBe('gpt-5.5');
    expect(payload.store).toBe(false);
    expect(JSON.parse(payload.input)).toMatchObject({ lot: offer.lot, question: offer.question, story: offer.interpretation.diangu.split('\n') });
    expect(payload.text.format.schema.required).toEqual(expect.arrayContaining([
      'overall','insight','work','money','love','study','friends','health','favor','avoid','action','closing',
    ]));
  });

  it('网关保留模型、解签内容和翻译依据，按原字段做结构化输出', () => {
    const request = modelPayload(requestFor(offer, 'en'), offer.lot, fixture(withQuestion));
    const payload = chatPayload(request);
    expect(payload).toMatchObject({
      model: 'xingluo', stream: true, store: false, reasoning_effort: 'none',
      max_completion_tokens: request.max_output_tokens,
      messages: [{role: 'system', content: request.instructions}, {role: 'user', content: request.input}],
      response_format: { type: 'json_schema', json_schema: {
        name: 'lot_reading', strict: true, schema: request.text.format.schema,
      } },
    });
  });

  it('网关的最后一个分包同时给出内容和结束标记，逐字段报告进度', async () => {
    const report = fixture(input);
    const text = JSON.stringify(report);
    const records = Array.from(text, (content, n) => 'data: ' + JSON.stringify({
      choices: [{ delta: {content}, finish_reason: n === text.length - 1 ? 'stop' : null }],
    }));
    const progress: number[] = [];
    await expect(readReport(Readable.from(records), input, n => progress.push(n), true)).resolves.toEqual(report);
    expect(progress).toEqual(fieldsFor(input).map((_, i) => i + 1));
  });

  it.each(['length', 'content_filter', 'error', 'refusal', 'disconnect'])('解签网关遇到 %s 拒绝交付', async reason => {
    const first = { choices: [{ delta: { content: JSON.stringify(fixture(input)) } }] };
    const last = reason === 'error' ? { error: { type: 'upstream_error' } } :
      { choices: [{ delta: reason === 'refusal' ? {refusal: 'declined'} : {},
        finish_reason: reason === 'refusal' ? 'stop' : reason === 'disconnect' ? null : reason }] };
    const lines = [first, last].map(event => 'data: ' + JSON.stringify(event));
    await expect(readReport(Readable.from([...lines, 'data: [DONE]']), input, vi.fn(), true)).rejects.toThrow();
  });

  it('按写完的字段更新进度，分包和引号不能制造假进度', async () => {
    const report = { ...fixture(input), lead: '他说 "一年后,再来"。' };
    const text = JSON.stringify(report);
    const records = Array.from(text, delta);
    records.push('data: ' + complete);
    const progress: number[] = [];
    await expect(readReport(Readable.from(records), input, n => progress.push(n))).resolves.toEqual(report);
    expect(progress).toEqual(fieldsFor(input).map((_, i) => i + 1));
  });

  it('英文阅读保留四行译诗并以原报告为翻译依据', () => {
    const data = requestFor(offer, 'en');
    const translated = fixture(data);
    const payload = modelPayload(data, offer.lot, fixture(withQuestion));
    expect(JSON.parse(payload.input).originalReport).toEqual(fixture(withQuestion));
    expect(isReport(translated, data)).toBe(true);
    expect(isReport({...translated, englishVerse:'One line only'}, data)).toBe(false);
    const saved = savedReport(offer, translated, 'en');
    expect(saved).toContain('Your outlook');
    expect(saved).toContain(translated.insight);
    expect(saved).toContain(offer.interpretation.diangu);
    expect(publicText(offer, 'en')).not.toContain(offer.question);
  });

  it('中途断开、缺少启示或整体运势、串签都不能进入完整报告', async () => {
    const report = fixture(input);
    expect(isReport({ ...report, insight: '' }, input)).toBe(false);
    expect(isReport({ ...report, overall: undefined }, input)).toBe(false);
    await expect(readReport(Readable.from([delta(JSON.stringify(report))]), input, () => {})).rejects.toThrow();
    const wrong = JSON.stringify({ type: 'done', number: offer.lot.number, report });
    await expect(receiveReport(new Response(wrong), input, () => {})).rejects.toThrow('incomplete');
    await expect(receiveReport(new Response('{"type":"progress","completed":1}\n'), input, () => {})).rejects.toThrow('incomplete');
  });

  it('保存全文，分享只带原签，不包含问题及模型回应', () => {
    const report = fixture(withQuestion);
    const file = savedReport(offer, report, 'zh');
    for (const v of [offer.question, ...offer.lot.poem, offer.interpretation.diangu, ...Object.values(report)]) expect(file).toContain(v);
    expect(publicText(offer)).not.toContain(offer.question);
    expect(publicText(offer)).not.toContain(report.answer);
  });

  it('泰文报告校验四句译诗，保存时同时保留中文原签及典故', () => {
    const reading = { ...offer, question: 'ฉันควรรับงานใหม่ไหม' };
    const data = requestFor(reading, 'th');
    const report = fixture(data);
    expect(isReport(report, data)).toBe(true);
    expect(isReport({ ...report, thaiVerse: 'มีเพียงวรรคเดียว' }, data)).toBe(false);
    const saved = savedReport(reading, report, 'th');
    for (const v of [reading.question, reading.lot.title, ...reading.lot.poem, reading.interpretation.diangu, ...Object.values(report)]) {
      expect(saved).toContain(v);
    }
    expect(publicText(reading)).not.toContain(reading.question);
  });

  it('兼容跨网络分包的汉字和只支持整段读取的内置浏览器', async () => {
    const report = fixture(input);
    const text = JSON.stringify({ type: 'progress', completed: 1 }) + '\n' +
      JSON.stringify({ type: 'done', number: input.number, report }) + '\n';
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const buffered = new Response(text);
    Object.defineProperty(buffered, 'body', { value: null });
    for (const response of [new Response(stream), buffered]) {
      const progress = vi.fn();
      await expect(receiveReport(response, input, progress)).resolves.toEqual(report);
      expect(progress).toHaveBeenCalledWith(1);
    }
  });

  it.each([
    { gatewayKey: '  ', endpoint: 'https://api.openai.com/v1/responses' },
    { gatewayKey: 'temporary-test-value-gateway', endpoint: 'https://43.152.237.42:18444/v1/chat/completions' },
  ])('解签和翻译使用 $endpoint 对应的密钥，拒绝伪造请求且密钥不下发', async ({gatewayKey, endpoint}) => {
    const model = { endpoint, key: gatewayKey.trim() || 'temporary-test-value' };
    const generate = vi.fn(async (request: ReportRequest) => fixture(request));
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No server');
    const base = 'http://127.0.0.1:' + address.port;
    const id = 'b'.repeat(32);
    const { state, send, calls } = testGateway(base + '/', id);
    const settings = {
      ...env, APP_ENV: 'production', PAYMENT_MODE: 'live', PAYMENT_AMOUNT_SATANG: '3200',
      H5_CHECKOUT_ENABLED: 'true', H5_PAYMENT_PREPARE_ENABLED: 'true', SUNLANDS_ORDER_ONLY: 'true',
      SUNLANDS_PAYMENT_REQUIRED: 'true', SUNLANDS_BASE_URL: 'https://api-prod.sunlands.com',
      H5_DOMAIN: 'lots.example.org', SUNLANDS_H5_RETURN_URL: 'https://lots.example.org/',
      SUNLANDS_MERCHANT_NOTIFY_URI: '', OPENAI_API_KEY: 'temporary-test-value', XINGLUO_API_KEY: gatewayKey,
    };
    const api = createApi(settings, { generate, localOrigin: base, database: ':memory:', send: async (address, init) => {
      if (init?.method === 'POST') expect(new URL(String(address)).origin).toBe(settings.SUNLANDS_BASE_URL);
      return send(address, init);
    } });
    server.on('request', api.handler);
    const post = (body: object, path = 'orders/prepare', origin = base, key = 'a'.repeat(64)) => fetch(base + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Report-Key': key, 'User-Agent': 'iPhone' },
      body: JSON.stringify({ ...body, id }),
    });
    try {
      expect((await post(input, 'orders/prepare', 'https://different.example')).status).toBe(403);
      expect((await post({ ...input, number: 101 })).status).toBe(400);
      expect((await post({ ...input, topic: '__proto__' })).status).toBe(400);
      const pre = await post({ ...input, poem: ['伪造诗句'], amount: 1, status: 'paid' });
      expect(await pre.json()).toMatchObject({ status: 'unpaid', amount: 3200, mode: 'live' });
      expect((await post(input, 'report')).status).toBe(402);
      expect((await post({language:'en'}, 'report')).status).toBe(402);
      expect((await post({language:'fr'}, 'report')).status).toBe(400);
      const start = { ...input, amount: 3200, method: 'FM_ANTOM_TRUEMONEY', checkout: 'pay' };
      expect((await post({ ...start, method: 'FM_PAYPAL' }, 'orders/start')).status).toBe(400);
      expect((await post({ ...start, checkout: 'preview' }, 'orders/start')).status).toBe(400);
      expect(api.orders.get(id).status).toBe('unpaid');
      expect((await post({ ...start, question: '签'.repeat(121) }, 'orders/start')).status).toBe(400);
      expect((await post({ ...start, amount: 1 }, 'orders/start')).status).toBe(400);
      expect(await (await post(start, 'orders/start')).json()).toMatchObject({ status: 'pending', redirect_url: fixtureWallet(1) });
      expect((await post(input, 'report')).status).toBe(402);
      expect((await post({}, 'orders/demo-confirm')).status).toBe(404);
      expect((await post({ resumeWallet: true }, 'orders/check', base, 'b'.repeat(64))).status).toBe(404);
      expect(generate).not.toHaveBeenCalled();
      state.settled = true;
      expect(await (await post({}, 'orders/check')).json()).toMatchObject({ status: 'paid' });
      expect(calls).toEqual(['externalCreateOrder', 'payDirect.action', 'payDirect.action', 'loadCheckout', 'paySingle', 'queryOrderDetailInfo']);
      const res = await post({ ...input, number: 100, poem: ['伪造诗句'] }, 'report');
      expect(await res.clone().text()).not.toContain('temporary-test-value');
      await expect(receiveReport(res, input, () => {})).resolves.toEqual(fixture(input));
      expect(generate).toHaveBeenCalledWith(input, dream.lot, model, expect.anything(), expect.anything(), expect.any(Function));
      expect((await post({}, 'report', base, 'b'.repeat(64))).status).toBe(404);
      await post({}, 'orders/check');
      await post({ retry: true }, 'report');
      expect(generate).toHaveBeenCalledTimes(1);
      const english = {...input, language:'en' as const};
      const before = api.orders.get(id);
      const translated = await Promise.all([post({language:'en'}, 'report'), post({language:'en'}, 'report')]);
      for (const response of translated) {
        await expect(receiveReport(response, english, () => {})).resolves.toEqual(fixture(english));
      }
      expect((await post({language:'en'}, 'report',base,'f'.repeat(64))).status).toBe(404);
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate).toHaveBeenLastCalledWith(english, dream.lot, model, expect.anything(),
        expect.anything(), expect.any(Function), fixture(input));
      expect(api.orders.get(id)).toEqual(before);
      expect(calls.filter(call => call === 'paySingle')).toHaveLength(1);
      expect(api.orders.db.prepare('SELECT count(*) AS n FROM report_translations').get()).toMatchObject({n:1});
    } finally {
      server.close();
      api.close();
    }
  });
});
