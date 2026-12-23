// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://fatescope.test/zx/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReportPayment } from './ReportPayment';
import { checkReportPayment, prepareReportPayment, startReportPayment } from '../reportService';
import { continuationLink, needsBrowser, readContinuation, walletBrowser, walletLinks, walletPlatform } from '../wallet';
import { trackPayment, trackUi } from '../campaign';

vi.mock('../reportService', async (original) => ({
  ...await original<typeof import('../reportService')>(),
  startReportPayment: vi.fn(), checkReportPayment: vi.fn(), prepareReportPayment: vi.fn(),
}));
vi.mock('../campaign', () => ({trackPayment:vi.fn(),track:vi.fn(),trackUi:vi.fn()}));

const reportId = 'ZXTest-id01';
const ticket = 'W'.repeat(43);
const target = 'https://tmn.app.link/gncscanb?codeValue=test-only';
const branch = target + '&$uri_redirect_mode=2';
const play = 'https://play.google.com/store/apps/details?id=th.co.truemoney.wallet';
const iosStore = 'https://apps.apple.com/th/app/id663885752';
const intent = 'intent://tmn.app.link/gncscanb?codeValue=test-only#Intent;scheme=https;package=th.co.truemoney.wallet;S.browser_fallback_url='
  + encodeURIComponent(play) + ';end';
