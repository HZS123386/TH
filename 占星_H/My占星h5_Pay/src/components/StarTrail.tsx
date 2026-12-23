import { Star } from 'lucide-react';
import type { CSSProperties } from 'react';
import { COPY } from '../language';
import type { Language } from '../language';

type Props = {
  language: Language;
  total: number;
  completed: number;
};

export function StarTrail({ language, total, completed }: Props) {
  const trail = COPY[language].trail;
  const fill = completed * 100 / total;

  return (
    <section className="star-trail" aria-label={trail.title}>
      <div className="trail-heading flex justify-between items-baseline gap-3">
        <p className="trail-title flex items-center gap-2"><Star size={16} aria-hidden="true" /> {trail.title}</p>
        <p className="trail-count text-mist"><strong className="font-display text-acid">{completed}</strong> {trail.total(total)}</p>
      </div>
      <div className="trail-map" role="progressbar" aria-label={trail.progress} aria-valuemin={0}
        aria-valuemax={total} aria-valuenow={completed} aria-valuetext={trail.status(completed, total)}
        style={{ '--trail-fill': fill + '%' } as CSSProperties}>
        <div className="trail-line" aria-hidden="true"><span /></div>
        <div className="trail-echo" aria-hidden="true" />
        <span className="trail-marker" aria-hidden="true" />
      </div>
    </section>
  );
}
