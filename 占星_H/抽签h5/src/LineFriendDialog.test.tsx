// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as activity from './activity';
import { languageKey } from './Language';
import { App } from './App';
import { fieldsFor, reportHash } from './report';
import { fixtureWallet, id } from './test/SunlandsFixture';

let root: Root;
const host = document.createElement('div');
const scroll = HTMLElement.prototype.scrollIntoView;
const offer = () => document.querySelector('dialog.line-dialog[open]');
const impressions = () => vi.mocked(activity.track).mock.calls.filter(([action]) => action.startsWith('line_offer_'));
const returnPath = '/?payment_return=1&id=' + id;
const pending = {
  id, mode: 'live', number: 15, topic: 'general' as const, language: 'zh' as const, amount: 3200, question: '',
  status: 'pending', delivery: 'waiting', redirect_url: fixtureWallet(1),
};

beforeEach(() => {
  vi.spyOn(activity, 'track');
  localStorage.setItem(languageKey, 'zh');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('scrollTo', vi.fn());
  HTMLElement.prototype.scrollIntoView = vi.fn();
  history.replaceState(null, '', returnPath);
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  Reflect.deleteProperty(navigator, 'clipboard');
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => { root.render(<StrictMode><App metaBrowser={null} /></StrictMode>); });
}

async function click(control: string) {
  const target = document.querySelector<HTMLElement>(control);
  expect(target).not.toBeNull();
  await act(async () => {
    target!.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });
}

function readyReport() {
  const report = Object.fromEntries(fieldsFor(pending).map(k => [k, '本签完整解读' + k]));
  return Response.json({ type: 'done', number: pending.number, report });
}

it('未付款回跳只邀请一次，展示当前签与 FATE 的二维码、同页加好友地址', async () => {
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return Response.json({ ...pending, walletUnpaid: body.walletReturn });
  });
  vi.stubGlobal('fetch', request);
  await mount();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('/api/orders/check');
  expect(offer()?.textContent).toContain('第十五签 · 唐明皇游月殿');
  expect(offer()?.textContent).toContain('2027 年运势解读');
  expect(offer()?.textContent).not.toContain('本签深度答疑');
  expect(offer()?.textContent).not.toContain('订单查询码');
  expect(offer()?.querySelector('.gift-code')).toBeNull();
  expect(offer()?.textContent).toContain('继续支付 ฿32');
  expect(offer()?.querySelectorAll('.gift-quantity')).toHaveLength(1);
  expect(offer()?.querySelector('img')).toBeNull();
  await click('[data-track="toggle_line_qr"]');
  expect(offer()?.querySelector('img')?.getAttribute('src')).toBe('/assets/line-contact-qr-515aa969.jpg');
  await click('[data-track="toggle_line_qr"]');
  expect(offer()?.querySelector('img')).toBeNull();
  const link = offer()?.querySelector('a');
  expect(link?.href).toBe('https://line.me/R/ti/p/TrGGcMWmuV');
  expect(link?.target).toBe('_self');
  expect(link?.textContent).toContain('添加 LINE 好友');
  await act(async () => {
    offer()?.querySelector<HTMLButtonElement>('[aria-label="关闭"]')?.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });
  expect(offer()).toBeNull();
  expect(host.querySelector('#view-report')).not.toBeNull();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(offer()).toBeNull();
  act(() => root.unmount());
  history.replaceState(null, '', returnPath);
  root = createRoot(host);
  await mount();
  expect(offer()).toBeNull();
  expect(impressions()).toEqual([['line_offer_return_shown', 'preview_report', id]]);
});

it('后台页面收到核验结果不计展示，回到前台后只计一次', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  vi.stubGlobal('fetch', async () => Response.json({ ...pending, walletUnpaid: true }));
  await mount();
  expect(offer()).toBeTruthy();
  expect(impressions()).toEqual([]);
  await act(async () => {
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    window.dispatchEvent(new Event('focus'));
  });
  expect(impressions()).toEqual([['line_offer_return_shown', 'preview_report', id]]);
});

async function continuePayment(selector: string) {
  const link = document.querySelector<HTMLAnchorElement>(selector)!;
  expect(link.href).toBeTruthy();
  link.addEventListener('click', event => event.preventDefault(), { once: true });
  await click(selector);
}

