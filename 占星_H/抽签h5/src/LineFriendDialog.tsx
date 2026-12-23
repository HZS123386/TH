import { Check, ChevronRight, Copy, QrCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { track } from './activity';
import { lotNumber, type Reading } from './fortune';
import { useLanguage } from './Language';
import { lotTitle } from './localizedLot';
import { FortuneCrest } from './FortuneCrest';
import { price } from './payment';
import { RitualDialog } from './RitualDialog';
import { WalletRecovery } from './WalletOptions';
import { RitualIcon } from './RitualIcon';
import type { usePayment } from './usePayment';

export const friendUrl = 'https://line.me/R/ti/p/TrGGcMWmuV';
const friendQr = '/assets/line-contact-qr-515aa969.jpg';

function AnnualStar() {
  return (
    <svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true" fill="none" stroke="currentColor">
      <circle cx="20" cy="20" r="18.5" />
      <circle cx="20" cy="20" r="15.7" strokeDasharray="1 2.1" />
      <circle cx="20" cy="20" r="9.5" />
      <path d="m20 4 3 9 6-2-2 6 9 3-9 3 2 6-6-2-3 9-3-9-6 2 2-6-9-3 9-3-2-6 6 2z" fill="#ffedc9"/>
      <path d="m20 5 3.5 11.5L35 20l-11.5 3.5L20 35l-3.5-11.5L5 20l11.5-3.5Z"/>
      <path fill="currentColor" d="m20 5 0 15-3.5-3.5zm15 15H20l3.5-3.5zM20 35V20l3.5 3.5zM5 20h15l-3.5 3.5z" />
      <circle cx="20" cy="20" r="2.6" fill="#fff3d7" />
    </svg>
  );
}

function GiftTicket({ paid }: { paid: boolean }) {
  const { text } = useLanguage();
  const quantity = <span className="gift-quantity"><b>1</b>{text(' 次',' ครั้ง','×')}</span>;
  return (
    <ul className="gift-ticket relative font-serif font-semibold" aria-label={text('LINE 好友赠礼','ของขวัญสำหรับเพื่อนใน LINE','LINE gifts')}>
      {paid && (
        <li className="gift-row">
          <span className="gift-icon"><RitualIcon name="scroll" size={34} /></span>
          {text('本签深度答疑','ถามเจาะลึกใบนี้','In-depth Q&A')}
          {quantity}
        </li>
      )}
      <li className="gift-row">
        <span className="gift-icon"><AnnualStar /></span>
        {text('2027 年运势解读','ดูดวงปี 2027','2027 annual reading')}
        {quantity}
      </li>
    </ul>
  );
}

function ClaimCode({ code }: { code?: string }) {
  const { text } = useLanguage();
  const [copy, setCopy] = useState<'idle' | 'done' | 'manual'>('idle');
  if (!code || !/^C[0-9]{8}$/.test(code)) {
    return <p role="status" className="mb-4 text-sm leading-6 text-[#edd3b9]">
      {text('领取码暂时无法显示，请刷新页面后从报告底部重新查看。','ยังแสดงรหัสรับของขวัญไม่ได้ โปรดรีเฟรชแล้วเปิดของขวัญท้ายคำทำนายอีกครั้ง','Your claim code is unavailable. Refresh and reopen LINE gifts at the end of the reading.')}
    </p>;
  }
  async function copyCode(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopy('done');
    } catch {
      setCopy('manual');
    }
  }
  return (
    <div className="gift-code">
      <div className="gift-code-row flex flex-wrap items-center justify-center gap-x-3">
        <span className="font-semibold">{text('领取码','รหัสรับของขวัญ','Claim code')}</span>
        <strong dir="ltr" className="select-all font-mono font-bold tracking-wide text-cream">{code}</strong>
        <button type="button" data-track="copy_claim_code" onClick={() => void copyCode(code)}
          aria-label={text('复制领取码','คัดลอกรหัสรับของขวัญ','Copy claim code')}
          className="inline-flex min-h-11 items-center gap-1.5 px-1 font-semibold text-[#f5ca79]">
          {copy === 'done' ? <Check size={15} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copy === 'done' ? text('已复制','คัดลอกแล้ว','Copied') : text('复制','คัดลอก','Copy')}
        </button>
      </div>
      <p role="status">{copy === 'manual'
        ? text('请长按领取码复制，加 LINE 后发给客服。','กดรหัสค้างไว้เพื่อคัดลอก แล้วส่งให้เจ้าหน้าที่ทาง LINE','Press and hold the code to copy it, then send it to us on LINE.')
        : copy === 'done'
          ? text('领取码已复制，加 LINE 后粘贴发给客服即可。','คัดลอกรหัสแล้ว เพิ่มเพื่อนแล้วส่งรหัสให้เจ้าหน้าที่ทาง LINE','Code copied. Add us on LINE and paste the code into the chat.')
          : text('添加 LINE 好友后，将领取码发给客服即可。','เพิ่มเพื่อนใน LINE แล้วส่งรหัสนี้ให้เจ้าหน้าที่เพื่อรับของขวัญ','Add us on LINE and send this code to our team.')}</p>
    </div>
  );
}

