import { COLOR_PLANETS } from './colorPlanets';
import { COPY, type Language } from './language';
import { createReading } from './reading';
import type { Answers } from './reportService';

// The staff edition uses the same questionnaire, authored readings and actions as the visible H5.
export function lineReading(input: {
  language: Language; date: string; sunSign: number; phaseName: string; phaseObservation: string; answers: Answers;
}) {
  const { language, answers } = input;
  const labels = COPY[language].report;
  const color = COLOR_PLANETS.find((c) => c.id === answers.color);
  const reading = createReading({ birthDate: new Date(input.date + 'T00:00:00Z'),
    sunSignIndex: input.sunSign, gender: answers.gender, relationship: answers.relationship, futureGoals: answers.goals,
    color, favoriteElement: answers.element }, language);
  return [
    { key: 'lunamu_portrait', title: reading.zodiac.label + ' · ' + reading.zodiac.headline, paragraphs: [
      reading.birthLabel + ' · ' + reading.element.label, reading.zodiac.reading, reading.element.message,
      ...(reading.relationship ? [reading.relationship.label + '\n' + reading.relationship.reading] : []),
      reading.focus.label + ' · ' + reading.focus.headline + '\n' + reading.focus.reading, reading.focusAdvice,
      ...(color && reading.planet ? [color.label[language] + ' · ' + reading.planet.label + '\n' + reading.planet.reading] : []),
    ] },
    { key: 'lunamu_areas', title: labels.areasTitle, paragraphs: reading.areas.map((area) => [
      labels.areaLabels[area.id] + ' · ' + area.headline, area.text, labels.advice + ' · ' + area.advice,
      ...(area.goalQuestions.length ? area.goalQuestions.map((q) => q.label + ' · ' + q.text) : [area.prompt]),
    ].join('\n')) },
    { key: 'lunamu_plan', title: labels.plan.title, paragraphs: [
      labels.plan.observe + ' · ' + input.phaseName + '\n' + input.phaseObservation,
      labels.plan.act + '\n' + reading.futureGoals.map((g) => g.label + ' · ' + g.firstStep).join('\n'),
      labels.plan.review + '\n' + reading.question.weekReview,
    ] },
    { key: 'lunamu_question', title: labels.questionTitle, paragraphs: [reading.question.prompt, reading.question.guidance, labels.footnote] },
  ];
}
