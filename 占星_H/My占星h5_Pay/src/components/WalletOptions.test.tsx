// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://fatescope.test/zx/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReportPayment } from './ReportPayment';
import { checkReportPayment, prepareReportPayment, RequestError, startReportPayment } from '../reportService';
import { continuationLink, needsBrowser, readContinuation, walletBrowser } from '../wallet';
import { trackPayment, trackUi } from '../campaign';

vi.mock('../reportService', async (original) => ({
  ...await original<typeof import('../reportService')>(),
  startReportPayment: vi.fn(), checkReportPayment: vi.fn(), prepareReportPayment: vi.fn(),
}));
vi.mock('../campaign', () => ({trackPayment:vi.fn(),track:vi.fn(),trackUi:vi.fn()}));

const reportId = 'ZXTest-id01';
const ticket = 'W'.repeat(43);
const target = 'https://tmn.app.link/gncscanb?codeValue=test-only';
const offer = {price:'฿32', state:'payment_required' as const, prepare:false};
const ua = (value:string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(value);
const onPaid = vi.fn();
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('IntersectionObserver',undefined);
  vi.stubGlobal('scrollTo',vi.fn());
  Object.assign(HTMLElement.prototype, {scrollIntoView:vi.fn()});
  history.replaceState({},'', '/zx/?lang=th');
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

it.each(['Android FBAV/22','iPhone Instagram','Android Chrome/131.0'])('opens a prepared native link on the first tap without another payment request in %s', async agent=>{
  ua(agent);
  vi.useFakeTimers();
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
  expect(prepareReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'th',expect.any(AbortSignal),needsBrowser(walletBrowser(agent)));
  expect(trackPayment).not.toHaveBeenCalled();
  const link = document.querySelector<HTMLAnchorElement>('a')!;
  expect(link.href).toBe(target);
  expect(location.href).not.toContain(ticket);
  document.addEventListener('click', e=>{expect(e.defaultPrevented).toBe(false);e.preventDefault();},{once:true});
  act(()=>link.click());
  expect(vi.mocked(trackPayment).mock.calls.map(c=>c[1])).toEqual(['open_payment','open_cashier']);
  expect(startReportPayment).not.toHaveBeenCalled();
  expect(checkReportPayment).not.toHaveBeenCalled();
  expect(trackUi).toHaveBeenCalledWith('wallet_hot');
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(trackUi).toHaveBeenCalledWith('wallet_still_visible');
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(target);
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(checkReportPayment).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role=dialog]')).toBeTruthy();
});

it.each(['life_order_prepare_retry','life_checkout_unavailable','life_checkout_start_failed','life_checkout_channel_link_missing'])(
  'recovers %s once on the free report without a synthetic click', async code=>{
    ua('iPhone Instagram');
    vi.useFakeTimers();
    vi.mocked(prepareReportPayment).mockRejectedValueOnce(new RequestError(503,code));
    await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
    expect(prepareReportPayment).toHaveBeenCalledTimes(1);
    const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(true);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
    expect(prepareReportPayment).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
    expect(prepareReportPayment).toHaveBeenCalledTimes(2);
    expect(document.querySelector<HTMLAnchorElement>('a')?.href).toBe(target);
    expect(trackPayment).not.toHaveBeenCalled();
    expect(startReportPayment).not.toHaveBeenCalled();
    expect(checkReportPayment).not.toHaveBeenCalled();
  });

it('does not wait for backoff or launch a second preparation after a tap', async()=>{
  ua('Android FBAV/22');
  vi.useFakeTimers();
  vi.mocked(prepareReportPayment).mockRejectedValueOnce(new RequestError(503,'life_order_prepare_retry'));
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
  await act(async()=>document.querySelector('button')!.click());
  expect(startReportPayment).toHaveBeenCalledTimes(1);
  await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
  expect(prepareReportPayment).toHaveBeenCalledTimes(1);
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_payment');
});

it.each([[409,'life_order_needs_review',1],[503,'life_order_access_denied',1],[503,'life_checkout_start_failed',2]] as const)(
  'bounds preparation attempts for %s %s', async(status,code,total)=>{
    vi.useFakeTimers();
    vi.mocked(prepareReportPayment).mockRejectedValue(new RequestError(status,code));
    await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
    await act(async()=>{await vi.advanceTimersByTimeAsync(8000);});
    expect(prepareReportPayment).toHaveBeenCalledTimes(total);
    expect(trackPayment).not.toHaveBeenCalled();
  });

