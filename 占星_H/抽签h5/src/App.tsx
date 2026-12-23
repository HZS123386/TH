import { ChevronRight, Feather } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { visualBounds, type MetaBrowser } from './browser';
import { pageForHash } from './catalog';
import { LanguageProvider, LanguageSwitch, useLanguage } from './Language';
import { lotTitle, topicName } from './localizedLot';
import { DrawStage } from './DrawStage';
import { drawLot, type Reading, type TopicChoice } from './fortune';
import { GuideDialog } from './GuideDialog';
import { LineFriendDialog, friendUrl } from './LineFriendDialog';
import { CatalogLink, DrawLink, LotCatalog } from './LotCatalog';
import { ReadingSection } from './ReadingSection';
import { ReadingHistory } from './ReadingHistory';
import { drawRecord, previousReading, useReadingHistory, type DrawRecord } from './useReadingHistory';
import { newId } from './payment';
import { ReportPage } from './ReportPage';
import { questionLimit, reportHash } from './report';
import { usePayment } from './usePayment';
import { track } from './activity';
import { RitualIcon, type RitualIconName } from './RitualIcon';
import { useShakeToDraw } from './useShakeToDraw';

const DRAW_DURATION_MS = 1650;
const REDUCED_DRAW_DURATION_MS = 1050;
const choices: readonly { value: TopicChoice; icon: RitualIconName }[] = [
  { value: 'auto', icon: 'vessel' },
  { value: 'career', icon: 'seal' },
  { value: 'relationship', icon: 'knot' },
  { value: 'money', icon: 'coin' },
  { value: 'study', icon: 'scroll' },
];

export function App(props: { metaBrowser: MetaBrowser | null }) {
  return <LanguageProvider><FortuneApp {...props} /></LanguageProvider>;
}

