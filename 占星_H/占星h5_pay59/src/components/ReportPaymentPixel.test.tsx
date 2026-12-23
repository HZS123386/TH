// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://pay59.example.test/zx/"}
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { startCampaign } from '../campaign';
import { prepareReportPayment, startReportPayment } from '../reportService';
import { ReportPayment } from './ReportPayment';

vi.mock('../reportService', () => ({
  prepareReportPayment: vi.fn(), startReportPayment: vi.fn(), checkReportPayment: vi.fn(),
}));

it('fires one checkout from each language’s actual primary pay control before the wallet handoff', async () => {
  vi.useFakeTimers();
  const fbq = vi.fn();
  vi.stubGlobal('fbq', fbq);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('VITE_META_TRACKING', 'true');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const id = '1807094980403513';
  const checkout = ['trackSingle', id, 'InitiateCheckout', {content_name: 'zx_astrology_report', value: 59, currency: 'THB'}];
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  try {
    startCampaign();
    const render = (prepare: boolean) => act(async () => {
      root.render(<StrictMode><ReportPayment key={String(prepare)}
        language={prepare ? 'zh-CN' : 'th'} reportId={prepare ? 'ready-report' : 'waiting-report'}
        offer={{state:'payment_required', price:'฿59', amountMinor:5900, prepare}} onPaid={vi.fn()}/>
      </StrictMode>);
    });
    vi.mocked(prepareReportPayment).mockResolvedValue({redirect_url:'https://tmn.app.link/gncscanb?codeValue=fixture',reuse_seconds:180});
    await render(true);
    expect(fbq.mock.calls).toEqual([
      ['set','autoConfig',false,id], ['init',id], ['trackSingle',id,'PageView'],
    ]);
    fbq.mockClear();
    const link = document.querySelector<HTMLAnchorElement>('a.button--primary')!;
    expect(link.textContent).toContain('用 TrueMoney 支付 ฿59');
    const beforeNavigation = vi.fn((event: MouseEvent) => {
      event.preventDefault();
      return fbq.mock.calls.length;
    });
    document.addEventListener('click', beforeNavigation, {once:true});
    act(() => link.click());
    expect(beforeNavigation).toHaveReturnedWith(1);
    expect(fbq.mock.calls).toEqual([checkout]);
    expect(startReportPayment).not.toHaveBeenCalled();

    fbq.mockClear();
    vi.mocked(startReportPayment).mockRejectedValue(new Error('Offline checkout'));
    await render(false);
    const button = document.querySelector<HTMLButtonElement>('button.button--primary')!;
    expect(button.textContent).toContain('ชำระ ฿59 ผ่าน TrueMoney');
    expect(fbq).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(fbq).toHaveBeenCalledBefore(vi.mocked(startReportPayment));
    await act(async () => button.click());
    expect(startReportPayment).toHaveBeenCalledTimes(2);
    expect(fbq.mock.calls).toEqual([checkout]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
    sessionStorage.clear();
    document.body.replaceChildren();
  }
});
