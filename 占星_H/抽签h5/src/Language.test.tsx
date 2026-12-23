// @vitest-environment jsdom
import * as activity from './activity';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { languageKey } from './Language';
import { lots, readingFor } from './fortune';
import { findLots } from './catalog';
import { gradeName, loadBook, localizeLot } from './localizedLot';
import { fieldsFor, type Language } from './report';
import { publicText } from './reportText';
import { fixtureWallet, id } from './test/SunlandsFixture';

beforeAll(async () => { await Promise.all([loadBook('th'), loadBook('en')]); });

const host = document.createElement('div');
const scroll = HTMLElement.prototype.scrollIntoView;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({toFake: ['Date','setTimeout','clearTimeout','setInterval','clearInterval']});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({matches:true}));
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected request'); }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(path = '/') {
  history.replaceState(null, '', path);
  await act(async () => {root.render(<StrictMode><App metaBrowser={null} /></StrictMode>);});
}
async function switchTo(value: Language, parent = '.site-header') {
  const select = document.querySelector<HTMLSelectElement>(parent + ' select[data-track="switch_language"]')!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  });
}
async function tap(selector: string) {
  await act(async () => {document.querySelector<HTMLElement>(selector)!.click();});
  await act(async () => {await vi.advanceTimersByTimeAsync(5);});
}

it('三种语言的百签、译诗、典故、各项指引和分享内容与签号对应', () => {
  for (const language of ['zh','th','en'] as const) {
    const book = lots.map(lot => localizeLot(lot, language));
    for (const field of [book.map(l => l.title), book.map(l => l.poem.join('')), book.map(l => l.story), book.map(l => l.focus.general)]) {
      expect(new Set(field).size).toBe(100);
    }
    if (language !== 'zh') {
      for (const key of ['career', 'relationship', 'money', 'study'] as const) {
        expect(new Set(book.map(l => l.focus[key])).size, language + ' focus ' + key).toBe(100);
      }
      for (const key of ['career', 'relationship', 'money', 'health'] as const) {
        expect(new Set(book.map(l => l.guidance[key])).size, language + ' guidance ' + key).toBe(100);
      }
    }
    for (const lot of lots) {
      const item = localizeLot(lot, language);
      expect(item.number).toBe(lot.number);
      expect(gradeName(lot.grade, language)).toBeTruthy();
      expect(item.poem).toHaveLength(4);
      expect(item.story.split('\n')).toHaveLength(3);
      for (const part of [item.title, ...item.poem, item.meaning, item.summary, ...item.story.split('\n'),
        ...Object.values(item.focus), ...Object.values(item.guidance)]) {
        expect(part.trim()).toBeTruthy();
        if (language !== 'zh') expect(part).not.toMatch(/[\u3400-\u9fff]/);
        if (language === 'th') expect(part).toMatch(/[ก-๛]/);
      }
      const shared = publicText(readingFor(lot, '仅自己可见', 'auto'), language);
      expect(shared).toContain(item.title);
      expect(shared).not.toContain('仅自己可见');
    }
  }
  expect(findLots('ใบที่ ๔','').map(l=>l.number)).toEqual([4]);
  expect(findLots('NO. 98','').map(l=>l.number)).toEqual([98]);
  expect(findLots('นางแอ่นสอนบิน','')[0].number).toBe(4);
  expect(findLots('swallows teach','')[0].number).toBe(4);
  expect(readingFor(lots[3], 'ควรเปลี่ยนงานไหม', 'auto').topic).toBe('career');
  expect(readingFor(lots[3], 'เราจะแต่งงานกันไหม', 'auto').topic).toBe('relationship');
});

it('默认泰语，指南中可切换并记住语言，切换不清空提问也不发起建单', async () => {
  await mount();
  expect(document.documentElement.lang).toBe('th');
  const input = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'งานใหม่ดีไหม');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await tap('[data-track="open_guide"]');
  await switchTo('en', 'dialog');
  expect(document.querySelector('#guide-title')?.textContent).toBe('How to draw');
  await tap('[data-track="guide_done"]');
  expect(input.value).toBe('งานใหม่ดีไหม');
  expect(document.documentElement.lang).toBe('en');
  expect(localStorage.getItem(languageKey)).toBe('en');
  act(() => root.unmount());
  root = createRoot(host);
  await mount('/#/lots/4');
  expect(host.querySelector('#catalog-title')?.textContent).toMatch(/Swallows/);
  await switchTo('zh');
  expect(host.querySelector('#catalog-title')?.textContent).toBe('燕子教飞');
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(fetch).not.toHaveBeenCalled();
});

