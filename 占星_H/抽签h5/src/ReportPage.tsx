import { ArrowLeft, BookOpen, BriefcaseBusiness, ChevronDown, Coins, Gift, Heart, Leaf, Users } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { lotRanks, type Reading } from './fortune';
import { FortunePaper, LotStory } from './LotContent';
import { ReadingActions } from './ReadingActions';
import type { BookmarkAction } from './useReadingHistory';
import { aspects, type Language, type Report } from './report';
import { reportLabels, translatedSource } from './reportText';
import { fieldsFor, requestFor } from './report';
import { LanguageSwitch, useLanguage } from './Language';
import { useReportLanguage } from './useReport';

const symbols = { work: BriefcaseBusiness, money: Coins, love: Heart, study: BookOpen, friends: Users, health: Leaf };

interface ReportPageProps {
  orderId: string;
  bookmark: BookmarkAction;
  reading: Reading;
  report: Report;
  language: Language;
  onShowGift: () => void;
  onBack: () => void;
  onDrawAgain: () => void;
  onAskAgain: () => void;
}

export function ReportPage({ orderId, reading, bookmark, report: original, language: sourceLanguage, onShowGift, onBack, onDrawAgain, onAskAgain }: ReportPageProps) {
  const { lot, interpretation, question } = reading;
  const { language, change, text } = useLanguage();
  const input = requestFor(reading, language);
  const { report, failed, progress, retry } = useReportLanguage(orderId, original, sourceLanguage, language, input);
  const local = report && translatedSource(report, language);
  const t = reportLabels(reading, language);
  const title = useRef<HTMLHeadingElement>(null);
  const heading = local?.title ?? (language === 'zh' ? lot.title : t.number);

  useLayoutEffect(() => {
    document.title = heading + ' · ' + t.page;
    if (!report) return;
    if (!document.documentElement.classList.contains('ritual-open')) title.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [report, heading, t.page]);

  return (
    <main data-page="full_report" className="report-page relative flex-1" lang={language === 'zh' ? 'zh-CN' : language}>
      <header className="report-nav sticky top-0 z-10">
        <div className="report-width relative mx-auto flex items-center justify-center">
          <button type="button" data-track="report_back" onClick={onBack} className="report-back absolute left-0 inline-flex items-center gap-1.5" aria-label={t.back}>
            <ArrowLeft size={20} strokeWidth={1.7} aria-hidden="true" />
            <span aria-hidden="true" className="hidden sm:inline">{t.back}</span>
          </button>
          <span className="font-serif text-[17px] font-semibold tracking-widest">{t.page}</span>
          <div className="absolute right-0"><LanguageSwitch page="full_report" /></div>
        </div>
      </header>

      {!report ? (
        <section className="report-width report-sheet mx-auto mt-8 text-center" role="status">
          <h2>{failed ? text('暂时无法翻译报告','ยังแปลคำทำนายไม่ได้','Translation unavailable')
            : text('正在翻译这份解签…','กำลังแปลคำทำนายของคุณ…','Translating your reading…')}</h2>
          {!failed && <progress className="mt-5 h-2 w-full max-w-md accent-[#dab373]" max={fieldsFor(input).length}
            value={progress} aria-label={text('翻译进度','ความคืบหน้าการแปล','Translation progress')} />}
          <p>{text('原报告已保留，无需再次支付。','เก็บคำทำนายต้นฉบับไว้แล้ว ไม่ต้องชำระเงินซ้ำ','Your original reading is saved. No further payment is needed.')}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-3">
            {failed && <button type="button" data-track="retry_translation" className="reading-button reading-redraw" onClick={retry}>
              {text('重试翻译','ลองแปลอีกครั้ง','Retry translation')}
            </button>}
            <button type="button" data-track="switch_language" className="reading-button reading-button-secondary" onClick={() => change(sourceLanguage)}>
              {text('查看原报告','อ่านต้นฉบับ','Show original')}
            </button>
          </div>
        </section>
      ) : <article className="report-width mx-auto" aria-labelledby="report-heading">
        <header className="report-cover">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium tracking-wider text-[#efc781]">{t.brand}　{t.number}</span>
            <span className="catalog-grade" data-rank={lotRanks[lot.grade]}>{t.grade}</span>
          </div>
          <h1 className="font-serif outline-none" ref={title} tabIndex={-1} id="report-heading">{heading}</h1>
          <p className="mt-3 max-w-[27em] text-balance font-serif text-lg leading-[1.8] text-[#ffe6be] sm:text-xl">{report.lead}</p>
        </header>

        <div className="report-sheet">
          {report.answer && (
            <section className="report-answer mb-7">
              <h2>{question ? t.question : t.focus}</h2>
              <blockquote className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[#efc67a]">{question || t.subject}</blockquote>
              <p>{report.answer}</p>
            </section>
          )}
          <div className="report-opening grid min-w-0 items-center gap-6 md:grid-cols-[minmax(0,1fr)_214px] md:gap-9">
            <div className="grid gap-6">
              <section><h2>{t.meaning}</h2><p>{report.meaning}</p></section>
              <section><h2>{t.overall}</h2><p>{report.overall}</p></section>
            </div>
            {local ? (
              <figure className="report-local-verse text-center">
                <figcaption className="mb-3 text-sm text-[#daae76]">{t.poem}</figcaption>
                <blockquote className="whitespace-pre-line text-base leading-8 text-[#f4dca0]">{local.verse}</blockquote>
              </figure>
            ) : <FortunePaper lot={lot} className="report-poem" />}
          </div>
          <section className="report-insight mt-7"><h2>{t.insight}</h2><p>{report.insight}</p></section>

          <section className="report-section">
            <h2>{t.story}</h2>
            <div className="mt-3">
              {local ? (
                <>
                  <p>{local.story}</p><p>{local.lesson}</p><p>{local.background}</p>
                  <details className="group mt-4">
                    <summary data-track="toggle_original" className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-[#eac383]">
                      {t.source}<ChevronDown className="group-open:rotate-180" size={15} aria-hidden="true" />
                    </summary>
                    <div lang="zh-CN" className="grid gap-4">
                      <p className="font-serif">{lot.title}</p>
                      <FortunePaper lot={lot} original />
                      <LotStory text={interpretation.diangu} />
                    </div>
                  </details>
                </>
              ) : <LotStory text={interpretation.diangu} />}
            </div>
          </section>
          <section className="report-section">
            <h2>{t.guidance}</h2>
            <dl className="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {aspects.map(key => {
                const Icon = symbols[key];
                return (
                  <div key={key}>
                    <dt className="mb-1.5 flex items-center gap-2 font-semibold text-[#e6b968]"><Icon size={17} strokeWidth={1.6} aria-hidden="true" />{t[key]}</dt>
                    <dd>{report[key]}</dd>
                  </div>
                );
              })}
            </dl>
          </section>
          <section className="report-section">
            <h2>{t.advice}</h2>
            <dl className="mt-4 grid gap-4">
              {(['favor', 'avoid'] as const).map(key => (
                <div key={key} className="flex items-start gap-3">
                  <dt className={'advice-mark shrink-0 ' + key}>{t[key]}</dt><dd>{report[key]}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="report-section"><h2>{t.action}</h2><p>{report.action}</p></section>
          <section className="report-closing text-center">
            <h2 className="catalog-divider mx-auto flex max-w-60 items-center justify-center gap-4">{t.closing}</h2>
            <p className="text-balance font-serif">{report.closing}</p>
          </section>
          <ReadingActions key={language} reading={reading} bookmark={bookmark} report={report} drawing={false} onDrawAgain={onDrawAgain} onAskAgain={onAskAgain} />
          <button type="button" data-track="open_paid_gift" onClick={onShowGift}
            className="mx-auto mt-3 flex min-h-11 items-center gap-2 text-sm text-[#efc784]">
            <Gift size={17} aria-hidden="true" />
            {text('查看 LINE 赠礼及领取码','ดูของขวัญ LINE และรหัสรับของขวัญ','View LINE gifts and claim code')}
          </button>
        </div>
        <p className="my-6 text-center text-xs leading-6 text-[#c0a88b]">{t.note}</p>
      </article>}
    </main>
  );
}
