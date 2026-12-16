import type { Action, PageName } from '../../src/payment';

export type View = 'overview' | 'funnel' | 'fortunes' | 'orders' | 'reports' | 'line' | 'sources';
export const units = { day: '日', week: '周', month: '月' };
export type Unit = keyof typeof units;
export type Filters = {unit: Unit; start: string; end: string; source: string; platform: string};
export const day = (ago = 0) => new Date(Date.now() + 28800000 - ago * 86400000).toISOString().slice(0, 10);
export function defaults(): Filters {
  return {start: day(29), end: day(), unit: 'day', source: '', platform: ''};
}

export const labels = {
  visits: '访问会话', views: '页面浏览', visitDraws: '出签会话', draws: '出签数', owners: '出签设备',
  clicked: '点支付订单', cashiers: '取得收银台链接', converted: '出签后已付', conversion: '出签支付率',
  payments: '到账单量', payers: '付款设备', revenue: '实收 (THB)', unpaid: '未支付', pending: '待支付',
  ready: '解签完成', completion: '解签完成率', attempts: '生成次数', error: '生成失败', waiting: '待生成',
  generating: '生成中', retryOrders: '重试订单', th: '泰文付费订单', offers: '邀请弹窗展示', closed: '点击关闭',
  offerVisits: '展示会话', lineVisits: '点击会话', qr: '二维码加载', lineClicks: '添加好友点击',
  lineRate: '邀请点击率', saves: '保存签文', shares: '分享签文', guidance: '展开解读',
  payClicks: '支付点击次数', cashierErrors: '收银台异常事件', abnormal: '建单结果待核实',
};
export type Key = keyof typeof labels;
export const columns: Record<View, Key[]> = {
  overview: ['visits','draws','conversion','revenue','payments','ready','lineClicks','views'],
  funnel: ['draws','clicked','cashiers','converted','conversion','ready','visits','visitDraws','owners'],
  fortunes: ['draws','owners','saves','shares','guidance','clicked','converted','conversion'],
  orders: ['unpaid','pending','payments','revenue','draws','clicked','converted','conversion','payers','cashierErrors','abnormal'],
  reports: ['converted','ready','completion','error','generating','waiting','attempts','retryOrders','th'],
  line: ['offers','qr','lineClicks','lineRate','offerVisits','lineVisits','closed'],
  sources: ['visits','views','draws','payClicks','converted','conversion','revenue','saves','shares','lineClicks'],
};
export const notes: Record<View, string> = {
  overview: '访问按会话去重。出签支付率按同批出签订单统计，实收按服务端确认到账时间统计。',
  funnel: '按出签时间归组，追踪同一批订单的后续状态。取得收银台链接不代表已打开钱包。',
  fortunes: '每次出签按一笔订单统计。按签号查看全部 100 签，未抽到的签也保留在列表中。',
  orders: '未支付、待支付按出签时间统计。到账单量和实收按核实到账时间统计，可能包含此前出签的订单。',
  reports: '按出签时间查看已支付订单的当前生成状态。解签完成率为已生成报告数除以同批已支付订单数。',
  line: '邀请点击率为同一周期内既展示又点击的会话占展示会话的比例。无法由点击确认实际加好友人数。',
  sources: '来源优先使用链接中的 utm_source，缺少标签时参考 Instagram 或 Facebook 内置浏览器标记。没有会话记录的订单归入未归因。',
};
export type Metrics = Record<Key, number | null>;
export type Bucket = Metrics & {start: string; end: string};
export type Split = Metrics & {name: string};
export type Detail = Record<string, string | number>;
export interface Report {
  summary: Metrics;
  periods: Bucket[];
  sources: Split[];
  platforms: Split[];
  topics: Split[];
  grades: Split[];
  lots: Detail[];
  events: {page: PageName; action: Action; count: number; visits: number}[];
  sourceOptions: string[];
  platformOptions: string[];
  records: Detail[];
  count: number;
  pageSize: number;
  generated: string;
}
export const pageNames: Record<PageName, string> = {
  home: '抽签页', preview_report: '出签结果', generating_full: '解签中', full_report: '完整解签',
  catalog: '百签全览', lot: '单签详情', guide: '说明页',
};
export const actions: Record<Action,string> = {
  view: '浏览页面', open_guide: '打开说明', close_guide: '关闭说明', guide_done: '完成引导', copy_page: '复制地址',
  motion_help: '摇动帮助', draw_vessel: '点击签筒', draw_hint: '点击抽签提示', motion_on: '开启摇一摇',
  motion_off: '关闭摇一摇', shake_draw: '摇动抽签', select_topic: '选择主题', draw_submit: '提交抽签',
  open_guidance: '展开解读', close_guidance: '收起解读', preview_ready: '出签完成', open_payment: '点击支付',
  open_cashier: '前往收银台', cashier_failed: '收银台异常', check_payment: '查询支付状态', retry_order: '重试建单',
  payment_return: '支付返回', reopen_wallet: '再次前往钱包', line_offer_shown: '展示 LINE 邀请',
  line_qr_shown: '加载 LINE 二维码', click_line: '点击添加好友', close_line_offer: '关闭 LINE 邀请',
  watch_report: '跟踪生成进度', hide_progress: '隐藏进度', stream_interrupted: '生成连接中断', retry_generation: '重试生成',
  report_shown: '报告展示', view_report: '点击查看报告', restore_order: '恢复订单', report_back: '返回签文',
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
  if (['completion','conversion','lineRate'].includes(key)) return ratio(value);
  if (['revenue','price','amount'].includes(key)) return money.format(value);
  return integer.format(value);
}
export const interval = ({start, end}: Bucket) => start === end ? start : start + ' 至 ' + end;