function LineContact({ page }: { page: 'full_report' | 'preview_report' }) {
  const { text } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const qr = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded) qr.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  return (
    <>
      <div className="gift-contact flex">
        <a href={friendUrl} target="_self" rel="noreferrer" data-track="click_line"
          className="flex min-w-0 flex-1 items-center justify-center gap-2.5 font-semibold">
          <span className="gift-bubble" aria-hidden="true">LINE</span>{text('添加 LINE 好友领取','เพิ่มเพื่อนเพื่อรับของขวัญ','Claim on LINE')}
        </a>
        <button type="button" data-track="toggle_line_qr" className="relative grid shrink-0 place-items-center"
          aria-label={expanded ? text('收起 LINE 二维码','ซ่อนคิวอาร์โค้ด LINE','Hide LINE QR code') : text('展开 LINE 二维码','แสดงคิวอาร์โค้ด LINE','Show LINE QR code')} aria-expanded={expanded}
          aria-controls="gift-qr" onClick={() => setExpanded(value => !value)}>
          <QrCode size={22} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <figure id="gift-qr" hidden={!expanded} ref={qr} className="scroll-mb-24 pt-5 pb-1">
        {expanded && <img className="line-qr mx-auto block" src={friendQr} width={900} height={900}
          alt={text('添加 LINE 好友的二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE','QR code to add us on LINE')} onLoad={() => track('line_qr_shown', page)} />}
        <figcaption className="mt-3 text-[13px] text-[#e6c69c]">{text('用 LINE 扫码或长按保存二维码','สแกนด้วย LINE หรือกดค้างเพื่อบันทึกภาพ','Scan with LINE or press and hold to save the QR code.')}</figcaption>
      </figure>
    </>
  );
}

type Props = { reading: Reading; generation: ReturnType<typeof usePayment> };