it('shares a pending preparation with an early tap and offers a native link if the gesture has ended', async()=>{
  ua('iPhone Instagram');
  let resolve!: (value:Awaited<ReturnType<typeof prepareReportPayment>>)=>void;
  vi.mocked(prepareReportPayment).mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="th"/>));
  act(()=>document.querySelector('button')!.click());
  expect(trackUi).toHaveBeenCalledWith('wallet_wait');
  await act(async()=>resolve({redirect_url:target,ticket,reuse_seconds:180}));
  expect(startReportPayment).not.toHaveBeenCalled();
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(target);
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_payment');
});

it('discards stale prepared URLs and never reopens an order closed by the provider', async()=>{
  ua('Android FBAV/123');
  vi.useFakeTimers();
  vi.mocked(startReportPayment).mockResolvedValueOnce({redirect_url:null,wallet_state:'expired'});
  await act(async()=>root.render(<ReportPayment reportId={reportId} offer={{...offer,prepare:true}} onPaid={onPaid} language="zh-CN"/>));
  // Meta's “支付 TrueMoney” text rule would send an extra InitiateCheckout.
  const label = `使用 TrueMoney 付款 ${offer.price}`;
  expect(document.querySelector('a.button--primary')?.textContent).toBe(label);
  await act(async()=>{await vi.advanceTimersByTimeAsync(180001);});
  expect(document.querySelector('button.button--primary')?.textContent).toBe(label);
  await act(async()=>document.querySelector('button')!.click());
  expect(startReportPayment).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain('订单已关闭');
  expect(document.body.innerHTML).not.toContain(target);
  act(()=>document.querySelector('button')!.click());
  expect(document.querySelector('[data-btn=offer_pay]')).toBeNull();
});

it('does not navigate to an app store or expose owner credentials when Facebook blocks links and clipboard',async()=>{
  ua('Android Chrome/141.0 [FB_IAB/FB4A;FBAV/123]');
  const before = location.href;
  act(()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="th" />));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  expect(startReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'th',expect.any(AbortSignal),true);
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_payment');
  const link = continuationLink(reportId,'th',ticket);
  expect(location.href).toBe(link);
  expect(location.search).not.toContain(ticket);
  expect(document.querySelector('a[data-btn="open_browser"]')?.getAttribute('href')).toContain('package=com.android.chrome');
  expect(document.querySelector('a[data-btn="open_wallet"]')?.getAttribute('href')).toBe(target);
  expect(document.body.innerHTML).not.toMatch(/market:|apps\.apple\.com|play\.google\.com/);
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="copy_transfer"]')!.click());
  expect(document.querySelector('input')?.value).toBe(link);
  expect(link).not.toContain('codeValue');
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="check_payment"]')!.click());
  expect(location.href).toBe(before);
  expect(startReportPayment).toHaveBeenCalledTimes(1);
});

it('keeps a usable copy link when the host refuses to put it in the address and removes it on expiry',async()=>{
  vi.useFakeTimers();
  ua('iPhone Instagram');
  vi.spyOn(history,'replaceState').mockImplementation(()=>{throw Error('unavailable');});
  const original = location.href;
  act(()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN" />));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  expect(location.href).toBe(original);
  expect(document.body.textContent).not.toContain('⋯');
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="copy_transfer"]')!.click());
  expect(document.querySelector('input')?.value).toBe(continuationLink(reportId,'zh-CN',ticket));
  vi.setSystemTime(Date.now()+301000);
  act(()=>{ document.dispatchEvent(new Event('visibilitychange')); });
  expect(document.querySelector('[data-btn="renew_transfer"]')).not.toBeNull();
  expect(document.querySelector('[data-btn="copy_transfer"]')).toBeNull();
  expect(document.body.textContent).toContain('已过期');
  expect(startReportPayment).toHaveBeenCalledTimes(1);
});

