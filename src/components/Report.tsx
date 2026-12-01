import { BookOpen, MessageCircle, Orbit, Plus, Telescope } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ASTRO_COPY } from '../astrology';
import type { SkyPreview } from '../astrology';
import { COPY } from '../language';
import type { Language } from '../language';
import type { Reading } from '../reading';
import { SkyReadout } from './AstrologySteps';
import { CelestialArtwork } from './CelestialArtwork';
import { ReportActions } from './ReportActions';
import { ReportDetails } from './ReportDetails';

type Props = {
  language: Language;
  reading: Reading;
  sky: SkyPreview;
  onBack: () => void;
  onReset: () => void;
};

export function Report({ language, reading, sky, onBack, onReset }: Props) {
  const [questionOpen, setQuestionOpen] = useState(false);
  const [fullReportOpen, setFullReportOpen] = useState(false);
  const fullContent = useRef<HTMLDivElement>(null);
  const fullContentId = useId();
  const questionId = useId();
  const labels = COPY[language].report;
  const astro = ASTRO_COPY[language];
  const color = reading.color;
  const signature = reading.zodiac.label + ' · ' + reading.element.label;
  const shareText = [
    'LUNAMU · ' + signature,
    reading.focus.label + ' · ' + reading.planet.label,
    reading.question.prompt,
    reading.focusAdvice,
  ].join('\n');
  const insights = [
    ...(reading.relationship ? [{
      id: 'relationship', label: COPY[language].reveal.relationship, title: reading.relationship.label,
      text: reading.relationship.reading,
    }] : []),
    {
      id: 'focus',
      label: reading.favoriteElement ? labels.favoriteElement + ' · ' + reading.focus.label : reading.focus.label,
      title: reading.focus.headline,
      text: reading.focus.reading,
      advice: reading.focusAdvice,
    },
    {
      id: 'planet',
      label: labels.energyPlanet + ' · ' + reading.planet.label,
      title: reading.planet.energy,
      text: reading.planet.reading,
    },
  ];

  useLayoutEffect(() => {
    const content = fullContent.current;
    if (!content) return;
    content.inert = !fullReportOpen;
    if (!fullReportOpen) return;

    const heading = content.querySelector('h2');
    if (!heading) return;
    heading.focus({ preventScroll: true });
    if (heading.getBoundingClientRect().bottom > document.documentElement.clientHeight) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      heading.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }, [fullReportOpen]);

  return <>
    <section className="report route-enter" data-mode={reading.mode} aria-labelledby="page-title">
      <div className="report-intro">
        <p className="eyebrow"><Orbit size={17} /> {labels.eyebrow}</p>
        <h1 id="page-title" tabIndex={-1} className="step-title">
          {labels.titlePrefix}<span className="profile-name">{labels.defaultName}</span>{labels.titleSuffix}
        </h1>
        <div className="reading-meta flex flex-wrap items-center gap-2">
          <span className="reading-chip">{reading.zodiac.label}</span>
          <span className="reading-chip">{reading.element.label}</span>
          {color && <span className="reading-chip">
            <i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color.tint }} aria-hidden="true" />
            {labels.favoriteColor} · {color.label[language]}
          </span>}
          <span className="birth-date">{reading.birthLabel}</span>
        </div>
      </div>

      <article className="report-surface" aria-labelledby="report-reading-title" style={{ '--reading-tint': color?.tint ?? reading.element.tint } as CSSProperties}>
        <div className="grid items-center gap-x-8 gap-y-3 md:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)]">
          <CelestialArtwork language={language} variant="report" zodiacGlyph={reading.zodiac.glyph}
            tint={reading.element.tint} prompt={labels.elementPrompt(reading.element.label)} note={reading.element.message} />
          <div className="min-w-0 space-y-4">
            <header>
              <p className="reading-kicker">{labels.zodiac} · {reading.zodiac.label}</p>
              <h2 id="report-reading-title" className="mt-1 text-[clamp(1.55rem,3.2vw,2.4rem)] leading-tight font-bold text-balance">
                {reading.zodiac.headline}
              </h2>
              <p className="reading-body mt-2">{reading.zodiac.reading}</p>
              {reading.natal && <p className="reading-body mt-2">{reading.natal.reading}</p>}
            </header>
            <dl className="space-y-3.5">
              {insights.map(({ id, label, title, text, advice }) => (
                <div key={id}>
                  <dt className="flex flex-wrap items-baseline gap-x-2">
                    <span className="reading-kicker">{label}</span>
                    <strong>{title}</strong>
                  </dt>
                  <dd className="reading-body mt-1">{text}</dd>
                  {advice && (
                    <dd className="mt-2 border-s-2 border-(--reading-tint) ps-3 text-sm leading-relaxed text-mist">
                      <strong className="me-2 text-cream">{labels.advice}</strong>{advice}
                    </dd>
                  )}
                </div>
              ))}
            </dl>
          </div>
        </div>

        <section className="report-astronomy mt-5 border-t border-white/10 pt-4" aria-labelledby="report-sky-title">
          <h3 id="report-sky-title" className="flex items-center gap-2 font-bold text-[#cde5fd]">
            <Telescope size={19} aria-hidden="true" /> {astro.reportSky}
          </h3>
          <SkyReadout sky={sky} language={language} planet={reading.planet.id} />
          {reading.natal?.rising && <p className="reading-body mt-2 text-sm">{reading.natal.rising}</p>}
        </section>

        <div className="report-question mt-3 border-t border-white/10" data-expanded={questionOpen}>
          <button className="report-question-toggle" type="button" aria-expanded={questionOpen} aria-controls={questionId}
            onClick={() => setQuestionOpen((open) => !open)}>
            <MessageCircle size={19} aria-hidden="true" /> <span>{labels.questionTitle}</span> <Plus size={18} aria-hidden="true" />
          </button>
          <div id={questionId} className="report-question-content" hidden={!questionOpen}>
            <h3 className="mb-1 font-bold">{reading.question.prompt}</h3>
            <p>{reading.question.guidance}</p>
          </div>
        </div>
      </article>

      <div id={fullContentId} ref={fullContent} className="report-full-content flow-root" aria-hidden={fullReportOpen ? undefined : true}>
        <ReportDetails language={language} reading={reading} sky={sky} />
        <ReportActions language={language} backLabel={astro.focusReturn} shareText={shareText} onBack={onBack} onReset={onReset} />
        <p className="report-footnote">{labels.footnote}</p>
      </div>
    </section>
    {!fullReportOpen && (
      <div className="report-preview-footer pointer-events-none flex justify-center">
        <button type="button" className="button button--primary pointer-events-auto w-full max-w-sm"
          aria-controls={fullContentId} onClick={() => setFullReportOpen(true)}>
          <BookOpen size={18} aria-hidden="true" />{labels.viewFull}
        </button>
      </div>
    )}
  </>;
}
