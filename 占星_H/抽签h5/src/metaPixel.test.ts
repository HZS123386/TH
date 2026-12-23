// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const origin = 'https://fateastra.top';
const pixelId = '907787522417315';
const sdk = 'https://connect.facebook.net/en_US/fbevents.js';
const id = 'a'.repeat(32);

beforeEach(() => {
  vi.resetModules();
  sessionStorage.clear();
  vi.stubGlobal('location', new URL(origin + '/?utm_source=ig&fbclid=click'));
  vi.stubGlobal('fbq', undefined);
  vi.stubGlobal('_fbq', undefined);
});

afterEach(() => {
  document.querySelectorAll('script[src="' + sdk + '"]').forEach(tag => tag.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('单次异步加载，SDK 未就绪时先排队 PageView 和发起结账，金额用泰铢', async () => {
  const { startMetaPixel, trackCheckoutClick } = await import('./metaPixel');
  startMetaPixel();
  startMetaPixel();
  trackCheckoutClick(id, 3200, 'THB');
  trackCheckoutClick(id, 3200, 'THB');
  const scripts = document.querySelectorAll<HTMLScriptElement>('script[src="' + sdk + '"]');
  expect(scripts).toHaveLength(1);
  expect(scripts[0].async).toBe(true);
  expect(window.fbq).toBe(window._fbq);
  expect(window.fbq?.queue).toEqual([
    ['set', 'autoConfig', false, pixelId],
    ['init', pixelId],
    ['trackSingle', pixelId, 'PageView'],
    ['trackSingle', pixelId, 'InitiateCheckout', { value: 32, currency: 'THB', num_items: 1 }],
  ]);
  const ready = vi.fn();
  window.fbq!.callMethod = ready;
  trackCheckoutClick('b'.repeat(32), 4550, 'THB');
  expect(ready).toHaveBeenCalledExactlyOnceWith('trackSingle', pixelId, 'InitiateCheckout',
    { value: 45.5, currency: 'THB', num_items: 1 });
});

it('沿用页面已有的 SDK，同标签页刷新后再次发起原单不重复计数', async () => {
  const fbq = vi.fn();
  vi.stubGlobal('fbq', fbq);
  for (let load = 0; load < 2; load++) {
    vi.resetModules();
    const { startMetaPixel, trackCheckoutClick } = await import('./metaPixel');
    startMetaPixel();
    trackCheckoutClick(id, 3200, 'THB');
  }
  expect(document.querySelector('script[src="' + sdk + '"]')).toBeNull();
  expect(fbq.mock.calls.filter(args => args[2] === 'PageView')).toHaveLength(2);
  expect(fbq.mock.calls.filter(args => args[2] === 'InitiateCheckout')).toHaveLength(1);
  expect(JSON.stringify(fbq.mock.calls)).not.toContain(id);
});

it.each(['http://127.0.0.1:5175/', origin + '/admin/', origin + '/?payment_return=1&id=' + id,
  origin + '/?id=' + id, origin + '/?question=private'])('不从本地、后台或带私密参数的页面发送事件 · %s', async url => {
  vi.stubGlobal('location', new URL(url));
  const { startMetaPixel, trackCheckoutClick } = await import('./metaPixel');
  startMetaPixel();
  trackCheckoutClick(id, 3200, 'THB');
  expect(window.fbq).toBeUndefined();
  expect(document.querySelector('script[src="' + sdk + '"]')).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it.each([{doNotTrack:'1'}, {globalPrivacyControl:true}])('尊重浏览器隐私设置 %j', async settings => {
  vi.stubGlobal('navigator', settings);
  const { startMetaPixel, trackCheckoutClick } = await import('./metaPixel');
  startMetaPixel();
  trackCheckoutClick(id, 3200, 'THB');
  expect(window.fbq).toBeUndefined();
  expect(sessionStorage.length).toBe(0);
});

it('内置浏览器禁用会话存储时仍能防止同一订单重复回传', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  const { trackCheckoutClick } = await import('./metaPixel');
  trackCheckoutClick(id, 3200, 'THB');
  trackCheckoutClick(id, 3200, 'THB');
  expect(window.fbq?.queue.filter(args => args[2] === 'InitiateCheckout')).toHaveLength(1);
});
