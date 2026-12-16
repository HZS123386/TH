import { Check, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { COPY } from '../language';
import type { Language } from '../language';
import { RELATIONSHIP_COPY, RELATIONSHIP_STATUSES } from '../relationship';
import type { RelationshipStatus } from '../relationship';

const motifs = {
  partnered: {
    tint: '#f4b3cc',
    art: <>
      <path d="M17 28S5 21 5 14.6c0-5.3 7.3-7 11-1.3 3.7-5.7 11-4 11 1.3 0 5.4-10 13.4-10 13.4Z" fill="currentColor" fillOpacity=".12" />
      <path d="M22 6.8c1.3-2.8 4.7-2.8 5.8-.6 2-2.2 5.1-1.2 5.1 1.4 0 2.8-4.7 5.8-6 6.5" />
      <circle cx="7" cy="27" r="1" fill="currentColor" stroke="none" />
    </>,
  },
  recentlySeparated: {
    tint: '#c5b6f2',
    art: <>
      <path d="M15 28.5C10 25 4 20.2 4 14c0-5.6 6.3-8.5 11.3-4.2l2.2 2.1-3.8 6 3.1 2.3L15 28.5Z" fill="currentColor" fillOpacity=".1" />
      <path d="M22 9.2c4.7-4.6 10.1-1.5 10.1 3.6 0 6-5.4 10.3-11.6 14.6l1.8-8.2-3.4-2.2 3.1-4.8" />
      <path d="m25 3.5.6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6Z" fill="currentColor" stroke="none" />
    </>,
  },
  engaged: {
    tint: '#f5d29a',
    art: <>
      <circle cx="17" cy="22" r="8.8" />
      <path d="m11 8.8 2.8-3.5h6.4L23 8.8 17 15Zm0 0h12m-7.7 0 1.7 5.5 1.7-5.5" fill="currentColor" fillOpacity=".1" />
      <path d="m29 9 .8 2.5 2.5.8-2.5.8-.8 2.5-.8-2.5-2.5-.8 2.5-.8Z" fill="currentColor" stroke="none" />
    </>,
  },
  married: {
    tint: '#edd2a6',
    art: <>
      <ellipse cx="13.2" cy="20" rx="8.2" ry="8.9" transform="rotate(-27 13.2 20)" />
      <path d="M17 11.8a8.6 8.6 0 1 1 1.4 14.6m-2.7-3.9a8.7 8.7 0 0 1-.1-6" />
      <path d="m24.3 4 .7 2.3 2.4.8-2.4.7-.7 2.4-.7-2.4-2.4-.7 2.4-.8Z" fill="currentColor" stroke="none" />
    </>,
  },
  seeking: {
    tint: '#f2c98e',
    art: <>
      <path d="m25 5.5 1.8 5.4 5.5 1.8-5.5 1.9-1.8 5.3-1.9-5.3-5.4-1.9 5.4-1.8Z" fill="currentColor" fillOpacity=".16" />
      <path d="M22.5 18.5C18 25 10.5 28.5 4 28m14.5-12.5C15.4 19.7 11.8 22 8 23.2" />
      <circle cx="5.2" cy="17.5" r="1" fill="currentColor" stroke="none" />
    </>,
  },
  single: {
    tint: '#b7d9ef',
    art: <>
      <path d="M22.6 6.1A12 12 0 1 0 29.3 25a10.9 10.9 0 0 1-6.7-18.9Z" fill="currentColor" fillOpacity=".13" />
      <path d="M10.8 22q2 2.1 4.2.1" />
      <path d="m28 9.8.8 2.6 2.6.8-2.6.8-.8 2.6-.8-2.6-2.6-.8 2.6-.8Z" fill="currentColor" stroke="none" />
    </>,
  },
  complicated: {
    tint: '#a6d8d6',
    art: <>
      <path d="M7 24c-5-1-2.5-8.1 3.6-12.2s13.8-4.4 14.2-.8c.5 4.2-12.7 10.4-11.4 14.2 1.2 3.7 10.9.5 15.6-4.8" />
      <path d="M8.3 10.7c2.9 1.3 5.3 3.1 7.6 5.4m4 4.4c2.8 2.9 4.6 4.4 7.2 5.4" opacity=".7" />
      <circle cx="7.1" cy="10.1" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="30" cy="19.4" r="1.7" fill="currentColor" stroke="none" />
    </>,
  },
} satisfies Record<RelationshipStatus, { tint: string; art: ReactNode }>;

type Props = {
  language: Language;
  value: RelationshipStatus | null;
  onSelect: (status: RelationshipStatus) => void;
  onBack: () => void;
};

export function RelationshipStep({ language, value, onSelect, onBack }: Props) {
  const { title, options } = RELATIONSHIP_COPY[language];
  return (
    <section className="relationship-step route-enter mx-auto max-w-md" aria-labelledby="page-title">
      <h1 className="step-title text-center" id="page-title" tabIndex={-1}>
        {title.lead}<span className="text-acid">{title.accent}</span><span className="inline-block">{title.end}</span>
      </h1>
      <div className="relationship-options grid" role="group" aria-labelledby="page-title">
        {RELATIONSHIP_STATUSES.map((status) => {
          const selected = value === status;
          const { tint, art } = motifs[status];
          const Indicator = selected ? Check : ChevronRight;
          return (
            <button data-btn={`status_${status}`} key={status} type="button" data-status={status} aria-pressed={selected}
              className="relationship-option flex w-full items-center gap-3.5 rounded-xl text-start" onClick={() => onSelect(status)}>
              <svg className="relationship-symbol shrink-0" viewBox="0 0 36 36" aria-hidden="true" focusable="false"
                fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" style={{ color: tint }}>
                {art}
              </svg>
              <span className="min-w-0 flex-1">{options[status].label}</span>
              <Indicator className="relationship-indicator shrink-0" size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <div className="relationship-actions flex justify-center">
        <button data-btn="back" className="button button--quiet" type="button" onClick={onBack}>{COPY[language].back}</button>
      </div>
    </section>
  );
}