it.each(['Windows NT', 'Android 15 Instagram', 'iPhone [FBAN/FBIOS]'])(
  '原单从签文和赠礼弹窗再次前往钱包，每轮返回仅展示一次核验结果 · %s', async ua => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let paid = false;
    const request = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/report') return readyReport();
      const body = JSON.parse(String(init.body));
      return Response.json(paid ? { ...pending, status: 'paid', delivery: 'ready', claimCode: 'C58291436' }
        : { ...pending, walletUnpaid: body.walletReturn });
    });
    vi.stubGlobal('fetch', request);
    await mount();
    await click('dialog [data-track="close_line_offer"]');
    await continuePayment('a#view-report');
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => {
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(offer()?.textContent).toContain('2027 年运势解读');
    expect(request).toHaveBeenCalledTimes(2);

    // A fast back navigation can finish before the old dialog's exit animation.
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    for (const confirmed of [false, true]) {
      paid = confirmed;
      await continuePayment('dialog a[data-track="reopen_wallet"]');
      await act(async () => {
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      if (!paid) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
        expect(offer()?.textContent).toContain('继续支付 ฿32');
      }
    }
    expect(offer()?.textContent).toContain('支付成功');
    expect(offer()?.textContent).toContain('C58291436');
    expect(offer()?.textContent).not.toContain('继续支付');
    expect(impressions()).toEqual([
      ['line_offer_return_shown', 'preview_report', id],
      ['line_offer_return_shown', 'preview_report', id],
      ['line_offer_return_shown', 'preview_report', id],
      ['line_offer_paid_shown', 'full_report', id],
    ]);
    expect(request.mock.calls.map(([url]) => url)).toEqual([...Array(4).fill('/api/orders/check'), '/api/report']);
    for (const [, init] of request.mock.calls.slice(0, 4)) {
      expect(JSON.parse(String(init.body))).toMatchObject({ id, walletReturn: true });
    }
  });

it('续付离开后重建页面可以再次邀请，关闭后重复回跳和刷新不再展示', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ...pending, walletUnpaid: true }));
  await mount();
  await continuePayment('dialog a[data-track="reopen_wallet"]');
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  for (const retry of [true, false]) {
    act(() => root.unmount());
    history.replaceState(null, '', returnPath);
    root = createRoot(host);
    await mount();
    expect(!!offer()).toBe(retry);
    if (retry) await click('dialog [data-track="close_line_offer"]');
  }
});

it('续付返回遇到上一次查询未结束时，仍用本轮的核验结果决定是否弹窗', async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (!body.walletReturn) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({ ...pending, walletUnpaid: true });
  });
  vi.stubGlobal('fetch', request);
  await mount();
  await click('dialog [data-track="close_line_offer"]');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await continuePayment('a#view-report');
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  expect(offer()).toBeNull();
  await act(async () => { finish(Response.json(pending)); });
  expect(offer()?.textContent).toContain('2027 年运势解读');
  expect(request.mock.calls.map(([, init]) => JSON.parse(String(init.body)).walletReturn)).toEqual([true, false, true]);
});

it.each(['刷新', '未核实', '查单失败', '刷新已支付报告'])('%s时不弹出邀请', async scenario => {
  if (scenario.startsWith('刷新')) history.replaceState({ sunlandsOrder: id }, '', '/');
  vi.stubGlobal('fetch', async (url: string) => {
    if (scenario === '查单失败' || url === '/api/report') return Response.json({}, { status: 503 });
    return Response.json({ ...pending, status: scenario === '刷新已支付报告' ? 'paid' : 'pending',
      walletUnpaid: scenario !== '未核实' });
  });
  await mount();
  expect(offer()).toBeNull();
  expect(impressions()).toEqual([]);
});

it('打开邀请时确认到账，切换到双份赠礼，生成失败只提供免费重试', async () => {
  let paid = false;
  const request = vi.fn(async (url: string) => {
    if (url === '/api/report') return Response.json({}, { status: 503 });
    return Response.json({ ...pending, status: paid ? 'paid' : 'pending', walletUnpaid: !paid,
      claimCode: paid ? 'C19283746' : undefined });
  });
  vi.stubGlobal('fetch', request);
  await mount();
  expect(offer()).not.toBeNull();
  paid = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(offer()?.textContent).toContain('支付成功');
  expect(offer()?.textContent).toContain('本签深度答疑');
  expect(offer()?.textContent).toContain('C19283746');
  expect(offer()?.textContent).not.toContain('继续支付');
  expect(offer()?.querySelector('[data-track="reopen_wallet"]')).toBeNull();
  expect(impressions()).toEqual([
    ['line_offer_return_shown', 'preview_report', id],
    ['line_offer_paid_shown', 'full_report', id],
  ]);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/orders/check', '/api/orders/check', '/api/report']);
  await click('dialog [data-track="retry_generation"]');
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/orders/check', '/api/orders/check', '/api/report', '/api/report']);
});