const navigate = vi.fn();
const offer = {price:'฿59', amountMinor:5900, state:'payment_required' as const, prepare:false};
const ua = (value:string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(value);
const onPaid = vi.fn();
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('IntersectionObserver',undefined);
  vi.stubGlobal('scrollTo',vi.fn());
  Object.assign(HTMLElement.prototype, {scrollIntoView:vi.fn()});
  history.replaceState({},'', '/zx/?lang=th');
  vi.stubGlobal('location', {
    get href(){return document.URL;},get origin(){return new URL(document.URL).origin;},
    get search(){return new URL(document.URL).search;},assign:navigate,
  });
  vi.mocked(startReportPayment).mockResolvedValue({redirect_url:target,ticket});
  vi.mocked(prepareReportPayment).mockResolvedValue({redirect_url:target,ticket,reuse_seconds:180});
  vi.mocked(checkReportPayment).mockResolvedValue({paid:false});
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it.each([
  ['Mozilla Android; wv) Chrome/141.0 [FB_IAB/FB4A;FBAV/123]', 'facebook',true],
  ['Mozilla iPhone AppleWebKit Mobile [FBAN/FBIOS;FBAV/333]', 'facebook',true],
  ['Mozilla iPhone AppleWebKit Instagram 234 Mobile', 'instagram',true],
  ['Mozilla Android; wv) Chrome/122.0 Mobile Line/15.0', 'line',false],
  ['Mozilla Android; wv) Chrome/122.0 Mobile', 'webview',true],
  ['Mozilla Android Chrome/122.0 Mobile', 'chrome',false],
  ['Mozilla iPhone AppleWebKit Version/18.0 Mobile Safari/604.1', 'safari',false],
] as const)('routes %s without altering the payment method', (agent,expected,restricted)=>{
  expect(walletBrowser(agent)).toBe(expected);
  expect(needsBrowser(walletBrowser(agent))).toBe(restricted);
});

it.each([
  ['Android FBAV/22',branch,play],
  ['iPhone Instagram',branch,iosStore],
  ['iPhone AppleWebKit Mobile [FBAN/FBIOS;FBAV/333]',branch,iosStore],
  ['Android Chrome/131.0',intent,play],
  ['iPhone AppleWebKit Version/18.0 Mobile Safari/604.1',target,iosStore],
])('opens a prepared native link on the first tap without another payment request in %s', async (agent,href,store)=>{
  ua(agent);
  vi.useFakeTimers();
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
  expect(prepareReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'th',expect.any(AbortSignal),needsBrowser(walletBrowser(agent)));
  expect(trackPayment).not.toHaveBeenCalled();
  const link = document.querySelector<HTMLAnchorElement>('a')!;
  expect(link.getAttribute('href')).toBe(href);
  expect(location.href).not.toContain(ticket);
  document.addEventListener('click', e=>{expect(e.defaultPrevented).toBe(false);e.preventDefault();},{once:true});
  act(()=>link.click());
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  expect(startReportPayment).not.toHaveBeenCalled();
  expect(checkReportPayment).not.toHaveBeenCalled();
  expect(trackUi).toHaveBeenCalledWith('wallet_hot');
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(trackUi).toHaveBeenCalledWith('wallet_still_visible');
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(href);
  expect(document.querySelector('a[data-btn=wallet_store]')?.getAttribute('href')).toBe(store);
  expect(navigate).not.toHaveBeenCalled();
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(checkReportPayment).toHaveBeenCalledTimes(1);
  if (needsBrowser(walletBrowser(agent))) {
    expect(document.querySelector('[data-btn=check_payment]')).toBeTruthy();
    expect(document.querySelector('[role=dialog]')).toBeNull();
  } else expect(document.querySelector('[role=dialog]')).toBeTruthy();
});

it('uses the original tap if preparation finishes late in Facebook on iPhone', async()=>{
  ua('iPhone FBAN/FBIOS');
  vi.useFakeTimers();
  let resolve!: (value:Awaited<ReturnType<typeof prepareReportPayment>>)=>void;
  vi.mocked(prepareReportPayment).mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
  act(()=>document.querySelector('button')!.click());
  expect(trackUi).toHaveBeenCalledWith('wallet_wait');
  await act(async()=>resolve({redirect_url:target,ticket,reuse_seconds:180}));
  expect(startReportPayment).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledExactlyOnceWith(branch);
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(branch);
  expect(document.querySelector('a[data-btn=wallet_store]')?.getAttribute('href')).toBe(iosStore);
  expect(document.querySelector('a[data-btn=open_browser]')).toBeNull();
  expect(document.body.textContent).toContain('Safari');
});

it('keeps a slow Instagram checkout as a native link without a scripted jump or second request', async()=>{
  ua('Android Instagram 333');
  vi.useFakeTimers();
  let done!: (v:{redirect_url:string;ticket:string})=>void;
  vi.mocked(startReportPayment).mockReturnValueOnce(new Promise(resolve=>{done=resolve;}));
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  act(()=>document.querySelector('button')!.click());
  await act(async()=>{await vi.advanceTimersByTimeAsync(1400);});
  expect(document.body.textContent).toContain('正在获取原订单链接');
  await act(async()=>done({redirect_url:target,ticket}));
  expect(navigate).not.toHaveBeenCalled();
  const link=document.querySelector<HTMLAnchorElement>('[data-btn=open_wallet]')!;
  expect(link.href).toBe(branch);
  document.addEventListener('click',e=>e.preventDefault(),{once:true});
  act(()=>link.click());
  expect(startReportPayment).toHaveBeenCalledTimes(1);
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
});

it('discards stale prepared URLs and never reopens an order closed by the provider', async()=>{
  ua('Android FBAV/123');
  vi.useFakeTimers();
  vi.mocked(startReportPayment).mockResolvedValueOnce({redirect_url:null,wallet_state:'expired'});
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="zh-CN"/>));
  await act(async()=>{await vi.advanceTimersByTimeAsync(180001);});
  await act(async()=>document.querySelector('button')!.click());
  expect(startReportPayment).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain('订单已关闭');
  expect(document.body.innerHTML).not.toContain(target);
  act(()=>document.querySelector('button')!.click());
  expect(document.querySelector('[data-btn=offer_pay]')).toBeNull();
});

it('keeps the original code bytes and never rewrites signed, unrelated or desktop URLs',()=>{
  ua('iPhone FBAN/FBIOS');
  const raw='https://tmn.app.link/gncscanb?codeValue=AB%2bC%3D%26x%2Fy+%25';
  expect(walletLinks(raw).href).toBe(raw+'&$uri_redirect_mode=2');
  for (const url of [target+'&sign=abc',target+'#fragment',target+';end',target.replace('.link/','.link.example/'),
    'https://tmn.app.link/home?codeValue=code','https://tmn.app.link/gncscanb?codeValue=']) {
    expect(walletLinks(url)).toEqual({href:url});
  }
  expect(()=>walletLinks('intent://open#Intent;end')).toThrow('wallet_link');
  expect(()=>walletLinks('https://username@tmn.app.link/gncscanb?codeValue=test')).toThrow('wallet_link');
  ua('Windows NT 10.0 Chrome/131.0');
  expect(walletLinks(target)).toEqual({href:target});
});

it('detects iOS devices even with a desktop or mixed embedded user agent',()=>{
  ua('Android Chrome/131.0 [FBAN/FBIOS;FBAV/333]');
  expect(walletPlatform()).toBe('ios');
  ua('Macintosh AppleWebKit Version/18.0 Safari/604.1');
  vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
  Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:5});
  try { expect(walletLinks(target).store?.url).toBe(iosStore); }
  finally { Reflect.deleteProperty(navigator,'maxTouchPoints'); }
});

