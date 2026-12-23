import { CheckCircle2, List, Sparkle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { artwork, astrologerPortrait } from './artwork';
import { getSkyPreview } from './astrology';
import { loadRegions, type City } from './regions';
import { getBirthChart } from './birthChart';
import { COLOR_PLANETS } from './colorPlanets';
import { OriginStep, TimeStep } from './components/AstrologySteps';
import { BirthChartStep } from './components/BirthChartStep';
import { BirthStep } from './components/BirthStep';
import { CelestialArtwork } from './components/CelestialArtwork';
import { CosmicBackground } from './components/CosmicBackground';
import { FutureGoalsStep } from './components/FutureGoalsStep';
import { GenderSelect } from './components/GenderSelect';
import { RelationshipStep } from './components/RelationshipStep';
import { Report } from './components/Report';
import { FullReportGeneration } from './components/FullReportGeneration';
import { LineFriendLink } from './components/LineFriendLink';
import { paidGiftKey, PaymentGiftDialog } from './components/PaymentGiftDialog';
import { RelationshipBookReading } from './components/RelationshipBookReading';
import { PaidLineContact, paymentAttemptKey, paymentReturnCopy, ReportPayment, type ReportPaymentHandle } from './components/ReportPayment';
import { ReportReveal } from './components/ReportReveal';
import { StarTrail } from './components/StarTrail';
import { ASTROLOGY_STEPS } from './journey';
import type { JourneyStep } from './journey';
import { COPY, LANGUAGE_OPTIONS, loadLanguage, saveLanguage } from './language';
import type { GenderId, Language } from './language';
import { createReading, EMPTY_BIRTH, getBirthDate, getThaiToday } from './reading';
import type { RelationshipStatus } from './relationship';
import { MAX_FUTURE_GOALS, type FutureGoalId } from './futureGoals';
import { track, trackGenerateClick, trackReport, trackUi } from './campaign';
import { clearReportJob, paymentReturnReport, reportChart, reportInput } from './reportService';
import { readReportSession, restoreLegacyBirthplace, restoreReportView } from './reportSession';
import { readEntry, saveEntry } from './session';
import { currentContinuation } from './wallet';
import { useRemoteReport } from './useRemoteReport';

type Page = 'home' | JourneyStep | 'reveal' | 'report';

export function App({ continuedWallet }: { continuedWallet?: string } = {}) {
  const [language, setLanguage] = useState(loadLanguage);
  const [resume] = useState(readReportSession);
  const [returningReport, setReturningReport] = useState(paymentReturnReport);
  const [page, setPage] = useState<Page>(resume?.page ?? 'home');
  const [gender, setGender] = useState<GenderId | null>(resume?.gender ?? null);
  const [birth, setBirth] = useState(resume?.birth ?? EMPTY_BIRTH);
  const [time, setTime] = useState<number | null | undefined>(resume?.time);
  const [birthplace, setBirthplace] = useState<City | null | undefined>(() =>
    resume?.city === null ? null : resume?.birthplace ?? undefined);
  const city = birthplace === undefined ? undefined : birthplace?.id ?? null;
  const [confirmedChart, setConfirmedChart] = useState(() => resume
    ? JSON.stringify([getBirthDate(resume.birth, getThaiToday())!.getTime(), resume.time, resume.city]) : '');
  const [relationship, setRelationship] = useState<RelationshipStatus | null>(resume?.relationship ?? null);
  const [futureGoals, setFutureGoals] = useState<FutureGoalId[]>(() => [...(resume?.goals ?? [])]);
  // Reopen older reports with their original answers and submission signature.
  const [legacyColor, setLegacyColor] = useState(() => COLOR_PLANETS.find((c) => c.id === resume?.color));
  const [legacyElement, setLegacyElement] = useState(resume?.element ?? undefined);
  const [today] = useState(getThaiToday);
  const [reportYear, setReportYear] = useState(resume?.reportYear ?? today.getUTCFullYear());
  const previousPage = useRef<Page | 'generating_full' | 'full_report'>('home');
  const paymentRef = useRef<ReportPaymentHandle>(null);
  const copy = COPY[language];
  const birthDate = getBirthDate(birth, today);
  const birthTimestamp = birthDate?.getTime();
  const chartDoneKey = JSON.stringify([birthTimestamp, time, city]);
  const chart = useMemo(() => birthTimestamp !== undefined && time !== undefined && birthplace !== undefined
    ? getBirthChart(new Date(birthTimestamp), time, birthplace) : null, [birthTimestamp, time, birthplace]);
  const path = ASTROLOGY_STEPS;
  const done: Record<JourneyStep, boolean> = {
    birth: birthDate !== null, time: time !== undefined, origin: city !== undefined,
    chart: confirmedChart === chartDoneKey, relationship: relationship !== null, futureGoals: futureGoals.length > 0,
  };
  const firstIncomplete = path.findIndex((step) => !done[step]);
  const currentStep = path.findIndex((step) => step === page);
  const progress = currentStep >= 0 ? currentStep + 1 : page === 'home' ? 0 : path.length + 1;
  const finishChart = useCallback(() => setConfirmedChart(chartDoneKey), [chartDoneKey]);
  const needsReading = !returningReport && (page === 'reveal' || page === 'report') && firstIncomplete === -1;
  const sky = birthDate && needsReading
    ? getSkyPreview(birthDate, time, birthplace) : null;
  const answers = gender && relationship ? {
    gender, relationship, goals: futureGoals, ...(legacyColor && { color: legacyColor.id }), ...(legacyElement && { element: legacyElement }),
  } : null;
  const signature = needsReading && birthDate && answers && time !== undefined && birthplace !== undefined
    ? JSON.stringify(reportInput(birthDate, time, birthplace, answers, language, reportYear)) : null;
  const remote = useRemoteReport(signature, returningReport);
  const paid = remote.reading?.payment?.state === 'paid';
  const reportId = remote.reading?.id;
  const full = !!remote.reading?.full;
  const [generatingId, setGeneratingId] = useState<string>();
  const bookReport = remote.reading?.bookReport;
  const book = bookReport?.natal?.book;
  const savedLanguage = bookReport?.input.profile.language ?? remote.reading?.returnInput?.profile?.language;
  const reportLanguage = savedLanguage === 'zh' ? 'zh-CN' : savedLanguage === 'th' ? 'th' : language;
  const visiblePage = paid && (!full || generatingId === reportId) ? 'generating_full' : book ? 'full_report'
    : returningReport ? 'report' : page === 'report' && !remote.reading ? 'reveal' : page;
  useEffect(() => {
    if (visiblePage === 'birth' || visiblePage === 'time') {
      // Start after the landing screen. The city picker reuses these promises and handles retries.
      void loadRegions(undefined, { includeUS: false }).catch(() => {});
    }
  }, [visiblePage]);
  useEffect(() => {
    if (!paid || !full) { setGeneratingId(paid ? reportId : undefined); return; }
    // Let the progress bar reach 100% on completion. A ready report opens immediately on a revisit.
    if (generatingId !== reportId) return;
    const timer = window.setTimeout(() => setGeneratingId(undefined), window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 520);
    return () => window.clearTimeout(timer);
  }, [paid, full, reportId, generatingId]);
  const natal = chart && remote.reading ? reportChart(chart, remote.reading.points) : chart;
  const astrologyReading = needsReading && birthDate && natal && gender
    ? createReading({
      birthDate, chart: natal, gender, favoriteElement: legacyElement, color: legacyColor, relationship, futureGoals,
    }, language) : null;
  const returningView = useMemo(() => returningReport && visiblePage === 'report' && remote.reading
    ? restoreReportView(remote.reading, language) : null, [returningReport, visiblePage, remote.reading, language]);
  const reportReading = returningReport ? returningView?.reading : astrologyReading;
  const reportSky = returningReport ? returningView?.sky : sky;

  useEffect(() => {
    if (birthplace !== undefined || !resume?.city || (page !== 'reveal' && page !== 'report')) return;
    let active = true;
    void restoreLegacyBirthplace(resume).then((place) => {
      if (!active) return;
      if (place) setBirthplace(place); else setPage('origin');
    }).catch(() => { if (active) setPage('origin'); });
    return () => { active = false; };
  }, [birthplace, page, resume]);

  useEffect(() => {
    if (returningReport) return;
    if ((page === 'reveal' || page === 'report') && gender && relationship) {
      if (birthplace !== undefined) saveEntry('lunamu-survey', { page, birth, time, city, birthplace, reportYear, gender, relationship,
        goals: futureGoals, ...(legacyColor && { color: legacyColor.id }), ...(legacyElement && { element: legacyElement }) });
    } else saveEntry('lunamu-survey', null);
  }, [returningReport, page, birth, time, city, birthplace, reportYear, gender, relationship, futureGoals, legacyColor, legacyElement]);

  const surface = visiblePage === 'home' ? 'welcome' : visiblePage === 'reveal' ? 'generating_preview'
    : visiblePage === 'report' ? !reportId ? 'report_loading' : full ? 'full_report' : 'preview_report' : visiblePage;
  const lastSurface = useRef<string>();
  const paidNotice = useRef<string>();
  const [dismissedGift, setDismissedGift] = useState(() => readEntry<string>(paidGiftKey));
  const showPaidGift = surface === 'full_report' && paid && !!remote.reading?.claim &&
    dismissedGift !== reportId && !location.hash.startsWith('#book-');
  useLayoutEffect(() => {
    if (lastSurface.current !== surface) {
      lastSurface.current = surface;
      track(surface, surface === 'generating_preview' && page === 'reveal' ? 'generate' : 'view');
      if (surface === 'report_loading') trackUi(continuedWallet ? 'external_opened' : 'wallet_return');
    }
    if (paid && reportId && paidNotice.current !== reportId) {
      paidNotice.current = reportId;
      trackUi('payment_result');
    }
    if (!paid) paidNotice.current = undefined;
  }, [surface, page, paid, reportId, continuedWallet]);

  const arrivedReport = useRef<string>();
  const shownReport = useRef<string>();
  useEffect(() => {
    // The gift covers the book. Count a read only after the visitor can see the report.
    if (surface !== 'full_report') arrivedReport.current = undefined;
    if (!reportId || (surface !== 'preview_report' && surface !== 'full_report')) {
      shownReport.current = undefined;
      return;
    }
    const show = () => {
      if (document.hidden) return;
      if (surface === 'full_report' && arrivedReport.current !== reportId) {
        arrivedReport.current = reportId;
        track(surface, 'report_arrived', reportId);
      }
      if (showPaidGift || shownReport.current === surface + reportId) return;
      shownReport.current = surface + reportId;
      track(surface, 'report_ready', surface === 'full_report' ? reportId : undefined);
      trackReport(reportId, 'seen');
    };
    show();
    document.addEventListener('visibilitychange', show);
    return () => document.removeEventListener('visibilitychange', show);
  }, [surface, reportId, showPaidGift]);

  useEffect(() => {
    if (!remote.failed) return;
    if (surface === 'generating_preview') track(surface, 'generation_failed');
    if (surface === 'report_loading') trackUi('return_load_failed');
  }, [surface, remote.failed]);

  useEffect(() => {
    if (!paid || !reportId) return;
    saveEntry(paymentAttemptKey, null);
    // Wallet back-navigation can restore the survey URL. Keep the paid report address refreshable.
    if (returningReport) return;
    const url = new URL(location.href);
    url.searchParams.set('id', reportId);
    url.searchParams.set('payment_return', '1');
    try { history.replaceState(history.state, '', url); } catch { /* The saved survey remains usable. */ }
  }, [paid, reportId, returningReport]);

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.title = copy.pageTitle;
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.pageDescription);
  }, [language, copy]);

  useEffect(() => {
    if (previousPage.current === visiblePage) return;
    previousPage.current = visiblePage;
    const chapter = visiblePage === 'full_report' && location.hash.startsWith('#book-')
      ? document.getElementById(location.hash.slice(1)) : null;
    if (chapter) {
      chapter.focus({ preventScroll: true });
      chapter.scrollIntoView({ block: 'start' });
      return;
    }
    document.getElementById('page-title')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [visiblePage]);

  function changeLanguage(nextLanguage: Language) {
    if (nextLanguage === language) return;
    const change = () => { saveLanguage(nextLanguage); setLanguage(nextLanguage); };
    if (returningReport) change(); else leaveReport(change);
  }

  function leaveReport(leave: () => void) {
    if (!paymentRef.current?.offerOnExit(leave)) leave();
  }

  function goHome() {
    leaveReport(() => {
      if (returningReport && location.hostname === 'fatescope.top') {
        // Leave the legacy wallet return without forwarding the report ID or access grant.
        window.location.replace('https://fateluma.top/zx/');
        return;
      }
      if (returningReport && currentContinuation()) {
        // A fresh survey in this browser must not inherit another session's ad visit.
        window.location.replace(location.pathname);
        return;
      }
      if (returningReport || paid) {
        const url = new URL(location.href);
        url.searchParams.delete('payment_return');
        url.searchParams.delete('id');
        if (url.hash.startsWith('#book-') || url.hash === '#page-title') url.hash = '';
        try { history.replaceState(history.state, '', url); } catch { /* Current page still works. */ }
        setReturningReport(null);
      }
      setPage('home');
    });
  }

  function startReading(nextGender: GenderId) {
    track('welcome', 'click_welcome_start');
    setReportYear(today.getUTCFullYear());
    setGender(nextGender);
    new Image().src = astrologerPortrait;
    setPage('birth');
  }

  function goBack() {
    setPage(path[currentStep - 1] ?? 'home');
  }

  function openReport() {
    if (!reportId) return;
    setPage('report');
  }

  function goForward() {
    if (page === 'birth') track(page, 'select_birth_date');
    if (page === 'time') track(page, 'select_birth_time');
    if (page === 'origin') track(page, 'select_birthplace');
    if (page === 'futureGoals') {
      setLegacyColor(undefined);
      setLegacyElement(undefined);
      trackGenerateClick();
    }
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
    setBirthplace(undefined);
    setConfirmedChart('');
    setRelationship(null);
    setFutureGoals([]);
    setLegacyColor(undefined);
    setLegacyElement(undefined);
    setPage('home');
  }

  const trail = <StarTrail language={language} total={path.length + 1} completed={progress} />;
  const lineContact = full && remote.reading?.claim && (
    <PaidLineContact language={reportLanguage} reportId={remote.reading.id} claim={remote.reading.claim} />
  );

  return (
    <div className="site">
      <CosmicBackground />
      <div className={visiblePage === 'home' ? 'site-shell site-shell--home' : 'site-shell'}
        data-report-preview={!returningReport && visiblePage === 'report' && !full && !remote.reading?.payment || undefined}>
        <header className="site-header flex items-center justify-between gap-2">
          <button data-btn="brand" className="brand flex items-center gap-2 sm:gap-3" type="button" aria-label={copy.homeLink} onClick={goHome}>
            <span className="brand-mark grid shrink-0 place-items-center" aria-hidden="true"><Sparkle size={21} strokeWidth={1.65} fill="currentColor" /></span>
            <span className="brand-word font-display" lang="en">LUNA<span>MU</span><i>.</i></span>
          </button>
          {book && visiblePage === 'full_report' ? <button data-btn="toc_header" type="button" className="flex min-h-11 items-center gap-2 text-sm font-semibold text-gold"
            onClick={() => document.getElementById('book-index')?.scrollIntoView()}><List size={18} />{book.labels.contents}</button>
            : paid ? <span className="flex items-center gap-2 text-sm font-semibold text-acid">
              <CheckCircle2 size={17} />{reportLanguage === 'th' ? 'ชำระเงินสำเร็จ' : '支付成功'}
            </span> : <div className="language-switch flex items-center" role="group" aria-label={copy.languageSelector}>
            {LANGUAGE_OPTIONS.map(({ code, label }) => (
              <button data-btn={code === 'th' ? 'lang_th' : 'lang_zh'} key={code} className="language-option" type="button" lang={code}
                aria-pressed={language === code} onClick={() => changeLanguage(code)}>
                {label}
              </button>
            ))}
          </div>}
        </header>

        <main id="main-content">
          {visiblePage === 'generating_full' && remote.reading ?
            <FullReportGeneration language={reportLanguage} reading={remote.reading} offline={remote.failed} onRetry={remote.retry} />
          : bookReport && book && remote.reading ?
            <RelationshipBookReading key={remote.reading.id} report={bookReport} book={book} reportId={remote.reading.id} onHome={goHome}>
              {lineContact}
            </RelationshipBookReading>
          : returningReport && !returningView ? <section className="mx-auto mt-8 w-full max-w-lg px-2 pb-8" aria-labelledby="page-title">
            <h1 id="page-title" className="step-title text-center" tabIndex={-1}>{copy.report.titlePrefix}{copy.report.defaultName}{copy.report.titleSuffix}</h1>
            {remote.reading && <div className="mt-5 rounded-2xl border border-white/15 bg-ink p-5">
              {remote.reading.portrait && <h2 className="mb-2 text-lg font-bold text-cream">{remote.reading.portrait.title}</h2>}
              <p className="reading-body">{remote.reading.portrait?.text || remote.reading.overview}</p>
            </div>}
            {!remote.reading && <p className="mt-4 text-center text-mist" role="status">{remote.failed ? paymentReturnCopy[language].unavailable : paymentReturnCopy[language].loading}</p>}
            {remote.failed && <div className="mt-4 flex flex-col items-center gap-4">
              <button data-btn="retry_return" className="button button--quiet" type="button" onClick={remote.retry}>{paymentReturnCopy[language].retry}</button>
              <LineFriendLink page="report_loading" support className="text-gold underline">{paymentReturnCopy[language].help}</LineFriendLink>
            </div>}
            {remote.reading?.full?.map(section => <section key={section.key} className="report-detail-section">
              <h2 className="report-detail-title">{section.title}</h2>
              {section.paragraphs.map((paragraph, i) => <p key={i} className="reading-body mt-3 whitespace-pre-line">{paragraph}</p>)}
            </section>)}
            {!paid && remote.reading?.payment && <ReportPayment key={remote.reading.id} ref={paymentRef} reportId={remote.reading.id}
              language={language} offer={remote.reading.payment} onPaid={remote.onPaid} returning continuedWallet={continuedWallet} />}
          </section> : !returningReport && <>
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
          {page === 'origin' && <OriginStep language={language} value={birthplace} onBack={goBack}
            onCity={(place) => { setBirthplace(place); goForward(); }} />}
          {page === 'chart' && chart && <BirthChartStep key={chartDoneKey} language={language} chart={chart}
            complete={done.chart} onComplete={finishChart} onBack={goBack} onNext={goForward} />}
          {page === 'relationship' && <RelationshipStep language={language} value={relationship} onBack={goBack}
            onSelect={(status) => { setRelationship(status); goForward(); }} />}
          {page === 'futureGoals' && <FutureGoalsStep language={language} value={futureGoals}
            onToggle={toggleFutureGoal} onBack={goBack} onNext={goForward} />}
          {visiblePage === 'reveal' && astrologyReading && sky && natal && gender && (
            <ReportReveal key={language} language={language} reading={astrologyReading} sky={sky} chart={natal}
              progress={remote.progress}
              highlight={remote.reading?.highlight} highlightFailed={remote.highlightFailed}
              onRetry={() => {
                if (remote.failed) track('generating_preview', 'retry_generation');
                remote.retry();
              }}
              gender={gender} reportStatus={remote.reading ? 'ready' : remote.failed ? 'failed' : 'loading'} onContinue={openReport} />
          )}
          </>}
          {visiblePage === 'report' && remote.reading && reportReading && reportSky && (
            <Report language={language} reading={reportReading} sky={reportSky} online={remote.reading} giftOpen={showPaidGift}
              paymentRef={paymentRef} onPaid={remote.onPaid} returning={!!returningReport} continuedWallet={returningReport ? continuedWallet : undefined}
              onRetryGuide={remote.highlightFailed ? remote.retry : undefined}
              onBack={returningReport ? goHome : () => leaveReport(() => setPage('futureGoals'))}
              onReset={returningReport ? goHome : restart} />
          )}
          {visiblePage === 'report' && lineContact && <div className="py-8">{lineContact}</div>}
          {showPaidGift && remote.reading?.claim && reportId &&
            <PaymentGiftDialog key={`paid-gift:${reportId}`} paid language={reportLanguage} reportId={reportId}
              claim={remote.reading.claim} onDismiss={() => {
                trackUi('paid_gift_dismiss');
                setDismissedGift(reportId);
              }}/>}
        </main>

      </div>
    </div>
  );
}
