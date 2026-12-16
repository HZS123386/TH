import { ArrowLeft, BookOpen, BriefcaseBusiness, ChevronDown, Coins, Heart, Leaf, Users } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { lotRanks, type Reading } from './fortune';
import { FortunePaper, LotStory } from './LotContent';
import { ReadingActions } from './ReadingActions';
import type { BookmarkAction } from './useReadingHistory';
import { aspects, type Language, type Report } from './report';
import { reportLabels } from './reportText';

const symbols = { work: BriefcaseBusiness, money: Coins, love: Heart, study: BookOpen, friends: Users, health: Leaf };

interface ReportPageProps {
  bookmark: BookmarkAction;
  reading: Reading;
  report: Report;
  language: Language;
  onBack: () => void;
  onDrawAgain: () => void;
  onAskAgain: () => void;
}

export function ReportPage({ reading, bookmark, report, language, onBack, onDrawAgain, onAskAgain }: ReportPageProps) {
  const { lot, interpretation, question } = reading;
  const t = reportLabels(reading, language);
  const title = useRef<HTMLHeadingElement>(null);
  const thai = language === 'th';

  useLayoutEffect(() => {
    document.title = (report.thaiTitle ?? lot.title) + ' · ' + t.page;
    title.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [report, lot, t.page]);

  return (
    <main data-page="full_report" className="report-page relative flex-1" lang={thai ? 'th' : 'zh-CN'}>
      <header className="report-nav sticky top-0 z-10">
        <div className="report-width relative mx-auto flex items-center justify-center">
          <button type="button" data-track="report_back" onClick={onBack} className="report-back absolute left-0 inline-flex items-center gap-1.5" aria-label={t.back}>
            <ArrowLeft size={20} strokeWidth={1.7} aria-hidden="true" />
            <span aria-hidden="true" className={thai ? 'hidden sm:inline' : ''}>{t.back}</span>
          </button>
          <span className="font-serif text-[17px] font-semibold tracking-widest">{t.page}</span>
          <img className="absolute right-0" src="/assets/fortune-seal.svg" width="32" height="32" alt="" />
        </div>
      </header>

      <article className="report-width mx-auto" aria-labelledby="report-heading">
        <header className="report-cover">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium tracking-wider text-[#efc781]">{t.brand}　{t.number}</span>
            <span className="catalog-grade" data-rank={lotRanks[lot.grade]}>{t.grade}</span>
          </div>
          <h1 className="font-serif outline-none" ref={title} tabIndex={-1} id="report-heading">{report.thaiTitle ?? lot.title}</h1>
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
            {thai ? (
              <figure className="report-thai-verse text-center">
                <figcaption className="mb-3 text-sm text-[#daae76]">{t.poem}</figcaption>
                <blockquote className="whitespace-pre-line text-base leading-8 text-[#f4dca0]">{report.thaiVerse}</blockquote>
              </figure>
            ) : <FortunePaper lot={lot} className="report-poem" />}
          </div>
          <section className="report-insight mt-7"><h2>{t.insight}</h2><p>{report.insight}</p></section>

          <section className="report-section">
            <h2>{t.story}</h2>
            <div className="mt-3">
              {thai ? (
                <>
                  <p>{report.thaiStory}</p><p>{report.thaiLesson}</p><p>{report.thaiBackground}</p>
                  <details className="group mt-4">
                    <summary data-track="toggle_original" className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-[#eac383]">
                      {t.source}<ChevronDown className="group-open:rotate-180" size={15} aria-hidden="true" />
                    </summary>
                    <div lang="zh-CN" className="grid gap-4">
                      <p className="font-serif">{lot.title}</p>
                      <FortunePaper lot={lot} />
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
          <ReadingActions reading={reading} bookmark={bookmark} report={report} language={language} drawing={false} onDrawAgain={onDrawAgain} onAskAgain={onAskAgain} />
        </div>
        <p className="my-6 text-center text-xs leading-6 text-[#c0a88b]">{t.note}</p>
      </article>
    </main>
  );
}
