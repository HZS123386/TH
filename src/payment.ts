import type { ReportRequest } from './report';

export const orderIdPattern = /^[a-f0-9]{32}$/;
export const trueMoneyMethod = 'FM_ANTOM_TRUEMONEY';
export type PaymentMode = 'test' | 'live';
export type PaymentStatus = 'unpaid' | 'pending' | 'paid';
export type Delivery = 'waiting' | 'generating' | 'ready' | 'error';
export interface OrderView extends ReportRequest {
  id: string;
  amount: number;
  currency: 'THB';
  mode: PaymentMode;
  status: PaymentStatus;
  delivery: Delivery;
  redirect_url?: string;
  walletUnpaid?: boolean;
}

export function price(amount: number) {
  return '฿' + (amount / 100).toFixed(amount % 100 ? 2 : 0);
}

// Keep app links intact. Both the server and the browser check the destination before opening it.
export function walletKind(value: string) {
  if (!value || /[\\\s\x00-\x1f]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
    if (url.hostname === 'tmn.app.link') {
      const codes = url.searchParams.getAll('codeValue');
      if (url.pathname !== '/gncscanb' || codes.length !== 1 || url.hash || url.href.length > 1200) return;
      const code = new URL(codes[0]);
      if (code.origin === 'https://global.alipay.com' && !code.username && !code.password && code.pathname !== '/') {
        return 'app';
      }
      return;
    }
    if (/(^|\.)(truemoney|alipayplus|alipay|antom)\.com$/.test(url.hostname)) return 'web';
  } catch { /* Malformed or incomplete gateway response. */ }
}

export function newId(bytes = 16) {
  const id = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(id, x => x.toString(16).padStart(2, '0')).join('');
}

export const actions = [
  'view', 'open_guide', 'close_guide', 'guide_done', 'copy_page', 'motion_help',
  'draw_vessel', 'draw_hint', 'motion_on', 'motion_off', 'shake_draw', 'select_topic', 'draw_submit',
  'open_guidance', 'close_guidance', 'preview_ready', 'open_payment', 'open_cashier', 'cashier_failed',
  'check_payment', 'retry_order', 'payment_return', 'reopen_wallet',
  'line_offer_shown', 'line_qr_shown', 'click_line', 'close_line_offer',
  'watch_report', 'hide_progress', 'stream_interrupted', 'retry_generation', 'report_shown', 'view_report', 'restore_order',
  'report_back', 'toggle_original', 'save_lot', 'share_lot', 'draw_again', 'ask_again',
  'catalog', 'home', 'open_lot', 'clear_search', 'filter_grade', 'clear_filter', 'toggle_guidance',
  'retry_restore', 'dismiss_restore',
  'open_saved_lot', 'open_draw_record', 'unsave_lot', 'download_lot', 'remove_record',
  'cancel_remove_record', 'confirm_remove_record', 'toggle_saved_list', 'toggle_history_list', 'back_to_records',
] as const;
export type Action = typeof actions[number];
export const pages = ['home','preview_report','generating_full','full_report','catalog','lot','guide'] as const;
export type PageName = typeof pages[number];
export interface Activity {
  id: string;
  visit: string;
  page: PageName;
  action: Action;
  timestamp: number;
  order?: string;
  source: string;
  campaign: string;
  platform: string;
}