it.each([
  ['life_order_needs_review','zh-CN','请勿重复付款'],
  ['life_order_needs_review','th','อย่าชำระซ้ำ'],
  ['life_checkout_start_busy','zh-CN','正在处理中'],
  ['life_checkout_start_busy','th','กำลังดำเนินการ'],
] as const)('shows %s in %s and allows a receipt check without starting another order',async(code,language,warning)=>{
  vi.mocked(startReportPayment).mockRejectedValueOnce(new RequestError(409,code));
  act(()=>root.render(<ReportPayment reportId={reportId} offer={offer} onPaid={onPaid} language={language} />));
  await act(async()=>document.querySelector<HTMLButtonElement>('button')!.click());
  expect(document.body.textContent).toContain(warning);
  expect(document.querySelector<HTMLAnchorElement>('[data-btn="line_add"]')?.hostname).toBe('line.me');
  expect(checkReportPayment).not.toHaveBeenCalled();
  vi.mocked(checkReportPayment).mockResolvedValueOnce({paid:true,claim_code:'Z12345'});
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-btn="check_payment"]')!.click());
  expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'Z12345');
  expect(startReportPayment).toHaveBeenCalledTimes(1);
});

it('offers just the annual gift after an unpaid return and resumes the original report on one tap',async()=>{
  ua('Android Chrome/141.0 [FB_IAB/FB4A;FBAV/123]');
  await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="zh-CN"/>));
  const modal=document.querySelector('[role=dialog]')!;
  expect(modal.textContent).toContain('2027 年运势解读');
  expect(modal.textContent).not.toMatch(/塔罗|领取码|支付成功/);
  expect(modal.textContent).toContain('฿32');
  expect(modal.querySelector('[data-btn=offer_return_line]')?.getAttribute('href')).toBe('https://line.me/R/ti/p/TrGGcMWmuV');
  act(()=>modal.querySelector<HTMLButtonElement>('[data-btn=offer_toggle_qr]')!.click());
  expect(modal.querySelector('[data-btn=offer_return_qr] img')).toBeTruthy();
  expect(vi.mocked(trackUi).mock.calls.filter(([key])=>key.endsWith('_seen') && key.startsWith('offer_')))
    .toEqual([['offer_return_seen']]);
  expect(startReportPayment).not.toHaveBeenCalled();
  await act(async()=>modal.querySelector<HTMLButtonElement>('[data-btn=offer_pay]')!.click());
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(checkReportPayment).toHaveBeenCalledTimes(1);
  expect(startReportPayment).toHaveBeenCalledExactlyOnceWith(reportId,'zh-CN',expect.any(AbortSignal),true);
  expect(trackPayment).toHaveBeenCalledExactlyOnceWith(reportId,'open_payment');
  expect(document.querySelector('a[data-btn=open_wallet]')?.getAttribute('href')).toBe(target);
  act(()=>document.querySelector<HTMLButtonElement>('[data-btn=pay_later]')!.click());
  expect(trackUi).toHaveBeenCalledWith('offer_exit_seen');
});

it('counts only visible openings, keeping manual QR reopens separate from an unpaid return',async()=>{
  let finish!: (result: {paid:false}) => void;
  vi.mocked(checkReportPayment).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(false);
  await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="th"/>));
  hidden.mockReturnValue(true);
  await act(async()=>finish({paid:false}));
  const impressions = () => vi.mocked(trackUi).mock.calls.map(([key])=>key).filter(key=>key.startsWith('offer_') && key.endsWith('_seen'));
  expect(document.querySelector('[role=dialog]')).toBeTruthy();
  expect(impressions()).toEqual([]);
  for (const value of [false,true,false]) {
    hidden.mockReturnValue(value);
    act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  }
  expect(impressions()).toEqual(['offer_return_seen']);
  for(let i=0;i<2;i++){
    act(()=>document.querySelector<HTMLButtonElement>('[data-btn=offer_close]')!.click());
    act(()=>document.querySelector<HTMLButtonElement>('[data-btn=offer_manual]')!.click());
    expect(document.querySelector('[data-btn=offer_qr] img')).toBeTruthy();
  }
  expect(impressions()).toEqual(['offer_return_seen','offer_manual_seen','offer_manual_seen']);
});

it('removes the unpaid gift when the existing background poll confirms a late receipt',async()=>{
  vi.useFakeTimers();
  try {
    await act(async()=>root.render(<ReportPayment returning reportId={reportId} offer={offer} onPaid={onPaid} language="th"/>));
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('2570 (2027)');
    vi.mocked(checkReportPayment).mockResolvedValue({paid:true,claim_code:'Z12345'});
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'Z12345');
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
  vi.mocked(checkReportPayment).mockResolvedValue({paid:true,claim_code:'Z11221'});
  const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  visibility.mockReturnValue('visible');
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(onPaid).toHaveBeenCalledExactlyOnceWith(reportId,'Z11221');
  expect(startReportPayment).not.toHaveBeenCalled();
});
