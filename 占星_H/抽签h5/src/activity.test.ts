// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => ({ok:true})));
  history.replaceState(null,'','/');
  sessionStorage.clear();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.metaBrowser;
});

async function enter(path:string) {
  history.replaceState(null,'',path);
  vi.resetModules();
  const analytics = await import('./activity');
  analytics.startActivity();
  analytics.track('view','home');
  return analytics;
}

it('相同推广链接刷新沿用会话，渠道变化及闲置 30 分钟后新开会话',async () => {
  const first = await enter('/?utm_source=Instagram&utm_campaign=One');
  const same = await enter('/?utm_source=Instagram&utm_campaign=One');
  expect(same.visitId()).toBe(first.visitId());
  const next = await enter('/?utm_source=Facebook%20Ads&utm_campaign=One');
  expect(next.visitId()).not.toBe(first.visitId());
  expect(next.drawAttribution()?.source).toBe('Facebook_Ads');
  const second = next.visitId();
  vi.setSystemTime(Date.now()+1800001);
  next.track('draw_submit','home');
  expect(next.visitId()).not.toBe(second);
  const events = JSON.parse(sessionStorage.getItem('lot-activity')!).batch;
  expect(events.slice(-2).map((e:{action:string})=>e.action)).toEqual(['view','draw_submit']);
});

it('入口环境与出签环境分别记录，iPad 和内置浏览器保留系统',async () => {
  vi.stubGlobal('navigator',{userAgent:'Macintosh',maxTouchPoints:5});
  document.documentElement.dataset.metaBrowser = 'instagram';
  const activity = await enter('/?utm_source=推广');
  expect(activity.drawAttribution()).toEqual({source:'推广',entryPlatform:'instagram.ios',drawPlatform:'instagram.ios'});
  delete document.documentElement.dataset.metaBrowser;
  expect(activity.drawAttribution()?.drawPlatform).toBe('ios');
  expect(activity.drawAttribution()?.entryPlatform).toBe('instagram.ios');
});

it('支付回跳保留来源，后续直接访问不会沿用旧推广渠道',async () => {
  const promoted = await enter('/?utm_source=ig');
  const returned = await enter('/?payment_return=1');
  expect(returned.visitId()).toBe(promoted.visitId());
  const direct = await enter('/');
  expect(direct.visitId()).not.toBe(promoted.visitId());
  expect(direct.drawAttribution()?.source).toBe('');
});

it('选择不跟踪的用户不写入会话或订单渠道',async () => {
  vi.stubGlobal('navigator', { doNotTrack: '1' });
  const activity = await enter('/?utm_source=fb');
  expect(activity.visitId()).toBe('');
  expect(activity.drawAttribution()).toBeUndefined();
  expect(sessionStorage.getItem('lot-activity')).toBeNull();
});
