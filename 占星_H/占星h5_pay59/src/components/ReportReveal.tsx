import { ArrowRight, CalendarDays, ChevronDown, CircleDashed, Crosshair, Eclipse, Heart, MapPin, Orbit, RotateCcw, Sparkles, Stars, Telescope } from 'lucide-react';
import { useId, useState, type CSSProperties } from 'react';
import { astrologerPortrait } from '../artwork';
import { ASTRO_COPY, formatBirthTime, type SkyPreview } from '../astrology';
import { getRegionPath } from '../regions';
import type { BirthChartSnapshot } from '../birthChart';
import { BIRTH_CHART_COPY } from '../birthChartCopy';
import { COPY, type GenderId, type Language } from '../language';
import { getZodiacByIndex, type Reading } from '../reading';
import { deliveryCopy } from '../reportService';
import { ZodiacEmblem } from './ZodiacEmblem';
import './ReportReveal.css';

const PLACEMENTS = ['moon', 'sun', 'ascendant'] as const;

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
  progress: number;
  onContinue: () => void;
};

function ZodiacPortrait({ glyph }: { glyph: string }) {
  return (
    <div className="folio-portrait" aria-hidden="true">
      <svg className="folio-dial" viewBox="0 0 180 180" fill="none">
        <circle className="folio-dial-orbit" cx="90" cy="90" r="80" />
        <circle cx="90" cy="90" r="74" strokeOpacity=".65" strokeDasharray="1 6.75" strokeWidth="2.5" />
        <circle cx="90" cy="90" r="69" strokeOpacity=".3" />
        <path d="M90 2l3 7-3 7-3-7z M90 164l3 7-3 7-3-7z M2 90l7-3 7 3-7 3z M164 90l7-3 7 3-7 3z" fill="currentColor" stroke="none" />
        <circle cx="33.4" cy="33.4" r="2" fill="currentColor" />
        <circle cx="146.6" cy="146.6" r="2" fill="currentColor" />
        <g className="folio-orbit-light">
          <path d="M154.7 43A80 80 0 0 1 170 90" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="170" cy="90" r="2.7" fill="currentColor" stroke="none" />
        </g>
      </svg>
      <div className="folio-zodiac"><ZodiacEmblem glyph={glyph} /></div>
      <span className="folio-birthlight" />
    </div>
  );
}

