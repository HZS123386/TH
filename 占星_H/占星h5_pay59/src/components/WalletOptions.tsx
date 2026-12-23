import { Copy, ExternalLink, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Language } from '../language';
import { chromeLink, walletPlatform, type WalletLinks } from '../wallet';
import { trackUi } from '../campaign';

export type WalletChoice = WalletLinks & { transfer?: string; until?: number; external?: boolean; fallback?: boolean };

const labels = {
  'zh-CN': {
    guide: '如果 TrueMoney 没有打开，请点右上角「⋯」，选择「在浏览器中打开」，或复制下方链接到 Safari 或 Chrome。',
    iosGuide: '已安装却打不开？点右上角「⋯」选择「在浏览器中打开」，或复制续付链接到 Safari。',
    install: (name: string) => '前往 ' + name + ' 下载 TrueMoney',
    resume: '安装后回到本页，继续支付原订单。',
    copy: '复制续付链接', copied: '已复制，请粘贴到 Safari 或 Chrome', select: '长按下方链接复制',
    chrome: '在 Chrome 中继续', open: '打开 TrueMoney', try: '再次打开 TrueMoney',
    warn: '链接 5 分钟内有效，仅限本人使用，请勿转发。',
    manual: '如果没有自动打开，请再次点击上方付款按钮。付款后回到本页查看报告。',
    ready: '已找回原订单，付款后回到这里查看报告。', renew: '重新获取续付链接',
  },
  th: {
    guide: 'หาก TrueMoney ไม่เปิด ให้แตะ ⋯ มุมขวาบน แล้วเลือก “เปิดในเบราว์เซอร์” หรือคัดลอกลิงก์ไปวางใน Safari หรือ Chrome',
    iosGuide: 'ติดตั้งแล้วแต่เปิดแอปไม่ได้ใช่ไหม แตะ ⋯ มุมขวาบน แล้วเลือก “เปิดในเบราว์เซอร์” หรือคัดลอกลิงก์ชำระเงินไปวางใน Safari',
    install: (name: string) => 'ดาวน์โหลด TrueMoney จาก ' + name,
    resume: 'เมื่อติดตั้งแล้ว ให้กลับมาหน้านี้เพื่อชำระเงินรายการเดิม',
    copy: 'คัดลอกลิงก์ชำระเงิน', copied: 'คัดลอกแล้ว วางใน Safari หรือ Chrome', select: 'แตะลิงก์ค้างไว้เพื่อคัดลอก',
    chrome: 'ดำเนินการต่อใน Chrome', open: 'เปิด TrueMoney', try: 'เปิด TrueMoney อีกครั้ง',
    warn: 'ลิงก์ใช้ได้ 5 นาที สำหรับคุณเท่านั้น โปรดอย่าส่งต่อ',
    manual: 'หากแอปไม่เปิด ให้แตะปุ่มชำระเงินด้านบนอีกครั้ง หลังชำระเงินให้กลับมาที่นี่เพื่ออ่านรายงาน',
    ready: 'พบรายการเดิมแล้ว หลังชำระเงินให้กลับมาที่นี่เพื่ออ่านรายงาน', renew: 'ขอลิงก์ชำระเงินใหม่',
  },
};

type Props = {
  choice: WalletChoice; language: Language; price: string;
  launch: () => void; openStore: () => void; renew: () => void;
};

export function WalletOptions({choice, language, price, launch, openStore, renew}: Props) {
  const copy = labels[language];
  const {transfer, until, store} = choice;
  const [expired, setExpired] = useState(false);
  const [status,setStatus] = useState<'copy' | 'copied' | 'select'>('copy');
  const platform = walletPlatform();
  const chrome = transfer && platform === 'android' ? chromeLink(transfer) : null;
  const guide = platform === 'ios' ? copy.iosGuide : copy.guide;

  useEffect(() => {
    if (!transfer || !until) return;
    // The host app's "Open in browser" command opens the current address.
    const original = location.href;
    try { history.replaceState(history.state, '', transfer); } catch { /* Copy still works. */ }
    function clear() {
      if (location.href === transfer) {
        try { history.replaceState(history.state, '', original); } catch { /* The ticket expires server-side. */ }
      }
    }
    const timer = window.setTimeout(() => { setExpired(true); clear(); }, Math.max(0, until - Date.now()));
    return () => { clear(); window.clearTimeout(timer); };
  }, [transfer, until]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(transfer!);
      setStatus('copied');
      trackUi('transfer_copied');
    } catch { setStatus('select'); }
  }

  const primary = 'button button--primary w-full text-center';
  const secondary = 'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-gold/40 px-3 py-2 text-center text-sm font-semibold text-gold';
  return <>
    <a data-btn="open_wallet" className={primary}
      href={choice.intent ?? choice.href} target="_self" rel="noreferrer" onClick={launch}>
      <Wallet size={18} />{choice.fallback ? copy.try : copy.open} {price}
    </a>
    {store && <div className="w-full">
      <a data-btn="wallet_store" href={store.url} target="_self" rel="noreferrer" onClick={openStore}
        className="inline-flex min-h-11 items-center justify-center gap-2 text-sm font-semibold text-gold underline underline-offset-4">
        <ExternalLink size={15} aria-hidden="true"/>{copy.install(store.name)}
      </a>
      <p className="text-xs text-mist">{copy.resume}</p>
    </div>}
    <p className="text-balance text-sm leading-relaxed text-mist">{transfer ? guide : choice.external ? copy.ready : copy.manual}</p>
    {transfer && (expired ?
      <button data-btn="renew_transfer" type="button" className={secondary} onClick={renew}>{copy.renew}</button> : <>
        {chrome && <a data-btn="open_browser" href={chrome} className={secondary} rel="noreferrer">
          <ExternalLink size={18} />{copy.chrome}
        </a>}
        <button type="button" className={secondary} data-btn="copy_transfer" onClick={copyLink} aria-live="polite">
          <Copy size={16} />{copy[status]}
        </button>
        {status === 'select' && <input type="text" className="input-control w-full text-sm" aria-label={copy.select} readOnly
          value={transfer} onFocus={e=>e.currentTarget.select()} />}
        <p className="text-xs text-mist">{copy.warn}</p>
      </>)}
  </>;
}
