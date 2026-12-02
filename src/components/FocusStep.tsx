import { Droplet, Flame, MountainSnow, Sparkle, Wind, type LucideIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import { ASTRO_COPY } from '../astrology';
import { COPY } from '../language';
import type { Language } from '../language';
import { deliveryCopy } from '../reportService';
import { getNatureElement, NATURE_ELEMENT_IDS, type ElementId } from '../natureElements';

const ELEMENT_ICONS = { earth: MountainSnow, water: Droplet, fire: Flame, air: Wind } satisfies Record<ElementId, LucideIcon>;

function ElementSymbol({ id }: { id: ElementId }) {
  const Icon = ELEMENT_ICONS[id];
  return (
    <svg className="focus-symbol shrink-0" viewBox="0 0 48 44" aria-hidden="true" focusable="false">
      <Icon x={2} y={id === 'water' ? -2 : 2} width={40} height={40} strokeWidth={1.6}
        fill={id === 'air' ? 'none' : 'currentColor'} fillOpacity={.14}>
        {id === 'water' && <path d="M8.6 15.5c.2 1.8 1.2 2.9 2.8 3.3" fill="none" strokeWidth="1.15" />}
        {id === 'fire' && <path d="M11.8 19.5c-1.5 0-2.5-1-2.5-2.5 0-1 .6-1.8 1.4-2.6.2.8.7 1.1 1.2 1.4.8-1 1-2.1.9-3.2 2.4 2.3 3.5 6.9-1 6.9Z" fill="currentColor" fillOpacity=".85" stroke="none" />}
      </Icon>
      {id === 'water' && <path d="M12 34.6c-2.5.5-4 1.3-4 2.2 0 1.8 6.3 3.2 14 3.2s14-1.4 14-3.2c0-.9-1.5-1.7-4-2.2"
        fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity=".8" />}
      <g className="focus-symbol-stars" fill="currentColor">
        <path d="m40 4 .95 3.05L44 8l-3.05.95L40 12l-.95-3.05L36 8l3.05-.95Z" />
        <circle cx="45" cy="3.5" r=".85" />
      </g>
    </svg>
  );
}

type Props = {
  language: Language;
  value: ElementId | null;
  onSelect: (id: ElementId) => void;
  onBack: () => void;
};

export function FocusStep({ language, value, onSelect, onBack }: Props) {
  const copy = COPY[language];
  const astro = ASTRO_COPY[language];

  return (
    <section className="nature-step route-enter mx-auto grid max-w-[67rem] gap-2 px-[.15rem] pt-2.5 pb-[1.1rem]" aria-labelledby="page-title">
      <header className="mb-5 text-center">
        <h1 id="page-title" tabIndex={-1} className="step-title text-balance">{astro.focusTitle}</h1>
        <p className="step-description" id="focus-hint">{astro.focusDescription}</p>
      </header>

      <div className="mx-auto w-full max-w-md">
        <fieldset className="focus-options grid min-w-0 gap-2" aria-describedby="focus-hint focus-consent">
          <legend className="sr-only">{copy.focus.options}</legend>
          {NATURE_ELEMENT_IDS.map((id) => {
            const { label, tint } = getNatureElement(id, language);
            const checked = value === id;
            return (
              <button key={id} type="button" className="focus-option text-left" data-element={id}
                aria-pressed={checked} data-selected={checked} onClick={() => onSelect(id)}
                style={{ '--choice-tint': tint } as CSSProperties}>
                <ElementSymbol id={id} />
                <span className="focus-label">{label}</span>
                <span className="focus-indicator" aria-hidden="true">{checked && <Sparkle size={13} fill="currentColor" />}</span>
              </button>
            );
          })}
        </fieldset>
        <p id="focus-consent" className="mt-3 text-center text-xs leading-relaxed text-mist">
          {deliveryCopy[language].consent}{' '}
          <a className="underline" href={'/thai-landing/privacy.html?lang=' + (language === 'th' ? 'th' : 'zh')}
            target="_blank" rel="noopener noreferrer">{deliveryCopy[language].policy}</a>
        </p>
        <div className="journey-actions justify-center">
          <button type="button" onClick={onBack} className="button button--quiet">{copy.back}</button>
        </div>
      </div>

    </section>
  );
}
