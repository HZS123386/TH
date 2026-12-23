// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readingFor, lots } from './fortune';
import { LanguageProvider, languageKey } from './Language';
import { ReportButton } from './ReportButton';
import { usePayment } from './usePayment';
import { fixtureWallet, channel } from './test/SunlandsFixture';

const reading = readingFor(lots[14], '', 'auto');
const restore = vi.fn();

function PaymentTest() {
  const generation = usePayment(restore);
  const { prepare } = generation;
  useEffect(() => { void prepare(reading); }, [prepare]);
  return <div data-invite={generation.lineOpen}>
    <ReportButton reading={reading} generation={generation} disabled={false} />
  </div>;
}

const container = document.createElement('div');
const previousScroll = HTMLElement.prototype.scrollIntoView;
const assign = vi.fn();
const target = fixtureWallet(1);
const browser = target + '&%24uri_redirect_mode=2';
const paths: string[] = [];
let root: Root;
let paid = false;

beforeEach(() => {
  localStorage.setItem(languageKey, 'zh');
  root = createRoot(container);
  paths.length = 0;
  paid = false;
  assign.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { href: window.location.href, search: '', hash: '', assign });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  let id = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    paths.push(url);
    const body = JSON.parse(String(init.body));
    const order = { mode: 'live', currency: 'THB', id: body.id, number: 15, topic: 'general',
      question: '', language: 'zh', amount: 3200, delivery: 'waiting' };
    if (url === '/api/orders/prepare') {
      id = body.id;
      return Response.json({ ...order, status: 'unpaid' });
    }
    expect(body.id).toBe(id);
    if (url === '/api/orders/start') {
      expect(body).toMatchObject({ method: channel, checkout: 'pay', amount: 3200, number: 15 });
    } else if (url === '/api/report') {
      return Response.json({}, { status: 503 });
    } else {
      expect(url).toBe('/api/orders/check');
      expect(body.resumeWallet).toBe(true);
    }
    return Response.json({ ...order, status: paid ? 'paid' : 'pending', redirect_url: target, walletUnpaid: body.walletReturn || body.walletNotOpened });
  });
});

