import { Sparkle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { artwork, astrologerPortrait } from './artwork';
import { getSkyPreview } from './astrology';
import type { CityId } from './astrology';
import { getBirthChart } from './birthChart';
import type { ColorPlanet } from './colorPlanets';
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

type Page = 'home' | JourneyStep | 'reveal' | 'report';

export function App() {
  const [language, setLanguage] = useState(loadLanguage);
  const [page, setPage] = useState<Page>('home');
  const [gender, setGender] = useState<GenderId | null>(null);
  const [birth, setBirth] = useState(EMPTY_BIRTH);
  const [time, setTime] = useState<number | null>();
  const [city, setCity] = useState<CityId | null>();
  const [confirmedChart, setConfirmedChart] = useState('');
  const [relationship, setRelationship] = useState<RelationshipStatus | null>(null);
  const [futureGoals, setFutureGoals] = useState<FutureGoalId[]>([]);
  const [favoriteColor, setFavoriteColor] = useState<ColorPlanet | null>(null);
  const [favoriteElement, setFavoriteElement] = useState<ElementId | null>(null);
  const [today] = useState(getThaiToday);
  const previousPage = useRef<Page>('home');
  const copy = COPY[language];
  const birthDate = getBirthDate(birth, today);
  const birthTimestamp = birthDate?.getTime();
  const chartDoneKey = JSON.stringify([birthTimestamp, time, city]);
  const chart = useMemo(() => birthTimestamp !== undefined && time !== undefined && city !== undefined
    ? getBirthChart(new Date(birthTimestamp), time, city) : null, [birthTimestamp, time, city]);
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
  const astrologyReading = needsReading && favoriteElement && birthDate && favoriteColor && chart && gender
    ? createReading({
      mode: 'astrology', birthDate, chart, gender, favoriteElement, color: favoriteColor, relationship, futureGoals,
    }, language) : null;

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.title = copy.pageTitle;
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.pageDescription);
  }, [language, copy]);

  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    document.getElementById('page-title')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [page]);

  function changeLanguage(nextLanguage: Language) {
    saveLanguage(nextLanguage);
    setLanguage(nextLanguage);
  }

  function startReading(nextGender: GenderId) {
    setGender(nextGender);
    new Image().src = astrologerPortrait;
    setPage('birth');
  }

  function goBack() {
    setPage(path[currentStep - 1] ?? 'home');
  }

  function goForward() {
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
          {(currentStep >= 0 || page === 'reveal') && <div className="inner-trail">{trail}</div>}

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
          {page === 'reveal' && astrologyReading && sky && chart && gender && (
            <ReportReveal language={language} reading={astrologyReading} sky={sky} chart={chart}
              gender={gender} onContinue={() => setPage('report')} />
          )}
          {page === 'report' && astrologyReading && sky && (
            <Report language={language} reading={astrologyReading} sky={sky}
              onBack={() => setPage('focus')} onReset={restart} />
          )}
        </main>

      </div>
    </div>
  );
}