it('does not launch in the background and never treats an install as a payment attempt',async()=>{
  ua('iPhone FBAV/333');
  vi.useFakeTimers();
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  hidden.mockReturnValue(false);visibility.mockReturnValue('visible');
  act(()=>document.dispatchEvent(new Event('visibilitychange')));
  const store=document.querySelector<HTMLAnchorElement>('a[data-btn=wallet_store]')!;
  expect(store.href).toBe(iosStore);
  expect(store.rel).toContain('noreferrer');
  document.addEventListener('click',e=>e.preventDefault(),{once:true});
  act(()=>store.click());
  hidden.mockReturnValue(true);visibility.mockReturnValue('hidden');
  act(()=>document.dispatchEvent(new Event('visibilitychange')));
  hidden.mockReturnValue(false);visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));await vi.advanceTimersByTimeAsync(2000);});
  expect(navigate).not.toHaveBeenCalled();
  expect(checkReportPayment).not.toHaveBeenCalled();
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_payment',{source:'primary',amountMinor:5900});
  expect(document.querySelector('[role=dialog]')).toBeNull();
  const retry=document.querySelector<HTMLAnchorElement>('a[data-btn=open_wallet]')!;
  expect(retry.getAttribute('href')).toBe(branch);
  document.addEventListener('click',e=>e.preventDefault(),{once:true});
  act(()=>retry.click());
  expect(startReportPayment).toHaveBeenCalledTimes(1);
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
});

it('uses HTTPS rather than a scripted Android intent when waiting for the gateway',async()=>{
  ua('Android Chrome/131.0');
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="th"/>));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  expect(navigate).toHaveBeenCalledExactlyOnceWith(target);
});

it('keeps the checkout and provides a clean store link if Facebook blocks navigation and clipboard',async()=>{
  ua('Android Chrome/141.0 [FB_IAB/FB4A;FBAV/123]');
  navigate.mockImplementationOnce(()=>{throw Error('webview blocked');});
  const before = location.href;
  act(()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="th" />));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  expect(startReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'th',expect.any(AbortSignal),true);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(branch);
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  const link = continuationLink(reportId,'th',ticket);
  expect(location.href).toBe(link);
  expect(location.search).not.toContain(ticket);
  expect(document.querySelector('a[data-btn="open_browser"]')?.getAttribute('href')).toContain('package=com.android.chrome');
  expect(document.querySelector('a[data-btn="open_wallet"]')?.getAttribute('href')).toBe(branch);
  expect(document.querySelector('a[data-btn=wallet_store]')?.getAttribute('href')).toBe(play);
  expect(document.body.innerHTML).not.toContain('apps.apple.com');
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="copy_transfer"]')!.click());
  expect(document.querySelector('input')?.value).toBe(link);
  expect(link).not.toContain('codeValue');
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="check_payment"]')!.click());
  expect(location.href).toBe(before);
  expect(startReportPayment).toHaveBeenCalledTimes(1);
});

it('does not navigate again or count another conversion when renewing an expired browser ticket',async()=>{
  ua('iPhone FBAV/333');
  vi.useFakeTimers();
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  await act(async()=>{await vi.advanceTimersByTimeAsync(300000);});
  expect(location.href).not.toContain(ticket);
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn=renew_transfer]')!.click());
  expect(navigate).toHaveBeenCalledExactlyOnceWith(branch);
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(branch);
});

it('avoids the fallback UI while the wallet is open and checks the receipt on return',async()=>{
  ua('iPhone FBAN/FBIOS');
  vi.useFakeTimers();
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="th"/>));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  hidden.mockReturnValue(true);visibility.mockReturnValue('hidden');
  act(()=>document.dispatchEvent(new Event('visibilitychange')));
  await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
  expect(document.querySelector('a[data-btn=wallet_store]')).toBeNull();
  expect(trackUi).not.toHaveBeenCalledWith('wallet_still_visible');
  vi.mocked(checkReportPayment).mockResolvedValue({paid:true,claim_code:'ZX71429'});
  hidden.mockReturnValue(false);visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(navigate).toHaveBeenCalledExactlyOnceWith(branch);
  expect(checkReportPayment).toHaveBeenCalledTimes(1);
  expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'ZX71429');
});

