// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { languageKey } from './Language';
import { App } from './App';
import { lots } from './fortune';
import { parseRecords, type DrawRecord } from './useReadingHistory';
import { fieldsFor } from './report';

const storageKey = 'huangdaxian.draws.v1';
const host = document.createElement('div');
const scroll = HTMLElement.prototype.scrollIntoView;
const entry: DrawRecord = {id:'b'.repeat(32),number:23,topic:'career',question:'适合换工作吗',drawnAt:1700000000000};
const order = {...entry,language:'zh' as const,mode:'live',amount:3200,status:'unpaid',question:'',delivery:'waiting'};
let root: Root;
const entries = () => parseRecords(localStorage.getItem(storageKey));
const find = (key:string) => host.querySelector<HTMLButtonElement>('[data-track="'+key+'"]')!;
async function tap(key:string) {
  await act(async () => {find(key).click();});
}
async function mount() {
  root = createRoot(host);
  await act(async () => {root.render(<StrictMode><App metaBrowser={null}/></StrictMode>);});
}
async function draw() {
  await tap('draw_submit');
  await act(async () => {await vi.advanceTimersByTimeAsync(1100);});
}

beforeEach(() => {
  localStorage.setItem(languageKey, 'zh');
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout','setInterval','clearInterval']});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('matchMedia',() => ({matches:true}));
  vi.stubGlobal('scrollTo',vi.fn());
  HTMLElement.prototype.scrollIntoView = vi.fn();
  history.replaceState(null,'','/');
  host.id='root';
  document.body.append(host);
  vi.stubGlobal('fetch',vi.fn(async (_url:string,init:RequestInit) =>
    Response.json({...order,...JSON.parse(String(init.body))})));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null,'','/');
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('仅出签后建立记录，保存后刷新可回看原问题、签诗和典故，不重复建单', async () => {
  await mount();
  expect(host.querySelector('#saved-readings')?.textContent).toContain('已保存的签文');
  expect(host.querySelector('#recent-readings')?.textContent).toContain('抽签记录');
  expect(entries()).toEqual([]);
  const input = host.querySelector('textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,entry.question);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await draw();
  expect(entries()).toHaveLength(1);
  const [first] = entries();
  const lot = lots.find(l => l.number === first.number)!;
  expect(first.question).toBe(entry.question);
  expect(first.topic).toBe('career');
  expect(host.querySelector('#recent-readings')?.textContent).not.toContain(entry.question);
  await tap('save_lot');
  expect(entries()[0].savedAt).toBeTruthy();
  expect(find('download_lot')).toBeTruthy();
  expect(host.querySelectorAll('#saved-readings li')).toHaveLength(1);
  vi.stubGlobal('fetch',vi.fn(async () => Response.json({...order,id:first.id,number:first.number})));
  act(() => root.unmount());
  await mount();
  expect(fetch).not.toHaveBeenCalled();
  await tap('open_saved_lot');
  expect(host.querySelector('#reading-title')?.textContent).toBe(lot.title);
  expect(host.querySelector('.reading-section')?.textContent).toContain(entry.question);
  await tap('open_guidance');
  expect(host.querySelector<HTMLElement>('#reading-details')?.hidden).toBe(false);
  expect(host.querySelector('#reading-details')?.textContent).toContain('签题与典故');
  expect(entries()).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/orders/check',expect.objectContaining({body:expect.stringContaining(first.id)}));
  await tap('back_to_records');
  expect(document.activeElement).toBe(find('open_saved_lot'));
  await tap('unsave_lot');
  expect(find('open_saved_lot')).toBeNull();
  expect(find('open_draw_record')).toBeTruthy();
  await tap('remove_record');
  await tap('cancel_remove_record');
  expect(entries()).toHaveLength(1);
  await tap('remove_record');
  await tap('confirm_remove_record');
  expect(entries()).toHaveLength(0);
  expect(host.querySelector('#reading-title')).toBeNull();
  expect(host.querySelector('textarea')?.value).toBe('');
});

it('无问题也保留抽签时间，重抽产生不同记录，同签不同问题互不覆盖',async () => {
  localStorage.setItem(storageKey,JSON.stringify([entry,{...entry,id:'c'.repeat(32),question:'第二次问',drawnAt:entry.drawnAt+1}]));
  await mount();
  await draw();
  await tap('draw_again');
  await act(async () => {await vi.advanceTimersByTimeAsync(1100);});
  const records = entries();
  expect(records).toHaveLength(4);
  expect(records.map(item => item.question)).toEqual(['','','第二次问',entry.question]);
  expect(records[0].id).not.toBe(records[1].id);
  expect(host.querySelectorAll('#recent-readings li')).toHaveLength(3);
  await tap('toggle_history_list');
  expect(host.querySelectorAll('#recent-readings li')).toHaveLength(4);
});

it('已付原单须核验后才能打开已有报告，回看和收藏不会发起支付',async () => {
  localStorage.setItem(storageKey,JSON.stringify([entry]));
  const paid = {...order,status:'paid',delivery:'ready',question:entry.question};
  const report = Object.fromEntries(fieldsFor(paid).map(k => [k,'原单解签正文'+k]));
  const fetcher = vi.fn(async (url:string) => url==='/api/orders/check' ? Response.json(paid) :
    Response.json({type:'done',number:entry.number,report}));
  vi.stubGlobal('fetch', fetcher);
  await mount();
  await tap('open_draw_record');
  expect(find('view_report').textContent).toContain('查看完整解签');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await tap('view_report');
  await act(async () => {await vi.advanceTimersByTimeAsync(10); window.dispatchEvent(new Event('hashchange'));});
  expect(host.querySelector('.report-page')?.textContent).toContain('原单解签正文overall');
  const save = host.querySelector<HTMLButtonElement>('.report-page [data-track="save_lot"]')!;
  await act(async () => {save.click();});
  expect(entries()[0].savedAt).toBeTruthy();
  expect(localStorage.getItem(storageKey)).not.toContain('原单解签正文');
  expect(fetcher.mock.calls.map(c => c[0])).toEqual(['/api/orders/check','/api/report']);
});

it('未核对原单时仍能看签文，重试也只查原单',async () => {
  localStorage.setItem(storageKey,JSON.stringify([entry]));
  const fetcher = vi.fn(async (_url:string) => Response.json({error:'order_not_found'},{status:404}));
  vi.stubGlobal('fetch',fetcher);
  await mount();
  await tap('open_draw_record');
  expect(host.querySelector('#reading-title')?.textContent).toBe(lots[22].title);
  expect(find('open_payment')).toBeNull();
  expect(find('retry_order')).toBeNull();
  await tap('check_payment');
  expect(fetcher.mock.calls.map(c => c[0])).toEqual(['/api/orders/check','/api/orders/check']);
});

it('过滤损坏记录和重复 ID，百签全览不计入抽签记录，超过 100 次仍保留已保存签',async () => {
  expect(parseRecords('invalid')).toHaveLength(0);
  const corrupt = [null,{}, {...entry,topic:'constructor'}, {...entry,number:101}, {...entry,drawnAt:0}];
  expect(parseRecords(JSON.stringify(corrupt))).toHaveLength(0);
  const recent = Array.from({length:100},(_,i) => ({...entry,id:i.toString(16).padStart(32,'0'),drawnAt:entry.drawnAt+5+i}));
  localStorage.setItem(storageKey,JSON.stringify([...recent,{...entry,savedAt:entry.drawnAt},entry]));
  history.replaceState(null,'','#/lots/23');
  await mount();
  expect(fetch).not.toHaveBeenCalled();
  expect(entries()).toHaveLength(101);
  await act(async () => {history.replaceState(null,'','/');window.dispatchEvent(new Event('hashchange'));});
  await draw();
  expect(entries()).toHaveLength(101);
  expect(find('open_saved_lot').textContent).toContain(lots[22].title);
});

it.each(['throw','silent'])('内置浏览器拒绝写入时降级至页面内回看并提示下载 · %s', async mode => {
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(this:Storage,key:string,value:string) {
    if (this===localStorage) {
      if (mode === 'silent') return;
      throw new DOMException('blocked');
    }
    original.call(this,key,value);
  });
  await mount();
  await draw();
  await tap('save_lot');
  expect(entries()).toHaveLength(0);
  expect(find('open_saved_lot')).toBeTruthy();
  expect(host.textContent).toContain('记录暂存于当前页面');
  expect(find('download_lot')).toBeTruthy();
});
