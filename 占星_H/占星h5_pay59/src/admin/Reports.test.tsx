import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import activity from '../activity.json';
import { ASTROLOGY_STEPS } from '../journey';
import { Events, Pages } from './Reports';

it('numbers the six questions and the generation page, hiding unused color controls', () => {
  const pages = renderToStaticMarkup(<Pages data={{ activity_labels: activity, page_metrics: [] }} />);
  const events = renderToStaticMarkup(<Events data={{ activity_labels: activity, events: [] }} />);
  const steps = [...ASTROLOGY_STEPS, 'generating_preview'] as const;
  expect(steps).toHaveLength(7);
  steps.forEach((key, i) => {
    expect(activity.pages[key]).toMatch(new RegExp('^' + (i + 1) + ' · '));
    expect(pages).toContain(activity.pages[key]);
  });
  expect(events).toContain('btn_generate_report');
  expect(pages + events).not.toMatch(/颜色选择|btn_color_/);
});

it('shows historical color records only when the selected period contains them', () => {
  const page = { page: 'sky', people: 1, visits: 1, views: 1, total_ms: 2000, avg_ms: 2000, median_ms: 2000, p90_ms: 2000, exits: 0 };
  const event = { page: 'sky', people: 1, visits: 1, action: 'btn_color_green', events: 1, last_at: 1 };
  const pages = renderToStaticMarkup(<Pages data={{ activity_labels: activity, page_metrics: [page] }} />);
  const events = renderToStaticMarkup(<Events data={{ activity_labels: activity, events: [event] }} />);
  expect(pages).toContain('颜色选择（旧版）');
  expect(events).toContain('btn_color_green');
  expect(events).not.toContain('btn_color_blue');
});
