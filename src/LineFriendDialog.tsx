import { ArrowRight, MessageCirclePlus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { track } from './activity';
import { lotNumber, type Lot } from './fortune';
import { RitualDialog } from './RitualDialog';

const friendUrl = 'https://line.me/R/ti/p/TrGGcMWmuV';
const friendQr = '/assets/line-contact-qr-515aa969.jpg';

export function LineFriendDialog({ lot, onDismiss }: { lot: Lot; onDismiss: () => void }) {
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    track('line_offer_shown', 'preview_report');
  }, []);

  return (
    <RitualDialog titleId="line-offer-title" className="line-dialog" closeAction="close_line_offer" onDismiss={onDismiss}>
      {(close) => (
        <div className="text-center" data-page="preview_report">
          <p className="line-lot flex items-center justify-center gap-3 font-serif text-sm font-semibold tracking-wider">
            <span>第{lotNumber(lot.number)}签 · {lot.title}</span>
          </p>
          <h2 id="line-offer-title" className="mt-3 font-serif font-semibold tracking-wide text-cream">
            想再聊聊这支签吗？
          </h2>
          <p className="mt-2 text-[15px] leading-7 text-[#edd3af]">
            在 LINE 上发来你的签号和疑问，<br />一起看看这支签给你的启示。
          </p>
          <figure className="mt-5">
            <div className="line-qr mx-auto">
              <img src={friendQr} width={900} height={900} className="block w-full" alt="添加 LINE 好友的二维码"
                onLoad={() => track('line_qr_shown', 'preview_report')} />
            </div>
            <figcaption className="mt-3 text-[13px] leading-5 tracking-wide text-[#d9b384]">
              用 LINE 扫码，或直接点击下方按钮
            </figcaption>
          </figure>
          <a href={friendUrl} target="_self" rel="noreferrer" data-track="click_line"
            onClick={() => close()}
            className="report-trigger mt-5 flex w-full items-center justify-center gap-2.5 rounded-[10px]">
            <MessageCirclePlus size={20} aria-hidden="true" /> 添加 LINE 好友
            <ArrowRight size={17} strokeWidth={1.6} aria-hidden="true" />
          </a>
        </div>
      )}
    </RitualDialog>
  );
}
