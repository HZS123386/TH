import type { Action, PageName } from '../../src/payment';

export type View = 'overview' | 'funnel' | 'fortunes' | 'orders' | 'reports' | 'line' | 'sources';
export const units = { day: '日', week: '周', month: '月' };
export type Unit = keyof typeof units;
export type Filters = {unit: Unit; start: string; end: string; source: string; platform: string; system: string};
export const day = (ago = 0) => new Date(Date.now() + 28800000 - ago * 86400000).toISOString().slice(0, 10);
export function defaults(): Filters {
  return {start: day(29), end: day(), unit: 'day', source: '', platform: '', system: ''};
}

export const labels = {
  visits: '访问会话', views: '页面浏览', visitDraws: '出签会话', draws: '出签数', owners: '出签设备',
  clicked: '点支付订单', cashiers: '取得收银台链接', converted: '出签后已付', conversion: '出签支付率',
  payments: '到账单量', payers: '付款设备', revenue: '实收 (THB)', unpaid: '未支付', pending: '待支付',
  ready: '解签完成', completion: '解签完成率', attempts: '生成次数', error: '生成失败', waiting: '待生成',
  generating: '生成中', retryOrders: '重试订单', th: '泰文付费订单', offers: 'LINE 弹窗总展示', closed: '点击关闭',
  returnOffers: '未支付返回弹窗', paidOffers: '支付成功弹窗', stayedOffers: '未离页弹窗',
  reopenedOffers: '手动重看弹窗', otherOffers: '未分类弹窗',
  offerVisits: '展示会话', lineVisits: '点击会话', qr: '二维码加载', lineClicks: '添加好友点击',
  lineRate: '会话邀请点击率', saves: '保存点击', shares: '分享点击', guidance: '展开解读',
  payClicks: '支付总点击', cashierErrors: '收银台异常事件', abnormal: '需核实订单',
  firstPayClicks: '首次支付点击', resumeClicks: '续付点击', walletBrowser: '浏览器继续点击', walletCopy: '复制支付链接点击',
  walletStore: '安装钱包点击', saved:'本地保存成功', shared:'系统分享完成', shareCancelled:'取消分享',
  shareCopied:'分享文本已复制', shareManual:'展示手动复制', offerOrders:'展示邀请订单', lineOrders:'24 小时内点击订单',
  lineOrderRate:'订单邀请点击率', lateEvents:'跨日补传事件', checkErrors:'查单失败', remoteErrors:'建单待核实',
  overdue:'超时待核实', missingWallet:'链接待核实', cancelled:'渠道取消待重试',
};
export type Key = keyof typeof labels;
export const columns: Record<View, Key[]> = {
  overview: ['visits','draws','conversion','revenue','payments','ready','lineClicks','views','offers','returnOffers','paidOffers'],
  funnel: ['draws','clicked','cashiers','converted','conversion','ready','visits','visitDraws','owners'],
  fortunes: ['draws','owners','saved','shared','saves','shares','shareCancelled','shareCopied','shareManual','guidance','clicked','converted','conversion'],
  orders: ['unpaid','pending','payments','revenue','draws','clicked','converted','conversion','payers','abnormal',
    'overdue','checkErrors','missingWallet','remoteErrors','cancelled','cashierErrors','firstPayClicks','resumeClicks','payClicks'],
  reports: ['converted','ready','completion','error','generating','waiting','attempts','retryOrders','th'],
  line: ['offers','returnOffers','paidOffers','lineClicks','stayedOffers','reopenedOffers','otherOffers',
    'qr','lineOrderRate','offerOrders','lineOrders','offerVisits','lineVisits','lineRate','closed'],
  sources: ['visits','views','draws','payClicks','firstPayClicks','resumeClicks','clicked','walletBrowser','walletCopy','walletStore',
    'converted','conversion','revenue','saves','shares','offers','returnOffers','paidOffers','lineClicks','lateEvents'],
};
export const notes: Record<View, string> = {
  overview: '访问按会话去重。出签支付率按同批出签订单统计，实收按服务端确认到账时间统计。',
  funnel: '订单按出签时间归组。取得链接单列统计，只计有记录的收银台链接，无法确认钱包实际打开。',
  fortunes: '保存成功指签文已写入本机存储。系统分享完成指系统分享接口成功返回，无法据此确认对方收到。',
  orders: '订单按出签时间归组，实收按核实到账时间归组。支付总点击含首次和续付，点支付订单按订单去重。超时指钱包发起超过 24 小时，取消单列。',
  reports: '按出签时间查看已支付订单的当前生成状态。解签完成率为已生成报告数除以同批已支付订单数。',
  line: '弹窗每次可见计 1 次。未离页提示和手动重看单列。旧版按弹窗所在页面归类。订单邀请点击率统计同会话、同订单展示后 24 小时内的点击。点击无法确认实际添加好友。',
  sources: '来源按首次推广标签或内置浏览器归因。平台与系统按事件或出签时的环境统计。支付总点击为首次加续付，浏览器继续、安装和复制另计。',
};
export type Metrics = Record<Key, number | null>;
export type Bucket = Metrics & {start: string; end: string};
export type Split = Metrics & {name: string};
export type Detail = Record<string, string | number | null>;
export interface Report {
  summary: Metrics;
  periods: Bucket[];
  sources: Split[];
  platforms: Split[];
  systems: Split[];
  topics: Split[];
  grades: Split[];
  lots: Detail[];
  events: {page: PageName; action: Action; count: number; visits: number}[];
  sourceOptions: string[];
  platformOptions: string[];
  systemOptions: string[];
  records: Detail[];
  alerts: Detail[];
  count: number;
  pageSize: number;
  generated: string;
}
export const pageNames: Record<PageName, string> = {
  home: '抽签页', preview_report: '出签结果', generating_full: '解签中', full_report: '完整解签',
  catalog: '百签全览', lot: '单签详情', guide: '说明页',
};
export const actions: Record<Action,string> = {
  view: '浏览页面', switch_language: '切换语言', retry_translation: '重试报告翻译', open_guide: '打开说明', close_guide: '关闭说明', guide_done: '完成引导', copy_page: '复制地址',
  motion_help: '摇动帮助', draw_vessel: '点击签筒', draw_hint: '点击抽签提示', motion_on: '开启摇一摇',
  motion_off: '关闭摇一摇', shake_draw: '摇动抽签', select_topic: '选择主题', draw_submit: '提交抽签',
  open_guidance: '展开解读', close_guidance: '收起解读', preview_ready: '出签完成', open_payment: '点击支付',
  open_cashier: '取得收银台链接', cashier_failed: '收银台异常', check_payment: '查询支付状态', retry_order: '重试建单',
  payment_return: '支付返回', reopen_wallet: '再次前往钱包', line_offer_shown: '展示 LINE 邀请（旧版）',
  line_offer_return_shown: 'LINE 未支付返回弹窗展示', line_offer_paid_shown: 'LINE 支付成功弹窗展示',
  line_offer_stayed_shown: 'LINE 未离页弹窗展示', line_offer_reopen_shown: 'LINE 手动重看弹窗展示',
  wallet_attempt: '尝试唤起钱包', wallet_attempt_wechat: '微信内尝试唤起钱包',
  wallet_no_leave: '唤起后页面仍可见', wallet_page_hide: '唤起后页面隐藏', wallet_page_return: '页面恢复可见',
  wallet_link_copied: '复制支付链接成功', wallet_copy_manual: '展示手动复制支付链接',
  wallet_browser: '浏览器打开收银台', wallet_copy: '复制本单支付链接', wallet_store: '前往钱包应用商店',
  resume_payment: '原单再次请求支付', save_success: '保存到浏览器成功', share_success: '系统分享已完成',
  share_cancelled: '取消系统分享', share_copied: '分享内容已复制', share_manual: '展示手动复制',
  line_qr_shown: '加载 LINE 二维码', click_line: '点击添加好友', close_line_offer: '关闭 LINE 邀请',
  toggle_line_qr: '展开或收起 LINE 二维码', copy_order_code: '复制订单查询码', copy_claim_code: '复制赠礼领取码', open_paid_gift: '查看已支付赠礼',
  watch_report: '跟踪生成进度', hide_progress: '隐藏进度', stream_interrupted: '生成连接中断', retry_generation: '重试生成',
  report_shown: '报告展示', view_report: '点击查看报告', restore_order: '恢复订单', report_back: '返回签文',
  order_support: '查单失败后联系 LINE 客服',
  reload_book: '重新加载签库',
  toggle_original: '切换原文', save_lot: '保存签文', share_lot: '分享签文', draw_again: '再抽一次',
  ask_again: '换个问题', catalog: '打开百签全览', home: '回到首页', open_lot: '打开单签', clear_search: '清空搜索',
  filter_grade: '按签级筛选', clear_filter: '清空筛选', toggle_guidance: '切换指引', retry_restore: '重试恢复',
  dismiss_restore: '取消恢复',
  open_saved_lot: '回看已保存的签文', open_draw_record: '回看抽签记录', unsave_lot: '取消保存签文',
  download_lot: '下载签文', remove_record: '请求删除记录', cancel_remove_record: '取消删除记录',
  confirm_remove_record: '确认删除记录', toggle_saved_list: '展开或收起已保存的签文',
  toggle_history_list: '展开或收起抽签记录', back_to_records: '返回签文列表',
};
const integer = new Intl.NumberFormat('zh-CN');
const money = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
export const ratio = (n: number | null) => n == null ? '—' : (n * 100).toFixed(2) + '%';
export function fmt(key: string, value: number | null) {
  if (value == null) return '—';
  if (['completion','conversion','lineRate','lineOrderRate'].includes(key)) return ratio(value);
  if (['revenue','price','amount','pendingHours'].includes(key)) return money.format(value);
  return integer.format(value);
}
export const interval = ({start, end}: Bucket) => start === end ? start : start + ' 至 ' + end;
