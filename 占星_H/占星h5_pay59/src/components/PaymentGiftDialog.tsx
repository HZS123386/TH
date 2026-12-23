import { BookOpen, Check, ChevronRight, Copy, Gift, QrCode, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import lineBrand from '../assets/line-brand.png';
import lineQr from '../assets/line-contact.jpg';
import { track, trackUi } from '../campaign';
import type { Language } from '../language';
import { deliveryCopy } from '../reportService';
import { saveEntry } from '../session';
import { GiftSky, ReadingEmblem } from './GiftArtwork';
import { LineFriendLink } from './LineFriendLink';
import './PaymentGiftDialog.css';

const copy = {
  'zh-CN': {
    title: '送你一份星光好礼', intro: '添加 LINE 好友，免费领取这份解读',
    success: '支付成功', unlocked: '报告已解锁，加 LINE 免费领两份好礼',
    tarot: '塔罗解读', year: '2027 年运势解读', once: '次',
    claim: '报告领取码', send: '添加好友后，把领取码发给客服即可领取。',
    add: '添加 LINE 好友领取', pay: (price: string) => '继续支付 '+price+'，解锁报告',
    view: '查看完整报告', close: '关闭', leave: '继续离开',
    qr: '查看 LINE 二维码', hide: '收起二维码', scan: '用 LINE 扫码添加好友',
  },
  th: {
    title: 'ของขวัญจากดวงดาว', intro: 'เพิ่มเพื่อนใน LINE เพื่อรับคำทำนายฟรี',
    success: 'ชำระเงินสำเร็จ', unlocked: 'รายงานฉบับเต็มพร้อมแล้ว\nเพิ่มเพื่อนใน LINE รับฟรี 2 รายการ',
    tarot: 'เปิดไพ่ทาโรต์', year: 'ดูดวงปี 2570 (2027)', once: 'ครั้ง',
    claim: 'รหัสรับรายงาน', send: 'เพิ่มเพื่อนแล้วส่งรหัสนี้ให้ทีมงานใน LINE เพื่อรับของขวัญ',
    add: 'เพิ่มเพื่อน LINE รับฟรี', pay: (price: string) => 'ชำระ '+price+' เพื่ออ่านรายงานฉบับเต็ม',
    view: 'อ่านรายงานฉบับเต็ม', close: 'ปิด', leave: 'ออกจากหน้านี้',
    qr: 'ดูคิวอาร์โค้ด LINE', hide: 'ซ่อนคิวอาร์โค้ด', scan: 'สแกนด้วย LINE เพื่อเพิ่มเพื่อน',
  },
};

export function ClaimCode({language, claim, gift = false}: {language: Language; claim: string; gift?: boolean}) {
  const [status, setStatus] = useState<'copy' | 'copied' | 'select'>('copy');
  async function copyClaim() {
    try { await navigator.clipboard.writeText(claim); setStatus('copied'); trackUi('code_copied'); }
    catch { setStatus('select'); trackUi('code_copy_failed'); }
  }
  return <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
    <span>{gift ? copy[language].claim : language === 'th' ? 'รหัสรับรายงาน' : '领取码'}</span>
    <strong className="select-all font-display text-xl tracking-wider text-gold">{claim}</strong>
    <button data-btn={gift ? 'paid_gift_copy' : 'copy_code'} type="button"
      className={gift ? 'flex min-h-10 items-center gap-1.5 font-semibold text-gold' :
        'min-h-10 rounded-full border border-white/20 px-4 text-cream hover:bg-white/10'}
      onClick={copyClaim} aria-live="polite">
      {gift && (status === 'copied' ? <Check size={16}/> : <Copy size={15}/>)}
      {deliveryCopy[language][status]}
    </button>
  </div>;
}

type Props = {language: Language; onDismiss: () => void} & (
  | {paid: true; reportId: string; claim: string}
  | {paid: false; price: string; startWithQr: boolean; onContinue?: () => void; onLeave?: () => void}
);

export const paidGiftKey = 'lunamu-paid-gift';

export function PaymentGiftDialog(props: Props) {
  const {language, paid, onDismiss} = props;
  const labels = copy[language];
  const [qr, setQr] = useState(!paid && props.startWithQr);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const qrId = useId();
  const page = paid ? 'paid_gift' : 'preview_report';
  const reportId = paid ? props.reportId : undefined;
  const impression = paid ? 'paid_gift_seen' : props.startWithQr ? 'offer_manual_seen' : 'offer_seen';
  const shown = useRef(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const shell = document.querySelector<HTMLElement>('.site');
    const overflow = document.documentElement.style.overflow;
    const inert = shell?.inert;
    if (shell) shell.inert = true;
    document.documentElement.style.overflow = 'hidden';
    dialog.current?.focus({preventScroll: true});
    function show() {
      if (shown.current || !dialog.current?.isConnected || document.hidden || document.visibilityState !== 'visible') return;
      shown.current = true;
      if (reportId) saveEntry(paidGiftKey, reportId);
      trackUi(impression);
    }
    show();
    document.addEventListener('visibilitychange', show);
    window.addEventListener('pageshow', show);
    return () => {
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('pageshow', show);
      document.documentElement.style.overflow = overflow;
      if (shell) shell.inert = !!inert;
      if (previous?.isConnected) previous.focus({preventScroll: true});
    };
  }, [reportId, impression]);

  const qrVisible = useRef(false);
  useEffect(() => {
    if (qr && !qrVisible.current) track(page, 'line_qr_shown');
    qrVisible.current = qr;
  }, [qr, page]);

  return createPortal(<div className="gift-backdrop fixed inset-0 z-50 flex overflow-y-auto overscroll-contain"
    onClick={e => { if (e.target === e.currentTarget) onDismiss(); }}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}
      className="gift-dialog relative m-auto w-full shrink-0 text-center text-cream outline-none"
      data-paid={paid} tabIndex={-1} lang={language} onKeyDown={event => {
        if (event.key === 'Escape') onDismiss();
        if (event.key !== 'Tab') return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]');
        const first = controls[0], last = controls[controls.length-1];
        if (document.activeElement === (event.shiftKey ? first : last) || document.activeElement === event.currentTarget) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      <button data-btn={paid ? 'paid_gift_close' : 'offer_close'} type="button" onClick={onDismiss}
        aria-label={labels.close} className="absolute end-1.5 top-1.5 z-10 grid size-11 place-items-center rounded-full text-cream/85 hover:bg-white/10">
        <X size={21} strokeWidth={1.65} aria-hidden="true"/>
      </button>
      <GiftSky/>
      <div className="gift-body">
        <h2 id={titleId} className="gift-title flex items-center justify-center gap-2.5 text-balance">
          {paid ? <span className="gift-check grid shrink-0 place-items-center rounded-full bg-acid text-ink" aria-hidden="true">
            <Check size={18} strokeWidth={3}/>
          </span> : <Gift className="shrink-0 text-gold" size={24} aria-hidden="true"/>}
          {paid ? labels.success : labels.title}
        </h2>
        <p id={descriptionId} className="gift-intro mx-auto whitespace-pre-line text-balance">{paid ? labels.unlocked : labels.intro}</p>
        <div className="gift-readings">
          {(paid ? [labels.tarot, labels.year] : [labels.year]).map(name =>
            <div key={name} className="gift-row relative flex items-center text-start">
              <ReadingEmblem tarot={name === labels.tarot}/>
              <span className="min-w-0 grow">{name}</span>
              <span className="gift-count flex shrink-0 items-baseline justify-center gap-1">
                <b className="font-display">1</b>{labels.once}
              </span>
            </div>)}
        </div>
        {paid && <div className="gift-claim">
          <ClaimCode language={language} claim={props.claim} gift/>
          <p className="text-balance">{labels.send}</p>
        </div>}
        {qr && <figure id={qrId} className="mt-4 grid justify-items-center gap-2">
          <LineFriendLink qr page={page} reportId={reportId} paidGift={paid} className="block size-36 rounded-xl">
            <img src={lineQr} width="232" height="232" alt={labels.qr} className="size-full rounded-xl bg-white p-1"/>
          </LineFriendLink>
          <figcaption className="text-sm text-cream/80">{labels.scan}</figcaption>
        </figure>}
        <div className="gift-line flex items-center gap-2.5">
          <LineFriendLink page={page} reportId={reportId} paidGift={paid}
            className={'button min-w-0 grow text-balance '+(paid ? 'button--primary' : 'button--quiet')}>
            <img src={lineBrand} alt="" className="size-8 shrink-0"/>
            {labels.add}
          </LineFriendLink>
          <button type="button" data-btn={paid ? 'paid_gift_toggle_qr' : 'offer_toggle_qr'}
            aria-label={qr ? labels.hide : labels.qr} title={qr ? labels.hide : labels.qr}
            aria-expanded={qr} aria-controls={qr ? qrId : undefined} onClick={()=>setQr(!qr)}
            className="button button--quiet shrink-0">
            {qr ? <X size={20}/> : <QrCode size={21}/>}
          </button>
        </div>
        {paid
          ? <button type="button" data-btn="paid_gift_view" className="gift-view mx-auto flex min-h-11 items-center justify-center gap-1.5 font-bold"
              onClick={onDismiss}><BookOpen aria-hidden="true" size={17}/>{labels.view}<ChevronRight aria-hidden="true" size={16}/></button>
          : props.onContinue && <button type="button" data-btn="offer_pay" className="button button--primary gift-pay w-full"
              onClick={props.onContinue}>{labels.pay(props.price)}</button>}
        {!paid && props.onLeave && <button type="button" data-btn="offer_leave" onClick={props.onLeave}
          className="mt-2 min-h-10 text-sm text-mist underline">{labels.leave}</button>}
      </div>
    </div>
  </div>, document.body);
}
