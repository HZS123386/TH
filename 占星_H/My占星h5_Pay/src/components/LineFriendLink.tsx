import type { MouseEvent, ReactNode } from 'react';
import { track, trackReport } from '../campaign';
import { LINE_CONTACT } from '../reportService';
import type { OfferSource } from './PaymentGiftDialog';

type Props = {
  page: 'preview_report' | 'generating_full' | 'full_report' | 'report_loading';
  support?: boolean;
  qr?: boolean;
  gift?: 'paid' | OfferSource;
  reportId?: string;
  className: string;
  children: ReactNode;
};

export function LineFriendLink({ page, reportId, className, children, qr, gift, support }: Props) {
  function openLine(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented) return;
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      // Match FATE's same-tab handoff while the original tap is still active.
      try {
        window.location.assign(LINE_CONTACT);
        event.preventDefault();
      } catch { /* Leave the native href active if the WebView blocks scripted navigation. */ }
    }
    try {
      track(page, 'click_line');
      // The unpaid exit offer records a click only, never a report claim.
      if (reportId) trackReport(reportId, 'line_contact');
    } catch { /* Analytics must not block the link. */ }
  }

  const button = support ? 'line_add' : gift === 'paid' ? (qr ? 'paid_gift_qr' : 'paid_gift_line')
    : gift === 'return' ? (qr ? 'offer_return_qr' : 'offer_return_line')
    : reportId ? (qr ? 'line_qr' : 'line_add') : (qr ? 'offer_qr' : 'offer_line');
  return <a data-btn={button} href={LINE_CONTACT} target="_self" className={className} onClick={openLine}>{children}</a>;
}
