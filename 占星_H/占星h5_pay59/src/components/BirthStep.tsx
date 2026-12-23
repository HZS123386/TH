import { ChevronsUpDown } from 'lucide-react';
import type { CSSProperties, Dispatch, FormEvent, SetStateAction } from 'react';
import { COPY } from '../language';
import type { Language } from '../language';
import { FIRST_BIRTH_YEAR, getBirthPickerState, getElement, getZodiac } from '../reading';
import type { BirthDraft } from '../reading';
import { CelestialArtwork } from './CelestialArtwork';
import { DateWheel } from './DateWheel';

type Props = {
  language: Language;
  birth: BirthDraft;
  today: Date;
  onBirth: Dispatch<SetStateAction<BirthDraft>>;
  onBack: () => void;
  onNext: () => void;
};

export function BirthStep({ language, birth, today, onBirth, onBack, onNext }: Props) {
  const copy = COPY[language];
  const labels = copy.birth;
  const { date, lastYear, monthCount, dayCount } = getBirthPickerState(birth, today);
  const months = labels.months.slice(0, monthCount).map((month, index) => ({ value: index + 1, label: month }));
  const days = Array.from({ length: dayCount }, (_, index) => ({ value: index + 1, label: String(index + 1) }));
  const years = Array.from({ length: lastYear - FIRST_BIRTH_YEAR + 1 }, (_, index) => {
    const year = FIRST_BIRTH_YEAR + index;
    return { value: year, label: labels.formatYear(year) };
  });
  const fields = [
    { field: 'day', label: labels.day, options: days },
    { field: 'month', label: labels.month, options: months },
    { field: 'year', label: labels.year, options: years },
  ] as const;
  const zodiac = getZodiac(new Date(Date.UTC(date.year, date.month - 1, date.day)), language);
  const element = getElement(zodiac.element, language);
  const zodiacLabel = `${zodiac.label} · ${element.label}`;

  function changeField(field: keyof BirthDraft, value: number) {
    onBirth((previous) => getBirthPickerState({
      ...getBirthPickerState(previous, today).date,
      [field]: value,
    }, today).date);
  }

  function submitBirth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onBirth(date);
    onNext();
  }

  return (
    <section className="birth-step route-enter mx-auto max-w-xl" aria-labelledby="page-title"
      style={{ '--zodiac-tint': element.tint } as CSSProperties}>
      <div className="step-copy">
        <h1 id="page-title" tabIndex={-1} className="step-title">{labels.title}</h1>
        <p className="step-description">{labels.description}</p>

        <form className="birth-form" onSubmit={submitBirth}>
          <div className="birth-zodiac">
            <CelestialArtwork key={zodiac.glyph} language={language} zodiacGlyph={zodiac.glyph}
              prompt={zodiacLabel} tint={element.tint} />
            <p className="sr-only" role="status" aria-atomic="true">{zodiacLabel}</p>
          </div>
          <div className="birth-date-heading flex items-center justify-between gap-2">
            <span id="birth-date-label" className="field-label">{labels.dateLabel}</span>
            <span id="birth-date-hint" className="birth-date-hint flex items-center gap-1"><ChevronsUpDown size={15} /> {labels.dragHint}</span>
          </div>
          <div className="date-wheels" role="group" aria-labelledby="birth-date-label" aria-describedby="birth-date-hint">
            {fields.map(({ field, label, options }) => (
              <DateWheel metric={`date_${field}`} key={field} label={label} options={options} value={date[field]}
                onChange={(value) => changeField(field, value)} />
            ))}
          </div>

          <div className="journey-actions">
            <button data-btn="back" type="button" onClick={onBack} className="button button--quiet">{copy.back}</button>
            <button data-btn="date_submit" type="submit" className="button button--primary">{copy.next}</button>
          </div>
        </form>
      </div>
    </section>
  );
}