export function ReportReveal({ language, reading, sky, chart, gender, reportStatus, progress, highlight, highlightFailed, onRetry, onContinue }: Props) {
  const copy = COPY[language].reveal;
  const chartCopy = BIRTH_CHART_COPY[language];
  const delivery = deliveryCopy[language];
  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const ready = reportStatus === 'ready';
  const loading = reportStatus === 'loading';
  const showDetails = !ready || detailsOpen;
  const showGuide = ready && Boolean(highlight || highlightFailed);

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
  const status = ready ? copy.ready : loading ? copy.generating : delivery.failed;

  return (
    <section className="report-reveal route-enter mx-auto w-full" aria-labelledby="page-title"
      data-phase={reportStatus}
      style={{ '--folio-tint': reading.color?.tint ?? reading.element.tint } as CSSProperties}>
      <div className="folio-stage-slot grid" data-open={showGuide} aria-hidden={!showGuide}>
        <div className="min-h-0 overflow-hidden">
          {showGuide && (
            <aside className="folio-guide flex items-center gap-3">
              <span className="folio-guide-avatar shrink-0" aria-hidden="true"><img src={astrologerPortrait} alt="" /></span>
              <div className="folio-guide-bubble min-w-0">
                <p className="folio-guide-name">{copy.guide}</p>
                {highlightFailed && !highlight
                  ? <button data-btn="retry_guide" type="button" className="folio-guide-text underline" onClick={onRetry}>{copy.retryGuide}</button>
                  : <p className="folio-guide-text">{highlight}</p>}
              </div>
            </aside>
          )}
        </div>
      </div>

      <article className="folio-card relative isolate" aria-busy={loading}>
        <header className="relative text-center">
          <h1 id="page-title" tabIndex={-1} className="folio-title">{copy.title}</h1>
          <p className="folio-identity">{[COPY[language].gender.options[gender], sun.label, reading.element.label].join(' · ')}</p>
        </header>
        <div className="folio-sky">
          <div className="folio-trait">
            <Orbit size={18} aria-hidden="true" /><strong>{copy.modes[chart.sun.signIndex % 3]}</strong><small>{copy.modality}</small>
          </div>
          <ZodiacPortrait glyph={sun.glyph} />
          <div className="folio-trait">
            <Eclipse size={18} aria-hidden="true" /><strong>{polarity}</strong><small>{copy.polarity}</small>
          </div>
        </div>

        <div className="folio-file">
          <button data-btn={showDetails ? 'file_close' : 'file_open'} type="button" className="folio-file-toggle flex w-full items-center gap-2 text-left"
            disabled={!ready} aria-expanded={showDetails} aria-controls={detailsId}
            onClick={() => setDetailsOpen((open) => !open)}>
            <Crosshair size={16} aria-hidden="true" />{copy.details}
            <ChevronDown size={15} className="folio-chevron ml-auto" aria-hidden="true" />
          </button>
          <div id={detailsId} className="folio-file-body grid" data-open={showDetails} aria-hidden={!showDetails}>
            <div className="min-h-0 overflow-hidden">
              <dl className="folio-facts">
                {details.map(({ key, label, value, Icon }, index) => (
                  <div key={key} className="folio-fact" style={{ '--folio-delay': `${index * 900}ms` } as CSSProperties}>
                    <dt className="flex items-center gap-1.5"><Icon size={13} aria-hidden="true" />{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>

        <div className="folio-stage-slot grid" data-open={ready} aria-hidden={!ready}>
          <div className="min-h-0 overflow-hidden">
            {ready && <dl className="folio-placements grid grid-cols-3">
              {PLACEMENTS.map((id, index) => {
                const position = chart[id];
                const sign = position ? getZodiacByIndex(position.signIndex, language) : null;
                return (
                  <div key={id} className="folio-placement flex min-w-0 flex-col items-center" data-kind={id}
                    style={{ '--folio-delay': `${index * 110}ms` } as CSSProperties}>
                    <dt className="folio-placement-label">{chartCopy.resultLabels[id]}</dt>
                    <dd className="flex flex-col items-center">
                      <span className="folio-glyph" aria-hidden="true">{sign?.glyph ?? <CircleDashed size={23} />}</span>
                      <strong className="folio-sign-name">{sign?.label ?? chartCopy.unknown}</strong>
                    </dd>
                  </div>
                );
              })}
            </dl>}
            {ready && chart.approximate && <p className="folio-approx">{copy.approximate}</p>}
          </div>
        </div>
      </article>
      <div className="folio-action flex flex-col items-center justify-center">
        <div className={ready ? 'sr-only' : 'grid w-full max-w-[21rem] grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2'}>
          <p className="folio-status" role="status" aria-atomic="true">
            {loading && <Sparkles size={16} aria-hidden="true" />}{status}
          </p>
          {!ready && (
            <>
              <span aria-hidden="true" className="text-sm font-bold text-cream tabular-nums">{progress}%</span>
              <div className="folio-meter col-span-2" role="progressbar" aria-label={copy.progress}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                <span className="folio-meter-fill" style={{ width: progress + '%' }} />
              </div>
            </>
          )}
        </div>
        {reportStatus === 'failed' && (
          <button data-btn="retry_preview" type="button" className="button button--quiet" onClick={onRetry}>
            <RotateCcw size={16} aria-hidden="true" />{delivery.retry}
          </button>
        )}
        {ready && (
          <button data-btn="view_preview" type="button" className="button button--primary folio-continue" onClick={onContinue}>
            <Telescope size={18} aria-hidden="true" />{copy.continue}<ArrowRight size={17} aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
