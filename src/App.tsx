import { Sparkle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { artwork, astrologerPortrait } from './artwork';
import { getCity, getSkyPreview, loadRegions } from './astrology';
import type { CityId } from './astrology';
import { getBirthChart } from './birthChart';
import { COLOR_PLANETS, type ColorPlanet } from './colorPlanets';
import { ColorStep, OriginStep, TimeStep } from './components/AstrologySteps';
import { BirthChartStep } from './components/BirthChartStep';
import { BirthStep } from './components/BirthStep';
import { CelestialArtwork } from './components/CelestialArtwork';
import { CosmicBackground } from './components/CosmicBackground';
import { FocusStep } from './components/FocusStep';
import { FutureGoalsStep } from './components/FutureGoalsStep';
import { GenderSelect } from './components/GenderSelect';
import { RelationshipStep } from './components/RelationshipStep';
import { Report } from './components/Report';
import { ReportReveal } from './components/ReportReveal';
import { StarTrail } from './components/StarTrail';
import { ASTROLOGY_STEPS } from './journey';
import type { JourneyStep } from './journey';
import { COPY, LANGUAGE_OPTIONS, loadLanguage, saveLanguage } from './language';
import type { GenderId, Language } from './language';
import { createReading, EMPTY_BIRTH, getBirthDate, getThaiToday } from './reading';
import type { ElementId } from './natureElements';
import type { RelationshipStatus } from './relationship';
import { MAX_FUTURE_GOALS, type FutureGoalId } from './futureGoals';
import { track, trackGenerateClick, trackReport } from './campaign';
import { clearReportJob, reportChart, reportInput } from './reportService';
import { readReportSession } from './reportSession';
import { saveEntry } from './session';
import { useRemoteReport } from './useRemoteReport';

type Page = 'home' | JourneyStep | 'reveal' | 'report';

export function App() {
  const [language, setLanguage] = useState(loadLanguage);
  const [resume] = useState(readReportSession);
  const [page, setPage] = useState<Page>(resume?.page ?? 'home');
  const [gender, setGender] = useState<GenderId | null>(resume?.gender ?? null);
  const [birth, setBirth] = useState(resume?.birth ?? EMPTY_BIRTH);
  const [time, setTime] = useState<number | null | undefined>(resume?.time);
  const [city, setCity] = useState<CityId | null | undefined>(resume?.city);
  const [regionsReady, setRegionsReady] = useState(!resume?.city || !!getCity(resume.city));
  const [confirmedChart, setConfirmedChart] = useState(() => resume
    ? JSON.stringify([getBirthDate(resume.birth, getThaiToday())!.getTime(), resume.time, resume.city]) : '');
  const [relationship, setRelationship] = useState<RelationshipStatus | null>(resume?.relationship ?? null);
  const [futureGoals, setFutureGoals] = useState<FutureGoalId[]>(() => [...(resume?.goals ?? [])]);
  const [favoriteColor, setFavoriteColor] = useState<ColorPlanet | null>(() => COLOR_PLANETS.find((c) => c.id === resume?.color) ?? null);
  const [favoriteElement, setFavoriteElement] = useState<ElementId | null>(resume?.element ?? null);
  const [today] = useState(getThaiToday);
  const previousPage = useRef<Page>('home');
  const copy = COPY[language];
  const birthDate = getBirthDate(birth, today);
  const birthTimestamp = birthDate?.getTime();
  const chartDoneKey = JSON.stringify([birthTimestamp, time, city]);
  const chart = useMemo(() => regionsReady && birthTimestamp !== undefined && time !== undefined && city !== undefined
    ? getBirthChart(new Date(birthTimestamp), time, city) : null, [birthTimestamp, time, city, regionsReady]);
  const path = ASTROLOGY_STEPS;
  const done: Record<JourneyStep, boolean> = {
    birth: birthDate !== null, time: time !== undefined, origin: city !== undefined,
    chart: confirmedChart === chartDoneKey, relationship: relationship !== null, futureGoals: futureGoals.length > 0,
    sky: favoriteColor !== null, focus: favoriteElement !== null,
  };
  const firstIncomplete = path.findIndex((step) => !done[step]);
  const currentStep = path.findIndex((step) => step === page);
  const progress = currentStep >= 0 ? currentStep + 1 : page === 'home' ? 0 : path.length + 1;
  const finishChart = useCallback(() => setConfirmedChart(chartDoneKey), [chartDoneKey]);
  const needsReading = (page === 'reveal' || page === 'report') && firstIncomplete === -1;
  const sky = birthDate && needsReading
    ? getSkyPreview(birthDate, time, city) : null;
  const answers = gender && relationship && favoriteColor && favoriteElement ? {
    gender, relationship, goals: futureGoals, color: favoriteColor.id, element: favoriteElement,
  } : null;
  const signature = needsReading && regionsReady && birthDate && answers && time !== undefined
    ? JSON.stringify(reportInput(birthDate, time, getCity(city) ?? null, answers, language, today.getUTCFullYear())) : null;
  const remote = useRemoteReport(signature);
  const visiblePage = page === 'report' && !remote.reading ? 'reveal' : page;
  const natal = chart && remote.reading ? reportChart(chart, remote.reading.points) : chart;
  const astrologyReading = needsReading && favoriteElement && birthDate && favoriteColor && natal && gender
    ? createReading({
      mode: 'astrology', birthDate, chart: natal, gender, favoriteElement, color: favoriteColor, relationship, futureGoals,
    }, language) : null;

  useEffect(() => {
    if (regionsReady || !resume?.city) return;
    let active = true;
    const restored = () => {
      if (!active) return;
      if (!getCity(resume.city)) { setCity(undefined); setPage('origin'); }
      setRegionsReady(true);
    };
    void loadRegions().then(restored, restored);
    return () => { active = false; };
  }, [regionsReady, resume]);

  useEffect(() => {
    if ((page === 'reveal' || page === 'report') && gender && relationship && favoriteColor && favoriteElement) {
      saveEntry('lunamu-survey', { page, birth, time, city, gender, relationship, goals: futureGoals, color: favoriteColor.id, element: favoriteElement });
    } else saveEntry('lunamu-survey', null);
  }, [page, birth, time, city, gender, relationship, futureGoals, favoriteColor, favoriteElement]);

  useEffect(() => {
    if (visiblePage === 'report') track('preview_report');
    else if (visiblePage === 'home') track('welcome');
    else if (visiblePage === 'reveal') track('generating_preview', page === 'reveal' ? 'generate' : 'view');
    else track('birth_form');
  }, [visiblePage, page]);
  const reportId = remote.reading?.id;
  const full = !!remote.reading?.full;
  useEffect(() => {
    if (visiblePage === 'report' && reportId) {
      track(full ? 'full_report' : 'preview_report', 'report_ready');
      trackReport(reportId, 'seen');
    } else if (visiblePage === 'reveal' && remote.failed) track('generating_preview', 'generation_failed');
  }, [visiblePage, reportId, full, remote.failed]);

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.title = copy.pageTitle;
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.pageDescription);
  }, [language, copy]);

  useEffect(() => {
    if (previousPage.current === visiblePage) return;
    previousPage.current = visiblePage;
    document.getElementById('page-title')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [visiblePage]);

  function changeLanguage(nextLanguage: Language) {
    saveLanguage(nextLanguage);
    setLanguage(nextLanguage);
  }

  function startReading(nextGender: GenderId) {
    track('welcome', 'click_welcome_start');
    setGender(nextGender);
    new Image().src = astrologerPortrait;
    setPage('birth');
  }

  function goBack() {
    setPage(path[currentStep - 1] ?? 'home');
  }

  function goForward() {
    if (page === 'birth') track('birth_form', 'select_birth_date');
    if (page === 'time') track('birth_form', 'select_birth_time');
    if (page === 'origin') track('birth_form', 'select_birthplace');
    if (page === 'focus') trackGenerateClick();
    setPage(path[currentStep + 1] ?? 'reveal');
  }

  function toggleFutureGoal(id: FutureGoalId) {
    setFutureGoals((previous) => {
      if (previous.includes(id)) return previous.filter((goal) => goal !== id);
      if (previous.length >= MAX_FUTURE_GOALS) return previous;
      return [...previous, id];
    });
  }

  function restart() {
    clearReportJob();
    setGender(null);
    setBirth(EMPTY_BIRTH);
    setTime(undefined);
    setCity(undefined);
    setConfirmedChart('');
    setRelationship(null);
    setFutureGoals([]);
    setFavoriteColor(null);
    setFavoriteElement(null);
    setPage('home');
  }

  const trail = <StarTrail language={language} total={path.length + 1} completed={progress} />;

  return (
    <div className="site">
      <CosmicBackground />
      <div className={page === 'home' ? 'site-shell site-shell--home' : 'site-shell'}>
        <header className="site-header flex items-center justify-between gap-2">
          <button className="brand flex items-center gap-2 sm:gap-3" type="button" aria-label={copy.homeLink} onClick={() => setPage('home')}>
            <span className="brand-mark grid shrink-0 place-items-center" aria-hidden="true"><Sparkle size={21} strokeWidth={1.65} fill="currentColor" /></span>
            <span className="brand-word font-display" lang="en">LUNA<span>MU</span><i>.</i></span>
          </button>
          <div className="language-switch flex items-center" role="group" aria-label={copy.languageSelector}>
            {LANGUAGE_OPTIONS.map(({ code, label }) => (
              <button key={code} className="language-option" type="button" lang={code}
                aria-pressed={language === code} onClick={() => changeLanguage(code)}>
                {label}
              </button>
            ))}
          </div>
        </header>

        <main id="main-content">
          {(currentStep >= 0 || visiblePage === 'reveal') && <div className="inner-trail">{trail}</div>}

          {page === 'home' && (
            <section className="home-hero route-enter" aria-labelledby="page-title">
              <div className="hero-copy">
                <p className="eyebrow hero-eyebrow"><Sparkle size={17} fill="currentColor" /> {copy.hero.eyebrow}</p>
                <h1 id="page-title" tabIndex={-1} className="hero-title">
                  <span className="hero-title-line">{copy.hero.title}</span>
                  <span className="hero-title-line hero-title-accent">{copy.hero.accent}</span>
                </h1>
                <GenderSelect language={language} value={gender} onSelect={startReading} />
                <div className="home-horizon pointer-events-none select-none" aria-hidden="true">
                  <div className="home-horizon-scene"><span className="home-horizon-orbit" /></div>
                </div>
              </div>

              <CelestialArtwork language={language} variant="hero" image={artwork.moon} />
            </section>
          )}

          {page === 'birth' && (
            <BirthStep language={language} birth={birth} today={today}
              onBirth={setBirth} onBack={goBack} onNext={goForward} />
          )}
          {page === 'time' && <TimeStep language={language} value={time} onBack={goBack}
            onTime={(nextTime) => { setTime(nextTime); goForward(); }} />}
          {page === 'origin' && <OriginStep language={language} value={city} onBack={goBack}
            onCity={(nextCity) => { setCity(nextCity); goForward(); }} />}
          {page === 'chart' && chart && <BirthChartStep key={chartDoneKey} language={language} chart={chart}
            complete={done.chart} onComplete={finishChart} onBack={goBack} onNext={goForward} />}
          {page === 'relationship' && <RelationshipStep language={language} value={relationship} onBack={goBack}
            onSelect={(status) => { setRelationship(status); goForward(); }} />}
          {page === 'futureGoals' && <FutureGoalsStep language={language} value={futureGoals}
            onToggle={toggleFutureGoal} onBack={goBack} onNext={goForward} />}
          {page === 'sky' && <ColorStep language={language} value={favoriteColor} onBack={goBack}
            onSelect={(color) => { setFavoriteColor(color); goForward(); }} />}
          {page === 'focus' && <FocusStep language={language} value={favoriteElement}
            onSelect={(element) => { setFavoriteElement(element); goForward(); }} onBack={goBack} />}
          {visiblePage === 'reveal' && astrologyReading && sky && natal && gender && (
            <ReportReveal key={language} language={language} reading={astrologyReading} sky={sky} chart={natal}
              highlight={remote.reading?.highlight} highlightFailed={remote.highlightFailed}
              onRetry={() => {
                if (remote.failed) track('generating_preview', 'retry_generation');
                remote.retry();
              }}
              gender={gender} reportStatus={remote.reading ? 'ready' : remote.failed ? 'failed' : 'loading'} onContinue={() => setPage('report')} />
          )}
          {visiblePage === 'report' && remote.reading && astrologyReading && sky && (
            <Report language={language} reading={astrologyReading} sky={sky} online={remote.reading}
              onRetryGuide={remote.highlightFailed ? remote.retry : undefined}
              onBack={() => setPage('focus')} onReset={restart} />
          )}
        </main>

      </div>
    </div>
  );
}
