import type { Lot, Reading } from './fortune';

export function FortunePaper({ lot, className = '' }: { lot: Lot; className?: string }) {
  return (
    <figure className={`fortune-paper min-w-0 text-center ${className}`}>
      <figcaption className="fortune-paper-label">原文签文</figcaption>
      <blockquote className="fortune-verse font-serif">
        {lot.poem.map((line, index) => <span key={index}>{line}</span>)}
      </blockquote>
      <p className="fortune-paper-source flex items-center justify-center gap-2">
        黄大仙灵签 <span className="fortune-paper-stamp font-serif" aria-hidden="true">籤</span>
      </p>
    </figure>
  );
}

export function LotStory({ text }: { text: string }) {
  const [story, advice, background] = text.split('\n');
  const leadEnd = advice.indexOf('。') + 1;

  return (
    <div className="grid gap-3 text-base leading-[1.85] text-[#dbc4a6]">
      <p className="text-pretty">{story}</p>
      <p className="text-balance">
        <strong className="text-[#e1b960]">{advice.slice(0, leadEnd)}</strong>
        {advice.slice(leadEnd)}
      </p>
      <p className="text-pretty">{background}</p>
    </div>
  );
}

const readingLabels = ['事业', '健康', '财运', '婚姻'] as const;
const catalogLabels = ['综合', '事业', '财运', '婚姻', '健康'] as const;

export function GuidanceList({ interpretation, catalog = false }: { interpretation: Reading['interpretation']; catalog?: boolean }) {
  const labels = catalog ? catalogLabels : readingLabels;
  return (
    <dl aria-label="分项指引" className={`reading-outlook grid gap-4 sm:gap-5 ${catalog ? 'catalog-outlook' : 'rounded-xl border border-[#c5935140] bg-[#150d0b] p-4 sm:p-5'}`}>
      {labels.map(label => (
        <div key={label}>
          <dt className="mb-1 text-sm font-semibold tracking-wide text-[#e0b455]">{label}</dt>
          <dd className="text-balance text-base leading-[1.8] text-[#d9c19f]">
            {label === '综合' ? interpretation.focus.general : interpretation.yunshi[label]}
            {label === '健康' && <><span className="whitespace-nowrap">签文非医嘱，</span>如有不适请就医。</>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
