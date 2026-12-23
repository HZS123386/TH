// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trackUi } from '../campaign';
import { loadRegions, loadUsRegions } from '../regions';
import { OriginStep } from './AstrologySteps';

// Keep the built-in picks available while both network requests are outstanding.
vi.mock('../campaign', () => ({ trackUi: vi.fn() }));

vi.mock('../regions', async (original) => ({
  ...await original<typeof import('../regions')>(),
  loadRegions: vi.fn(() => new Promise<void>(() => {})),
  loadUsRegions: vi.fn(() => new Promise<void>(() => {})),
}));

let root: Root;
let field: HTMLInputElement;
let step: HTMLElement;
let next: HTMLButtonElement;
let viewport: EventTarget & { height: number; scale: number; offsetTop: number };
const submit = vi.fn();
const result = () => document.querySelector<HTMLButtonElement>('[data-region-id="bangkok"]');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerHeight', 760);
  viewport = Object.assign(new EventTarget(), { height: 760, scale: 1, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(<OriginStep language="th" value={undefined} onCity={submit} onBack={() => {}} />));
  field = container.querySelector('input')!;
  step = container.querySelector('.astro-origin-step')!;
  next = container.querySelector('.astro-origin-footer .button--primary')!;
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function typeCity(value = 'กรุงเทพ') {
  act(() => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function touch(type: string, y: number) {
  const finger = { clientX: 85, clientY: y };
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches: type === 'touchend' ? [] : [finger], changedTouches: [finger],
  });
  act(() => { result()!.dispatchEvent(event); });
  return event;
}

it('shows Bangkok before loading finishes and keeps it selectable after keyboard dismissal', () => {
  expect(loadRegions).toHaveBeenCalledWith(expect.any(Function), { includeUS: false });
  typeCity();
  expect(result()?.textContent).toContain('กรุงเทพมหานคร');
  expect(document.querySelector('.astro-catalog-status')).toBeNull();
  act(() => field.blur());
  expect(next.disabled).toBe(true);
  act(() => result()!.click());
  expect(field.value).toBe('ไทย · กรุงเทพมหานคร');
  expect(next.disabled).toBe(false);
  expect(result()).toBeNull();
  act(() => next.click());
  expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'bangkok', zone: 'Asia/Bangkok' }));
  expect(loadUsRegions).not.toHaveBeenCalled();
});

it('does not fetch the US directory while a Bangkok match is visible unless requested', async () => {
  typeCity();
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1500); });
  expect(loadUsRegions).not.toHaveBeenCalled();
  act(()=>document.querySelector<HTMLButtonElement>('[data-btn=city_us]')!.click());
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1); });
  expect(loadUsRegions).toHaveBeenCalledOnce();
});

it('selects on a mobile tap even if the input blurs before touchend and click never fires', () => {
  typeCity();
  touch('touchstart', 260);
  act(() => field.blur());
  expect(touch('touchend', 263).defaultPrevented).toBe(true);
  expect(vi.mocked(trackUi).mock.calls).toEqual([['city_search'], ['btn_city_select']]);
  expect(field.value).toContain('กรุงเทพมหานคร');
  expect(next.disabled).toBe(false);
  expect(submit).not.toHaveBeenCalled();
});

it('does not select a city on a swipe, scrolling or an interrupted gesture', () => {
  typeCity();
  touch('touchstart', 250);
  touch('touchmove', 181);
  touch('touchend', 250);
  touch('touchstart', 250);
  document.querySelector('.astro-city-options')!.dispatchEvent(new Event('scroll'));
  touch('touchend', 250);
  touch('touchstart', 250);
  touch('touchcancel', 250);
  touch('touchend', 250);
  expect(field.value).toBe('กรุงเทพ');
  expect(result()).not.toBeNull();
  expect(next.disabled).toBe(true);
});

it('respects IME composition and leaves results open on Done until Escape or a selection', () => {
  typeCity();
  const key = (key: string, isComposing = false) => act(() => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, isComposing }));
  });
  key('Enter', true);
  expect(document.activeElement).toBe(field);
  key('Enter');
  expect(document.activeElement).not.toBe(field);
  expect(result()).not.toBeNull();
  act(() => field.focus());
  key('Escape');
  expect(result()).toBeNull();
});

it.each(['visual', 'layout'])('makes room for results before typing when the %s viewport shrinks', mode => {
  let top = 335;
  vi.spyOn(field, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, top, 340, 51));
  vi.spyOn(window, 'scrollBy').mockImplementation((_x, y) => { top -= y ?? 0; });
  act(() => field.focus());
  viewport.height = 365;
  if (mode === 'layout') vi.stubGlobal('innerHeight', 365);
  viewport.dispatchEvent(new Event('resize'));
  act(() => vi.advanceTimersToNextFrame());
  expect(step.hasAttribute('data-city-keyboard')).toBe(true);
  expect(top + 51 + 160).toBeLessThan(viewport.height);
  typeCity();
  viewport.height = 760;
  vi.stubGlobal('innerHeight', 760);
  viewport.dispatchEvent(new Event('resize'));
  act(() => vi.advanceTimersToNextFrame());
  expect(step.hasAttribute('data-city-keyboard')).toBe(false);
  expect(result()).not.toBeNull();
});
