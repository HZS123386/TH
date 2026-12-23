import { ArrowLeft, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from './Language';
import { gradeName, localizeLot, lotLabel, nextStepFor, topicName } from './localizedLot';
import { lotRanks, type Reading } from './fortune';
import { FortunePaper, GuidanceList, LotStory } from './LotContent';
import { ReadingActions } from './ReadingActions';
import type { BookmarkAction } from './useReadingHistory';
import { ReportButton } from './ReportButton';
import type { usePayment } from './usePayment';

interface ReadingSectionProps {
  reading: Reading;
  bookmark: BookmarkAction;
  backToRecords?: () => void;
  drawing: boolean;
  generation: ReturnType<typeof usePayment>;
  onDrawAgain: () => void;
  onAskAgain: () => void;
}

export function ReadingSection({ reading, bookmark, backToRecords, drawing, generation, onDrawAgain, onAskAgain }: ReadingSectionProps) {
  const { lot, question, topic } = reading;
  const { text, language } = useLanguage();
  const local = localizeLot(lot, language);
  const [openReading, setOpenReading] = useState<Reading | null>(null);
  const expanded = openReading === reading;
  const result = useRef<HTMLElement>(null);
  const disclosure = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const section = result.current;
    if (!section || generation.busy || (!backToRecords && generation.order?.status === 'pending')) return;
    const frame = window.requestAnimationFrame(() => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [reading]);

  useEffect(() => {
    if (!expanded) return;
    const frame = window.requestAnimationFrame(() => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      disclosure.current?.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [expanded]);

  return (
    <section data-page="preview_report" ref={result} tabIndex={-1} aria-labelledby="reading-title" aria-busy={drawing} className="site-width reading-section mx-auto min-w-0">
      {backToRecords && <div className="mb-4 border-b border-[#d1a45d44] pb-3 text-sm text-[#eaca99]">
        <button type="button" data-track="back_to_records" className="inline-flex min-h-11 items-center gap-2"
          onClick={backToRecords} disabled={drawing}>
          <ArrowLeft size={16} aria-hidden="true"/>{text('返回列表','กลับไปที่รายการ','Back to records')}
        </button>
        {question && <p className="mb-1 whitespace-pre-wrap break-words leading-6 text-[#f7ead7]">{text('当时所问','คำถามเดิม','Original question')}　{question}</p>}
      </div>}
      <header className="reading-header flex items-center gap-4 sm:gap-5">
        <span className="reading-seal grid shrink-0 place-items-center font-serif" aria-hidden="true">{lot.number}</span>
        <div className="min-w-0">
          <p className="reading-tag">{lotLabel(lot.number, language, true)}</p>
          <h2 id="reading-title" className="reading-title font-serif">{local.title}</h2>
          <span className="fortune-rank inline-block" data-rank={lotRanks[lot.grade]}>{gradeName(lot.grade, language)}</span>
        </div>
      </header>

      <div className="reading-preview grid gap-5 md:grid-cols-[minmax(0,1fr)_218px] md:grid-rows-[min-content_1fr] md:gap-x-7">
        <div className="reading-meaning min-w-0">
          <h3>{text('白话签意','ความหมายของใบนี้','What the verse means')}</h3>
          <p>{local.meaning}</p>
        </div>

        <FortunePaper lot={lot} className="md:col-start-2 md:row-span-2 md:row-start-1" />

        <div className="reading-summary min-w-0">
          <h3>{text('摘要','ใจความสำคัญ','At a glance')}</h3>
          <p className="text-balance text-base font-medium text-[#f1e1c8]">{local.summary}</p>
        </div>
      </div>

      <section aria-labelledby="reading-focus-title" className="reading-focus mt-[18px] rounded-xl border border-[#795330] bg-[#2a1512] p-4 sm:px-5 sm:py-[18px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 id="reading-focus-title" className="rounded-full bg-[#deb35a] px-3 py-1 text-xs font-semibold text-[#2a160e]">{text('你的关注','เรื่องที่คุณสนใจ','Your focus')}</h3>
          <span className="reading-topic text-sm font-semibold text-[#e4b957]">{topicName(topic, language)}</span>
        </div>
        <p className="reading-focus-outlook mt-2.5 text-balance text-base font-medium leading-[1.8] text-[#f7ead7] sm:text-lg">{local.focus[topic]}</p>
      </section>

      <button
        data-track={expanded ? 'close_guidance' : 'open_guidance'}
        ref={disclosure}
        type="button"
        className="reading-disclosure flex w-full flex-wrap items-center justify-between gap-2 text-left"
        aria-expanded={expanded}
        aria-controls="reading-details"
        onClick={() => setOpenReading(expanded ? null : reading)}
        disabled={drawing || generation.busy}
      >
        <span>{text('其他方面的指引','คำแนะนำด้านอื่น ๆ','Further guidance')}</span>
        <span className="inline-flex items-center gap-2">
          {expanded ? text('收起解读','ย่อคำทำนาย','Show less') : text('查看解读','อ่านเพิ่มเติม','Read more')}
          <ChevronDown size={17} strokeWidth={1.65} aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />
        </span>
      </button>

      <section id="reading-details" aria-labelledby="reading-details-title" className="reading-details" hidden={!expanded}>
        <h3 id="reading-details-title" className="font-serif">{text('本签解读','คำทำนายประจำใบ','Your fortune')}</h3>
        <div className="grid gap-4">
          <div>
            <h4>{text('签题与典故','เรื่องเล่าประจำใบ','The story behind this stick')}</h4>
            <LotStory text={local.story} lot={lot} />
          </div>
          <GuidanceList local={local} />
          {question && (
            <div>
              <h4>{text('结合你的问题','สำหรับคำถามของคุณ','Your question')}</h4>
              <blockquote className="reading-question">{question}</blockquote>
              <p className="mt-2">{nextStepFor(reading, language)}</p>
            </div>
          )}
        </div>
      </section>
      <ReportButton reading={reading} generation={generation} disabled={drawing} />
      <ReadingActions key={lot.number + language} reading={reading} bookmark={bookmark} drawing={drawing} busy={generation.busy} onDrawAgain={onDrawAgain} onAskAgain={onAskAgain} />
    </section>
  );
}
