// @vitest-environment jsdom
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from './App';
import { startCampaign } from './campaign';
import { readEntry } from './session';

const remote = vi.hoisted(() => ({ reading: undefined as object | undefined }));
vi.mock('./useRemoteReport', () => ({ useRemoteReport: () => remote }));
vi.mock('./components/CosmicBackground', () => ({ CosmicBackground: () => null }));
vi.mock('./components/RelationshipBookReading', () => ({
  RelationshipBookReading: ({ children }: {children: ReactNode}) => <article>{children}</article>,
}));

it('waits for a visible paid book and separates progress, book and QR clicks across a wallet return', () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const request = vi.fn().mockResolvedValue({ok: true});
  vi.stubGlobal('fetch', request);
  history.replaceState({}, '', '/zx/?payment_return=1&id=ZXtest-12345');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const render = () => act(() => root.render(<StrictMode><App /></StrictMode>));
  const events = () => readEntry<{events:{action:string;page:string;page_view_id:string}[]}>('lunamu-outbox')!.events;
  const hits = (page: string, action: string) => events().filter(e => e.page === page && e.action === action);
  const tap = (name: string) => {
    const link = document.querySelector<HTMLAnchorElement>('[data-btn="' + name + '"]')!;
    document.addEventListener('click', e => e.preventDefault(), {once: true});
    act(() => { link.dispatchEvent(new MouseEvent('click', {ctrlKey: true, bubbles: true, cancelable: true})); });
  };
  try {
    startCampaign();
    render();
    expect(hits('report_loading','wallet_return')).toHaveLength(1);
    const paid = {id:'ZXtest-12345', payment:{state:'paid'}, claim:'ZX12345', generation:{percent:75,state:'generating'}};
    remote.reading = {...paid, generation:{percent:75,state:'failed'}};
    render();
    expect(hits('generating_full','payment_result')).toHaveLength(1);
    expect(document.querySelector('[role=dialog]')).toBeNull();
    tap('line_add');
    expect(hits('generating_full','click_line')).toHaveLength(1);
    expect(hits('full_report','click_line')).toHaveLength(0);
    hidden.mockReturnValue(true);
    state.mockReturnValue('hidden');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    remote.reading = {...paid,full:[{}],bookReport:{input:{profile:{language:'th'}},natal:{book:{labels:{contents:'Index'}}}}};
    render();
    act(() => { vi.advanceTimersByTime(600); });
    expect(hits('full_report','report_ready')).toHaveLength(0);
    expect(hits('paid_gift','paid_gift_seen')).toHaveLength(0);
    hidden.mockReturnValue(false);
    state.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    render();
    const gift = document.querySelector('[role=dialog]')!;
    expect(gift.textContent).toContain('เปิดไพ่ทาโรต์');
    expect(gift.textContent).toContain('2027');
    expect(gift.textContent).toContain(paid.claim);
    tap('paid_gift_toggle_qr');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(hits('paid_gift','paid_gift_seen')).toHaveLength(1);
    expect(hits('preview_report','offer_seen')).toHaveLength(0);
    expect(hits('full_report','report_ready')).toHaveLength(0);
    expect(hits('full_report','view')).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(18000); });
    tap('paid_gift_line');
    expect(hits('paid_gift','btn_paid_gift_line')).toHaveLength(1);
    tap('paid_gift_view');
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(hits('full_report','report_ready')).toHaveLength(1);
    tap('line_add');
    tap('line_qr');
    expect(hits('full_report','btn_line_add')).toHaveLength(1);
    expect(hits('full_report','btn_line_qr')).toHaveLength(1);
    expect(hits('full_report','click_line')).toHaveLength(2);
    expect(hits('paid_gift','click_line')).toHaveLength(1);
    expect(hits('full_report','report_ready')[0]).toMatchObject({visible_ms:0});
    expect(hits('paid_gift','view')[0].page_view_id).not.toBe(hits('full_report','report_ready')[0].page_view_id);
    expect(new Set(events().filter(e => e.page === 'full_report').map(e => e.page_view_id)).size).toBe(1);
    expect(JSON.stringify(events())).not.toContain(paid.claim);
  } finally {
    act(() => root.unmount());
    history.replaceState({}, '', '/');
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