afterEach(() => {
  act(() => root.unmount());
  HTMLElement.prototype.scrollIntoView = previousScroll;
  history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (action: string) => container.querySelector<HTMLElement>('[data-track="' + action + '"]');
const anchor = () => container.querySelector<HTMLAnchorElement>('a#view-report');

async function start(userAgent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  await act(async () => { root.render(<LanguageProvider><PaymentTest /></LanguageProvider>); });
  const trigger = container.querySelector<HTMLButtonElement>('button#view-report')!;
  expect(trigger.textContent).toContain('支付 ฿32');
  expect(assign).not.toHaveBeenCalled();
  await act(async () => { trigger.click(); trigger.click(); });
  expect(paths).toEqual(['/api/orders/prepare', '/api/orders/start']);
}

it.each([false, true])('首次支付立即回传一次，续付和查单不重复，像素抛错也不阻断钱包 · %s', async blocked => {
  vi.stubGlobal('location', { ...location, origin: 'https://fateastra.top', pathname: '/' });
  const calls: string[][] = [];
  const fbq = vi.fn((...args: unknown[]) => {
    if (args[2] !== 'InitiateCheckout') return;
    calls.push([...paths]);
    if (blocked) throw new Error('Pixel blocked');
  });
  vi.stubGlobal('fbq', fbq);
  await start('Android 15 Instagram');
  expect(calls).toEqual([['/api/orders/prepare', '/api/orders/start']]);
  expect(fbq).toHaveBeenCalledWith('trackSingle', '907787522417315', 'InitiateCheckout',
    { value: 32, currency: 'THB', num_items: 1 });
  expect(assign).toHaveBeenCalledTimes(1);
  anchor()!.addEventListener('click', event => event.preventDefault());
  await act(async () => { anchor()!.click(); });
  paid = true;
  await act(async () => { button('check_payment')!.click(); });
  expect(paths.filter(path => path.endsWith('/start'))).toHaveLength(1);
  expect(paths.at(-1)).toBe('/api/report');
  expect(calls).toHaveLength(1);
  expect(fbq.mock.calls.some(args => args.includes('Purchase'))).toBe(false);
});

it.each([
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) [FBAN/FBIOS]',
  'Mozilla/5.0 (iPhone) Instagram',
  'Mozilla/5.0 (iPad) Safari',
  'Mozilla/5.0 (Linux; Android 15; wv) Instagram',
  'Mozilla/5.0 (Linux; Android 14; wv) [FB_IAB/FB4A]',
  'Mozilla/5.0 (Linux; Android 14) Chrome',
])('首次与续付优先调起同一收银台，回到页面只查单 · %s', async userAgent => {
  await start(userAgent);
  const android = userAgent.includes('Android');
  const primary = android
    ? target.replace('https:', 'intent:') + '#Intent;scheme=https;package=th.co.truemoney.wallet;S.browser_fallback_url=' +
      encodeURIComponent(browser) + ';end'
    : browser;
  expect(assign).toHaveBeenCalledExactlyOnceWith(primary);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(paths).toEqual(['/api/orders/prepare', '/api/orders/start', '/api/orders/check']);
  expect(assign).toHaveBeenCalledTimes(1);
  expect(anchor()?.getAttribute('href')).toBe(primary);
  expect(button('wallet_store')?.getAttribute('href')).toContain(android ? 'play.google.com' : 'apps.apple.com');
  expect(button('wallet_browser')?.getAttribute('href')).toBe(android ? browser : undefined);
  expect(container.textContent).not.toMatch(/扫码|二维码|OpenAI|正在自动查询到账状态/);
  expect(container.textContent).toContain('查询支付状态');
  expect(container.querySelector('[data-invite="true"]')).toBeNull();
  anchor()!.addEventListener('click', e => e.preventDefault());
  await act(async () => {
    anchor()!.click();
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  expect(container.querySelector('[data-invite="true"]')).not.toBeNull();
  expect(paths.filter(path => path.endsWith('/start'))).toHaveLength(1);
});

it.each(['Android 14 MicroMessenger/8.0.50','iPhone MicroMessenger/8.0.50', 'Android 14 Instagram','Android [FB_IAB/FB4A]'])(
  '拿到链接立即调起，页面停留时切换为同单 HTTPS，查单确认前不弹窗 · %s', async ua => {
    vi.useFakeTimers();
    await start(ua);
    const initial = assign.mock.calls[0][0];
    if (ua.includes('MicroMessenger')) expect(initial).toBe(browser);
    else expect(initial).toMatch(/^intent:/);
    expect(anchor()?.getAttribute('href')).toBe(initial);
    const grace = ua.includes('MicroMessenger') ? 1500 : 2600;
    await act(async () => { await vi.advanceTimersByTimeAsync(grace - 1); });
    expect(container.textContent).not.toContain('复制本单支付链接');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(anchor()?.getAttribute('href')).toBe(browser);
    expect(button('wallet_copy')?.textContent).toContain('复制本单支付链接');
    expect(container.textContent?.includes('微信')).toBe(ua.includes('MicroMessenger'));
    expect(paths).toHaveLength(2);
    expect(container.querySelector('[data-invite="true"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4000 - grace); });
    expect(paths).toEqual(['/api/orders/prepare','/api/orders/start','/api/orders/check']);
    expect(container.querySelector('[data-invite="true"]')).not.toBeNull();
    expect(assign).toHaveBeenCalledTimes(1);
  });

it('复制后不被赠礼遮挡，到账时原单直接进入解签', async () => {
  vi.useFakeTimers();
  await start('Android 14 MicroMessenger/8');
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {value:{writeText},configurable:true});
  try {
    await act(async () => {await vi.advanceTimersByTimeAsync(1500);});
    await act(async () => {button('wallet_copy')!.click();});
    expect(writeText).toHaveBeenCalledExactlyOnceWith(browser);
    await act(async () => {await vi.advanceTimersByTimeAsync(2700);});
    expect(container.textContent).toContain('已复制');
    expect(container.querySelector('[data-invite="true"]')).toBeNull();
    paid = true;
    await act(async () => {window.dispatchEvent(new Event('focus'));});
    expect(button('wallet_copy')).toBeNull();
    expect(paths.at(-1)).toBe('/api/report');
    expect(paths.filter(path=>path==='/api/orders/start')).toHaveLength(1);
  } finally { Reflect.deleteProperty(navigator,'clipboard'); }
});

it('已离开页面时不会超时改道或查单，回到当前页面才核实', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(false);
  await start('Android MicroMessenger/8');
  hidden.mockReturnValue(true);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(11000);
  });
  expect(paths).toHaveLength(2);
  expect(assign).toHaveBeenCalledTimes(1);
  expect(anchor()?.getAttribute('href')).toBe(assign.mock.calls[0][0]);
  expect(container.querySelector('[data-invite="true"]')).toBeNull();
  hidden.mockReturnValue(false);
  await act(async () => {document.dispatchEvent(new Event('visibilitychange'));});
  expect(paths.at(-1)).toBe('/api/orders/check');
  expect(container.querySelector('[data-invite="true"]')).not.toBeNull();
});

it('用户切换到另一个入口时，较早的待付结果不能盖住新入口', async () => {
  vi.useFakeTimers();
  await start('Android MicroMessenger/8');
  let complete!: (r:Response) => void;
  const current = history.state.sunlandsOrder;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve=>{complete=resolve;})));
  await act(async () => {await vi.advanceTimersByTimeAsync(4100);});
  anchor()!.addEventListener('click',e=>e.preventDefault());
  await act(async () => {anchor()!.click();});
  await act(async () => {complete(Response.json({id:current, number:15,mode:'live', topic:'general',
    question:'', amount:3200, status:'pending', walletUnpaid:true, redirect_url:target}));});
  expect(container.querySelector('[data-invite="true"]')).toBeNull();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('静默拦截时显示真实链接，超时与普通失焦都不触发商店、重付或 LINE', async () => {
  vi.useFakeTimers();
  await start('Android 15; wv');
  await act(async () => {
    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(2600);
    window.dispatchEvent(new Event('focus'));
  });
  expect(anchor()?.getAttribute('href')).toBe(assign.mock.calls[0][0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(12500); });
  expect(assign).toHaveBeenCalledTimes(1);
  expect(paths.filter(path => path.endsWith('/start'))).toHaveLength(1);
  expect(container.querySelector('[data-invite="true"]')).toBeNull();
});

