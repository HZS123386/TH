// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from './LotDashboard';
import { columns, labels, type Metrics, type Report, type View } from './metrics';

const metrics = Object.fromEntries(Object.keys(labels).map(k => [k, 0])) as Metrics;
const data: Report = {
  summary: {...metrics,visits:5,draws:3,conversion:1/3,revenue:32},
  periods:[{start:'2026-02-01',end:'2026-02-01',...metrics}], events:[], topics:[], lots:[], grades:[], platforms:[],
  sources:[], sourceOptions:['Instagram（INS）','Facebook（FB）','example'], platformOptions:['Instagram'], records:[], count:0, pageSize:20,generated:'2026-02-02',
};
Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});

async function setup(view: View) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const api = vi.fn(async (_path:string, _options:object) => data);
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
test('apply week and source filter and export with same filters without a page limit', async () => {
  const {el,api,close} = await setup('overview');
  const select = el.querySelector<HTMLSelectElement>('.lot-fields select')!;
  const button = (name:string) => Array.from(el.querySelectorAll('button')).find(b => b.textContent === name)!;
  await act(async () => {
    expect(Array.from(select.options, opt => opt.text)).toEqual(['全部来源','Instagram（INS）','Facebook（FB）','example']);
    select.value = 'Instagram（INS）';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(button('导出 Excel').disabled).toBe(true);
  await act(async () => button('按周').click());
  expect(el.textContent).toContain('按周统计');
  expect(el.textContent).toContain('33.33%');
  const search = api.mock.lastCall![0].split('?')[1].split('&page=')[0];
  expect(search).toContain('unit=week');
  expect(new URLSearchParams(search).get('source')).toBe('Instagram（INS）');
  const request = vi.fn(async () => new Response(null,{status:503}));
  vi.stubGlobal('fetch',request);
  await act(async () => button('导出 Excel').click());
  expect(request).toHaveBeenCalledWith('/api/admin/lots/export?' + search,expect.any(Object));
  expect(el.textContent).toContain('导出未完成');
  vi.unstubAllGlobals();
  close();
});
