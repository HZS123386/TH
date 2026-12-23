import { expect, it } from 'vitest';
import { COPY } from './language';
import { lineReading } from './lineReading';
import type { Answers } from './reportService';

const answers: Answers = { gender: 'female', relationship: 'engaged', goals: ['education'], color: 'green', element: 'water' };

it.each(['th', 'zh-CN'] as const)('carries the four life areas and the chosen goal into the %s LINE edition', (language) => {
  const input = { language, date: '1990-06-15', sunSign: 2, phaseName: '☾', phaseObservation: '☽', answers };
  const sections = lineReading(input);
  const current = lineReading({ ...input, answers: { gender: 'female', relationship: 'engaged', goals: ['education'] } });
  expect(current[0].paragraphs).toHaveLength(sections[0].paragraphs.length - 1);
  expect(current[0].paragraphs.join('')).not.toContain(language === 'th' ? 'สีเขียว' : '绿色');
  expect(current[2].paragraphs[1]).toBe(sections[2].paragraphs[1]);
  const areas = sections.find((section) => section.key === 'lunamu_areas')!;
  expect(areas.title).toBe(COPY[language].report.areasTitle);
  expect(areas.paragraphs).toHaveLength(4);
  const plan = sections.find((section) => section.key === 'lunamu_plan')!;
  expect(plan.paragraphs[0]).toContain('☾');
  expect(plan.paragraphs[1]).toContain(language === 'th' ? 'เรียนต่อ' : '继续深造');
  const changed = lineReading({ ...input, answers: { ...answers, goals: ['travel'] } });
  expect(changed.find((section) => section.key === 'lunamu_plan')!.paragraphs[1]).not.toBe(plan.paragraphs[1]);
  expect(sections[sections.length - 1].title).toBe(COPY[language].report.questionTitle);
});
