import '../../reading.js';
import {reportGuide} from './reportGuide';
import type {Report} from './TarotApp';
export {PaymentReturnOffer, ClaimCode} from './PaymentReturnOffer';

const graphemes=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;

export function CardPreviewText({text,fraction}:{text:string;fraction:number}) {
  // Count visible characters without detaching Thai marks or counting paragraph breaks.
  const starts=graphemes
    ?Array.from(graphemes.segment(text)).filter(part=>part.segment.trim()).map(part=>part.index)
    :Array.from(text.matchAll(/\S\p{M}*/gu),part=>part.index);
  const end=starts[Math.max(1,Math.round(starts.length*fraction))];
  if(end===undefined)return text;
  return <>{text.slice(0,end)}<span className="chapter-preview-blur" data-preview-copy={text.slice(end)} aria-hidden="true"/></>;
}

export function ReadingPreviewMask({label}:{label:string}) {
  return <>
    <span className="sr-only">{label}</span>
    <div className="tarot-reading-preview-mask" aria-hidden="true">
      <span/><span/><span/><span/>
      <span/><span/><span/><span/>
    </div>
  </>;
}

export function FullReportGuide({report,language}:{report:Report;language:'zh'|'th'}) {
  const th=language==='th';
  const labels=th?['ดูจากไพ่','สิ่งที่ควรสังเกต','ก้าวถัดไป']:['判断依据','观察信号','下一步建议'];
  const count=report.cards.length;
  return <section className="report-guide" aria-labelledby="report-guide-title">
    <h2 id="report-guide-title">{th?'คำอ่านฉบับเต็มมีอะไรบ้าง':'完整版包含什么'}</h2>
    <p>{th?`คำอ่านไพ่ครบทั้ง ${count} ใบ พร้อมคำแนะนำภาพรวม`:`${count} 张牌的完整解读和 1 份综合建议`}</p>
    <dl>{reportGuide(report,language).map((row,index)=>
      <div key={labels[index]}><dt>{labels[index]}</dt><dd>{row}</dd></div>
    )}</dl>
  </section>;
}