export function LineFriendDialog({ reading, generation }: Props) {
  const { lot } = reading;
  const { language, text } = useLanguage();
  const { order, wallet, beginWallet, state, pay, busy, dismissLine, lineOffer } = generation;
  const paid = order?.status === 'paid';
  const failed = state.status === 'error';
  const page = paid ? 'full_report' : 'preview_report';
  const content = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  const orderId = order?.id;
  useEffect(() => {
    if (!orderId || !lineOffer || shown.current) return;
    // A wallet response may arrive before the browser returns to the foreground.
    const stop = () => {
      document.removeEventListener('visibilitychange', record);
      window.removeEventListener('pageshow', record);
    };
    const record = () => {
      if (shown.current || document.hidden || !content.current?.closest('dialog[open]:not(.is-closing)')) return;
      shown.current = true;
      stop();
      track(`line_offer_${lineOffer}_shown`, page, orderId);
    };
    document.addEventListener('visibilitychange', record);
    window.addEventListener('pageshow', record);
    record();
    return stop;
  }, [page, orderId, lineOffer]);

  if (!order || order.status === 'unpaid') return null;
  const amount = price(order.amount);
  const resume = text('继续支付 ' + amount + '，查看完整解签', 'ชำระ ' + amount + ' เพื่ออ่านฉบับเต็ม', 'Pay ' + amount + ' for the full reading');
  return (
    <RitualDialog titleId="line-offer-title" className="line-dialog" closeAction="close_line_offer"
      eventPage={page} onDismiss={dismissLine}>
      {(close) => (
        <div ref={content} className="text-center" data-page={page}>
          <FortuneCrest paid={paid} />
          <p className="line-lot flex items-center justify-center gap-3 font-serif font-semibold tracking-wider">
            <span>{text('第' + lotNumber(lot.number) + '签', 'ใบที่ ' + lot.number, 'No. ' + lot.number)} · {lotTitle(lot, language)}</span>
          </p>
          <h2 id="line-offer-title" className="font-serif font-semibold text-cream">
            {paid ? text('支付成功','ชำระเงินสำเร็จ','Payment successful') : text('恭喜你，收到一份幸运赠礼','คุณได้รับของขวัญนำโชค','A lucky gift for you')}
          </h2>
          <p className="gift-subtitle">
            {paid ? text('完整解签已解锁，加 LINE 免费领两份赠礼','ปลดล็อกคำทำนายฉบับเต็มแล้ว เพิ่มเพื่อนใน LINE เพื่อรับของขวัญฟรี 2 รายการ','Full reading unlocked. Add us on LINE for two free gifts.') : text('添加 LINE 好友，即可免费领取','เพิ่มเพื่อนใน LINE เพื่อรับของขวัญฟรี','Add us on LINE to claim your free gift.')}
          </p>
          <GiftTicket paid={paid} />
          {paid && <ClaimCode key={order.id} code={order.claimCode} />}
          <LineContact page={page} />
          {paid ? (
            <button type="button" data-track={failed ? 'retry_generation' : 'view_report'}
              className="gift-report mx-auto flex items-center justify-center gap-1.5 font-semibold"
              onClick={() => close(() => {
                if (state.status === 'ready' && document.getElementById('report-heading')) {
                  window.scrollTo(0, 0);
                  window.requestAnimationFrame(() => document.getElementById('report-heading')?.focus({ preventScroll: true }));
                } else if (state.status !== 'generating') void pay(reading);
              })}>
              {failed ? text('重新生成完整解签','ลองสร้างคำทำนายอีกครั้ง','Retry full reading') : state.status === 'generating'
                ? text('查看解签生成进度','ดูความคืบหน้า','View progress') : text('查看完整解签','อ่านคำทำนายฉบับเต็ม','View full reading')}
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          ) : wallet?.kind === 'mobile' && generation.walletHelp && !busy ? (
            <WalletRecovery target={wallet} amount={order.amount} wechat={generation.wechat}
              beginWallet={() => { beginWallet(); dismissLine(); }} onCopy={generation.copying} dialog />
          ) : wallet && !busy ? (
            <a data-track="reopen_wallet" href={wallet.primary} rel="noreferrer"
              className="gift-resume" onClick={() => { beginWallet(wallet.kind === 'mobile'); dismissLine(); }}>{resume}</a>
          ) : (
            <button type="button" data-track={wallet ? 'reopen_wallet' : 'resume_payment'} disabled={busy}
              className="gift-resume" onClick={() => close(() => {
                if (!wallet) void pay(reading);
                else document.getElementById('view-report')?.scrollIntoView({ block: 'center' });
              })}>{busy ? text('正在核对付款…','กำลังตรวจสอบยอด…','Checking payment…') : resume}</button>
          )}
        </div>
      )}
    </RitualDialog>
  );
}
