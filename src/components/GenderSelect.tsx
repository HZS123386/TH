import { useId } from 'react';
import { COPY } from '../language';
import type { GenderId, Language } from '../language';
import '../gender-select.css';

type Props = {
  language: Language;
  value: GenderId | null;
  onSelect: (gender: GenderId) => void;
};

const GENDERS: GenderId[] = ['female', 'male', 'nonbinary'];

function GenderSymbol({ gender }: { gender: GenderId }) {
  return (
    <svg className="gender-symbol" viewBox="0 0 108 108" fill="none" aria-hidden="true">
      <g className="gender-symbol-orbit" stroke="currentColor" strokeWidth=".65">
        <ellipse cx="54" cy="54" rx="47" ry="17" opacity=".28" />
        <path d="M7 54c0 9.4 21 17 47 17" opacity=".8" />
        <circle cx="101" cy="54" r="1.9" fill="currentColor" stroke="none" />
      </g>
      <g className="gender-symbol-stars" fill="currentColor">
        <path d="m23 22 1.4 4.6L29 28l-4.6 1.4L23 34l-1.4-4.6L17 28l4.6-1.4Z" />
        <circle cx="87" cy="80" r="1.5" />
        <circle cx="86" cy="16" r=".8" />
        <circle cx="16" cy="74" r=".8" />
      </g>
      <g className="gender-symbol-glyph" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
        {gender === 'female' && <>
          <circle cx="54" cy="43" r="17" />
          <path d="M54 60v25M44 75h20" />
        </>}
        {gender === 'male' && <>
          <circle cx="46" cy="60" r="18" />
          <path d="m59 47 21-21M65 26h15v15" />
        </>}
        {gender === 'nonbinary' && <>
          <circle cx="54" cy="64" r="17" />
          <path d="M54 47V18M45 27h18m-15.4-6.4 12.8 12.8m0-12.8L47.6 33.4" />
        </>}
      </g>
    </svg>
  );
}

export function GenderSelect({ language, value, onSelect }: Props) {
  const headingId = useId();
  const copy = COPY[language].gender;

  return (
    <section className="gender-select" aria-labelledby={headingId}>
      <h2 id={headingId} className="gender-heading mb-6">{copy.heading}</h2>
      <div className="gender-options grid grid-cols-3 gap-2 sm:gap-3">
        {GENDERS.map((gender) => (
          <button data-btn={`gender_${gender}`} key={gender} className="gender-option relative flex min-w-0 flex-col items-center justify-start"
            type="button" data-gender={gender} aria-pressed={value === gender} onClick={() => onSelect(gender)}>
            <span className="gender-aura" aria-hidden="true" />
            <GenderSymbol gender={gender} />
            <span className="gender-label">{copy.options[gender]}</span>
            <span className="gender-description">
              <span>{copy.descriptions[gender].lead}</span>
              <span>{copy.descriptions[gender].detail}</span>
            </span>
            <span className="gender-light" aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}
