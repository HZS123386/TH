import { interpretationFor, type Lot } from './fortune';
import { useLanguage } from './Language';
import { localizeLot, type LocalLot } from './localizedLot';

export function FortunePaper({ lot, className = '', original = false }: { lot: Lot; className?: string; original?: boolean }) {
  const { language, text } = useLanguage();
  if (language !== 'zh' && !original) {
    const local = localizeLot(lot, language);
    return (
      <figure className={'fortune-paper translated-paper min-w-0 text-center ' + className}>
        <figcaption className="fortune-paper-label">{text('签诗','กลอนเซียมซี','The verse')}</figcaption>
        <blockquote className="grid gap-2 font-serif">
          {local.poem.map((line, index) => <span key={index}>{line}</span>)}
        </blockquote>
        <details className="mt-3">
          <summary data-track="toggle_original" className="cursor-pointer py-2 text-sm text-[#e3b66e]">
            {text('原文签文','อ่านกลอนต้นฉบับภาษาจีน','Read the Chinese verse')}
          </summary>
          <div lang="zh-CN" className="font-serif">{lot.title}<FortunePaper lot={lot} original /></div>
        </details>
      </figure>
    );
  }
  return (
    <figure lang="zh-CN" className={`fortune-paper min-w-0 text-center ${className}`}>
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

export function LotStory({ text, lot }: { text: string; lot?: Lot }) {
  const { language } = useLanguage();
  if (lot && language !== 'zh') {
    return <div className="grid gap-3 text-base leading-[1.85] text-[#dbc4a6]">
      {text.split('\n').map((paragraph, i) => <p key={i} className={i === 1 ? 'text-[#f2cf8a]' : ''}>{paragraph}</p>)}
      <details>
        <summary data-track="toggle_original" className="cursor-pointer py-2 text-sm text-[#e3b66e]">
          {language === 'th' ? 'อ่านเรื่องต้นฉบับภาษาจีน' : 'Read the Chinese story'}
        </summary>
        <div lang="zh-CN"><LotStory text={interpretationFor(lot).diangu} /></div>
      </details>
    </div>;
  }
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

const readingLabels = ['career', 'health', 'money', 'relationship'] as const;
const catalogLabels = ['general', 'career', 'money', 'relationship', 'health'] as const;

export function GuidanceList({ local, catalog = false }: { local: LocalLot; catalog?: boolean }) {
  const { text } = useLanguage();
  const headings = {
    career:text('事业','การงาน','Work'), health:text('健康','สุขภาพ','Well-being'),
    money:text('财运','การเงิน','Money'), relationship:text('婚姻','ชีวิตคู่','Partnership'),
    general:text('综合','ภาพรวม','Overall'),
  };
  const labels = catalog ? catalogLabels : readingLabels;
  return (
    <dl aria-label={text('分项指引','คำแนะนำแต่ละด้าน','Guidance by topic')} className={`reading-outlook grid gap-4 sm:gap-5 ${catalog ? 'catalog-outlook' : 'rounded-xl border border-[#c5935140] bg-[#150d0b] p-4 sm:p-5'}`}>
      {labels.map(label => (
        <div key={label}>
          <dt className="mb-1 text-sm font-semibold tracking-wide text-[#e0b455]">{headings[label]}</dt>
          <dd className="text-balance text-base leading-[1.8] text-[#d9c19f]">
            {label === 'general' ? local.focus.general : local.guidance[label]}
            {label === 'health' && text('签文非医嘱，如有不适请就医。',' คำทำนายนี้ไม่ใช่คำแนะนำทางการแพทย์ หากไม่สบายควรพบแพทย์',' This is not medical advice. Seek medical care if you feel unwell.')}
          </dd>
        </div>
      ))}
    </dl>
  );
}
