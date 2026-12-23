import { Copy, ExternalLink, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Language } from '../language';
import { chromeLink } from '../wallet';
import { trackUi } from '../campaign';

export type WalletChoice = { href: string; transfer?: string; until?: number; external?: boolean; fallback?: boolean };

const labels = {
  'zh-CN': {
    guide: '如果 TrueMoney 没有打开，请点右上角「⋯」，选择「在浏览器中打开」，或复制下方链接到 Safari 或 Chrome。',
    copyOnly: '请复制下方续付链接，粘贴到 Safari 或 Chrome 中打开。',
    expired: '续付链接已过期，请重新获取。',
    copy: '复制续付链接', copied: '已复制，请粘贴到 Safari 或 Chrome', select: '长按下方链接复制',
    chrome: '在 Chrome 中继续', open: '打开 TrueMoney', try: '再次打开 TrueMoney',
    warn: '链接 5 分钟内有效，仅限本人使用，请勿转发。',
    manual: '如果没有自动打开，请点击下方按钮。付款后回到本页查看报告。',
    ready: '已找回原订单，付款后回到这里查看报告。', renew: '重新获取续付链接',
  },
  th: {
    guide: 'หาก TrueMoney ไม่เปิด ให้แตะ ⋯ มุมขวาบน แล้วเลือก “เปิดในเบราว์เซอร์” หรือคัดลอกลิงก์ไปวางใน Safari หรือ Chrome',
    copyOnly: 'กรุณาคัดลอกลิงก์ชำระเงินด้านล่างไปเปิดใน Safari หรือ Chrome',
    expired: 'ลิงก์ชำระเงินหมดอายุแล้ว กรุณาขอลิงก์ใหม่',
    copy: 'คัดลอกลิงก์ชำระเงิน', copied: 'คัดลอกแล้ว วางใน Safari หรือ Chrome', select: 'แตะลิงก์ค้างไว้เพื่อคัดลอก',
    chrome: 'ดำเนินการต่อใน Chrome', open: 'เปิด TrueMoney', try: 'เปิด TrueMoney อีกครั้ง',
    warn: 'ลิงก์ใช้ได้ 5 นาที สำหรับคุณเท่านั้น โปรดอย่าส่งต่อ',
    manual: 'หากแอปไม่เปิด ให้แตะปุ่มด้านล่าง หลังชำระเงินให้กลับมาที่นี่เพื่ออ่านรายงาน',
    ready: 'พบรายการเดิมแล้ว หลังชำระเงินให้กลับมาที่นี่เพื่ออ่านรายงาน', renew: 'ขอลิงก์ชำระเงินใหม่',
  },
};

type Props = {
  choice: WalletChoice; language: Language; price: string;
  launch: () => void; renew: () => void;
};

export function WalletOptions({choice, language, price, launch, renew}: Props) {
  const copy = labels[language];
  const {transfer, until} = choice;
  const [expired, setExpired] = useState(false);
  const [inAddress, setInAddress] = useState(false);
  const [status,setStatus] = useState<'copy' | 'copied' | 'select'>('copy');
  const chrome = transfer && /Android/i.test(navigator.userAgent) ? chromeLink(transfer) : null;

  useEffect(() => {
    if (!transfer || !until) return;
    setStatus('copy');
    if (until <= Date.now()) { setExpired(true); return; }
    setExpired(false);
    // The host app's "Open in browser" command opens the current address.
    const original = location.href;
    try { history.replaceState(history.state, '', transfer); } catch { /* Copy still works. */ }
    setInAddress(location.href === transfer);
    function clear() {
      if (location.href === transfer) {
        try { history.replaceState(history.state, '', original); } catch { /* The ticket expires server-side. */ }
      }
    }
    function checkExpiry() {
      if (Date.now() >= until!) { setExpired(true); clear(); }
    }
    const timer = window.setTimeout(checkExpiry, Math.max(0, until - Date.now()));
    document.addEventListener('visibilitychange', checkExpiry);
    return () => {
      document.removeEventListener('visibilitychange', checkExpiry);
      clear();
      window.clearTimeout(timer);
    };
  }, [transfer, until]);

  async function copyLink() {
    if (!transfer || (until && Date.now() >= until)) { setExpired(true); return; }
    try {
      await navigator.clipboard.writeText(transfer);
      setStatus('copied');
      trackUi('transfer_copied');
    } catch { setStatus('select'); }
  }

  const primary = 'button button--primary w-full text-center';
  const transferGuide = expired ? copy.expired : inAddress ? copy.guide : copy.copyOnly;
  const secondary = 'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-gold/40 px-3 py-2 text-center text-sm font-semibold text-gold';
  const openWallet = <a data-btn="open_wallet" className={transfer && choice.fallback ? secondary : primary}
    href={choice.href} target="_self" rel="noreferrer" onClick={launch}>
    <Wallet size={18} />{choice.fallback ? copy.try : copy.open} {price}
  </a>;
  return <>
    {!choice.fallback && openWallet}
    <p className="text-balance text-sm leading-relaxed text-mist">{transfer ? transferGuide : choice.external ? copy.ready : copy.manual}</p>
    {transfer && (expired ?
      <button data-btn="renew_transfer" type="button" className={primary} onClick={renew}>{copy.renew}</button> : <>
        {chrome && <a data-btn="open_browser" href={chrome} className={choice.fallback ? primary : secondary} rel="noreferrer">
          <ExternalLink size={18} />{copy.chrome}
        </a>}
        <button type="button" className={chrome || !choice.fallback ? secondary : primary} data-btn="copy_transfer" onClick={copyLink} aria-live="polite">
          <Copy size={16} />{copy[status]}
        </button>
        {status === 'select' && <input type="text" className="input-control w-full text-sm" aria-label={copy.select} readOnly
          value={transfer} onFocus={e=>e.currentTarget.select()} />}
        <p className="text-xs text-mist">{copy.warn}</p>
      </>)}
    {choice.fallback && openWallet}
  </>;
}
