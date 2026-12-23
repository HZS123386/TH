import { ArrowRight, Check, Copy, ExternalLink, Wallet } from 'lucide-react';
import { useState } from 'react';
import { track } from './activity';
import { useLanguage } from './Language';
import { price } from './payment';
import type { WalletTarget } from './wallet';

type Props = {
  target: WalletTarget;
  amount: number;
  beginWallet: (mobile?: boolean) => void;
  onCopy: () => void;
  wechat: boolean;
  help: boolean;
  needsTap?: boolean;
};

const secondary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-1.5 text-[13px] text-[#f3ca82] underline-offset-4 hover:underline';

function useWalletCopy(onCopy: Props['onCopy']) {
  const [copy, setCopy] = useState<'idle' | 'done' | 'manual'>('idle');
  async function copyLink(link: string) {
    onCopy();
    try {
      await navigator.clipboard.writeText(link);
      setCopy('done');
      track('wallet_link_copied', 'preview_report');
    } catch {
      setCopy('manual');
      track('wallet_copy_manual', 'preview_report');
    }
  }
  return {copy, copyLink};
}

type RecoveryProps = Omit<Props,'target'|'help'> & {
  target: Extract<WalletTarget, {kind:'mobile'}>;
  dialog?: boolean;
};

export function WalletRecovery({target, amount, beginWallet, onCopy, wechat, dialog}: RecoveryProps) {
  const { text } = useLanguage();
  const {copy, copyLink} = useWalletCopy(onCopy);
  const system = target.platform === 'ios' ? 'Safari' : 'Chrome';
  const title = wechat
    ? text('微信里没打开 TrueMoney？','เปิด TrueMoney ใน WeChat ไม่ได้ใช่ไหม','TrueMoney didn’t open in WeChat?')
    : text('没打开 TrueMoney？','เปิด TrueMoney ไม่ได้ใช่ไหม','TrueMoney didn’t open?');
  return (
    <div className="mt-3 rounded-xl border border-[#b882484f] bg-[#1c100ebb] p-3 text-center text-sm leading-relaxed text-[#edd1aa]">
      <h3 className="font-semibold text-[#ffda92]">{title}</h3>
      <p className="mt-1 text-pretty">{text(
        '复制本单链接到 ' + system + ' 打开。付完请回到最初抽签的页面，点「查询支付状态」。',
        'คัดลอกลิงก์ไปเปิดใน ' + system + ' เมื่อชำระแล้ว ให้กลับมาที่หน้าเดิมที่เสี่ยงเซียมซี แล้วแตะ “ตรวจสอบสถานะการชำระเงิน”',
        'Open this link in ' + system + '. After payment, return to where you drew your fortune and tap Check payment status.'
      )}</p>
      <button type="button" data-track="wallet_copy" onClick={() => void copyLink(target.browser)}
        className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-[#f3ca80] bg-[#f7cd83] px-2 py-2 font-semibold text-[#491f10]">
        {copy === 'done' ? <Check size={17} /> : <Copy size={17} />}
        {copy === 'done' ? text('已复制，去 ' + system + ' 打开','คัดลอกแล้ว เปิดใน ' + system,'Copied. Open in ' + system)
          : text('复制本单支付链接','คัดลอกลิงก์ชำระเงิน','Copy payment link')}
      </button>
      {copy === 'manual' && <input className="browser-page-link" readOnly value={target.browser}
        aria-label={text('本单支付链接','ลิงก์ชำระเงินสำหรับรายการนี้','Payment link for this order')}
        onFocus={event => event.currentTarget.select()} />}
      {copy !== 'idle' && <p role="status" className="mt-1 text-xs leading-5">
        {copy === 'manual' && text('请长按上方链接复制。','กดลิงก์ด้านบนค้างไว้เพื่อคัดลอก ','Press and hold the link to copy it. ')}
        {text('支付链接仅供本人使用，请勿转发。','โปรดอย่าส่งต่อลิงก์ชำระเงินนี้','Keep this payment link private.')}
      </p>}
      <a id={dialog ? undefined : 'view-report'} data-track="wallet_browser" href={target.browser} rel="noreferrer"
        onClick={() => beginWallet()} className="mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-[#9d663a] px-1 py-2 font-semibold text-[#ffe1a8]">
        <ExternalLink size={15} className="shrink-0" /> {text('打开 TrueMoney 支付页','เปิดหน้าชำระเงิน TrueMoney','Open TrueMoney checkout')} · {price(amount)}
      </a>
      {dialog ? <p className="mt-2 text-xs text-[#cfb598]">{text('已付款请勿重复支付。','หากชำระแล้ว อย่าชำระซ้ำ','Already paid? Do not pay again.')}</p>
        : <div className="flex flex-wrap justify-center gap-x-4">
          {target.primary !== target.browser && <a data-track="reopen_wallet" className={secondary} href={target.primary} rel="noreferrer" onClick={() => beginWallet()}>
            {text('再次唤起钱包','ลองเปิดแอปอีกครั้ง','Retry the app')}
          </a>}
          <a data-track="wallet_store" className={secondary} href={target.store} rel="noreferrer">
            {text('安装钱包','ติดตั้ง TrueMoney','Install TrueMoney')}
          </a>
        </div>}
    </div>
  );
}

export function WalletOptions({ target, amount, beginWallet, help, wechat, onCopy, needsTap }: Props) {
  const { text } = useLanguage();
  const {copy, copyLink} = useWalletCopy(onCopy);
  if (help && target.kind === 'mobile') {
    return <WalletRecovery target={target} amount={amount} beginWallet={beginWallet} wechat={wechat} onCopy={onCopy} />;
  }
  const android = target.kind === 'mobile' && target.platform === 'android';
  const systemBrowser = target.kind === 'mobile' ? (target.platform === 'ios' ? 'Safari' : 'Chrome') : text('手机浏览器','เบราว์เซอร์บนมือถือ','your mobile browser');
  return (
    <>
        <a data-track="reopen_wallet" id="view-report" href={target.primary} rel="noreferrer" aria-describedby="report-notice"
          onClick={() => beginWallet(target.kind === 'mobile')} className="report-trigger flex w-full items-center justify-center gap-2.5 rounded-[10px] text-center">
          <Wallet size={19} aria-hidden="true" /> {needsTap ? text('点此打开 TrueMoney','แตะเพื่อเปิด TrueMoney','Tap to open TrueMoney') : text('继续前往 TrueMoney','ไปที่ TrueMoney อีกครั้ง','Continue to TrueMoney')} · {price(amount)}
          <ArrowRight size={17} strokeWidth={1.6} aria-hidden="true" />
        </a>
      {target.kind === 'mobile' && (
        <div className="mt-2 text-center text-xs leading-5 text-[#cfb598]">
          <p>{text('没打开钱包？可复制本单链接到 ' + systemBrowser + ' 继续。','หากแอปไม่เปิด ให้คัดลอกลิงก์นี้ไปเปิดใน ' + systemBrowser,'If the app didn’t open, copy this link into ' + systemBrowser + '.')}</p>
          <div className="flex flex-wrap items-center justify-center gap-x-2">
            {android && target.primary !== target.browser && (
              <a data-track="wallet_browser" className={secondary} href={target.browser} rel="noreferrer" onClick={() => beginWallet()}>
                {text('浏览器继续','เปิดในเบราว์เซอร์','Open in browser')}
              </a>
            )}
            <button data-track="wallet_copy" type="button" className={secondary} onClick={() => void copyLink(target.browser)}>
              {android ? text('复制链接','คัดลอกลิงก์','Copy link') : <><Copy size={14} aria-hidden="true" />{text('复制支付链接','คัดลอกลิงก์ชำระเงิน','Copy payment link')}</>}
            </button>
            <a data-track="wallet_store" aria-label={text('安装 TrueMoney','ติดตั้ง TrueMoney','Install TrueMoney')} className={secondary} rel="noreferrer" href={target.store}>
              {text(android ? '安装钱包' : '安装 TrueMoney','ติดตั้ง TrueMoney','Install TrueMoney')}
            </a>
          </div>
          {copy !== 'idle' && <p role="status">{copy === 'done' ? text('已复制，请粘贴到' + systemBrowser + '打开。','คัดลอกแล้ว กรุณาวางลิงก์ใน ' + systemBrowser + ' ','Copied. Paste it in ' + systemBrowser + '. ') : text('请长按下方链接复制。','กดลิงก์ด้านล่างค้างไว้เพื่อคัดลอก ','Press and hold the link below to copy it. ')}{text('仅供本人支付，请勿转发。','ลิงก์นี้เป็นของคุณเท่านั้น โปรดอย่าส่งต่อ','This payment link is private. Do not share it.')}</p>}
          {copy === 'manual' && <input className="browser-page-link" aria-label={text('本单支付链接','ลิงก์ชำระเงินสำหรับรายการนี้','Payment link for this order')} readOnly
            value={target.browser} onFocus={event => event.currentTarget.select()} />}
          {copy !== 'idle' && <p className="mt-2 text-[#ffe1a8]">{text('付款后回到最初抽签的页面，点「查询支付状态」。','เมื่อชำระแล้วให้กลับไปที่หน้าเสี่ยงเซียมซีเดิม แล้วแตะ “ตรวจสอบสถานะการชำระเงิน”','After payment, return to where you drew your fortune and tap Check payment status.')}</p>}
        </div>
      )}
    </>
  );
}