function FortuneApp({ metaBrowser }: { metaBrowser: MetaBrowser | null }) {
  const { language, thai, text } = useLanguage();
  const [hash, setHash] = useState(window.location.hash);
  const [question, setQuestion] = useState('');
  const [topic, setTopic] = useState<TopicChoice>('auto');
  const [drawing, setDrawing] = useState(false);
  const [guide, setGuide] = useState(false);
  const book = useReadingHistory();
  const {add} = book;
  const [active, setActive] = useState<{reading: Reading; entry: DrawRecord; trigger?: HTMLButtonElement}>();
  const reading = active?.reading;
  const previousLot = useRef<number>();
  const restore = useCallback((result: Reading, id: string) => {
    setActive({reading: result, entry: drawRecord(id, result)});
    previousLot.current = result.lot.number;
    setQuestion(result.question);
    setTopic(result.topic === 'general' ? 'auto' : result.topic);
  }, []);
  const generation = usePayment(restore);
  const { busy, reset, state, prepare, phase } = generation;
  const bookmark = {
    saved: book.saved.some(item => item.id === active?.entry.id),
    temporary: book.temporary,
    toggle: () => {
      if (active && book.toggle(active.entry)) track('save_success', page === 'report' ? 'full_report' : 'preview_report', active.entry.id);
    },
  };
  const page = hash === reportHash && reading && state.status === 'ready' ? 'report' : pageForHash(hash);
  const browsing = page !== 'home';
  const returnAction = useRef<'draw' | 'ask' | 'back'>();
  const viewed = useRef<typeof page>();
  const input = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number>();
  const pendingDraw = useRef<{ reading: Reading; readyAt: number } | null>(null);

  useEffect(() => {
    function navigate() {
      setGuide(false);
      setHash(window.location.hash);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  const finishDraw = useCallback(function finish() {
    window.clearTimeout(timer.current);
    const pending = pendingDraw.current;
    if (!pending || document.hidden) return;

    const remaining = pending.readyAt - Date.now();
    if (remaining > 0) {
      timer.current = window.setTimeout(finish, remaining);
      return;
    }

    // Returning to the page reveals the lot already selected for this draw.
    pendingDraw.current = null;
    previousLot.current = pending.reading.lot.number;
    const entry = drawRecord(newId(), pending.reading);
    setActive({reading: pending.reading, entry});
    add(entry);
    setDrawing(false);
    void prepare(pending.reading, entry.id);
  }, [prepare, add]);

  useEffect(() => {
    window.addEventListener('pageshow', finishDraw);
    document.addEventListener('visibilitychange', finishDraw);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('pageshow', finishDraw);
      document.removeEventListener('visibilitychange', finishDraw);
    };
  }, [finishDraw]);

  useEffect(() => {
    const field = input.current;
    const viewport = window.visualViewport;
    if (!field || !viewport) return;
    const page = document.documentElement;
    let frame = 0;
    let reservedSpace = 0;

    function adjustField() {
      if (!field) return;
      const focused = document.activeElement === field;
      const { height, top, bottom } = visualBounds();
      const keyboardOpen = top + bottom > Math.max(90, (height + top + bottom) * 0.15);
      // Keep the scroll space until the keyboard has closed after a form tap.
      const space = keyboardOpen && (focused || reservedSpace > 0) ? Math.ceil(bottom) : 0;
      if (space !== reservedSpace) {
        reservedSpace = space;
        page.style.setProperty('--question-keyboard-space', `${space}px`);
        frame = window.requestAnimationFrame(adjustField);
        return;
      }

      if (!focused || !viewport || Math.abs(viewport.scale - 1) > 0.02) return;
      const bounds = field.getBoundingClientRect();
      const bottomGap = bounds.bottom - (top + height - 12);
      const scroll = bottomGap > 0 ? Math.ceil(bottomGap) : Math.min(0, Math.floor(bounds.top - top - 12));
      const destination = Math.max(0, Math.min(window.scrollY + scroll, page.scrollHeight - page.clientHeight));
      if (scroll && destination !== window.scrollY) window.scrollTo(0, destination);
    }

    function keepFieldVisible() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(adjustField);
    }

    field.addEventListener('focus', keepFieldVisible);
    field.addEventListener('blur', keepFieldVisible);
    viewport.addEventListener('resize', keepFieldVisible);
    viewport.addEventListener('scroll', keepFieldVisible);
    return () => {
      window.cancelAnimationFrame(frame);
      field.removeEventListener('focus', keepFieldVisible);
      field.removeEventListener('blur', keepFieldVisible);
      viewport.removeEventListener('resize', keepFieldVisible);
      viewport.removeEventListener('scroll', keepFieldVisible);
      page.style.removeProperty('--question-keyboard-space');
    };
  }, []);

  const startDraw = useCallback(() => {
    if (pendingDraw.current || guide || browsing || busy) return;
    reset();
    if (document.activeElement === input.current) input.current?.blur();
    if (window.scrollY > window.innerHeight / 2) window.scrollTo(0, 0);
    const result = drawLot(question, topic, previousLot.current);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    pendingDraw.current = { reading: result, readyAt: Date.now() + (reduced ? REDUCED_DRAW_DURATION_MS : DRAW_DURATION_MS) };
    setDrawing(true);
    finishDraw();
    try { navigator.vibrate?.(24); } catch { /* Some WebViews expose vibration without allowing it. */ }
  }, [finishDraw, guide, browsing, question, topic, busy, reset]);

  const motion = useShakeToDraw(!browsing && !guide && !generation.lineOpen && !drawing && !busy && phase !== 'reviewing' && generation.order?.status !== 'pending', () => {
    track('shake_draw', 'home');
    startDraw();
  });

  const askAgain = useCallback(() => {
    reset();
    setActive(undefined);
    setQuestion('');
    setTopic('auto');
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: 'center' });
  }, [reset]);

  function openRecord(entry: DrawRecord, trigger: HTMLButtonElement) {
    if (busy || pendingDraw.current) return;
    const result = previousReading(entry);
    previousLot.current = entry.number;
    setActive({reading: result, entry, trigger});
    setTopic(result.topic === 'general' ? 'auto' : result.topic);
    setQuestion(result.question);
    generation.revisit(entry.id, result);
  }

  function backToRecords() {
    const button = active?.trigger;
    const target = button?.isConnected ? button : document.getElementById('recent-readings');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  }

  function removeRecord(entry: DrawRecord) {
    book.remove(entry.id);
    if (active?.entry.id !== entry.id) return;
    reset();
    setActive(undefined);
    if (question.trim() === entry.question) {
      setQuestion('');
      setTopic('auto');
    }
  }

  function returnFromReport(action: 'back' | 'draw' | 'ask') {
    returnAction.current = action;
    window.history.back();
  }

  useLayoutEffect(() => {
    if (page === 'report') return;
    const brand = text('黄大仙灵签', 'เซียมซีหว่องไทซิน', 'Wong Tai Sin');
    const title = page === 'catalog' ? text('百签全览', 'เซียมซีทั้ง 100 ใบ', 'All 100 fortunes')
      : page === 'home' ? '' : text('第 ' + page.number + ' 签', 'ใบที่ ' + page.number, 'No. ' + page.number) + ' ' + lotTitle(page, language);
    document.title = title ? title + ' | ' + brand : brand;
  }, [page, language]);

  useLayoutEffect(() => {
    if (viewed.current !== page) {
      viewed.current = page;
      track('view', page === 'report' ? 'full_report' : typeof page === 'string' ? page : 'lot');
    }
    if (page === 'report') {
      returnAction.current = 'back';
      return;
    }
    if (page !== 'home') return;
    // Reports live only in this page's memory. Never put the question or answer in the URL.
    if (window.location.hash === reportHash) {
      try { window.history.replaceState(window.history.state, '', '#/'); }
      catch { /* Restricted history must not interrupt restoring the original order. */ }
      setHash('#/');
    }
    const action = returnAction.current;
    returnAction.current = undefined;
    if (action === 'draw') {
      window.scrollTo(0, 0);
      startDraw();
    } else if (action === 'ask') {
      askAgain();
    } else if (action === 'back') {
      const link = document.getElementById('view-report');
      link?.focus({ preventScroll: true });
      link?.scrollIntoView({ block: 'center' });
    } else {
      window.scrollTo(0, 0);
    }
  }, [page]);

  return (
    <div className={`site-shell relative isolate flex flex-col${page === 'report' ? ' report-shell' : browsing ? ' catalog-shell' : ''}`}>
      <picture className="site-background pointer-events-none" aria-hidden="true">
        <source media="(max-width: 899.98px)" srcSet="/assets/red-moon-mobile.webp" />
        <img src="/assets/red-moon.webp" alt="" decoding="async" />
      </picture>

      <header className="site-header relative z-10" hidden={page === 'report'}>
        <div className="site-width mx-auto flex w-full items-center justify-between">
          <div className="brand inline-flex items-center gap-3">
            <img className="brand-seal" src="/assets/fortune-seal.svg" width="41" height="41" alt="" />
            <span className="font-serif">{text('黄大仙灵签', 'เซียมซีหว่องไทซิน', 'Wong Tai Sin')}</span>
          </div>
          <div className="header-actions flex items-center gap-2">
            <LanguageSwitch page={page === 'home' ? 'home' : page === 'catalog' ? 'catalog' : 'lot'} />
            {page === 'home' ? (
              <button type="button" data-track="open_guide" className="guide-button inline-flex items-center gap-2.5" onClick={() => setGuide(true)} disabled={drawing || busy}>
                <RitualIcon name="scroll" size={19} />
                <span>{text('求签指南', 'วิธีเสี่ยงเซียมซี', 'How to draw')}</span>
              </button>
            ) : page === 'catalog' ? <DrawLink /> : <CatalogLink />}
          </div>
        </div>
      </header>

      <main hidden={browsing} className="relative flex flex-1 flex-col">
        {(phase === 'restoring' || phase === 'restoreError') && (
          <section data-page="preview_report" className="site-width mx-auto mt-6 rounded-xl border border-[#805032] bg-[#2a1714] p-5 text-center">
            <p role="status">{phase === 'restoring' ? text('正在核对支付结果，恢复原签…', 'กำลังตรวจสอบการชำระเงินและเรียกใบเซียมซีเดิม…', 'Checking payment and restoring your fortune…') : generation.notice}</p>
            {generation.recoveryCode && <p className="mt-3 text-sm leading-6 text-[#eacda8]">
              {text('找不到原页面？请将查询码发给客服核对。','หาหน้าเดิมไม่พบใช่ไหม ส่งรหัสนี้ให้เจ้าหน้าที่ตรวจสอบ','Lost the original page? Send this code to support for verification.')}
              <strong className="mx-2 select-all font-mono">{generation.recoveryCode}</strong>
              <a href={friendUrl} data-track="order_support" rel="noreferrer" className="inline-block py-2 underline">{text('联系 LINE 客服','ติดต่อทาง LINE','Contact LINE support')}</a>
            </p>}
            {phase === 'restoreError' && <div className="mt-2 flex justify-center gap-6 text-[#f4ce84]">
              <button data-track="retry_restore" className="min-h-11" onClick={() => void generation.check('return')}>{text('重新查询', 'ตรวจสอบอีกครั้ง', 'Check again')}</button>
              <button data-track="dismiss_restore" className="min-h-11" onClick={reset}>{text('回到签筒', 'กลับไปที่กระบอกเซียมซี', 'Back to the cup')}</button>
            </div>}
          </section>
        )}
        <div className="site-width experience-grid mx-auto grid w-full flex-none">
          <div className="intro min-w-0">
            <h1 className="hero-title font-serif">
              {thai ? <>เสี่ยง<span>เซียมซี</span></> : language === 'en' ? <>Draw a <span>fortune</span></> : <>静心<span>求签</span></>}
            </h1>
            <p className="hero-description">{text('写下心中所问，点签筒或摇一摇。', 'ตั้งจิตอธิษฐาน แล้วแตะกระบอกหรือเขย่าโทรศัพท์', 'Hold a question in mind. Tap the cup or shake your phone.')}</p>
          </div>

          <DrawStage
            drawing={drawing}
            disabled={busy}
            durationMs={DRAW_DURATION_MS}
            motion={motion}
            onDraw={startDraw}
            onBrowserHelp={metaBrowser ? () => setGuide(true) : undefined}
          />

          <form className="question-panel min-w-0" aria-busy={drawing} onSubmit={(event) => { event.preventDefault(); startDraw(); }}>
            <div className="question-heading flex items-center justify-between gap-3">
              <label htmlFor="question" className="inline-flex items-center gap-2.5">
                <Feather size={17} strokeWidth={1.55} aria-hidden="true" />
                {text('写下你的问题', 'เขียนคำถามของคุณ (ไม่บังคับ)', 'Your question (optional)')}
              </label>
              <span className="letter-count" aria-hidden="true">{question.length} / {questionLimit}</span>
            </div>

            <textarea
              id="question"
              ref={input}
              className="question-input block w-full resize-none transition-colors duration-200"
              rows={2}
              maxLength={questionLimit}
              value={question}
              placeholder={text('例如：我该接受这份新工作吗？', 'เช่น ฉันควรรับงานใหม่นี้ไหม', 'Should I take this new job?')}
              onChange={(event) => setQuestion(event.target.value)}
              readOnly={drawing || busy}
            />

            <fieldset className="topic-list grid min-w-0 grid-cols-5 gap-1.5 sm:gap-2" disabled={drawing || busy}>
              <legend className="sr-only">{text('解签主题，随心时自动识别', 'เลือกเรื่องที่อยากถาม หากเลือกทั่วไป ระบบจะดูจากคำถาม', 'Choose a topic. Auto uses your question.')}</legend>
              {choices.map(({ value, icon }) => (
                <label className="topic-chip" key={value}>
                  <input className="sr-only" type="radio" data-track="select_topic" name="topic" value={value} checked={topic === value} onChange={() => setTopic(value)} />
                  <span><RitualIcon name={icon} size={18} />{value === 'auto' ? text('随心', 'ทั่วไป', 'Auto') : topicName(value, language, true)}</span>
                </label>
              ))}
            </fieldset>

            <button data-track="draw_submit" className="draw-button relative flex w-full items-center justify-center gap-2.5" type="submit" disabled={drawing || busy}>
              <RitualIcon name="slip" size={19} />
              {drawing ? text('签筒摇动中…', 'กำลังเขย่ากระบอก…', 'Drawing…') : text('抽一支签', 'เสี่ยงเซียมซี', 'Draw a fortune')}
              {!drawing && <ChevronRight className="draw-arrow absolute" size={18} strokeWidth={1.55} aria-hidden="true" />}
            </button>
          </form>
        </div>
        {reading ? (
          <ReadingSection key={active.entry.id} reading={reading} drawing={drawing} generation={generation}
            bookmark={bookmark} backToRecords={active.trigger ? backToRecords : undefined}
            onDrawAgain={startDraw} onAskAgain={askAgain} />
        ) : (
          <section className="site-width waiting-reading mx-auto grid min-w-0 place-items-center text-center" aria-labelledby="waiting-reading-title" aria-busy={drawing}>
            <div className="max-w-lg">
              <span className="waiting-reading-mark font-serif" aria-hidden="true">籤</span>
              <p className="waiting-reading-status">{drawing ? text('正在摇签', 'กำลังเสี่ยงเซียมซี', 'Drawing…') : text('等待抽签', 'รอผลเซียมซี', 'Awaiting your draw')}</p>
              <h2 id="waiting-reading-title" className="waiting-reading-title font-serif">{text('一事一问，静候签文', 'ตั้งใจถามทีละเรื่อง แล้วรอคำทำนาย', 'One question at a time')}</h2>
              <p className="waiting-reading-copy">{text('问题可以留空，在心里默念即可。抽签后可免费阅读签诗与典故，支付后自动生成完整解签。', 'จะนึกคำถามไว้ในใจก็ได้ เมื่อได้ใบเซียมซีแล้ว อ่านกลอนและเรื่องเล่าได้ฟรี หลังชำระเงิน ระบบจะจัดทำคำทำนายฉบับเต็มให้ทันที', 'You can keep your question to yourself. The verse and story are free to read. Your full reading is prepared after payment.')}</p>
            </div>
          </section>
        )}
        <ReadingHistory book={book} disabled={drawing || busy} onOpen={openRecord} onRemove={removeRecord}/>
        <nav aria-label={text('查阅签文', 'อ่านใบเซียมซี', 'Explore the fortunes')} className="mb-6 flex justify-center">
          <CatalogLink disabled={drawing || busy} />
        </nav>
      </main>

      {page === 'report' && reading && generation.order && state.status === 'ready' && (
        <ReportPage key={generation.order.id} orderId={generation.order.id} reading={reading} bookmark={bookmark} language={state.input.language} report={state.report}
          onShowGift={generation.showPaidGift}
          onBack={() => returnFromReport('back')} onDrawAgain={() => returnFromReport('draw')} onAskAgain={() => returnFromReport('ask')} />
      )}
      {page !== 'home' && page !== 'report' && (
        <main className="relative flex-1">
          <LotCatalog page={page} />
        </main>
      )}

      <footer className="site-footer relative" hidden={page === 'report'}>
        <div className="site-width mx-auto flex w-full items-center justify-center gap-2">
          <span className="footer-diamond" aria-hidden="true" />
          {text('签文供自我反思与娱乐参考', 'คำทำนายใช้เพื่อความบันเทิงและการทบทวนตนเอง', 'For reflection and entertainment only')}
        </div>
      </footer>

      {guide && <GuideDialog metaBrowser={metaBrowser} onDismiss={() => setGuide(false)} />}
      {!guide && (page === 'home' || page === 'report') && reading && generation.lineOpen && generation.order && (
        <LineFriendDialog key={generation.order.id + generation.order.status} reading={reading} generation={generation} />
      )}
    </div>
  );
}
