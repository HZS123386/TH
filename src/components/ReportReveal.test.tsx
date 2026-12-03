import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { getSkyPreview } from '../astrology';
import { getBirthChart } from '../birthChart';
import { COPY } from '../language';
import { createReading } from '../reading';
import { deliveryCopy } from '../reportService';
import { ReportReveal } from './ReportReveal';

it.each(['zh-CN', 'th'] as const)('opens only a finished free report in %s', (language) => {
  const birthDate = new Date('1990-06-15T00:00:00Z');
  const chart = getBirthChart(birthDate, null, null);
  const sky = getSkyPreview(birthDate, null, null);
  const reading = createReading({ mode: 'astrology', birthDate, chart, planetId: 'moon', favoriteElement: 'air',
    gender: 'male', relationship: 'married', futureGoals: ['travel'] }, language);
  const copy = COPY[language].reveal;
  const render = (status: 'loading' | 'failed' | 'ready') => renderToStaticMarkup(
    <ReportReveal language={language} reading={reading} sky={sky} chart={chart} gender="male" reportStatus={status}
      highlight="Sample chart highlight" highlightFailed={false} onRetry={() => {}} onContinue={() => {}} />,
  );

  const loading = render('loading');
  expect(loading).toContain(reading.birthLabel);
  expect(loading).toContain(copy.generating);
  expect(loading).not.toContain(copy.continue);
  expect(loading).not.toContain('Sample chart highlight');

  const failed = render('failed');
  expect(failed).toContain(deliveryCopy[language].retry);
  expect(failed).not.toContain(copy.continue);

  const ready = render('ready');
  expect(ready).toContain('Sample chart highlight');
  expect(ready).toContain(copy.continue);
  expect(ready).toContain('aria-expanded="false"');
});
