import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entryKey } from './session';

const campaignPixel = '2150104392567893';
const reportPixel = '1847448064055242';

describe('payment button pixels', () => {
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

  const conversions = [
    ['trackSingle', reportPixel, 'InitiateCheckout', { content_name: 'zx_astrology_report' }],
    ['trackSingle', campaignPixel, 'AddToCart', { content_name: 'zx_astrology_report' }],
    ['trackSingle', reportPixel, 'ViewContent', { content_name: 'zx_astrology_report' }],
  ];

  it.each(['สงกรานต์ ๒๕๗๐', '泰国 广告组-A', '清迈_วัดผล.2'])('preserves the campaign name %s',async name=>{
    location.search = new URLSearchParams({utm_source:'fb',utm_campaign:name}).toString();
    const {campaignVisit}=await import('./campaign');
    expect(campaignVisit()).toMatchObject({source:'fb',campaign:name});
  });

  it('keeps payment and full-report events under backlog pressure and reports lost samples after reload',async()=>{
    // Keep these synchronous taps in one tick so a slow runner cannot add a dwell event.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    vi.stubEnv('VITE_META_TRACKING','false');
    vi.stubGlobal('navigator',{onLine:false});
    Object.assign(document,{visibilityState:'visible'});
    const listeners: Record<string,()=>void> = {};
    let heartbeat=()=>{};
    Object.assign(window,{
      addEventListener:(name:string, fn:()=>void)=>{listeners[name]=fn;},
      setTimeout:vi.fn(),clearTimeout:vi.fn(),setInterval:(fn:()=>void)=>{heartbeat=fn;},
    });
    const {startCampaign,track,trackPayment,trackUi}=await import('./campaign');
    startCampaign();
    track('preview_report','report_ready');
    trackPayment('sample-report','open_payment');
    trackUi('pay_browser_line');
    trackPayment('sample-report','open_cashier');
    trackUi('offer_return_seen');
    track('full_report');
    trackUi('paid_gift_seen');
    track('full_report','report_ready','sample-report');
    track('full_report','click_line');
    for(let i=0;i<60;i++)heartbeat();
    for(let i=0;i<75;i++)trackUi('btn_back');
    await Promise.resolve();
    const saved=history.state[entryKey('lunamu-outbox')];
    expect(saved.events).toHaveLength(100);
    expect(saved.droppedEvents).toBe(44);
    expect(saved.events).toEqual(expect.arrayContaining([
      expect.objectContaining({action:'open_payment',payment_report_id:'sample-report'}),
      expect.objectContaining({action:'pay_browser_line'}),
      expect.objectContaining({page:'full_report',action:'report_ready',payment_report_id:'sample-report'}),
      expect.objectContaining({action:'click_line',kind:'action'}),
    ]));
    vi.resetModules();
    const post = vi.fn((_path:string,_init:RequestInit)=>new Promise<Response>(()=>{}));
    vi.stubGlobal('fetch',post);
    vi.stubGlobal('navigator',{onLine:true});
    const restored=await import('./campaign');
    restored.startCampaign();
    restored.track('full_report');
    listeners.pagehide();
    const batches=post.mock.calls.map(([,init])=>JSON.parse(String(init.body)));
    expect(batches[0].dropped_events).toBe(46);
    expect(batches[0].events).toContainEqual(expect.objectContaining({page:'preview_report',action:'offer_return_seen'}));
    expect(batches[0].events).toContainEqual(expect.objectContaining({page:'full_report',action:'paid_gift_seen'}));
    expect(batches[0].events).toContainEqual(expect.objectContaining({action:'open_payment'}));
    expect(batches[0].events).toContainEqual(expect.objectContaining({action:'open_cashier'}));
    expect(batches[0].events).toHaveLength(20);
  });
  it.each([true,false])('restores late wallet events only for the same visit (%s)',async same=>{
    vi.stubEnv('VITE_META_TRACKING','false');
    vi.stubGlobal('navigator',{onLine:false});
    Object.assign(window,{setTimeout:vi.fn()});
    const {startCampaign,track,campaignVisit}=await import('./campaign');
    const id=campaignVisit()!.id;
    const saved={visitId:id,sequence:10,events:[],conversions:[]};
    history.replaceState({...history.state,[entryKey('lunamu-outbox')]:saved},'');
    const latest={...saved,visitId:same?id:'other',sequence:11,events:[{sequence:11,action:'wallet_launch_hidden'}]};
    vi.stubGlobal('sessionStorage',{getItem:()=>JSON.stringify({value:latest}),setItem:vi.fn()});
    startCampaign();
    track('preview_report','report_ready');
    expect(history.state[entryKey('lunamu-outbox')].events.filter((e:{sequence:number})=>e.sequence===11)).toHaveLength(same?1:0);
  });
  it('credits the survey submission to the goals page without a color page', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    Object.assign(window, { setTimeout: vi.fn() });
    const { startCampaign, track, trackGenerateClick } = await import('./campaign');
    startCampaign();
    track('futureGoals');
    trackGenerateClick();
    track('generating_preview', 'generate');
    await Promise.resolve();
    const saved = history.state[entryKey('lunamu-outbox')];
    const submitted = saved.events.filter((e: {action: string; kind: string}) =>
      e.kind === 'action' && e.action === 'click_generate_report');
    expect(submitted).toEqual([expect.objectContaining({page: 'futureGoals'})]);
    expect(saved.events.some((e: {page: string}) => e.page === 'sky')).toBe(false);
  });
  it('keeps a single report PageView after HTML startup and sends checkout first on payment intent', async () => {
    Object.assign(window, { setTimeout: vi.fn(), lunamuReportPixel: reportPixel });
    const { startCampaign, trackPayment, trackGenerateClick, track } = await import('./campaign');
    startCampaign();
    startCampaign();
    trackGenerateClick();
    track('preview_report', 'report_ready');
    track('preview_report', 'wallet_prepare');
    track('preview_report', 'wallet_prepared');
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual([
      ['set', 'autoConfig', false, campaignPixel],
      ['init', campaignPixel],
      ['trackSingle', campaignPixel, 'PageView'],
    ]);
    pixel.mockClear();
    trackPayment('from-ad', 'open_payment');
    trackPayment('from-ad', 'open_cashier');
    trackPayment('from-ad', 'open_payment');
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual(conversions);
  });

  it('retains both PageViews and only converts the first pay click for each report', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    Object.assign(window, { setTimeout: vi.fn() });
    const { startCampaign, trackGenerateClick, track, trackPayment } = await import('./campaign');
    startCampaign();
    startCampaign();
    trackGenerateClick();
    track('preview_report', 'report_ready');
    trackPayment('report-a', 'open_cashier');
    trackPayment('report-a', 'cashier_failed');
    await Promise.resolve();
    expect(pixel.mock.calls.filter(args => args[0] === 'trackSingle')).toEqual([
      ['trackSingle', campaignPixel, 'PageView'],
      ['trackSingle', reportPixel, 'PageView'],
    ]);
    pixel.mockClear();
    trackPayment('report-a', 'open_payment');
    trackPayment('report-a', 'open_payment');
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual(conversions);

    // A return URL has fresh history, even in the same browser.
    history.replaceState({}, '');
    location.search = '?id=report-a&payment_return=1';
    vi.resetModules();
    const returned = await import('./campaign');
    returned.trackPayment('report-a', 'open_payment');
    returned.trackPayment('report-b', 'open_payment');
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual([...conversions, ...conversions]);
  });

  it('respects tracking preferences and keeps one blocked pixel from disrupting checkout', async () => {
    Object.assign(window, { setTimeout: vi.fn() });
    const { trackPayment } = await import('./campaign');
    for (const preference of [{globalPrivacyControl:true}, {doNotTrack:'1'}]) {
      vi.stubGlobal('navigator', preference);
      trackPayment('report-a', 'open_payment');
      await Promise.resolve();
    }
    vi.stubGlobal('navigator', {});
    vi.stubEnv('VITE_META_TRACKING', 'false');
    trackPayment('report-a', 'open_payment');
    await Promise.resolve();
    expect(pixel).not.toHaveBeenCalled();
    vi.stubEnv('VITE_META_TRACKING', '');
    pixel.mockImplementationOnce(() => { throw Error('Blocked'); });
    expect(() => trackPayment('report-a', 'open_payment')).not.toThrow();
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual(conversions);
  });

  it('deduplicates a pending SDK queue in memory and only persists once the SDK loads', async () => {
    const script = new EventTarget();
    const stub = Object.assign(vi.fn(), {queue:[] as unknown[][]});
    Object.assign(window, {fbq:stub});
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {getItem:(key:string)=>store.get(key),setItem:(key:string,val:string)=>store.set(key,val)});
    vi.stubGlobal('document', {querySelector:()=>script});
    const {trackPayment} = await import('./campaign');
    trackPayment('pending','open_payment');
    trackPayment('pending','open_payment');
    await Promise.resolve();
    expect(stub.mock.calls).toEqual(conversions);
    expect(store.size).toBe(0);
    Object.assign(stub,{callMethod:vi.fn()});
    script.dispatchEvent(new Event('load'));
    expect(store.size).toBe(3);
    expect(stub.mock.calls).toEqual(conversions);
  });

  it('uses the session marker on a later visit when local storage is readable but full', async () => {
    const store = new Map<string,string>();
    vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{throw Error('quota');}});
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>store.get(k),setItem:(k:string,v:string)=>store.set(k,v)});
    for (let attempt=0;attempt<2;attempt++){
      vi.resetModules();
      const {trackPayment} = await import('./campaign');
      trackPayment('quota','open_payment');
      await Promise.resolve();
    }
    expect(pixel.mock.calls).toEqual(conversions);
  });

  it('queues the conversion before the wallet handoff and skips restricted or local pages', async () => {
    Object.assign(window, { setTimeout: vi.fn() });
    const { trackPayment } = await import('./campaign');
    for (const url of ['http://127.0.0.1:8019/zx/', 'https://fateluma.top/zx/#tm=temporary', 'https://fateluma.top/admin/']) {
      vi.stubGlobal('location', new URL(url));
      trackPayment('report-a', 'open_payment');
      await Promise.resolve();
    }
    expect(pixel).not.toHaveBeenCalled();
    vi.stubGlobal('location', new URL('https://fateluma.top/'));
    trackPayment('report-a', 'open_payment');
    expect(pixel).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(pixel.mock.calls).toEqual(conversions);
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
    expect(history.state[entryKey('lunamu-outbox')].events.map((r: { action: string }) => r.action))
      .toEqual(['open_payment', 'cashier_failed', 'open_payment', 'open_cashier']);
    expect(history.state[entryKey('lunamu-outbox')].events.map((r: { payment_report_id?: string }) => r.payment_report_id))
      .toEqual(['abc', undefined, 'abc', undefined]);
    history.replaceState({}, '');
    location.search = '?id=abc&payment_return=1';
    vi.resetModules();
    const returned = await import('./campaign');
    returned.startCampaign();
    expect(returned.campaignVisit()).toEqual(original);
    returned.track('preview_report', 'click_line');
    expect(history.state[entryKey('lunamu-outbox')].events).toHaveLength(5);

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
    expect(history.state[entryKey('lunamu-outbox')]).toBeUndefined();
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('sessionStorage', { setItem: () => { throw Error('blocked'); } });
    expect(() => trackPayment('abc', 'open_cashier')).not.toThrow();
    expect(history.state[entryKey('lunamu-outbox')].events[0].action).toBe('open_cashier');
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
      expect(init.headers).toMatchObject({ 'X-ZX-Site': 'pay' });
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
    const events = history.state[entryKey('lunamu-outbox')].events.filter((e:{kind:string})=>e.kind==='action') as
      { action: string; state: string; page_view_id: string }[];
    expect(events.map((event) => event.action)).toEqual(sample.confirmed ? ['browser_prerender', 'view', 'view'] : ['view', 'view']);
    expect(events[0].state).toBe(sample.hidden ? 'hidden' : 'visible');
    if (sample.confirmed) expect(events[0].page_view_id).toBe(events[1].page_view_id);
  });
});
