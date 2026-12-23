import { RotateCcw, Sparkle } from 'lucide-react';
import { artwork } from '../artwork';
import type { Language } from '../language';
import { useEffect } from 'react';
import { trackUi } from '../campaign';
import { fullGenerationFailed, type OnlineReading } from '../reportService';
import { PaidLineContact } from './ReportPayment';
import './FullReport.css';

const copy = {
  'zh-CN': {
    title: '正在生成完整报告', ready: '你的完整报告已就绪',
    hint: '生成完成后会自动打开。你也可以稍后用这个浏览器重新打开本页。',
    steps: ['正在整理星盘与行运', '正在解读你的星盘', '正在分析吸引与相处模式', '正在梳理感情走向', '正在撰写关系建议与观察手记', '正在整理图表与章节'],
    failed: '报告暂时未能生成', offline: '暂时无法更新进度',
    saved: '付款已确认。你可以继续生成，无需再次付款。', reconnect: '付款已确认。请检查网络后重新加载报告。',
    retry: '继续生成', reload: '重新加载',
  },
  th: {
    title: 'กำลังจัดทำรายงานฉบับเต็ม', ready: 'รายงานฉบับเต็มพร้อมแล้ว',
    hint: 'เมื่อเสร็จแล้วรายงานจะเปิดให้อ่านโดยอัตโนมัติ คุณกลับมาเปิดหน้านี้ในเบราว์เซอร์เดิมได้เสมอ',
    steps: ['กำลังรวบรวมข้อมูลดวงกำเนิดและดาวจร', 'กำลังอ่านดวงกำเนิดของคุณ', 'กำลังวิเคราะห์แรงดึงดูดและรูปแบบความรัก',
      'กำลังอ่านแนวโน้มความสัมพันธ์', 'กำลังเรียบเรียงคำแนะนำและบันทึกความสัมพันธ์', 'กำลังจัดเรียงแผนภูมิและบทต่าง ๆ'],
    failed: 'ยังสร้างรายงานไม่สำเร็จ', offline: 'ยังอัปเดตความคืบหน้าไม่ได้',
    saved: 'ชำระเงินแล้ว คุณสร้างรายงานต่อได้โดยไม่ต้องจ่ายอีกครั้ง', reconnect: 'ชำระเงินแล้ว โปรดตรวจสอบอินเทอร์เน็ตแล้วโหลดรายงานอีกครั้ง',
    retry: 'สร้างรายงานต่อ', reload: 'โหลดอีกครั้ง',
  },
};

export function FullReportGeneration({ language, reading, offline, onRetry }: {
  language: Language; reading: OnlineReading; offline: boolean; onRetry: () => void;
}) {
  const labels = copy[language];
  const progress = reading.generation?.percent ?? 0;
  const stalled = offline || fullGenerationFailed(reading);
  useEffect(() => { if (stalled) trackUi('full_failed'); }, [stalled]);
  const step = [8, 32, 48, 72, 96, 100].findIndex(end => progress < end);
  const title = offline ? labels.offline : stalled ? labels.failed : progress === 100 ? labels.ready : labels.title;
  return <section className="book-generation route-enter mx-auto flex max-w-lg flex-col items-center justify-center text-center"
    aria-labelledby="page-title" lang={language} data-stalled={stalled}>
    <div className="book-orbits relative isolate mb-6 aspect-square" aria-hidden="true">
      <img src={artwork.moon.src} alt="" className="absolute inset-[11%] w-[78%]" />
      <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 320 320" fill="none">
        <circle cx="160" cy="160" r="144" stroke="#f0c998" strokeOpacity=".32" strokeWidth=".8" />
        <circle cx="160" cy="160" r="137" stroke="#f0c998" strokeOpacity=".46" strokeWidth="3" strokeDasharray="1 6.17" />
        <g className="book-satellite">
          <path d="M16 160A144 144 0 0 1 160 16" stroke="#f0c998" strokeLinecap="round" strokeWidth="1.5" />
          <circle cx="160" cy="16" r="4" fill="#fff2b8" />
          <circle cx="160" cy="304" r="2.6" fill="#f5bfaa" />
        </g>
        <g className="book-satellite book-satellite--outer">
          <ellipse cx="160" cy="160" rx="167" ry="95" transform="rotate(-34 160 160)" stroke="#c5a9ee" strokeOpacity=".32" />
          <circle cx="298.45" cy="66.6" r="3" fill="#d7bdff" />
          <circle cx="21.55" cy="253.4" r="4.5" fill="#e3fb9d" />
        </g>
      </svg>
      <Sparkle className="absolute right-[25%] top-[6%] fill-gold text-gold" size={16} />
    </div>
    <h1 className="text-balance text-[clamp(1.6rem,6vw,2.35rem)] font-bold leading-tight text-cream" id="page-title" tabIndex={-1}>{title}</h1>
    <div className="mt-6 w-full max-w-sm">
      <div className="mb-2 flex items-center justify-between gap-3 text-left text-sm text-gold">
        <span role="status">{stalled ? labels.title : labels.steps[step] ?? labels.ready}</span>
        <strong className="font-display text-lg tabular-nums text-acid">{progress}%</strong>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label={labels.title}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
        <div className="book-progress h-full rounded-full" style={{width: progress + '%'}} />
      </div>
    </div>
    <p className="mt-5 max-w-xs text-sm leading-6 text-mist">{offline ? labels.reconnect : stalled ? labels.saved : labels.hint}</p>
    {stalled && <div className="mt-6 grid w-full max-w-sm gap-5">
      <button data-btn="retry_full" type="button" className="button button--primary" onClick={onRetry}>
        <RotateCcw size={17} />{offline ? labels.reload : labels.retry}
      </button>
      {reading.claim && <PaidLineContact help reportId={reading.id} language={language} claim={reading.claim} />}
    </div>}
  </section>;
}
