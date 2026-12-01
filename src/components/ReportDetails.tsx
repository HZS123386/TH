import { Plus } from 'lucide-react';
import { useId, useState } from 'react';
import type { CSSProperties } from 'react';
import { COPY } from '../language';
import type { Language } from '../language';
import { FUTURE_GOALS_COPY } from '../futureGoals';
import { getBirthPhase, type SkyPreview } from '../astrology';
import type { FocusId, Reading } from '../reading';

type Props = { language: Language; reading: Reading; sky: SkyPreview };

export function ReportDetails({ language, reading, sky }: Props) {
  const heading = useId();
  const [activeArea, setActiveArea] = useState<FocusId | null>(reading.areas[0].id);
  const labels = COPY[language].report;
  const phase = getBirthPhase(sky, language);
  const plan = [
    { label: labels.plan.observe, context: phase.label + ' · ' + phase.name, text: phase.observation },
    { label: labels.plan.act, text: reading.focus.weekStep, goals: reading.futureGoals },
    { label: labels.plan.review, text: reading.question.weekReview },
  ];

  return (
    <>
      <section className="report-detail-section" aria-labelledby={heading + '-areas'}>
        <h2 className="report-detail-title scroll-mt-4" id={heading + '-areas'} tabIndex={-1}>{labels.areasTitle}</h2>
        <div className="report-areas">
          {reading.areas.map((area) => {
            const open = activeArea === area.id;
            const panelId = heading + '-' + area.id;
            return (
              <div className="report-area" key={area.id} data-expanded={open}
                style={{ '--area-tint': area.tint } as CSSProperties}>
                <h3>
                  <button className="report-area-toggle" type="button" aria-expanded={open} aria-controls={panelId}
                    onClick={() => setActiveArea((current) => current === area.id ? null : area.id)}>
                    <span>
                      <span className="report-area-label">{labels.areaLabels[area.id]}</span>
                      <span className="report-area-headline">{area.headline}</span>
                    </span>
                    <Plus size={20} aria-hidden="true" />
                  </button>
                </h3>
                <div className="report-area-content" id={panelId} hidden={!open}>
                  <p>{area.text}</p>
                  <p className="report-area-advice"><strong>{labels.advice}</strong>{area.advice}</p>
                  {area.goalQuestions.length ? (
                    <ul className="report-area-prompt mt-2 space-y-2">
                      {area.goalQuestions.map((goal) => (
                        <li key={goal.id}><strong className="me-2 text-sm text-gold">{goal.label}</strong>{goal.text}</li>
                      ))}
                    </ul>
                  ) : <p className="report-area-prompt">{area.prompt}</p>}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="report-detail-section" aria-labelledby={heading + '-plan'}>
        <h2 className="report-detail-title" id={heading + '-plan'}>{labels.plan.title}</h2>
        <ol className="report-week-plan">
          {plan.map(({ label, text, goals, context }) => (
            <li key={label}>
              <h3>{label}</h3>
              {context && <span className="mt-1 block text-sm text-cream">{context}</span>}
              {goals?.length ? (
                <dl className="mt-2 space-y-2" aria-label={FUTURE_GOALS_COPY[language].planTitle}>
                  {goals.map((goal) => (
                    <div key={goal.id}>
                      <dt className="text-sm font-semibold">{goal.label}</dt>
                      <dd className="leading-relaxed text-mist">{goal.firstStep}</dd>
                    </div>
                  ))}
                </dl>
              ) : <p>{text}</p>}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
