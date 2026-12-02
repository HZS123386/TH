import { ArrowLeft, BookOpen, MessageCircle, Orbit, Plus, Telescope } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ASTRO_COPY } from '../astrology';
import type { SkyPreview } from '../astrology';
import { COPY } from '../language';
import type { Language } from '../language';
import type { Reading } from '../reading';
import { track, trackReport } from '../campaign';
import lineQr from '../assets/line-contact.jpg';
import { deliveryCopy, LINE_CONTACT } from '../reportService';
import type { useRemoteReport } from '../useRemoteReport';
import { SkyReadout } from './AstrologySteps';
import { CelestialArtwork } from './CelestialArtwork';
import { ReportActions } from './ReportActions';
import { ReportDetails } from './ReportDetails';

type Props = {
  language: Language;
  reading: Reading;
  sky: SkyPreview;
  remote: ReturnType<typeof useRemoteReport>;
  onBack: () => void;
  onReset: () => void;
};

export function Report({ language, reading, sky, remote, onBack, onReset }: Props) {
  const [questionOpen, setQuestionOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'select'>('copy');
  const online = remote.reading;
  const portrait = online?.portrait;
  const brief = !online || online.brief;
  const fullReportOpen = !!online?.full;
  const delivery = deliveryCopy[language];
  const fullContent = useRef<HTMLDivElement>(null);
  const fullContentId = useId();
  const questionId = useId();
  const labels = COPY[language].report;
  const astro = ASTRO_COPY[language];
  const color = reading.color;
  const signature = reading.zodiac.label + ' · ' + reading.element.label;
  const question = online?.headings.question ?? reading.question.prompt;
  const advice = online?.passages.element_advice ?? reading.focusAdvice;
  const shareText = [
    'LUNAMU · ' + signature,
    ...(portrait ? [portrait.title] : []),
    reading.focus.label + ' · ' + reading.planet.label,
    question,
    advice,
  ].join('\n');
  const insights: { id: string; label: string; title: string; text: string; advice?: string; placement?: string | false }[] = brief
    ? online ? [{ id: 'current_focus', label: delivery.currentFocus, title: online.headings.current_focus, text: online.passages.current_focus }] : []
    : [
    ...(reading.relationship ? [{
      id: 'relationship', label: portrait ? COPY[language].reveal.relationship + ' · ' + reading.relationship.label : COPY[language].reveal.relationship,
      title: portrait ? online.headings.relationship : reading.relationship.label,
      text: portrait ? online.passages.relationship : reading.relationship.reading, placement: !portrait && online?.passages.relationship,
    }] : []),
    {
      id: 'focus',
      label: reading.favoriteElement ? labels.favoriteElement + ' · ' + reading.focus.label : reading.focus.label,
      title: portrait ? online.headings.element : reading.focus.headline,
      text: portrait ? online.passages.element : reading.focus.reading, placement: !portrait && online?.passages.element,
      advice,
    },
    {
      id: 'planet',
      label: labels.energyPlanet + ' · ' + reading.planet.label,
      title: portrait ? online.headings.color : reading.planet.energy,
      text: portrait ? online.passages.color : reading.planet.reading, placement: !portrait && online?.passages.color,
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

  function contact() {
    if (!online) return;
    track('preview_report', 'click_line');
    trackReport(online.id, 'line_contact');
  }

  async function copyClaim() {
    if (!online) return;
    try { await navigator.clipboard.writeText(online.claim); setCopyStatus('copied'); }
    catch { setCopyStatus('select'); }
  }

  return <>
    <section className="report route-enter" data-mode={reading.mode} aria-labelledby="page-title">
      <div className="report-intro">
        <div className="flex items-center justify-between gap-3">
          <p className="eyebrow"><Orbit size={17} /> {labels.eyebrow}</p>
          <button type="button" className="button button--quiet shrink-0 whitespace-nowrap text-sm"
            onClick={onBack} title={astro.focusReturn}>
            <ArrowLeft size={16} aria-hidden="true" /> {COPY[language].back}
          </button>
        </div>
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
          <CelestialArtwork language={language} variant="report" zodiacGlyph={reading.zodiac.glyph} tint={reading.element.tint}
            prompt={brief ? COPY[language].reveal.guide : labels.elementPrompt(reading.element.label)}
            note={brief ? online?.highlight : online?.passages.element_note ?? reading.element.message} />
          <div className="min-w-0 space-y-4">
            {portrait?.lead && <p className="reading-body font-medium text-cream">{portrait.lead}</p>}
            <header>
              <p className="reading-kicker">{brief ? delivery.chartSignal : labels.zodiac + ' · ' + reading.zodiac.label}</p>
              <h2 id="report-reading-title" className="mt-1 text-[clamp(1.55rem,3.2vw,2.4rem)] leading-tight font-bold text-balance">
                {portrait?.title ?? reading.zodiac.headline}
              </h2>
              <p className="reading-body mt-2">{online ? portrait?.text ?? reading.zodiac.reading : remote.failed ? delivery.failed : delivery.loading}</p>
              {!brief && online?.highlight && <p className="mt-3 border-s-2 border-(--reading-tint) ps-3 font-medium text-cream">{online.highlight}</p>}
              {remote.highlightFailed && <button type="button" className="mt-2 text-sm underline" onClick={remote.retry}>{COPY[language].reveal.retryGuide}</button>}
              {online && !portrait && reading.natal && <p className="reading-body mt-2">{reading.natal.reading}</p>}
              {!portrait && online && <p className="reading-body mt-2">{online.overview}</p>}
            </header>
            <dl className="space-y-3.5">
              {insights.map(({ id, label, title, text, advice, placement }) => (
                <div key={id}>
                  <dt className="flex flex-wrap items-baseline gap-x-2">
                    <span className="reading-kicker">{label}</span>
                    <strong>{title}</strong>
                  </dt>
                  <dd className="reading-body mt-1">{text}</dd>
                  {placement && <dd className="reading-body mt-1">{placement}</dd>}
                  {advice && (
                    <dd className="mt-2 border-s-2 border-(--reading-tint) ps-3 text-sm leading-relaxed text-mist">
                      <strong className="me-2 text-cream">{labels.advice}</strong>{advice}
                    </dd>
                  )}
                </div>
              ))}
              {online?.passages.timing && <div>
                <dt><strong>{online.headings.timing}</strong></dt>
                <dd className="reading-body mt-1">{online.passages.timing}</dd>
              </div>}
            </dl>
          </div>
        </div>

        {!brief && <section className="report-astronomy mt-5 border-t border-white/10 pt-4" aria-labelledby="report-sky-title">
          <h3 id="report-sky-title" className="flex items-center gap-2 font-bold text-[#cde5fd]">
            <Telescope size={19} aria-hidden="true" /> {astro.reportSky}
          </h3>
          <SkyReadout sky={sky} language={language} planet={reading.planet.id} />
          {portrait && online.overview && <p className="reading-body mt-2 text-sm">{online.overview}</p>}
          {online && Object.entries(online.passages).filter(([key]) => key.startsWith('lens_')).map(([key, text]) =>
            <p key={key} className="reading-body mt-2 text-sm">{text}</p>)}
          {reading.natal?.rising && <p className="reading-body mt-2 text-sm">{online?.passages.rising ?? reading.natal.rising}</p>}
        </section>}

        {!brief && <div className="report-question mt-3 border-t border-white/10" data-expanded={questionOpen}>
          <button className="report-question-toggle" type="button" aria-expanded={questionOpen} aria-controls={questionId}
            onClick={() => setQuestionOpen((open) => !open)}>
            <MessageCircle size={19} aria-hidden="true" /> <span>{labels.questionTitle}</span> <Plus size={18} aria-hidden="true" />
          </button>
          <div id={questionId} className="report-question-content" hidden={!questionOpen}>
            <h3 className="mb-1 font-bold">{question}</h3>
            <p>{online?.passages.question ?? reading.question.guidance}</p>
            {reading.futureGoals.map((goal) => online?.passages['goal_' + goal.id] &&
              <p key={goal.id} className="mt-2"><strong>{goal.label}</strong> · {online.passages['goal_' + goal.id]}</p>)}
          </div>
        </div>}
      </article>

      <div id={fullContentId} ref={fullContent} className="report-full-content flow-root" aria-hidden={fullReportOpen ? undefined : true}>
        <fieldset disabled={!fullReportOpen} className="min-w-0">
          <ReportDetails language={language} reading={reading} sky={sky}
            generated={online?.full?.find((section) => section.key === 'planet_details')?.lunamu_detail} />
          {online?.full?.filter((section) => section.key === 'planet_details').map((section) =>
            <section key={section.key} className="report-detail-section">
              <h2 className="report-detail-title">{section.title}</h2>
              {section.paragraphs.slice(0, section.planet_paragraph_count).map((text, index) =>
                <p key={index} className="reading-body mt-2 whitespace-pre-line">{text}</p>)}
            </section>)}
          <ReportActions language={language} backLabel={astro.focusReturn} shareText={shareText} onBack={onBack} onReset={onReset} />
          <p className="report-footnote">{labels.footnote}</p>
        </fieldset>
      </div>
    </section>
    {!fullReportOpen && (
      <div className="report-preview-footer pointer-events-none flex flex-col items-center gap-1.5">
        {online ? <>
          <div className="pointer-events-auto flex items-center gap-2 text-sm text-cream">
            <span>{delivery.claim}</span><strong className="select-all font-display">{online.claim}</strong>
            <button className="text-gold underline" type="button" onClick={copyClaim} aria-live="polite">{delivery[copyStatus]}</button>
            <details onToggle={(e) => { if (e.currentTarget.open) track('preview_report', 'line_qr_shown'); }}>
              <summary className="cursor-pointer text-gold">{delivery.qr}</summary>
              <div className="absolute inset-x-0 bottom-full mx-auto w-48 rounded-xl bg-ink p-2 text-center">
                <img src={lineQr} width="232" height="232" alt={delivery.qr} className="mx-auto w-full rounded-lg" />
                <p className="mt-1 text-xs">{delivery.scan}</p>
              </div>
            </details>
          </div>
          <a className="button button--primary pointer-events-auto w-full max-w-sm" href={LINE_CONTACT} onClick={contact}>
            <BookOpen size={18} aria-hidden="true" />{labels.viewFull}
          </a>
        </> : <>
          <p role="status" className="text-center text-sm text-mist">{remote.failed ? delivery.failed : delivery.loading}</p>
          <button type="button" disabled={!remote.failed} className="button button--primary pointer-events-auto w-full max-w-sm"
            onClick={() => { track('generating_preview', 'retry_generation'); remote.retry(); }}>
            <BookOpen size={18} aria-hidden="true" />{remote.failed ? delivery.retry : labels.viewFull}
          </button>
        </>}
      </div>
    )}
  </>;
}
