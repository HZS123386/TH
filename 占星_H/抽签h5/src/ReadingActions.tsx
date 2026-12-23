import { Bookmark, CornerDownLeft, Download, RotateCcw, Share2 } from 'lucide-react';
import { useId, useState } from 'react';
import type { Reading } from './fortune';
import { useLanguage } from './Language';
import type { Report } from './report';
import { publicText, reportLabels, savedReport } from './reportText';
import type { BookmarkAction } from './useReadingHistory';
import { track } from './activity';

interface ReadingActionsProps {
  reading: Reading;
  bookmark: BookmarkAction;
  drawing: boolean;
  busy?: boolean;
  report?: Report;
  onDrawAgain: () => void;
  onAskAgain: () => void;
}

export function ReadingActions({ reading, bookmark, drawing, busy, report, onDrawAgain, onAskAgain }: ReadingActionsProps) {
  const [shareState, setShareState] = useState<'idle' | 'sharing' | 'copied' | 'manual' | 'save'>('idle');
  const fieldId = useId();
  const { language, text: translate } = useLanguage();
  const t = reportLabels(reading, language);
  const text = publicText(reading, language);
  const download = report ? savedReport(reading, report, language) : text;

  function downloadReading() {
    const link = document.createElement('a');
    if (!('download' in link) || document.documentElement.dataset.metaBrowser) {
      setShareState('save');
      return;
    }
    try {
      const url = URL.createObjectURL(new Blob(['\uFEFF', download], { type: 'text/plain;charset=utf-8' }));
      link.href = url;
      link.download = [t.brand, t.number, report && t.page].filter(Boolean).join('-') + '.txt';
      document.body.appendChild(link);
      link.click();
      setShareState('idle');
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      setShareState('save');
    } finally {
      link.remove();
    }
  }

  async function shareReading() {
    setShareState('sharing');
    const page = report ? 'full_report' : 'preview_report';
    if (navigator.share) {
      try {
        await navigator.share({ text });
        track('share_success', page);
        setShareState('idle');
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          track('share_cancelled', page);
          setShareState('idle');
          return;
        }
      }
    }

    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        track('share_copied', page);
        setShareState('copied');
        return;
      } catch { /* Embedded browsers may require a manual copy. */ }
    }
    track('share_manual', page);
    setShareState('manual');
  }

  return (
    <div className="reading-actions">
      <div className="reading-action-grid grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <button type="button" className="reading-button reading-button-secondary inline-flex items-center gap-2"
          data-track={bookmark.saved ? 'unsave_lot' : 'save_lot'} aria-pressed={bookmark.saved} onClick={bookmark.toggle} disabled={drawing}>
          <Bookmark size={16} fill={bookmark.saved ? 'currentColor' : 'none'} aria-hidden="true" /> {bookmark.saved ? t.saved : t.save}
        </button>
        <button type="button" className="reading-button reading-button-secondary inline-flex items-center gap-2" data-track="share_lot" onClick={() => void shareReading()} disabled={drawing || shareState === 'sharing'}>
          <Share2 size={16} aria-hidden="true" /> {t.share}
        </button>
        <button type="button" className="reading-button reading-redraw inline-flex items-center gap-2" data-track="draw_again" onClick={onDrawAgain} disabled={drawing || busy}>
          <RotateCcw size={16} aria-hidden="true" /> {drawing ? translate('正在摇签…', 'กำลังเสี่ยงเซียมซี…', 'Drawing…') : t.again}
        </button>
        <button type="button" className="reading-button reading-button-secondary inline-flex items-center gap-2" data-track="ask_again" onClick={onAskAgain} disabled={drawing || busy}>
          <CornerDownLeft size={16} aria-hidden="true" /> {t.ask}
        </button>
      </div>
      {(bookmark.saved || bookmark.temporary || report) && <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 text-xs leading-5 text-[#d7b995]">
        <span role="status">{bookmark.temporary ? t.temporary : bookmark.saved ? t.savedHint : null}</span>
        <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-[#efca87] underline underline-offset-4"
          data-track="download_lot" disabled={drawing} onClick={downloadReading}>
          <Download size={14} aria-hidden="true" />{report ? t.downloadReport : t.download}
        </button>
      </div>}
      {report && <p className="text-center text-xs leading-5 text-[#c7a98b]">{t.privacy}</p>}
      {shareState === 'copied' && <p className="reading-share-status" role="status">{t.copied}</p>}
      {(shareState === 'manual' || shareState === 'save') && (
        <div className="reading-share-status">
          <label htmlFor={fieldId}>{t.manual}</label>
          <textarea id={fieldId} className="reading-share-text block w-full" rows={5} readOnly value={shareState === 'save' ? download : text} onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
    </div>
  );
}