it('付款后展示领取码，可复制，报告中重新查看时仍是同一个码', async () => {
  const request = vi.fn(async (url: string) => url === '/api/report' ? readyReport() :
    Response.json({ ...pending, status: 'paid', delivery: 'ready', claimCode: 'C58291436' }));
  vi.stubGlobal('fetch', request);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await mount();
  await act(async () => { window.dispatchEvent(new Event('hashchange')); });
  expect(location.hash).toBe(reportHash);
  expect(host.querySelector('.report-page')).not.toBeNull();
  expect(offer()?.textContent).toContain('支付成功');
  expect(offer()?.textContent).toContain('本签深度答疑');
  expect(offer()?.textContent).toContain('2027 年运势解读');
  expect(offer()?.querySelectorAll('.gift-quantity')).toHaveLength(2);
  expect(offer()?.textContent).not.toContain(id);
  expect(offer()?.textContent).toContain('领取码');
  expect(offer()?.textContent).not.toContain(id.slice(0, 12));
  expect(offer()?.querySelector('a')?.href).not.toContain('C58291436');
  await click('dialog [data-track="copy_claim_code"]');
  expect(writeText).toHaveBeenCalledWith('C58291436');
  expect(offer()?.textContent).toContain('已复制');
  await click('dialog [data-track="view_report"]');
  expect(offer()).toBeNull();
  expect(host.querySelector('.report-page')?.textContent).toContain('本签完整解读overall');
  await click('[data-track="open_paid_gift"]');
  writeText.mockRejectedValueOnce(new Error('denied'));
  expect(offer()?.querySelector('.gift-code strong')?.textContent).toBe('C58291436');
  await click('dialog [data-track="copy_claim_code"]');
  expect(offer()?.textContent).toContain('长按领取码');
  expect(impressions()).toEqual([
    ['line_offer_paid_shown', 'full_report', id],
    ['line_offer_reopen_shown', 'full_report', id],
  ]);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/orders/check', '/api/report']);
});

it('电脑端弹窗中的继续支付直达原单官方网页，不发起新订单', async () => {
  const request = vi.fn(async () => Response.json({ ...pending, walletUnpaid: true }));
  vi.stubGlobal('fetch', request);
  await mount();
  const view = host.querySelector<HTMLElement>('#view-report')!;
  const link = offer()?.querySelector<HTMLAnchorElement>('[data-track="reopen_wallet"]');
  expect(view.getAttribute('href')).toBe(pending.redirect_url);
  expect(link?.getAttribute('href')).toBe(pending.redirect_url);
  link!.addEventListener('click', event => event.preventDefault());
  await click('dialog [data-track="reopen_wallet"]');
  expect(offer()).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('解签仍在生成时可以关闭成功弹窗看进度，不会发起第二次请求', async () => {
  let finish!: (result: Response) => void;
  const request = vi.fn(async (url: string) => url === '/api/report' ?
    new Promise<Response>(resolve => { finish = resolve; }) : Response.json({ ...pending, status: 'paid' }));
  vi.stubGlobal('fetch', request);
  await mount();
  expect(offer()?.textContent).toContain('查看解签生成进度');
  await click('dialog [data-track="view_report"]');
  expect(offer()).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('.report-progress'));
  await act(async () => { finish(readyReport()); });
  expect(location.hash).toBe(reportHash);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/orders/check', '/api/report']);
});

it('手机端邀请中的继续支付复用原单的 TrueMoney 唤起链接', async () => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 13) Instagram');
  const request = vi.fn(async () => Response.json({ ...pending, walletUnpaid: true }));
  vi.stubGlobal('fetch', request);
  await mount();
  const link = offer()?.querySelector<HTMLAnchorElement>('[data-track="reopen_wallet"]');
  expect(link?.getAttribute('href')).toContain('intent://tmn.app.link/');
  expect(link?.getAttribute('href')).toBe(host.querySelector('#view-report')?.getAttribute('href'));
  link!.addEventListener('click', event => event.preventDefault());
  await click('dialog [data-track="reopen_wallet"]');
  expect(offer()).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
