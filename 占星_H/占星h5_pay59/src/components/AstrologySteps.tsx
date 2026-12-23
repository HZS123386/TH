import { Check, LoaderCircle, MapPin, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { trackUi } from '../campaign';
import { followCityKeyboard } from '../browser';
import { planetArtwork } from '../artwork';
import type { CSSProperties } from 'react';
import { ASTRO_COPY, getSkyProfile } from '../astrology';
import type { SkyPreview } from '../astrology';
import { COPY } from '../language';
import type { Language } from '../language';
import { getPlanet } from '../reading';
import type { PlanetId } from '../reading';
import { DateWheel } from './DateWheel';
import { BirthGlobe } from './BirthGlobe';
import { getCity, getRegionPath, loadRegions, loadUsRegions, searchCities, selectedBirthplace, type City } from '../regions';

type Navigation = { language: Language; onBack: () => void };
const CLOCK_HOURS = Array.from({ length: 12 }, (_, index) => ({ value: index + 1, label: String(index + 1).padStart(2, '0') }));
const CLOCK_MINUTES = Array.from({ length: 60 }, (_, value) => ({ value, label: String(value).padStart(2, '0') }));

export function TimeStep({ language, value, onTime, onBack, onDraft }: Navigation & {
  value: number | null | undefined;
  onDraft?: (time: number) => void;
  onTime: (time: number | null) => void;
}) {
  const copy = COPY[language];
  const labels = ASTRO_COPY[language];
  const [minutes, updateMinutes] = useState(value ?? 6 * 60 + 30);
  function setMinutes(next: number) { updateMinutes(next); onDraft?.(next); }
  const hour24 = Math.floor(minutes / 60);
  const hour = hour24 % 12 || 12;
  const minute = minutes % 60;
  const period = hour24 >= 12 ? 1 : 0;
  const periods = [{ value: 0, label: labels.am }, { value: 1, label: labels.pm }];
  const light = Math.max(0, Math.sin((minutes / 60 - 6) * Math.PI / 12));
  return (
    <section className="astro-instrument astro-time-step route-enter mx-auto max-w-xl" aria-labelledby="page-title">
      <div>
        <h1 id="page-title" tabIndex={-1} className="step-title">{labels.timeTitle}</h1>
        <p className="step-description">{labels.timeDescription}</p>
        <div className="astro-clock-figure" style={{ '--clock-light': light, '--clock-rotation': minutes / 4 + 'deg' } as CSSProperties} aria-hidden="true">
          <span className="astro-clock-ticks" />
          <span className="astro-clock-orbit"><i /></span>
          <div className="astro-clock-face">
            <img className="planet-orb" src={planetArtwork.moon} alt="" width={320} height={320} decoding="async" />
          </div>
          <span className="astro-clock-horizon" />
          <output className="astro-clock-readout">
            {String(hour).padStart(2, '0')}:{String(minute).padStart(2, '0')} <span>{periods[period].label}</span>
          </output>
        </div>
        <div className="date-wheels astro-time-wheels" role="group" aria-label={copy.steps.time}>
          <DateWheel metric="time_hour" label={labels.hour} options={CLOCK_HOURS} value={hour}
            onChange={(next) => setMinutes((next % 12 + period * 12) * 60 + minute)} />
          <DateWheel metric="time_minute" label={labels.minute} options={CLOCK_MINUTES} value={minute}
            onChange={(next) => setMinutes(hour24 * 60 + next)} />
          <DateWheel metric="time_period" label={labels.period} options={periods} value={period}
            onChange={(next) => setMinutes((hour % 12 + next * 12) * 60 + minute)} />
        </div>
        <div className="journey-actions">
          <button data-btn="back" className="button button--quiet" type="button" onClick={onBack}>{copy.back}</button>
          <button data-btn="next" className="button button--primary" type="button" onClick={() => onTime(minutes)}>{copy.next}</button>
          <button data-btn="time_skip" className="button button--quiet astro-time-unknown" type="button" onClick={() => onTime(null)}>{labels.timeUnknown}</button>
        </div>
      </div>
    </section>
  );
}

export function OriginStep({ language, value, onCity, onBack, onDraft }: Navigation & {
  value: City | null | undefined;
  onDraft?: (city: City | undefined) => void;
  onCity: (city: City | null) => void;
}) {
  const copy = COPY[language];
  const labels = ASTRO_COPY[language];
  const [city, setCity] = useState(value ?? null);
  const [query, setQuery] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [usStatus, setUsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [searchUS, setSearchUS] = useState(false);
  const [loadedSources, setLoadedSources] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [visibleCount, setVisibleCount] = useState(40);
  const step = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const tap = useRef<{ x: number; y: number; scrollTop: number }>();
  useEffect(() => {
    let active = true;
    setCatalogStatus('loading');
    loadRegions(() => { if (active) setLoadedSources((count) => count + 1); }, { includeUS: false })
      .then(() => { if (active) setCatalogStatus('ready'); })
      .catch(() => { if (active) setCatalogStatus('error'); });
    return () => { active = false; };
  }, [attempt]);
  const directoryCity = language === 'th' && city?.country === 'CN' ? getCity(city.id) : undefined;
  const displayedCity = city && directoryCity ? {
    ...city,
    name: { ...city.name, th: directoryCity.name.th },
    pathLabels: { th: getRegionPath(directoryCity, 'th'), 'zh-CN': getRegionPath(city, 'zh-CN') },
  } : city;
  const inputValue = query ?? (displayedCity ? `${getRegionPath(displayedCity, language)} · ${displayedCity.name[language]}` : '');
  const searchTerm = searchOpen ? inputValue.trim() : '';
  const resultsOpen = !!searchTerm;
  useLayoutEffect(() => { if (step.current) return followCityKeyboard(step.current); }, []);
  useLayoutEffect(() => { if (options.current) options.current.scrollTop = 0; }, [searchTerm]);
  const results = useMemo(() => searchTerm ? searchCities(searchTerm) : [], [searchTerm, loadedSources]);
  const hasResults = results.length > 0;
  useEffect(() => {
    if (!searchTerm || usStatus !== 'loading' || (hasResults && !searchUS)) return;
    let active = true;
    // Do not compete with the first directories or index 72k US places on every visit.
    const timer = window.setTimeout(() => {
      loadUsRegions().then(() => {
        if (active) { setUsStatus('ready'); setLoadedSources((count) => count + 1); }
      }).catch(() => { if (active) setUsStatus('error'); });
    }, searchUS ? 0 : catalogStatus === 'loading' ? 900 : 450);
    return () => { active = false; window.clearTimeout(timer); };
  }, [searchTerm, hasResults, catalogStatus, usStatus, attempt, searchUS]);
  const loading = catalogStatus === 'loading' || usStatus === 'loading';
  const failed = catalogStatus === 'error' || usStatus === 'error';

  useEffect(() => {
    if (failed) trackUi('city_error');
  }, [failed]);
  useEffect(() => {
    if (!resultsOpen || loading || failed || hasResults) return;
    const timer = window.setTimeout(() => trackUi('city_empty'), 450);
    return () => window.clearTimeout(timer);
  }, [searchTerm, resultsOpen, hasResults, loading, failed]);

  function choose(option: City) {
    // Both an early touch commit and an ordinary click go through this path.
    trackUi('btn_city_select');
    const selected = selectedBirthplace(option);
    setCity(selected);
    onDraft?.(selected);
    setQuery(null);
    setSearchOpen(false);
    field.current?.blur();
  }

  return (
    <section ref={step} className="astro-instrument astro-origin-step mx-auto max-w-xl" aria-labelledby="page-title">
      <div className="route-enter">
        <h1 id="page-title" tabIndex={-1} className="step-title">{labels.cityTitle}</h1>
        <p className="step-description">{labels.cityDescription}</p>
        <div className="astro-city-search mt-6"
          onBlur={(event) => {
            // A keyboard dismissal in iOS WebViews has no next focus target.
            const next = event.relatedTarget;
            if (next instanceof HTMLElement && next.tabIndex >= 0 && !event.currentTarget.contains(next)) setSearchOpen(false);
          }}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setSearchOpen(false); } }}>
          <label className="astro-city-label">
            <span className="sr-only">{labels.cityLabel}</span>
            <span className="astro-city-field">
              <Search size={19} aria-hidden="true" />
              <input data-btn="city_field" ref={field} type="search" enterKeyHint="done" className="input-control" placeholder={labels.cityPlaceholder}
                value={inputValue} maxLength={120} autoComplete="off" onFocus={() => setSearchOpen(true)} onClick={() => setSearchOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                onChange={(event) => {
                  if (!query?.trim() && event.target.value.trim()) trackUi('city_search');
                  setQuery(event.target.value); setCity(null); onDraft?.(undefined); setVisibleCount(40); setSearchOpen(true); }} />
            </span>
          </label>
          {resultsOpen && <div className="astro-city-dropdown">
            {hasResults ? <>
              <p className="sr-only" role="status">{labels.resultCount(results.length)}</p>
              <div ref={options} className="astro-city-options" role="group" aria-label={labels.results}
                onTouchStart={(event) => {
                  const finger = event.touches[0];
                  tap.current = event.touches.length === 1
                    ? { x: finger.clientX, y: finger.clientY, scrollTop: event.currentTarget.scrollTop } : undefined;
                }}
                onTouchMove={(event) => {
                  const start = tap.current;
                  const finger = event.touches[0];
                  if (start && Math.hypot(finger.clientX - start.x, finger.clientY - start.y) > 10) tap.current = undefined;
                }}
                onTouchCancel={() => { tap.current = undefined; }}
                onScroll={() => { tap.current = undefined; }}>
                {results.slice(0, visibleCount).map((option) => {
                  const fullName = `${getRegionPath(option, language)} · ${option.name[language]}`;
                  return (
                    <button key={option.id} type="button" className="astro-region-option" data-region-id={option.id} aria-pressed={city?.id === option.id}
                      title={fullName} onClick={() => choose(option)}
                      onTouchEnd={(event) => {
                        // Commit a tap before the keyboard can move the target of the synthetic click.
                        const start = tap.current;
                        tap.current = undefined;
                        const finger = event.changedTouches[0];
                        if (!start || !event.cancelable || event.touches.length || !finger ||
                            options.current?.scrollTop !== start.scrollTop ||
                            Math.hypot(finger.clientX - start.x, finger.clientY - start.y) > 10) return;
                        event.preventDefault();
                        choose(option);
                      }}>
                      <MapPin size={17} aria-hidden="true" />
                      <span className="astro-region-name">{fullName}</span>
                      {city?.id === option.id && <Check size={16} className="shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
                {results.length > visibleCount && <button data-btn="city_more" type="button" className="astro-region-more" onClick={() => setVisibleCount((previous) => previous + 40)}>{labels.moreRegions}</button>}
                {usStatus !== 'ready' && <button type="button" className="astro-region-more" data-btn="city_us"
                  disabled={searchUS && usStatus === 'loading'}
                  onClick={() => { setSearchUS(true); setUsStatus('loading'); }}>
                  {usStatus === 'error' ? labels.regionsRetry : searchUS ? labels.regionsLoading :
                    language === 'th' ? 'ค้นหาในสหรัฐอเมริกาด้วย' : '同时搜索美国地区'}
                </button>}
              </div>
            </> : loading ? <p className="astro-catalog-status" role="status"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" />{labels.regionsLoading}</p>
              : failed ? <p className="astro-catalog-status" role="status">{labels.regionsError}
                <button data-btn="city_retry" type="button" className="underline underline-offset-4" onClick={() => {
                  if (usStatus === 'error') setUsStatus('loading');
                  setAttempt((previous) => previous + 1);
                }}>{labels.regionsRetry}</button>
              </p> : <p className="text-mist py-3" role="status">{labels.emptyCity}</p>}
          </div>}
        </div>
        <BirthGlobe city={displayedCity ?? undefined} language={language} />
      </div>
      <div className="astro-origin-footer">
        <div className="journey-actions">
          <button data-btn="back" className="button button--quiet" type="button" onClick={onBack}>{copy.back}</button>
          <button data-btn="next" className="button button--primary" type="button" disabled={!displayedCity} onClick={() => { if (displayedCity) onCity(displayedCity); }}>{copy.next}</button>
          <button data-btn="city_skip" className="button button--quiet astro-city-skip" type="button" onClick={() => onCity(null)}>{labels.cityUnknown}</button>
        </div>
      </div>
    </section>
  );
}

export function SkyReadout({ sky, language, planet }: { sky: SkyPreview; language: Language; planet: PlanetId }) {
  const labels = ASTRO_COPY[language];
  const position = sky.positions.find(({ id }) => id === planet);
  return (
    <div className="astro-sky-readout">
      <dl className="astro-readouts">
        {getSkyProfile(sky, language).map(({ label, value }) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <p className="astro-position" aria-live="polite">
        {position
          ? <><strong>{getPlanet(planet, language).label}</strong> · {labels.horizon} {position.altitude}° · {labels.azimuth} {position.azimuth}°</>
          : labels.positionNote}
      </p>
    </div>
  );
}