it('抽签与首次支付之间切换语言，沿用原签和订单，以点击支付时的语言出报告', async () => {
  const assign = vi.fn();
  vi.stubGlobal('location', { href: window.location.href, hash:'', search:'', assign });
  const request = vi.fn(async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const order = { ...body, amount:3200, mode:'live', delivery:'waiting' };
    if (path === '/api/orders/prepare') return Response.json({...order, status:'unpaid'});
    if (path === '/api/orders/start') return Response.json({...order, status:'pending', redirect_url:fixtureWallet(1)});
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', request);
  await mount();
  await tap('[data-track="draw_submit"]');
  await act(async () => {await vi.advanceTimersByTimeAsync(1100);});
  await switchTo('en');
  await tap('[data-track="open_payment"]');
  expect(request.mock.calls.map(([path])=>path)).toEqual(['/api/orders/prepare', '/api/orders/start']);
  const [prepared, started] = request.mock.calls.map(([,options]) => JSON.parse(String(options.body)));
  expect(prepared.language).toBe('th');
  expect(started).toMatchObject({id:prepared.id, number:prepared.number, language:'en', amount:3200});
  expect(assign).toHaveBeenCalledExactlyOnceWith(fixtureWallet(1));
  expect(host.querySelector('#report-notice')?.textContent).toContain('Payment pending');
});

it('微信无离页时等待服务端核实，三语弹窗可继续同单，关闭后不会重复弹出', async () => {
  const tracking = vi.spyOn(activity, 'track');
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Android 14; wv MicroMessenger/8.0.56');
  const assign = vi.fn();
  vi.stubGlobal('location',{href:window.location.href, hash:'', search:'', assign});
  const link = fixtureWallet(1);
  const browser = link + '&%24uri_redirect_mode=2';
  let number: number;
  let key: string;
  let verified = false;
  const request = vi.fn(async (path:string, options:RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (path === '/api/orders/prepare') {number = body.number; key = body.id;}
    expect(body.id).toBe(key);
    const order = {id:key,number,topic:'general',language:'th',amount:3200,question:'',mode:'live',delivery:'waiting'};
    if (path === '/api/orders/prepare') return Response.json({...order,status:'unpaid'});
    if (path === '/api/orders/start') return Response.json({...order,status:'pending',redirect_url:link});
    expect(path).toBe('/api/orders/check');
    if (!verified) return Response.json({}, {status:502});
    return Response.json({...order,status:'pending',redirect_url:link,walletUnpaid:body.walletNotOpened});
  });
  vi.stubGlobal('fetch',request);
  await mount();
  await tap('[data-track="draw_submit"]');
  await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  await tap('[data-track="open_payment"]');
  expect(assign).toHaveBeenCalledExactlyOnceWith(browser);
  await act(async () => {await vi.advanceTimersByTimeAsync(4100);});
  expect(host.querySelector('#view-report')?.getAttribute('href')).toBe(browser);
  expect(document.querySelector('dialog')).toBeNull();
  expect(JSON.parse(String(request.mock.calls[2][1].body))).toMatchObject({walletNotOpened:true,walletReturn:false});
  verified=true;
  await act(async () => {await vi.advanceTimersByTimeAsync(4100);});
  expect(document.querySelector('dialog')?.textContent).toContain('คัดลอกลิงก์ชำระเงิน');
  await switchTo('en','dialog');
  expect(document.querySelector('dialog')?.textContent).toContain('TrueMoney didn’t open in WeChat?');
  await switchTo('zh','dialog');
  expect(document.querySelector('dialog')?.textContent).toContain('微信里没打开 TrueMoney');
  expect(document.querySelector('dialog [data-track="wallet_browser"]')?.getAttribute('href')).toBe(browser);
  await tap('dialog [data-track="wallet_copy"]');
  expect(document.querySelector<HTMLInputElement>('dialog input')?.value).toBe(browser);
  await tap('dialog [data-track="close_line_offer"]');
  await act(async () => {await vi.advanceTimersByTimeAsync(8100);});
  expect(document.querySelector('dialog')).toBeNull();
  expect(request.mock.calls.filter(([p])=>p==='/api/orders/start')).toHaveLength(1);
  expect(tracking.mock.calls.filter(([action]) => action.startsWith('line_offer_')))
    .toEqual([['line_offer_stayed_shown', 'preview_report', key!]]);
  expect(assign).toHaveBeenCalledTimes(1);
});

it('在待支付弹窗切换语言不收起二维码、不重复下单', async () => {
  const pending = {id, number:4, amount:3200, language:'th', mode:'live', topic:'general', question:'', status:'pending', walletUnpaid:true};
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(pending)));
  await mount('/?payment_return=1&id=' + id);
  await tap('[data-track="toggle_line_qr"]');
  const qr = document.querySelector('#gift-qr img');
  expect(qr).not.toBeNull();
  await switchTo('en','dialog');
  expect(document.querySelector('#gift-qr img')).toBe(qr);
  expect(document.querySelector('#line-offer-title')?.textContent).toBe('A lucky gift for you');
  expect(document.querySelector('dialog')?.textContent).toContain('฿32');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('已付报告与弹窗同步，切换使用原单翻译，返回可直接读缓存，不重复支付', async () => {
  const order = {id, number:4, amount:3200, language:'zh' as const, mode:'live', topic:'general' as const, question:'', status:'paid', delivery:'ready', claimCode:'C13579246'};
  const request = vi.fn(async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    expect(body.id).toBe(id);
    if (path === '/api/orders/check') return Response.json(order);
    expect(path).toBe('/api/report');
    if (body.language === 'th') return Response.json({}, {status:503});
    const language = body.language ?? 'zh';
    const report = Object.fromEntries(fieldsFor({...order, language}).map(key=>[key,(language === 'en' ? 'English reading ' : '中文内容') + key]));
    if (language === 'en') report.englishVerse = 'One\nTwo\nThree\nFour';
    return Response.json({type:'done', number:4, report});
  });
  vi.stubGlobal('fetch', request);
  await mount('/?payment_return=1&id=' + id + '&lang=zh');
  await act(async () => { window.dispatchEvent(new Event('hashchange')); });
  await switchTo('en', 'dialog');
  expect(document.querySelector('dialog')?.textContent).toContain('Payment successful');
  expect(document.querySelector('dialog')?.textContent).toContain('In-depth Q&A');
  expect(document.querySelector('dialog')?.textContent).toContain('Claim code');
  expect(document.querySelector('dialog .gift-code strong')?.textContent).toBe(order.claimCode);
  await act(async () => {await vi.advanceTimersByTimeAsync(200);});
  await tap('dialog [data-track="view_report"]');
  expect(host.querySelector('.report-page')?.textContent).toContain('English reading overall');
  await switchTo('zh','.report-nav');
  expect(host.querySelector('.report-page')?.textContent).toContain('中文内容insight');
  await switchTo('en','.report-nav');
  await act(async () => {await vi.advanceTimersByTimeAsync(200);});
  expect(host.querySelector('.report-page')?.textContent).toContain('English reading insight');
  expect(request.mock.calls.map(([url])=>url)).toEqual(['/api/orders/check','/api/report','/api/report']);
  expect(JSON.parse(String(request.mock.calls[2][1].body))).toEqual({id,language:'en'});
  await switchTo('th','.report-nav');
  await act(async () => {await vi.advanceTimersByTimeAsync(200);});
  expect(host.querySelector('[data-track="retry_translation"]')?.textContent).toBe('ลองแปลอีกครั้ง');
  await tap('.report-sheet [data-track="switch_language"]');
  expect(host.querySelector('.report-page')?.textContent).toContain('中文内容insight');
  expect(request).toHaveBeenCalledTimes(4);
});
