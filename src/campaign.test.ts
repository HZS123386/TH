import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const campaignPixel = '2150104392567893';
const reportPixel = '1847448064055242';

describe('report button pixel', () => {
  const pixel = vi.fn();
  beforeEach(() => {
    pixel.mockReset();
    vi.resetModules();
    vi.stubEnv('VITE_META_TRACKING', '');
    vi.stubGlobal('location', new URL('https://fateluma.top/zx/'));
    vi.stubGlobal('navigator', {});
    const history = {
      state: {},
      replaceState(next: object) { this.state = next; },
    };
    vi.stubGlobal('history', history);
    vi.stubGlobal('window', { fbq: pixel, addEventListener: vi.fn(), setInterval: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn() });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('routes page views to both pixels and counts each clicked report once across a reload', async () => {
    const { startCampaign, trackViewReportClick } = await import('./campaign');
    startCampaign();
    startCampaign();
    expect(pixel.mock.calls.filter((args) => args[0] === 'trackSingle')).toEqual([
      ['trackSingle', campaignPixel, 'PageView'],
      ['trackSingle', reportPixel, 'PageView'],
    ]);
    const view = ['trackSingle', reportPixel, 'ViewContent', { content_name: 'zx_astrology_report' }];
    pixel.mockClear();
    trackViewReportClick('report-a');
    trackViewReportClick('report-a');
    vi.resetModules();
    const reloaded = await import('./campaign');
    reloaded.trackViewReportClick('report-a');
    reloaded.trackViewReportClick('report-b');
    expect(pixel.mock.calls).toEqual([view, view]);
  });

  it('honors tracking preferences and allows the report to open if the SDK is blocked', async () => {
    const { trackViewReportClick } = await import('./campaign');
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    trackViewReportClick('report-a');
    expect(pixel).not.toHaveBeenCalled();
    vi.stubGlobal('navigator', {});
    pixel.mockImplementation(() => { throw Error('Blocked'); });
    expect(() => trackViewReportClick('report-a')).not.toThrow();
    expect(pixel).toHaveBeenCalledTimes(1);
  });

  it('keeps the visit and unacknowledged clicks on a matching payment return only', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    Object.assign(window, { setTimeout: vi.fn() });
    location.search = '?utm_source=fb&utm_campaign=launch';
    const { campaignVisit, trackPayment } = await import('./campaign');
    const original = campaignVisit();
    trackPayment('abc', 'open_payment');
    trackPayment('abc', 'cashier_failed');
    trackPayment('abc', 'open_payment');
    trackPayment('abc', 'open_cashier');
    expect(history.state['lunamu-outbox'].events.map((r: { action: string }) => r.action))
      .toEqual(['open_payment', 'cashier_failed', 'open_payment', 'open_cashier']);
    expect(history.state['lunamu-outbox'].events.map((r: { payment_report_id?: string }) => r.payment_report_id))
      .toEqual(['abc', undefined, 'abc', undefined]);
    history.replaceState({}, '');
    location.search = '?id=abc&payment_return=1';
    vi.resetModules();
    const returned = await import('./campaign');
    returned.startCampaign();
    expect(returned.campaignVisit()).toEqual(original);
    returned.track('preview_report', 'click_line');
    expect(history.state['lunamu-outbox'].events).toHaveLength(5);

    for (const query of ['?id=other&payment_return=1', '?utm_source=fb&utm_campaign=launch']) {
      vi.resetModules();
      history.replaceState({}, '');
      location.search = query;
      expect((await import('./campaign')).campaignVisit()?.id).not.toBe(original?.id);
    }
  });

  it('does not block payment for disabled storage or record a click when tracking is off', async () => {
    Object.assign(window, { setTimeout: vi.fn() });
    const { trackPayment } = await import('./campaign');
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    trackPayment('abc', 'open_payment');
    expect(history.state['lunamu-outbox']).toBeUndefined();
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('sessionStorage', { setItem: () => { throw Error('blocked'); } });
    expect(() => trackPayment('abc', 'open_cashier')).not.toThrow();
    expect(history.state['lunamu-outbox'].events[0].action).toBe('open_cashier');
  });

  it('keeps time per step and dispatches the final redirect while an earlier batch is pending', async () => {
    let now = 1700000000000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.stubEnv('VITE_META_TRACKING', 'false');
    const listeners: Record<string, () => void> = {};
    Object.assign(window, {
      addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; },
      setTimeout: vi.fn(), clearTimeout: vi.fn(),
    });
    const post = vi.fn((_path: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', post);
    const { startCampaign, track, trackPayment } = await import('./campaign');
    startCampaign();
    track('origin');
    now += 1234;
    track('chart');
    listeners.online();
    track('preview_report');
    trackPayment('report-1', 'open_payment');
    trackPayment('report-1', 'open_cashier');
    await Promise.resolve();
    const batches = post.mock.calls.map(([,init]) => {
      expect(init.keepalive).toBe(true);
      return JSON.parse(String(init.body)).events as {sequence:number;page:string;action:string;visible_ms:number}[];
    });
    expect(batches).toHaveLength(2);
    expect(batches[0].at(-2)).toMatchObject({page:'origin',visible_ms:1234});
    expect(batches[0].at(-1)).toMatchObject({page:'chart',visible_ms:0});
    expect(batches[1].map(e=>e.action)).toEqual(['view','open_payment','open_cashier']);
    expect(new Set(batches.flat().map(e=>e.sequence)).size).toBe(batches.flat().length);
  });

  it.each([
    { hidden: true, prerendering: undefined, activationStart: 0, confirmed: false },
    { hidden: true, prerendering: true, activationStart: 0, confirmed: true },
    { hidden: false, prerendering: false, activationStart: 12, confirmed: true },
  ])('records a prerender signal only with browser evidence: %o', async (sample) => {
    Object.assign(document, { visibilityState: sample.hidden ? 'hidden' : 'visible', prerendering: sample.prerendering });
    Object.assign(window, { setTimeout: vi.fn(), performance: { getEntriesByType: () => [sample] } });
    const { track } = await import('./campaign');
    track('welcome');
    track('birth_form');
    const events = history.state['lunamu-outbox'].events.filter((e:{kind:string})=>e.kind==='action') as
      { action: string; state: string; page_view_id: string }[];
    expect(events.map((event) => event.action)).toEqual(sample.confirmed ? ['browser_prerender', 'view', 'view'] : ['view', 'view']);
    expect(events[0].state).toBe(sample.hidden ? 'hidden' : 'visible');
    if (sample.confirmed) expect(events[0].page_view_id).toBe(events[1].page_view_id);
  });
});
