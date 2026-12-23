// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from './LotDashboard';
import { columns, labels, type Metrics, type Report, type View } from './metrics';

const metrics = Object.fromEntries(Object.keys(labels).map(k => [k, 0])) as Metrics;
const data: Report = {
  summary: {...metrics,visits:5,draws:3,conversion:1/3,revenue:32}, alerts:[],
  periods:[{start:'2026-02-01',end:'2026-02-01',...metrics}], events:[], topics:[], lots:[], grades:[], platforms:[],
  sources:[], sourceOptions:['Instagram（INS）','Facebook（FB）','example'], platformOptions:['Instagram'], systems:[], systemOptions:['iOS','Android'], records:[], count:0, pageSize:20,generated:'2026-02-02',
};
Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});

async function setup(view: View, report: Report = data) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const api = vi.fn(async (_path:string, _options:object) => report);
  let dispose: () => void;
  await act(async () => {
    dispose = mount(el, {view, api, updated:vi.fn(),expired:vi.fn()});
  });
  return {el,api, close: () => {act(() => dispose()); el.remove();}};
}
test.each(Object.keys(columns) as View[])('mount %s in the admin workspace',async view => {
  const {el,api,close} = await setup(view);
  expect(api).toHaveBeenCalledWith(expect.stringContaining('view=' + view),{project:'lots'});
  expect(el.querySelectorAll('.lot-cards > section')).toHaveLength(4);
  expect(el.querySelector('.lot-plot')).toBeTruthy();
  expect(el.textContent).toContain('按日统计');
  close();
});
test('LINE 展示按场景显示在指标卡、趋势、渠道和分日表中', async () => {
  const summary = {...metrics, offers:9, returnOffers:4, paidOffers:3, stayedOffers:1, reopenedOffers:1, lineClicks:2};
  const {el,close} = await setup('line', {...data,summary,
    periods:[{...data.periods[0], ...summary}], sources:[{name:'Facebook（FB）', ...summary}]});
  expect(Array.from(el.querySelectorAll('.lot-cards strong'), node => node.textContent)).toEqual(['9','4','3','2']);
  expect(el.querySelector('.lot-bars')?.textContent).toContain('手动重看弹窗');
  const trend = el.querySelector<HTMLSelectElement>('select[aria-label="趋势指标"]')!;
  for (const metric of ['returnOffers','paidOffers'] as const) {
    await act(async () => {
      trend.value = metric;
      trend.dispatchEvent(new Event('change',{bubbles:true}));
    });
    expect(el.querySelector('.lot-readout b')?.textContent).toContain(labels[metric] + '　' + summary[metric]);
    for (const title of ['渠道表现','按日统计']) {
      const table = el.querySelector<HTMLTableElement>('[aria-label="' + title + '"] table')!;
      const col = Array.from(table.rows[0].cells).findIndex(cell => cell.textContent === labels[metric]);
      expect(col).toBeGreaterThan(0);
      expect(table.rows[table.rows.length-1].cells[col].textContent).toBe(String(summary[metric]));
    }
  }
  close();
});

test('apply week and source filter and export with same filters without a page limit', async () => {
  const {el,api,close} = await setup('overview');
  const select = el.querySelector<HTMLSelectElement>('.lot-fields select')!;
  const button = (name:string) => Array.from(el.querySelectorAll('button')).find(b => b.textContent === name)!;
  await act(async () => {
    expect(Array.from(select.options, opt => opt.text)).toEqual(['全部来源','Instagram（INS）','Facebook（FB）','example']);
    select.value = 'Instagram（INS）';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  const system = el.querySelectorAll<HTMLSelectElement>('.lot-fields select')[2];
  await act(async () => {
    system.value='iOS';
    system.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(button('导出 Excel').disabled).toBe(true);
  await act(async () => button('按周').click());
  expect(el.textContent).toContain('按周统计');
  expect(el.textContent).toContain('33.33%');
  const search = api.mock.lastCall![0].split('?')[1].split('&page=')[0];
  expect(search).toContain('unit=week');
  expect(new URLSearchParams(search).get('source')).toBe('Instagram（INS）');
  expect(new URLSearchParams(search).get('system')).toBe('iOS');
  const request = vi.fn(async () => new Response(null,{status:503}));
  vi.stubGlobal('fetch',request);
  await act(async () => button('导出 Excel').click());
  expect(request).toHaveBeenCalledWith('/api/admin/lots/export?' + search,expect.any(Object));
  expect(el.textContent).toContain('导出未完成');
  vi.unstubAllGlobals();
  close();
});

test('zero conversion is data, not an empty interval',async () => {
  const {el,close}=await setup('sources');
  const trend=el.querySelector<HTMLSelectElement>('select[aria-label="趋势指标"]')!;
  await act(async () => {
    trend.value='conversion';
    trend.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(el.querySelector('.lot-readout')?.textContent).toContain('0.00%');
  expect(el.querySelector('.lot-quiet')).toBeNull();
  close();
});
