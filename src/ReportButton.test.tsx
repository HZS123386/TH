// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { readingFor, lots } from './fortune';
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

afterEach(() => {
  history.replaceState(null, '', '/');
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) [FBAN/FBIOS]',
  'Mozilla/5.0 (Linux; Android 15; wv) Instagram',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari',
  'Mozilla/5.0 (Windows NT 10.0)',
])('点击一次即导航到原单 TrueMoney 链接，切回页面仅查单 · %s', async userAgent => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const assign = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { href: window.location.href, search: '', hash: '', assign });
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  const previousScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const calls: string[] = [];
  let id = '';
  const target = fixtureWallet(1);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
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
    } else {
      expect(url).toBe('/api/orders/check');
      expect(body.resumeWallet).toBe(true);
    }
    return Response.json({ ...order, status: 'pending', redirect_url: target, walletUnpaid: body.walletReturn });
  });
  try {
    await act(async () => { root.render(<PaymentTest />); });
    const trigger = container.querySelector<HTMLButtonElement>('button#view-report')!;
    expect(trigger.textContent).toContain('支付 ฿32');
    expect(assign).not.toHaveBeenCalled();
    await act(async () => { trigger.click(); trigger.click(); });
    expect(assign).toHaveBeenCalledExactlyOnceWith(target);
    expect(calls).toEqual(['/api/orders/prepare', '/api/orders/start']);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(calls).toEqual(['/api/orders/prepare', '/api/orders/start', '/api/orders/check']);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(container.querySelector('a#view-report')?.getAttribute('href')).toBe(target);
    expect(container.textContent).not.toMatch(/扫码|二维码|OpenAI|正在自动查询到账状态/);
    expect(container.textContent).toContain('查询支付状态');
    expect(container.querySelector('[data-invite="true"]')).toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(container.querySelector('[data-invite="true"]')).not.toBeNull();
    expect(calls.filter(path => path.endsWith('/start'))).toHaveLength(1);
  } finally {
    await act(async () => { root.unmount(); });
    HTMLElement.prototype.scrollIntoView = previousScroll;
  }
});
