import { ArrowRight, CalendarDays, ChevronDown, CircleDashed, Crosshair, Eclipse, Heart, MapPin, Orbit, Sparkles, Stars, Telescope } from 'lucide-react';
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { observeMedia } from '../browser';
import { astrologerPortrait } from '../artwork';
import { ASTRO_COPY, formatBirthTime, getRegionPath, type SkyPreview } from '../astrology';
import type { BirthChartSnapshot } from '../birthChart';
import { BIRTH_CHART_COPY } from '../birthChartCopy';
import { COPY, type GenderId, type Language } from '../language';
import { getZodiacByIndex, type Reading } from '../reading';
import { deliveryCopy } from '../reportService';
import { ZodiacEmblem } from './ZodiacEmblem';
import './ReportReveal.css';

const BEATS = {
  birth: 240, place: 780, relationship: 1300, goals: 1820,
  fold: 2650, moon: 2900, sun: 3370, ascendant: 3840, message: 4230, ready: 4900,
} as const;
const PLACEMENTS = ['moon', 'sun', 'ascendant'] as const;
const MOTION_QUERY = '(prefers-reduced-motion: reduce)';

type Props = {
  language: Language;
  reading: Reading;
  sky: SkyPreview;
  chart: BirthChartSnapshot;
  gender: GenderId;
  highlight?: string;
  highlightFailed: boolean;
  onRetry: () => void;
  reportStatus: 'loading' | 'failed' | 'ready';
  onContinue: () => void;
};

function ZodiacPortrait({ glyph, lit }: { glyph: string; lit: boolean }) {
  return (
    <div className="folio-portrait" data-lit={lit} aria-hidden="true">
      <svg className="folio-dial" viewBox="0 0 180 180" fill="none">
        <circle className="folio-dial-orbit" cx="90" cy="90" r="80" />
        <circle cx="90" cy="90" r="74" strokeOpacity=".65" strokeDasharray="1 6.75" strokeWidth="2.5" />
        <circle cx="90" cy="90" r="69" strokeOpacity=".3" />
        <path d="M90 2l3 7-3 7-3-7z M90 164l3 7-3 7-3-7z M2 90l7-3 7 3-7 3z M164 90l7-3 7 3-7 3z" fill="currentColor" stroke="none" />
        <circle cx="33.4" cy="33.4" r="2" fill="currentColor" />
        <circle cx="146.6" cy="146.6" r="2" fill="currentColor" />
      </svg>
      <div className="folio-zodiac"><ZodiacEmblem glyph={glyph} /></div>
      <span className="folio-birthlight" />
    </div>
  );
}