it('shows the receipt before the optional LINE offer on an embedded return',async()=>{
  ua('Android Chrome/141.0 [FB_IAB/FB4A;FBAV/123]');
  await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(document.querySelector('[data-btn=check_payment]')).toBeTruthy();
  expect(document.querySelector('[data-btn=renew_transfer]')?.textContent).toContain('继续原订单');
  expect(startReportPayment).not.toHaveBeenCalled();
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn=renew_transfer]')!.click());
  expect(startReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'zh-CN',expect.any(AbortSignal),true);
  expect(navigate).not.toHaveBeenCalled();
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(branch);
  expect(trackPayment).not.toHaveBeenCalled();
});

it('separates manual LINE openings and counts a closed then reopened dialog twice',async()=>{
  ua('Android Chrome/141.0 [FB_IAB/FB4A;FBAV/123]');
  await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  const press=(name:string)=>act(()=>document.querySelector<HTMLButtonElement>('[data-btn='+name+']')!.click());
  press('offer_manual');
  press('offer_toggle_qr');
  press('offer_close');
  press('offer_manual');
  expect(vi.mocked(trackUi).mock.calls.filter(([key])=>key==='offer_manual_seen')).toHaveLength(2);
  expect(trackUi).not.toHaveBeenCalledWith('offer_seen');
  expect(trackUi).not.toHaveBeenCalledWith('paid_gift_seen');
});

it('keeps the annual gift available on normal browser returns',async()=>{
  ua('iPhone Version/18 Safari/604.1');
  await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  const modal=document.querySelector('[role=dialog]')!;
  expect(modal.textContent).toContain('2027 年运势解读');
  expect(modal.textContent).not.toMatch(/塔罗|领取码|支付成功/);
  expect(modal.textContent).toContain('฿59');
  expect(modal.querySelector('[data-btn=offer_line]')?.getAttribute('href')).toBe('https://line.me/R/ti/p/TrGGcMWmuV');
  act(()=>modal.querySelector<HTMLButtonElement>('[data-btn=offer_toggle_qr]')!.click());
  expect(modal.querySelector('[data-btn=offer_qr] img')).toBeTruthy();
  act(()=>{window.dispatchEvent(new Event('pageshow'));});
  expect(vi.mocked(trackUi).mock.calls.filter(([key])=>key==='offer_seen')).toHaveLength(1);
  expect(trackUi).not.toHaveBeenCalledWith('offer_manual_seen');
  expect(startReportPayment).not.toHaveBeenCalled();
  await act(async()=>modal.querySelector<HTMLButtonElement>('[data-btn=offer_pay]')!.click());
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(checkReportPayment).toHaveBeenCalledTimes(1);
  expect(startReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'zh-CN',expect.any(AbortSignal),false);
  expect(trackPayment).toHaveBeenCalledWith(reportId,'open_payment',{source:'offer',amountMinor:5900});
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(target);
});

it('removes the unpaid gift when the existing background poll confirms a late receipt',async()=>{
  vi.useFakeTimers();
  try {
    await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="th"/>));
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('2570 (2027)');
    vi.mocked(checkReportPayment).mockResolvedValue({paid:true,claim_code:'ZX12345'});
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'ZX12345');
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(startReportPayment).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('strips the one-time fragment before other scripts and never consumes it in the sending webview',()=>{
  const link=continuationLink(reportId,'zh-CN',ticket);
  ua('iPhone Instagram');
  history.replaceState({},'',link);
  expect(readContinuation()).toBeUndefined();
  ua('iPhone Version/18 Safari/604.1');
  history.replaceState({},'',link);
  expect(readContinuation()).toEqual({id:reportId,ticket,language:'zh-CN'});
  expect(readContinuation()).toBeUndefined();
  expect(location.href).not.toContain(ticket);
});

it('resumes the original wallet on a human tap, verifies on return and never starts a new transaction',async()=>{
  ua('iPhone Version/18 Safari/604.1');
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid}
    language="zh-CN" returning continuedWallet={target} />));
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(checkReportPayment).not.toHaveBeenCalled();
  const link = document.querySelector<HTMLAnchorElement>('a[data-btn="open_wallet"]')!;
  expect(link.href).toBe(target);
  document.addEventListener('click', e=>e.preventDefault(), {once:true});
  act(()=>link.click());
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_cashier');
  vi.mocked(checkReportPayment).mockResolvedValue({paid:true,claim_code:'ZX11221'});
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'ZX11221');
  expect(startReportPayment).not.toHaveBeenCalled();
});
