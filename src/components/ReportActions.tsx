import { RotateCcw, Share2 } from 'lucide-react';
import { useState } from 'react';
import { COPY } from '../language';
import type { Language } from '../language';

export function ReportActions({ language, backLabel, shareText, onBack, onReset }: {
  language: Language;
  backLabel: string;
  shareText: string;
  onBack: () => void;
  onReset: () => void;
}) {
  const labels = COPY[language].report;
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'manual'>('idle');

  async function shareReading() {
    setShareStatus('idle');
    if (navigator.share) {
      try {
        await navigator.share({ title: 'LUNAMU', text: shareText });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareText);
      setShareStatus('copied');
    } catch {
      setShareStatus('manual');
    }
  }

  return (
    <>
      <div className="report-actions">
        <button data-btn="back" className="button button--quiet" type="button" onClick={onBack}>{backLabel}</button>
        <button data-btn="report_restart" className="button button--quiet" type="button" onClick={onReset}><RotateCcw size={17} /> {labels.restart}</button>
        <button data-btn="share" className="button button--primary" type="button" onClick={shareReading}><Share2 size={17} /> {labels.share}</button>
      </div>
      <p className="share-status" role="status">
        {shareStatus === 'copied' && labels.copied}
        {shareStatus === 'manual' && labels.copyHint}
      </p>
      {shareStatus === 'manual' && <textarea className="input-control share-text" aria-label={labels.shareText}
        readOnly value={shareText} onFocus={(event) => event.target.select()} rows={4} />}
    </>
  );
}