it('Android 拒绝意图时才尝试同单网页，网页也被拦截时可复制原单继续', async () => {
  assign.mockImplementation(() => { throw new Error('blocked'); });
  await start('Android 15 [FB_IAB/FB4A]');
  expect(assign.mock.calls[0][0]).toMatch(/^intent:/);
  expect(assign.mock.calls[1][0]).toBe(browser);
  expect(assign).toHaveBeenCalledTimes(2);
  expect(anchor()?.getAttribute('href')).toBe(browser);
  expect(button('reopen_wallet')?.getAttribute('href')).toBe(assign.mock.calls[0][0]);
  await act(async () => { button('wallet_copy')!.click(); });
  expect(container.querySelector('input')?.value).toBe(browser);
  expect(paths).toHaveLength(2);
});

it('支付请求完成时页面已隐藏，恢复可点击的原单，不在后台唤起应用', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await start('iPhone Instagram');
  expect(assign).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(assign).not.toHaveBeenCalled();
  expect(anchor()?.getAttribute('href')).toBe(browser);
  expect(container.querySelector('[data-invite="true"]')).toBeNull();
});

it.each(['Windows NT', 'Macintosh Safari', 'X11 Linux'])('电脑直达原单官方网页，到账后立即撤掉支付入口 · %s', async userAgent => {
  await start(userAgent);
  expect(assign).toHaveBeenCalledExactlyOnceWith(target);
  expect(anchor()?.getAttribute('href')).toBe(target);
  expect(container.textContent).not.toMatch(/扫码|二维码|手机相机/);
  expect(button('wallet_store')).toBeNull();
  expect(button('wallet_browser')).toBeNull();
  expect(container.querySelector('img')).toBeNull();
  anchor()!.addEventListener('click', event => event.preventDefault());
  await act(async () => { anchor()!.click(); });
  expect(paths).toHaveLength(2);
  paid = true;
  await act(async () => { button('check_payment')!.click(); });
  expect(paths.filter(path => path.endsWith('/start'))).toHaveLength(1);
  expect(paths.at(-1)).toBe('/api/report');
  expect(anchor()).toBeNull();
  expect(button('wallet_copy')).toBeNull();
  expect(container.textContent).toContain('已支付');
});

it('Meta 延迟离开页面并返回后恢复同单的原生入口', async () => {
  vi.useFakeTimers();
  await start('Android 15 Instagram');
  await act(async () => { await vi.advanceTimersByTimeAsync(2700); });
  expect(anchor()?.getAttribute('href')).toBe(browser);
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
  });
  expect(anchor()?.getAttribute('href')).toBe(assign.mock.calls[0][0]);
  expect(paths.filter(p => p.endsWith('/start'))).toHaveLength(1);
});

it('Meta 交互授权过期仍立即尝试打开一次，并保留可直接点击的链接', async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator,'userActivation',{configurable:true,value:{isActive:false}});
  try {
    await start('Android 15 [FB_IAB/FB4A]');
    expect(assign).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(anchor()?.textContent).toContain('点此打开 TrueMoney');
    expect(anchor()?.getAttribute('href')).toBe(assign.mock.calls[0][0]);
    expect(container.querySelector('[data-invite="true"]')).toBeNull();
  } finally { Reflect.deleteProperty(navigator, 'userActivation'); }
});

it('存储和 Cookie 均静默拒绝时，不送出支付请求', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
  vi.spyOn(document,'cookie','get').mockReturnValue('');
  await act(async () => { root.render(<LanguageProvider><PaymentTest /></LanguageProvider>); });
  expect(button('retry_order')).toBeTruthy();
  expect(container.textContent).toContain('尚未发起付款');
  expect(paths).toEqual([]);
});