export function ReportReveal({ language, reading, sky, chart, gender, reportStatus, highlight, highlightFailed, onRetry, onContinue }: Props) {
  const copy = COPY[language].reveal;
  const chartCopy = BIRTH_CHART_COPY[language];
  const detailsId = useId();
  const [elapsed, setElapsed] = useState<number>(() => window.matchMedia(MOTION_QUERY).matches ? BEATS.ready : 0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const ready = elapsed >= BEATS.ready;
  const showingSigns = elapsed >= BEATS.moon;
  const showDetails = elapsed < BEATS.fold || detailsOpen;
  const showGuide = elapsed >= BEATS.message;

  useEffect(() => {
    if (ready) return;
    const preference = window.matchMedia(MOTION_QUERY);
    const finish = () => setElapsed(BEATS.ready);
    if (preference.matches) {
      finish();
      return;
    }
    const onMotionChange = (event: MediaQueryListEvent) => { if (event.matches) finish(); };
    const stopObserving = observeMedia(preference, onMotionChange);
    const timers = Object.values(BEATS).map((at) => window.setTimeout(() => {
      setElapsed((previous) => Math.max(previous, at));
    }, at));
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      stopObserving();
    };
  }, [ready]);

  const birthTime = sky.time == null ? ASTRO_COPY[language].noTime : formatBirthTime(sky.time);
  const birthplace = sky.city ? [getRegionPath(sky.city, language), sky.city.name[language]].join(' · ') : ASTRO_COPY[language].noCity;
  const details = [
    { key: 'birth', label: copy.birth, value: reading.birthLabel + ' · ' + birthTime, Icon: CalendarDays },
    { key: 'place', label: copy.place, value: birthplace, Icon: MapPin },
    ...(reading.relationship ? [{ key: 'relationship' as const, label: copy.relationship, value: reading.relationship.label, Icon: Heart }] : []),
    { key: 'goals', label: copy.goals, value: reading.futureGoals.map((goal) => goal.label).join(' · '), Icon: Stars },
  ] as const;
  const sun = reading.zodiac;
  const polarity = sun.element === 'fire' || sun.element === 'air' ? copy.yang : copy.yin;
  const status = ready ? (reportStatus === 'ready' ? copy.ready : deliveryCopy[language][reportStatus])
    : showingSigns ? copy.unveiling : copy.gathering;

  return (
    <section className="report-reveal route-enter mx-auto w-full" aria-labelledby="page-title"
      style={{ '--folio-tint': reading.color?.tint ?? reading.element.tint } as CSSProperties}>
      <p className="sr-only" role="status">{status}</p>
      <div className="folio-stage-slot grid" data-open={showGuide}>
        <div className="min-h-0 overflow-hidden">
          {showGuide && (
            <aside className="folio-guide flex items-center gap-3">
              <span className="folio-guide-avatar shrink-0" aria-hidden="true"><img src={astrologerPortrait} alt="" /></span>
              <div className="folio-guide-bubble min-w-0">
                <p className="folio-guide-name">{copy.guide}</p>
                {highlightFailed || reportStatus === 'failed'
                  ? <button type="button" className="folio-guide-text underline" onClick={onRetry}>{copy.retryGuide}</button>
                  : <p className="folio-guide-text" aria-live="polite">{highlight || copy.writingGuide}</p>}
              </div>
            </aside>
          )}
        </div>
      </div>

      <article className="folio-card relative isolate">
        <header className="relative text-center">
          <h1 id="page-title" tabIndex={-1} className="folio-title">{copy.title}</h1>
          <p className="folio-identity">{[COPY[language].gender.options[gender], sun.label, reading.element.label].join(' · ')}</p>
        </header>
        <div className="folio-sky">
          <div className="folio-trait">
            <Orbit size={18} aria-hidden="true" /><strong>{copy.modes[chart.sun.signIndex % 3]}</strong><small>{copy.modality}</small>
          </div>
          <ZodiacPortrait glyph={sun.glyph} lit={elapsed >= BEATS.place} />
          <div className="folio-trait">
            <Eclipse size={18} aria-hidden="true" /><strong>{polarity}</strong><small>{copy.polarity}</small>
          </div>
        </div>

        <div className="folio-file">
          <button type="button" className="folio-file-toggle flex w-full items-center gap-2 text-left"
            disabled={!showingSigns} aria-expanded={showDetails} aria-controls={detailsId}
            onClick={() => setDetailsOpen((open) => !open)}>
            <Crosshair size={16} aria-hidden="true" />{copy.details}
            <ChevronDown size={15} className="folio-chevron ml-auto" aria-hidden="true" />
          </button>
          <div id={detailsId} className="folio-file-body grid" data-open={showDetails} aria-hidden={!showDetails}>
            <div className="min-h-0 overflow-hidden">
              <dl className="folio-facts">
                {details.map(({ key, label, value, Icon }) => (
                  <div key={key} className="folio-fact" data-visible={elapsed >= BEATS[key]}>
                    <dt className="flex items-center gap-1.5"><Icon size={13} aria-hidden="true" />{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>

        <div className="folio-stage-slot grid" data-open={showingSigns} aria-hidden={!showingSigns}>
          <div className="min-h-0 overflow-hidden">
            <dl className="folio-placements grid grid-cols-3">
              {PLACEMENTS.map((id) => {
                const position = chart[id];
                const sign = position ? getZodiacByIndex(position.signIndex, language) : null;
                return (
                  <div key={id} className="folio-placement flex min-w-0 flex-col items-center" data-kind={id} data-visible={elapsed >= BEATS[id]}>
                    <dt className="folio-placement-label">{chartCopy.resultLabels[id]}</dt>
                    <dd className="flex flex-col items-center">
                      <span className="folio-glyph" aria-hidden="true">{sign?.glyph ?? <CircleDashed size={23} />}</span>
                      <strong className="folio-sign-name">{sign?.label ?? chartCopy.unknown}</strong>
                    </dd>
                  </div>
                );
              })}
            </dl>
            {chart.approximate && elapsed >= BEATS.ascendant && <p className="folio-approx">{copy.approximate}</p>}
          </div>
        </div>
      </article>
      <div className="folio-action flex justify-center">
        <button type="button" className={ready ? 'button button--primary folio-continue' : 'folio-skip'}
          onClick={ready ? onContinue : () => setElapsed(BEATS.ready)}>
          {ready && <Telescope size={18} aria-hidden="true" />}{ready ? copy.continue : copy.skip}
          {ready ? <ArrowRight size={17} aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
        </button>
      </div>
    </section>
  );
}
