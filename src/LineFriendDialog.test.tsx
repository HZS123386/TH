// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { fixtureWallet, id } from './test/SunlandsFixture';

let root: Root;
const host = document.createElement('div');
const scroll = HTMLElement.prototype.scrollIntoView;
const offer = () => document.querySelector('dialog.line-dialog[open]');
const returnPath = '/?payment_return=1&id=' + id;
const pending = {
  id, mode: 'live', number: 15, topic: 'general', language: 'zh', amount: 3200, question: '',
  status: 'pending', delivery: 'waiting', redirect_url: fixtureWallet(1),
};

beforeEach(() => {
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
  sessionStorage.clear();
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => { root.render(<StrictMode><App metaBrowser={null} /></StrictMode>); });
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
  expect(offer()?.querySelector('img')?.getAttribute('src')).toBe('/assets/line-contact-qr-515aa969.jpg');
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
});

it.each(['刷新', '未核实', '查单失败', '已支付'])('%s时不弹出邀请', async scenario => {
  if (scenario === '刷新') history.replaceState({ sunlandsOrder: id }, '', '/');
  vi.stubGlobal('fetch', async (url: string) => {
    if (scenario === '查单失败' || url === '/api/report') return Response.json({}, { status: 503 });
    return Response.json({ ...pending, status: scenario === '已支付' ? 'paid' : 'pending',
      walletUnpaid: scenario !== '未核实' });
  });
  await mount();
  expect(offer()).toBeNull();
});

it('已打开邀请时确认到账会关闭弹窗并转入报告生成', async () => {
  let paid = false;
  const request = vi.fn(async (url: string) => {
    if (url === '/api/report') return Response.json({}, { status: 503 });
    return Response.json({ ...pending, status: paid ? 'paid' : 'pending', walletUnpaid: !paid });
  });
  vi.stubGlobal('fetch', request);
  await mount();
  expect(offer()).not.toBeNull();
  paid = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(offer()).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/orders/check', '/api/orders/check', '/api/report']);
});
