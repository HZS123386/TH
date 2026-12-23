'use strict';

const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const number = (value) => Number(value || 0).toLocaleString('zh-CN');
const duration = (value) => value == null ? '未采集' : (Number(value) / 1000).toFixed(1) + ' 秒';
const deviceLabel = (value) => ({
  mobile: '手机', desktop: '电脑', tablet: '平板', unknown: '未知',
})[value] || '未采集';
const visitLink = (id) => id ? `<button class="button" data-visit="${esc(id)}">查看访问轨迹</button>` : '';
const money = (value) =>
  (Number(value || 0) / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const date = (value) =>
  value
    ? new Date(Number(value) * 1000).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '未记录';
const fullDate = (value) =>
  value
    ? new Date(Number(value) * 1000).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
      })
    : '未记录';
const short = (value) =>
  String(value || '').length > 16
    ? String(value).slice(0, 8) + '…' + String(value).slice(-4)
    : String(value || '—');
const icons = {
  'tarot-mira': '<path d="M16 18h3a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3v4l5-4h3Z"/><path d="m12 7 1.2 2.8L16 11l-2.8 1.2L12 15l-1.2-2.8L8 11l2.8-1.2Z"/>',
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  visits:
    '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  'visit-funnel': '<path d="M3 5h18M5 10h14M7 15h10M9 20h6"/>',
  'report-buttons': '<path d="m5 3 14 9-7 1-3 7zM14 14l5 6"/>',
  'page-diagnostics': '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  'ad-funnel': '<path d="M3 5h18l-7 8v5l-4 2v-7z"/>',
  reports: '<path d="M14 3H5v18h14V8zM14 3v6h5M8 13h8M8 17h5"/>',
  orders: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
  calls: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  issues: '<path d="m12 3 10 18H2zM12 9v5M12 17v1"/>',
  audit: '<path d="M4 11a8 8 0 1 1 2 6M4 5v6h6M12 7v5l3 2"/>',
  sources:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 4 16 4 16 0V5M4 12v7c0 4 16 4 16 0v-7"/>',
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.reports}</svg>`;
const views = {
  overview: ['数据总览', '从访问到报告交付，查看每一个关键环节。'],
  visits: ['访问与来源', '查看每次访问的填写进度、前台停留和最后记录。'],
  'page-diagnostics': ['页面停留与错误', '比较 H5 各页的前台停留时间，查看出错的环节和已记录的原因。'],
  'visit-funnel': ['H5 访问漏斗', '查看投放访客从进入资料填写页到点击 LINE 的各步数据。'],
  'line-friends': ['LINE 好友添加', '查看占星（免）的投放访客如何从填写资料走到点击添加好友。'],
  'report-buttons': ['占星按钮点击', '查看资料填写、生成、报告、支付及 LINE 领取各入口的点击次数与去重人数。'],
  'tarot-h5-payment': ['H5 直接支付', '追踪塔罗测算、报告浏览与核实到账。'],
  'tarot-line-friend': ['LINE 好友添加', '追踪塔罗测算、报告浏览与添加好友按钮点击。'],
  'tarot-mira': ['塔罗 AI', '月光米拉的访问、解读、付款与追问。所有日期均按北京时间统计。'],
  'tarot-activity': ['页面与按钮汇总', '查看塔罗各页面的可见停留、操作和按钮点击次数。'],
  'ad-funnel': ['广告转化', '查看带投放标签的访客，从进入 H5 到点击 LINE 的各步人数。'],
  reports: ['报告管理', '查看生成状态、解锁权限，追踪每一份报告。'],
  orders: ['订单与支付', '区分订单创建、到账核验和报告权益。'],
  calls: ['模型调用', '查看每次请求的模型、Token、耗时与校验结果。'],
  issues: ['失败与异常', '区分当前业务异常与历史失败尝试，定位需要跟进的记录。'],
  audit: ['操作记录', '管理员的每次处理都有时间、原因和结果。'],
  sources: ['数据来源与口径', '知道数据从哪里来，也知道每个数字如何计算。'],
  'line-contacts': ['LINE 报告发放', '查询占星或塔罗领取编号，处理 LINE 发放。'],
};
const tarotViews = {'tarot-h5-payment': 'h5_payment', 'tarot-line-friend': 'line_friend'};
const tarotMenuViews = [...Object.keys(tarotViews), 'tarot-mira', 'tarot-activity'];
const mainViews = Object.keys(views).filter((view) => view !== 'line-friends');
const astrologyViews = mainViews.filter((view) => view !== 'report-buttons' && !tarotMenuViews.includes(view));
const projects = {
  natal: { name: '占星（免）', views: astrologyViews.flatMap((view) => view === 'visit-funnel' ? [view, 'line-friends'] : [view]) },
  zx: { name: '占星2.0', views: astrologyViews.flatMap(view => view === 'visit-funnel' ? [view,'line-friend'] : [view]) },
};
views['line-friend'] = ['LINE 好友添加', '查看占星 2.0 访客从填写问卷、查看免费报告到点击 LINE 的过程。'];
const accountPaths = ['/login', '/session', '/logout'];
const visitPages = {
  welcome: '欢迎页', birth_form: '资料填写页', consent: '数据使用确认', history: '历史报告列表',
  privacy: '隐私说明页', support: '帮助与联系页', generating_preview: '免费报告生成中',
  generating_full: '完整报告生成中', report_loading: '报告加载页', preview_report: '免费报告 / 解锁页',
  report: '报告页（旧版未区分类型）',
  full_report: '完整报告页', payment: '支付弹窗', unobserved: '具体页面未采集',
};
const runtimeReasons = {
  runtime_boot_html: '页面加载超过 20 秒，仍未收到 Flutter 启动配置',
  runtime_boot_timeout: 'Flutter 启动超过 90 秒，仍未显示首屏',
  runtime_boot_entry: 'Flutter 启动入口加载失败',
  runtime_boot_engine: 'Flutter 渲染引擎初始化失败',
  runtime_boot_app: 'Flutter 应用初始化失败',
  runtime_script_load: '浏览器没能加载 Flutter 启动脚本',
  runtime_js_type: '网页脚本使用了不符合预期的数据类型',
  runtime_js_reference: '网页脚本引用了无法访问的变量',
  runtime_js_syntax: '网页脚本遇到语法错误',
  runtime_js_range: '网页脚本使用了超出范围的值',
  runtime_rejection: '网页异步操作失败，程序未处理该异常',
  runtime_js_error: '网页脚本抛出异常，未采到具体类型',
  runtime_flutter_widgets: 'Flutter 页面组件处理出错',
  runtime_flutter_rendering: 'Flutter 页面布局或绘制出错',
  runtime_flutter_framework: 'Flutter 框架报告了异常，未采到具体环节',
};
const formProgress = {
  form_progress_empty: '尚无已确认的字段',
  form_progress_date: '未填完 · 需填写有效出生日期',
  form_progress_time: '未填完 · 还缺出生时间',
  form_progress_place: '未填完 · 还缺出生地',
  form_progress_complete: '资料已填完',
};
const visitActions = {
  ...formProgress,
  ...runtimeReasons,
  view: '打开页面', enter_form: '进入资料填写', edit_form: '修改资料', invalid_form: '提交资料未通过校验',
  select_birth_date: '打开出生日期选择', select_birth_time: '打开出生时间选择', select_birthplace: '打开出生地选择',
  consent_accept: '确认数据使用', consent_cancel: '取消数据使用确认', generate: '开始生成报告',
  generation_failed: '报告生成失败', retry_generation: '重试生成', cancel_generation: '返回 / 取消生成',
  report_ready: '报告内容已显示', report_failed: '报告加载失败', open_payment: '打开支付', close_payment: '关闭支付弹窗',
  create_order: '提交建单', order_created: '订单已创建', order_failed: '读取 / 创建订单失败', invalid_phone: '手机号校验未通过',
  open_cashier: '发起打开官方收银台', cashier_failed: '打开收银台失败', check_payment: '手动核对到账',
  payment_result: '支付界面收到成功结果', close_history: '关闭历史报告',
  leave_page: '离开当前页面', request_failed: '客户端请求失败',
  open_line_contact: '操作 LINE 领取入口', line_qr_shown: '显示 LINE 二维码',
  button_click: '点击占星按钮',
  browser_prerender: '浏览器确认预渲染',
  click_welcome_start: '点击欢迎页按钮', click_generate_report: '点击生成报告', click_line: '点击打开 LINE',
  copy_claim_code: '点击复制领取编号',
};
const visitStates = { visible: '上报时在前台', hidden: '已切到后台，去向未知', pagehide: '已离开页面（关闭 / 刷新 / 跳转）' };
const labels = {
  line_confirm: '确认 LINE 好友',
  line_retry: '重试生成 LINE 报告',
  line_mark_sent: '标记 LINE 报告已发送',
  tarot_receipt_lookup: '查询塔罗领取',
  tarot_receipt_accept: '标记塔罗已接单',
  tarot_receipt_mark_sent: '标记塔罗已发送',
  h5_code_lookup: '回查过期 App 登录码',
  ready: '生成完成',
  failed: '失败',
  stalled: '生成中断',
  queued: '已排队',
  generating: '生成中',
  preview: '预览就绪',
  pending: '待处理 / 未核验',
  paid: '到账已核验',
  check_failed: '查单失败',
  check_retrying: '查单重试中',
  expired: '已过期未付款',
  EXPIRED: '平台已自动撤销，实付为零',
  product: '商品信息变更，请核对商品编号、币种和价格',
  create_failed: '建单失败',
  needs_review: '结果待核查',
  simulated: '模拟订单',
  sandbox_paid: '沙箱已支付',
  seen: '已看预览',
  submitted: '已提交',
  visited: '已访问',
  succeeded: '操作成功',
  running: '执行中',
  live: '正式网关',
  sandbox: '沙箱 / 测试',
  simulation: '本地模拟',
  unavailable: '生成失败',
  unconfigured: '服务未配置',
  limited: '触发限额',
  not_started: '尚未开始',
  open: '待处理',
  untracked: '未跟进',
  investigating: '跟进中',
  resolved: '已处理',
  check_payment: '核对到账',
  retry_report: '重试报告',
  note: '记录跟进',
  payment: '支付异常',
  request: '接口失败',
  runtime: '前端程序错误',
  model: '模型尝试',
  report: '报告异常',
  life: '人生报告',
  fortune: '运势报告',
  zh: '中文',
  th: '泰语',
  full: '完整报告',
  chapter: '章节',
  plan: '行动计划',
  payment_verified: '到账核验通过',
  payment_pending: '本次核验尚未付清',
  historical_unknown: '历史未记录具体原因',
  client_network: '客户端网络失败或超时',
  client_badResult: '客户端无法解析响应',
  lease_expired: '生成租约已过期',
  'preview:unavailable': '预览生成失败',
  'preview:unconfigured': '预览服务未配置',
  'preview:limited': '预览请求限额',
  'full:unavailable': '完整报告生成失败',
  'full:unconfigured': '完整报告服务未配置',
  'full:limited': '完整报告请求限额',
  validation: '回执字段核验失败',
  http: '网关 HTTP 异常',
  parse: '回执解析异常',
  business: '网关业务异常',
  transport: '网络传输异常',
  life_order_expired: '订单已过期且未付款',
  life_order_not_sent: '建单请求未发出，可重试',
  life_order_product_changed: '商品配置需要核对，请勿重复建单',
  association: '订单关联冲突',
};
const errors = {
  admin_tarot_line_data_unavailable: '加好友版统计暂时无法读取，请稍后重试。',
  admin_tarot_site_unavailable: '所选站点的独立数据库未连接，暂时无法查看。请检查该站点的只读连接。',
  admin_session_service_unavailable: '后台登录服务暂时无法连接，请稍后刷新。',
  admin_permission_denied: '该账号没有访问此页面的权限。',
  admin_delivery_report_unavailable: '请先确认已加好友，并等待完整报告生成。',
  admin_delivery_payment_required: '系统还未确认此报告到账。请先核对付款状态。',
  admin_delivery_not_pending: '这份报告不在待发送列表中。',
  admin_login_required: '登录已过期，请重新登录。',
  admin_not_configured: '尚未配置管理员，请在服务配置中设置管理员账号和密码哈希。',
  admin_invalid_credentials: '账号或密码不正确。',
  admin_login_limited: '尝试次数过多，请 15 分钟后重试。',
  admin_csrf_required: '会话校验已失效，请重新登录。',
  admin_origin_rejected: '请求来源校验失败，请从后台原地址访问。',
  admin_action_duplicate: '这次操作已经提交，请刷新详情查看操作记录。',
  admin_no_verifiable_order: '没有可以通过当前后台核验的正式网关订单，请查看订单回执。',
  admin_report_already_ready: '报告已经完成，无需重试。',
  admin_report_content_unavailable: '这个版本的正文尚未生成并保存。',
  admin_report_content_invalid: '这份报告的正文暂无法读取。',
  PDF_font_unavailable: 'PDF 字体加载失败，请刷新页面后重试。',
  PDF_runtime_unavailable: '报告组件加载失败，请刷新页面后重试。',
  PDF_engine_unavailable: 'PDF 生成组件加载失败，请刷新页面后重试。',
  PDF_invalid_output: 'PDF 文件生成失败，请稍后重试。',
  'Invalid report': '这份报告的正文暂无法读取。',
  admin_action_failed: '操作没有完成，请查看业务状态与操作记录。',
  life_payment_required: '该报告尚未获得解锁权限，请先核验到账。',
  life_order_needs_review: '建单结果不确定，请结合保存的回执人工核查，系统不会重复建单。',
  life_order_access_denied: '支付网关拒绝访问，请核查商户配置或权限。',
  life_order_channel_invalid: '支付渠道配置不正确，请核对网关接入配置。',
  life_order_rejected: '网关已拒绝该订单，请查看回执原因。',
  life_payment_verification_failed: '到账凭据未通过订单、金额或币种核验，请查看支付检查记录。',
  life_payment_unavailable: '当前支付配置不支持核验这笔订单。',
  life_report_generating: '这份报告仍在生成中，请稍后刷新。',
  admin_line_range_invalid: '请选择有效的起止时间，结束时间须晚于开始时间。',
  admin_expired_code_not_found: '未查到已过期且仍在 7 天保留期内的登录码。',
  admin_tarot_receipt_ambiguous: '多个站点有相同编号。请向用户确认来源站点，选择该站点后再查询。',
  admin_tarot_site_required: '请选择订单或领取码所属站点后重新查询。',
  admin_tarot_support_unavailable: '有站点暂时无法连接，请选择可用的站点单独查询。',
  admin_tarot_payment_check_unavailable: '当前站点未配置独立支付核查权限。',
  admin_tarot_receipt_not_found: '未找到这个塔罗订单或领取码，请核对后重试。',
  admin_tarot_receipt_not_accepted: '请先接单，再登记已发送。',
  admin_retry_limited: '生成请求触发限额，请稍后再试。',
  life_report_not_found: '这份报告已不存在。',
  too_many_requests: '刷新过于频繁，请稍后再试。',
  admin_visit_range_invalid: '请选择有效的开始和结束日期。',
  request_failed: '请求失败，请稍后重试。',
};
const verifiedOrdersRoute = 'orders?time_basis=verified';
const lineSentRoute = 'line-contacts?delivery=sent';
const firstReportsRoute = 'reports?report_scope=first';
const lineSentTitle = '已登记发送';
const visitFunnelStart = '2026-11-20 17:05';
const visitFunnelStartDate = visitFunnelStart.slice(0, 10);
const reportEditionNames = { preview: '免费报告', full: '完整报告' };
const loadReportRuntime = (project = '') => (project === 'zx'
  ? import('/zx/admin-runtime/report-pdf.js')
  : import('/thai-landing/runtime/report-pdf.js')).catch(() => {
  throw new Error('PDF_runtime_unavailable');
});
const isZxBook = (project, report) =>
  project === 'zx' && report.access === 'full' && report.natal?.book?.edition === 'lunamu-relationship-1';

async function downloadReport(project, report, current) {
  if (isZxBook(project, report)) {
    const { exportRelationshipPdf } = await import('/zx/report-export.js');
    if (current()) return exportRelationshipPdf(report);
  } else {
    const { exportDocument } = await loadReportRuntime(project);
    if (current()) return exportDocument(JSON.stringify(report), 'pdf', { showSaveDialog: false });
  }
  return 'cancelled';
}
const lineDeliveryTabs = { pending: '待发报告', unconfirmed: '待确认好友', sent: '已发送' };
const state = {
  session: null,
  project: '',
  openedProjects: new Set(),
  view: 'overview',
  timeBasis: 'created',
  firstReportsOnly: false,
  days: 30,
  page: 1,
  q: '',
  status: '',
  source: '',
  category: '',
  caseStatus: '',
  lineDelivery: 'pending',
  lineRange: { preset: 'today' },
  visitRange: null,
  buttonRange: null,
  natalLineFilters: {},
  tarotFilters: {},
  tarotProduct: 't32',
  funnelMeasure: 'people',
  funnelMetrics: null,
  overview: null,
  overviewDays: null,
  records: null,
  detail: null,
  action: null,
  requestId: null,
  revision: 0,
};
const label = (value) => labels[value] || value || '—';
const orderStatusLabel = (value) => ({ unpaid: '未支付', pending: '待支付', paid: '已支付' }[value] || label(value));
function errorReason(row) {
  if (row.category === 'runtime') return runtimeReasons[row.code] || '未采到具体原因';
  if (row.code === 'server_TimeoutError') return '服务端处理请求超时';
  if (row.code?.startsWith('server_')) return '服务端抛出 ' + row.code.slice(7) + ' 异常';
  if (row.category === 'model') {
    const reasons = {ReadTimeout: '等待模型返回内容超时', ConnectTimeout: '连接模型服务超时',
      ConnectError: '无法连接模型服务', TimeoutError: '模型调用超时', protocol: '模型返回的数据格式异常',
      evidence_invalid: '报告内容未通过依据校验', validation_failed: '模型输出未通过校验'};
    if (reasons[row.code]) return reasons[row.code];
  }
  return errors[row.code] || labels[row.code] || row.description ||
    (row.category === 'model' ? '模型调用未通过，详见错误码' : '未记录更具体的原因');
}
function issueLocation(row) {
  if (row.category === 'runtime') return visitPages[row.path] || row.path;
  if (row.category === 'model') return '单次模型调用';
  return row.path;
}
const badge = (value, text = label(value)) => {
  const type = ['ready', 'paid', 'succeeded', 'resolved'].includes(value)
    ? 'success'
    : ['failed', 'stalled', 'create_failed', 'check_failed', 'unavailable'].includes(value)
      ? 'danger'
      : ['needs_review', 'check_retrying', 'pending', 'queued', 'limited', 'unconfigured', 'running', 'investigating'].includes(
            value,
          )
        ? 'warning'
        : ['preview', 'generating', 'seen', 'sandbox_paid'].includes(value)
          ? 'info'
          : '';
  return `<span class="badge ${type}">${esc(text)}</span>`;
};
const sourceName = (row) =>
  row.source || (row.attribution === 'unattributed' ? '未归因' : '未标记');
const empty = (text) =>
  `<div class="empty">${icon('sources')}<strong>${esc(text)}</strong><small>可以调整时间范围或清空筛选后再查看。</small></div>`;

async function api(path, { method = 'GET', body, project = state.project } = {}) {
  const session = state.session;
  const prefix = !accountPaths.includes(path) && project ? `/api/admin/${project}` : '/api/admin';
  let response;
  try {
    response = await fetch(prefix + path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(method === 'GET' ? 20000 : 60000),
      headers: {
        'Accept-Language': 'zh',
        'Content-Type': 'application/json',
        'X-Admin-Request': '1',
        ...(session ? { 'X-CSRF-Token': session.csrf } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw Error('连接服务超时或中断，请检查服务后重试。业务操作可先刷新详情核查结果。');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== '/login' && state.session === session) showLogin();
    throw Error(errors[data.code] || label(data.code) || `请求未完成（${response.status}）`);
  }
  return data;
}
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => ($('#toast').hidden = true), 4500);
}
function showLogin() {
  clearTimeout(state.miraTimer);
  clearTimeout(state.tarotAlertTimer);
  delete state.tarotFilters.mira;
  state.revision++;
  state.session = null;
  state.project = '';
  state.openedProjects.clear();
  state.overview = null;
  state.overviewDays = null;
  state.records = null;
  state.detail = null;
  state.detailRequest = null;
  state.lineRange = { preset: 'today' };
  state.visitRange = null;
  state.buttonRange = null;
  state.funnelMetrics = null;
  $('#content').replaceChildren();
  $('#detail-content').replaceChildren();
  $('#detail-dialog').close();
  $('#action-dialog').close();
  $('#workspace').hidden = true;
  $('#login-view').hidden = false;
}
const viewHref = (view, project = state.project) => `#${project ? project + '/' : ''}${view}`;

function navigate(route, { refresh = false } = {}) {
  if (!state.session) return;
  const slash = route.indexOf('/');
  const project = slash < 0 ? '' : route.slice(0, slash);
  if (slash >= 0 && (!Object.hasOwn(projects, project) || !state.session[project + '_project'])) {
    state.revision++;
    state.view = state.project = '';
    state.funnelMetrics = null;
    $('#line-stats').hidden = $('#visit-funnel-controls').hidden = true;
    nav();
    state.detailRequest = state.detail = state.records = state.overview = state.overviewDays = null;
    $('#detail-dialog').close();
    $('#action-dialog').close();
    $('#content').replaceChildren();
    $('#database-name').textContent = $('#updated-at').textContent = '';
    $('#page-title').textContent = $('#breadcrumb-title').textContent = '项目不可用';
    $('#page-description').textContent = '';
    showPageError(Error('当前工作台未开放这个项目，请从侧边栏选择。'));
    return;
  }
  let view = slash < 0 ? route : route.slice(slash + 1);
  state.timeBasis = view === verifiedOrdersRoute ? 'verified' : 'created';
  if (state.timeBasis === 'verified') view = 'orders';
  const showSent = view === lineSentRoute;
  const firstReportsOnly = view === firstReportsRoute;
  if (showSent) view = 'line-contacts';
  if (firstReportsOnly) view = 'reports';
  if (!Object.hasOwn(views, view)) view = 'overview';
  if (view === 'line-friend' && project !== 'zx') view = 'overview';
  if (!(project ? projects[project].views : mainViews).includes(view)) view = 'overview';
  if (state.session.role === 'report_support') view = 'line-contacts';
  if (project !== state.project) {
    state.funnelMetrics = null;
    state.project = project;
    state.overview = state.overviewDays = state.records = null;
    state.detail = state.detailRequest = null;
    $('#detail-dialog').close();
    $('#action-dialog').close();
    $('#database-name').textContent = '';
    $('#updated-at').textContent = '';
  }
  if (project) state.openedProjects.add(project);
  if (tarotMenuViews.includes(view)) state.openedProjects.add('tarot');
  state.view = view;
  state.firstReportsOnly = view === 'reports' && firstReportsOnly;
  state.page = 1;
  state.q = '';
  state.status = '';
  state.source = '';
  state.category = '';
  state.caseStatus = '';
  state.lineDelivery = showSent ? 'sent' : 'pending';
  return loadView({ refresh });
}
function navLink(view, project = '') {
  const [title] = views[view];
  const active = state.view === view && state.project === project;
  const count = view === 'issues' && state.project === project && state.overview
    ? `<span class="nav-count">${number(state.overview.metrics.report_failures + state.overview.metrics.order_issues)}</span>`
    : '';
  return `<a href="${viewHref(view, project)}" class="nav-item${active ? ' active' : ''}" title="${title}" ${active ? 'aria-current="page"' : ''}>
    ${icon(view)}<span class="nav-text">${title}</span>${count}</a>`;
}

function nav() {
  const support = state.session.role === 'report_support';
  const visible = support ? ['line-contacts'] : mainViews;
  const navigation = $('#navigation');
  navigation.innerHTML = visible.map((view) => {
    if (view === tarotMenuViews[0]) return projectMenu('tarot', '塔罗访问统计', tarotMenuViews);
    if (tarotMenuViews.includes(view)) return '';
    return (view === 'audit' ? '<div class="nav-divider"></div>' : '') + navLink(view);
  }).join('') + Object.keys(projects)
    .filter((id) => state.session[id + '_project'])
    .map((id) => projectMenu(id, projects[id].name, support ? ['line-contacts'] : projects[id].views, id)).join('');
  for (const menu of navigation.querySelectorAll('[data-project-menu]')) {
    menu.addEventListener('toggle', () => {
      if (!menu.isConnected) return;
      if (menu.open) state.openedProjects.add(menu.dataset.projectMenu);
      else state.openedProjects.delete(menu.dataset.projectMenu);
    });
  }
}
function projectMenu(id, name, visible, project = '') {
  return `<div class="nav-divider" aria-hidden="true"></div>
    <details class="nav-project" data-project-menu="${id}" ${state.openedProjects.has(id) ? 'open' : ''}>
      <summary class="nav-item" title="${name}" aria-label="${name}">
        ${icon('overview')}<span class="nav-text">${name}</span><span class="nav-chevron" aria-hidden="true"></span>
      </summary>
      <div class="nav-submenu">${visible.map((view) => navLink(view, project)).join('')}</div>
    </details>`;
}
async function openWorkspace() {
  $('#login-view').hidden = true;
  $('#workspace').hidden = false;
  $('#actor-name').textContent = state.session.username;
  $('#database-name').textContent = '';
  $('#environment').textContent = state.session.role === 'report_support' ? '客服账号' : '连接中';
  await navigate(location.hash.slice(1), { refresh: true });
}
function showPageError(error) {
  $('#page-error').textContent = error.message;
  $('#page-error').hidden = false;
}
const beijingDay = () => new Date(Date.now() + 8 * 3_600_000);
function lineRangeValues() {
  if (!state.lineRange.preset) return state.lineRange;
  const day = beijingDay();
  const today = day.toISOString().slice(0, 10);
  day.setUTCDate(day.getUTCDate() + 1);
  const tomorrow = day.toISOString().slice(0, 10);
  return {
    start: today + 'T00:00',
    end: state.lineRange.preset === 'morning' ? today + 'T12:00' : tomorrow + 'T00:00',
  };
}
const lineEpoch = (value) => Date.parse(value + '+08:00') / 1000;
function renderLineCounts(reportCounts, visitorCounts) {
  $('#line-report-counts').querySelectorAll('[data-line-count]').forEach((element) => {
    const deduplicated = element.hasAttribute('data-line-dedup');
    const count = (deduplicated ? visitorCounts : reportCounts)?.[element.dataset.lineCount];
    element.textContent = count == null ? '—' : `${number(count)} ${deduplicated ? '人' : '份'}`;
  });
}
async function loadView({ refresh = false } = {}) {
  clearTimeout(state.tarotAlertTimer);
  if (!state.session || !state.view) return;
  clearTimeout(state.miraTimer);
  const revision = ++state.revision,
    view = state.view,
    days = state.days;
  nav();
  const [title, description] = state.firstReportsOnly
    ? ['报告创建去重明细', '每位浏览器访客只显示首份报告，按首次创建时间筛选。']
    : views[view];
  $('#page-title').textContent = title;
  $('#breadcrumb-title').textContent = state.project ? projects[state.project].name + ' / ' + title : title;
  $('#page-description').textContent = state.project === 'zx' && view === 'line-contacts'
    ? '按占星2.0领取编号查询报告，确认好友并登记发放。' : description;
  const isVisitFunnel = view === 'visit-funnel';
  const isReportButtons = view === 'report-buttons';
  const hasDateRange = isVisitFunnel || isReportButtons;
  $('#visit-funnel-controls').hidden = !hasDateRange;
  $('#visit-funnel-controls').setAttribute('aria-label', isReportButtons ? '报告按钮日期筛选' : '访问漏斗筛选');
  $('.funnel-measures').hidden = !isVisitFunnel;
  $('#days').hidden = view === 'line-friend' || view === 'line-friends' || hasDateRange || Boolean(tarotViews[view]) || view === 'tarot-mira';
  let visitRange;
  if (hasDateRange) {
    const today = beijingDay().toISOString().slice(0, 10);
    const firstDay = isReportButtons ? new Date(beijingDay().getTime() - 29 * 86400000).toISOString().slice(0, 10)
      : today < visitFunnelStartDate ? today : visitFunnelStartDate;
    visitRange = (isReportButtons ? state.buttonRange : state.visitRange) ?? {
      start_date: firstDay,
      end_date: today,
    };
    const from = $('#visit-range-start');
    const through = $('#visit-range-end');
    from.min = through.min = firstDay;
    from.max = through.max = today;
    from.value = visitRange.start_date;
    through.value = visitRange.end_date;
    const start = isVisitFunnel && visitRange.start_date === visitFunnelStartDate ? visitFunnelStart : visitRange.start_date;
    $('#visit-applied-range').textContent = `${start} 至 ${visitRange.end_date}（北京时间）`;
    $('#visit-range-error').hidden = true;
    state.funnelMetrics = null;
  }
  const lineRange = view === 'line-contacts' ? lineRangeValues() : null;
  $('#line-stats').hidden = !lineRange;
  if (lineRange) {
    $('#line-range-start').value = lineRange.start;
    $('#line-range-end').value = lineRange.end;
    $('#line-range-error').hidden = true;
    $('#line-applied-range').textContent =
      `${lineRange.start.replace('T', ' ')} 至 ${lineRange.end.replace('T', ' ')}（结束时间不计入）`;
    document.querySelectorAll('[data-line-range]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.lineRange === state.lineRange.preset));
    });
    renderLineCounts(null);
  }
  $('#page-error').hidden = true;
  $('#content').innerHTML = '<div class="loading">正在读取业务数据…</div>';
  try {
    if (state.session.role === 'admin' && (view === 'overview' || refresh || state.overviewDays !== days)) {
      const overview = await api(`/overview?days=${days}`);
      if (revision !== state.revision || !state.session) return;
      state.overview = overview;
      state.overviewDays = days;
      $('#database-name').textContent = overview.database;
      $('#environment').textContent =
        overview.environment === 'production' ? '生产环境' : '本地开发环境';
      nav();
    }
    let data;
    if (view === 'tarot-mira') {
      renderMiraFilters();
      watchPaidReports('mira');
      return refreshMira();
    }
    if (view === 'overview') {
      const params = new URLSearchParams({ days, page_size: 5 });
      data = await api('/records/reports?' + params);
    } else if (visitRange) data = await api(`/${view}?` + new URLSearchParams(visitRange));
    else if (view === 'line-friends') data = await api('/line-friends?' + natalLineParams());
    else if (tarotViews[view]) data = await api('/tarot-journeys?' + tarotParams(tarotViews[view]));
    else if (view === 'line-friend') data = await api('/line-friends?' + zxLineParams());
    else if (view === 'tarot-activity') data = await api('/tarot-activity?' + new URLSearchParams({days, page: state.page, product: state.tarotProduct}));
    else if (['ad-funnel', 'page-diagnostics'].includes(view)) data = await api(`/${view}?days=${days}`);
    else if (view === 'sources') data = await api('/sources');
    else if (view === 'line-contacts') {
      const params = new URLSearchParams({
        days, page: state.page, report_id: state.q, delivery: state.lineDelivery,
        contact_start: lineEpoch(lineRange.start), contact_end: lineEpoch(lineRange.end),
      });
      data = await api('/line-contacts?' + params);
    }
    else
      data = await api(
        `/records/${view}?` +
          new URLSearchParams({
            days,
            page: state.page,
            q: state.q,
            status: state.status,
            source: state.source,
            category: state.category,
            case_status: state.caseStatus,
            time_basis: state.timeBasis,
            report_scope: state.firstReportsOnly ? 'first' : 'all',
          }),
      );
    if (revision !== state.revision || !state.session) return;
    if (view === 'overview') renderOverview(data.items);
    else if (view === 'visit-funnel') {
      state.funnelMetrics = data;
      renderVisitFunnel(data);
    }
    else if (view === 'ad-funnel') renderAdFunnel(data);
    else if (view === 'report-buttons') renderReportButtons(data);
    else if (view === 'page-diagnostics') renderPageDiagnostics(data);
    else if (view === 'line-friend') renderZxLineFriends(data);
    else if (view === 'line-friends') renderNatalLineFriends(data);
    else if (tarotViews[view]) renderTarotActivity(data, tarotViews[view]);
    else if (view === 'tarot-activity') renderTarotActivityTotals(data);
    else if (view === 'sources') renderSources(data.items);
    else if (view === 'line-contacts') {
      if (state.page > data.last_page) {
        state.page = data.last_page;
        if (data.total > 0) return loadView();
      }
      renderLineCounts(data.report_counts, data.first_contact_visitor_counts);
      renderLineContacts(data);
    }
    else {
      state.records = data;
      renderRecords(data);
    }
    $('#updated-at').textContent = `更新于 ${fullDate(Date.now() / 1000)}`;
  } catch (error) {
    if (revision === state.revision) {
      $('#content').innerHTML = empty('数据暂时无法读取');
      if (view === 'tarot-h5-payment' || view === 'tarot-activity') renderTarotProducts();
      showPageError(error);
    }
  }
}

function bindTarotLookup() {
  const form = $('#tarot-receipt-lookup');
  const sites = {t32: '32 泰铢', t59: '59 泰铢', line: '免费 LINE', mira: '米拉'};
  const source = form.elements.namedItem('site');
  const available = state.session.receipt_sites || [];
  if (available.length > 1) {
    source.add(new Option('全部站点', ''));
    for (const site of available) source.add(new Option(sites[site], site));
    source.hidden = false;
  }
  const input = form.querySelector('input');
  const submit = form.querySelector('button');
  const output = $('#tarot-receipt-result');
  const deliveryLabel = receipt => receipt.sent_at != null ? '已发送' : receipt.accepted_at != null ? '待发送' : '待接单';
  const actionLabel = receipt => receipt.accepted_at == null ? '标记接单' : '标记已手工发送';
  let revision = 0;
  function clearResult() {
    revision++;
    output.replaceChildren();
  }
  input.addEventListener('input', clearResult);
  source.addEventListener('change', clearResult);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    const checkPayment = event.submitter?.value === 'check-payment';
    const site = checkPayment ? event.submitter.dataset.site : source.value;
    const code = input.value.trim().toUpperCase();
    if (!/^(?:T(?:[1-9][0-9]{4}|-(?:[0-9A-HJKMNP-TV-Z]{12}|[1-9][0-9]{5,17}))|[0-9]{12})$/.test(code)) {
      output.textContent = '请输入有效的塔罗订单号或领取码。';
      return;
    }
    const session = state.session;
    const request = ++revision;
    const viewing = () => output.isConnected && revision === request && state.session === session && input.value.trim().toUpperCase() === code;
    submit.disabled = true;
    output.textContent = checkPayment ? '正在向支付网关核查…' : '正在查询…';
    try {
      const receipt = await api('/line-contacts/tarot-lookup', {
        method: 'POST', body: { code, site: site || null, check_payment: checkPayment },
      });
      if (!viewing()) return;
      if (!available.includes(receipt.site) || (site && site !== receipt.site)) throw Error('站点信息不一致，请刷新后重新查询。');
      const rows = [['来源站点', sites[receipt.site]]];
      const canCheckPayment = receipt.can_check_payment && /^\d{12}$/.test(code) && Boolean(receipt.payment?.sunlands_order_number);
      const checkButton = canCheckPayment
        ? `<button type="submit" class="button" form="tarot-receipt-lookup" data-site="${esc(receipt.site)}" value="check-payment">向网关重新核查</button>` : '';
      const checkHint = receipt.check_error
        ? `<p class="stat-hint">${esc(errors[receipt.check_error] || '暂未取得可核验的付款结果。')}</p>` : '';
      if (receipt.payment) {
        const payment = receipt.payment;
        const label = {paid: '已核验到账，网页已解锁', paid_waiting_report: '已核验到账，完整报告待生成',
          pending: '待确认到账', review: '待核对', retryable: '可由用户重试建单'};
        rows.push(['本地订单号', payment.reference], ['集团订单号', payment.sunlands_order_number || '待取得'],
          ['金额', money(payment.amount)], ['付款状态', label[payment.state]]);
        if (payment.report_id) rows.push(['关联报告编号', payment.report_id]);
        for (const [index, attempt] of (payment.attempts || []).entries()) {
          rows.push(['模型调用 ' + (index + 1), tarotAttempt(attempt)]);
        }
        const reportResolution = {manual_review: '原报告无法恢复，待客服处理', refund_review: '已登记退款审核',
          replacement_pending: '已记录用户同意，等待补生成', replacement: '经用户同意补生成'};
        if (payment.report_resolution) rows.push(['报告处理', reportResolution[payment.report_resolution]]);
        const frozenIssue = ['tarot_frozen_conflict', 'tarot_frozen_review'].includes(payment.report_error);
        if (frozenIssue) rows.push(['报告原因', payment.report_error === 'tarot_frozen_review'
          ? '完整报告未通过校验，已展示的原文会保留。' : '生成结果和已展示正文冲突，原文已保留。']);
        if (payment.settlement_review) {
          const review = payment.settlement_review;
          rows.push(['对账异常', '疑似重复到账，请核对流水并按现有退款流程处理']);
          if (review.bankOrderNumbers?.length) rows.push(['成功流水号', review.bankOrderNumbers.join('、')]);
          if (review.reportedPaidAmount) rows.push(['网关报告实付', `${review.reportedPaidAmount} THB`]);
        }
        if (payment.review) {
          const review = payment.review;
          if (review.createdAt) rows.push(['建单时间', fullDate(review.createdAt)]);
          const stages = {transport: '连接网关', http: '网关响应', parse: '解析回执', business: '网关处理',
            validation: '校验回执', association: '关联订单'};
          if (stages[review.failureStage]) rows.push(['异常阶段', stages[review.failureStage]]);
          if (review.gatewayRequestId) rows.push(['网关请求号', review.gatewayRequestId]);
          if (review.checkedAt) rows.push(['最近查单时间', fullDate(review.checkedAt)]);
          if (review.errorCode) rows.push(['核查结果', errors[review.errorCode] || '网关结果待核实']);
        }
        if (payment.state !== 'paid') {
          output.innerHTML = `<dl class="detail-fields">${rows.map(([title, value]) =>
            `<div><dt class="field-label">${title}</dt><dd class="field-value">${esc(value)}</dd></div>`).join('')}</dl>
            ${checkButton}
            ${payment.state === 'review' && !payment.sunlands_order_number ? '<p class="stat-hint">请按建单时间联系集团核查原单。</p>' : ''}
            ${checkHint}
            ${payment.report_resolution === 'manual_review' ? `<p class="stat-hint">${frozenIssue
              ? (payment.frozen_review_requested ? '已登记人工审核。' : '请保留原文并核对未完成的部分。')
              : '请先通过 LINE 确认用户的选择。补生成前需说明内容可能与原报告不同。'}</p>
              <label for="tarot-review-note">用户答复或工单编号</label>
              <textarea id="tarot-review-note" maxlength="240" rows="2"></textarea>
              <div class="line-actions">${frozenIssue
                ? `${payment.can_resume_frozen ? '<button type="button" class="button" data-tarot-review="resume_frozen">保留原文并续写</button>' : ''}
                   ${payment.frozen_review_requested ? '' : '<button type="button" class="button" data-tarot-review="frozen_review">登记人工审核</button>'}`
                : '<button type="button" class="button" data-tarot-review="replacement_consent">记录同意并补生成</button>'}
                <button type="button" class="button" data-tarot-review="refund_review">登记退款审核</button></div>
              <p role="status" data-tarot-review-message></p>` : ''}`;
          const reviewButtons = output.querySelectorAll('[data-tarot-review]');
          for (const button of reviewButtons) button.onclick = async () => {
            const note = output.querySelector('#tarot-review-note').value.trim();
            const feedback = output.querySelector('[data-tarot-review-message]');
            if (!note && button.dataset.tarotReview !== 'resume_frozen') {
              feedback.textContent = '请先填写用户答复或工单编号。';
              return;
            }
            for (const control of reviewButtons) control.disabled = true;
            try {
              await api('/line-contacts/tarot-status', {method: 'POST', body: {
                site: receipt.site, code: payment.claim_code, action: button.dataset.tarotReview, note,
              }});
              if (viewing()) form.requestSubmit(submit);
            } catch (error) {
              if (viewing()) feedback.textContent = error.message;
            } finally {
              for (const control of reviewButtons) control.disabled = false;
            }
          };
          return;
        }
      }
      await Promise.all([
        import('/tarot/content.js'), import('/tarot/core.js?v=23.54'), import('/tarot/reading.js?v=23.60'),
      ]);
      if (!viewing()) return;
      const lineDelivery = !receipt.payment;
      const report = {
        id: receipt.report_id, claimCode: lineDelivery ? receipt.claim_code : undefined, question: receipt.question,
        topic: receipt.topic, spreadId: receipt.spread_id, cards: receipt.cards,
      };
      const text = window.TarotReading.formatText(report, receipt.language, true, receipt.paid_reading);
      const spread = window.TarotCore.spreads[report.spreadId];
      if (lineDelivery) rows.push(['领取码', receipt.claim_code], ['领取时间', fullDate(receipt.created_at)]);
      rows.push(
        ['问题', receipt.question || '未填写（通用解读）'], ['牌阵', spread.name.zh],
        ['报告语言', receipt.language === 'th' ? '泰语' : '中文'],
      );
      output.innerHTML = `<dl class="detail-fields">${rows.map(([title, value]) =>
        `<div><dt class="field-label">${title}</dt><dd class="field-value">${esc(value)}</dd></div>`).join('')}
        <div><dt class="field-label">发放状态</dt><dd class="field-value" data-tarot-delivery>${deliveryLabel(receipt)}</dd></div></dl>
        ${checkHint}
        <label for="tarot-copy-text">完整塔罗解读</label>
        <textarea id="tarot-copy-text" rows="12" readonly spellcheck="false"></textarea>
        <div class="line-actions"><button type="button" class="button" data-copy-tarot>复制完整解读</button>
          ${lineDelivery ? '<button type="button" class="button" data-download-tarot>下载 PDF</button>' : ''}
          ${checkButton}
          ${receipt.sent_at == null ? `<button type="button" class="button" data-tarot-action>${actionLabel(receipt)}</button>` : ''}
          <span class="stat-hint" data-copy-tarot-status></span></div>`;
      const reportField = output.querySelector('textarea');
      reportField.value = text;
      output.querySelector('[data-copy-tarot]').onclick = async () => {
        const feedback = output.querySelector('[data-copy-tarot-status]');
        try {
          await navigator.clipboard.writeText(text);
          feedback.textContent = '已复制，可以发给用户。';
        } catch {
          reportField.focus();
          reportField.select();
          feedback.textContent = '请手动复制已选中的解读。';
        }
      };
      const download = output.querySelector('[data-download-tarot]');
      if (download) download.onclick = async () => {
        const current = () => download.isConnected && viewing() && state.view === 'line-contacts';
        if (download.disabled || !current()) return;
        download.disabled = true;
        download.textContent = '正在生成 PDF…';
        try {
          const { downloadTarotPdf } = await loadReportRuntime();
          if (!current()) return;
          const result = await downloadTarotPdf(text, receipt.claim_code, current);
          if (result === 'downloaded' && current()) toast('PDF 下载已开始，请在浏览器下载列表中查看。');
        } catch (error) {
          if (current()) toast(errors[error.message] || 'PDF 生成失败，请稍后重试。');
        } finally {
          download.disabled = false;
          download.textContent = '下载 PDF';
        }
      };
      const delivery = output.querySelector('[data-tarot-delivery]');
      const action = output.querySelector('[data-tarot-action]');
      if (action) {
        action.onclick = async () => {
          action.disabled = true;
          try {
            const status = await api('/line-contacts/tarot-status', {
              method: 'POST', body: { site: receipt.site, code: receipt.claim_code, action: receipt.accepted_at == null ? 'accept' : 'mark_sent' },
            });
            if (!action.isConnected || !viewing()) return;
            Object.assign(receipt, status);
            delivery.textContent = deliveryLabel(receipt);
            if (receipt.sent_at != null) action.remove();
            else action.textContent = actionLabel(receipt);
          } catch (error) {
            if (action.isConnected && viewing()) toast(errors[error.message] || error.message);
          } finally {
            action.disabled = false;
          }
        };
      }
    } catch (error) {
      if (viewing()) output.textContent = errors[error.message] || error.message;
    } finally {
      submit.disabled = false;
    }
  });
}

function renderLineContacts(data) {
  const occurred = data.activity_by_occurrence;
  const generation = {
    ready: '已生成', not_started: '未开始',
    queued: '等待生成', pending: '等待生成', generating: '正在生成',
    limited: '生成额度已满', unavailable: '生成失败', unconfigured: '生成服务未配置',
  };
  const rows = data.items.map((row) => {
    const confirmed = row.line_confirmed_at != null;
    const sent = row.line_sent_at != null;
    const ready = confirmed && row.full_state === 'ready';
    const status = sent ? '已发送' : !confirmed ? '待确认好友'
      : ready ? '待发送' : generation[row.full_state] || '待生成';
    const action = (name, title) =>
      `<button type="button" class="button" data-line-action="${name}" data-line-report="${esc(row.id)}">${title}</button>`;
    const canRetry = confirmed && !sent && !ready && !['queued', 'pending', 'generating'].includes(row.full_state);
    return `<tr>${[
      `<span class="mono">${esc(row.claim_code)}</span>`,
      fullDate(row.line_contact_at),
      fullDate(row.line_confirmed_at),
      `<strong>${status}</strong>${sent ? `<small>${fullDate(row.line_sent_at)}</small>` : ''}`,
      `<div class="line-actions">
        ${!confirmed ? action('confirm', '确认已加好友') : ''}
        ${canRetry ? action('retry', '重试生成') : ''}
        ${ready ? action('download', '下载 PDF') : ''}
        ${ready && !sent ? action('mark_sent', '标记已发送') : ''}
      </div>`,
    ].map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
  });
  $('#content').innerHTML = `<div class="line-metrics">
    <section class="stat-card">
      <div class="stat-top"><h3>二维码展示次数</h3></div>
      <div class="stat-value">${number(data.metrics.qr_popups)}<span class="unit">次</span></div>
      <p class="stat-hint">按收到时间计次。${occurred ? `其中在所选时段发生 ${number(occurred.qr_popups)} 次。` : ''}</p>
    </section>
    <section class="stat-card">
      <div class="stat-top"><h3>领取入口操作人数</h3></div>
      <div class="stat-value">${number(data.metrics.click_visitors)}<span class="unit">人</span></div>
      <p class="stat-hint">按收到时间去重。${occurred ? `其中在所选时段操作 ${number(occurred.click_visitors)} 人。` : ''}</p>
    </section>
  </div>
  ${state.project ? '' : `<section class="panel line-stats" aria-labelledby="tarot-lookup-title">
    <div class="data-group-heading"><h2 id="tarot-lookup-title">查询塔罗订单或领取码</h2></div>
    <form class="filters" id="tarot-receipt-lookup">
      <select aria-label="来源站点" name="site" hidden></select>
      <div class="search"><input aria-label="塔罗订单号或领取码" placeholder="12 位订单号或 T 开头的领取码"
        autocomplete="off" spellcheck="false" maxlength="20" required></div>
      <button class="button" type="submit">查询</button>
    </form>
    <div id="tarot-receipt-result" role="status"></div>
  </section>`}
  <section class="panel line-stats" aria-labelledby="line-code-lookup-title">
    <div class="data-group-heading"><h2 id="line-code-lookup-title">回查过期 App 登录码</h2></div>
    <p class="stat-hint">可查签发后 7 天内已过期的 6 位码。</p>
    <form class="filters" id="line-code-lookup">
      <div class="search"><input aria-label="过期 App 登录码" placeholder="粘贴 6 位登录码"
        autocomplete="off" spellcheck="false" maxlength="6" pattern="[A-Za-z0-9]{6}" required></div>
      <button class="button" type="submit">查用户和报告</button>
    </form>
    <div id="line-code-result" role="status"></div>
  </section>
  <p class="data-note">「时间范围」筛选上方两项数据，最多保留 30 天。二维码展示按图片进入报告视口计次。点击打开 LINE 或在电脑复制领取编号，均算领取入口操作，同一浏览器计一人。下方待办和编号查询可跨日期。</p>
  <section class="panel table-panel">
    <div class="line-delivery-tabs" role="group" aria-label="报告发放分类">
      ${Object.entries(lineDeliveryTabs).map(([key, title]) =>
        `<button type="button" class="button" data-line-tab="${key}" aria-pressed="${!state.q && state.lineDelivery === key}">${title}</button>`
      ).join('')}
    </div>
    <form class="filters" id="line-search">
      <div class="search"><span aria-hidden="true">⌕</span><input id="line-report-id" aria-label="占星领取编号" placeholder="粘贴占星领取编号" maxlength="128" value="${esc(state.q)}"></div>
      <button class="button" type="submit">查询</button>
    </form>
    <div class="summary-line"><span>共 <strong>${number(data.total)}</strong> 份</span></div>
    ${rows.length ? table(['领取编号', '首次领取记录', '确认加好友', '发送状态', '操作'], rows)
      : `<div class="empty">${icon('reports')}<strong>${state.q ? '未找到此编号的预览报告' : '此分类暂无报告'}</strong></div>`}
    <div class="table-footer"><span>第 ${state.page} 页</span><div class="pagination">
      <button type="button" class="button" id="line-prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
      <button type="button" class="button" id="line-next" ${data.has_more ? '' : 'disabled'}>下一页</button>
    </div></div></section>`;
  if (!state.project) bindTarotLookup();
  const lookupForm = $('#line-code-lookup');
  const lookupInput = lookupForm.querySelector('input');
  const lookupButton = lookupForm.querySelector('button');
  const lookupResult = $('#line-code-result');
  lookupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (lookupButton.disabled || !lookupForm.reportValidity()) return;
    const code = lookupInput.value;
    lookupInput.value = '';
    lookupButton.disabled = true;
    lookupResult.textContent = '正在查询…';
    try {
      const result = await api('/line-contacts/app-code-lookup', { method: 'POST', body: { code } });
      if (lookupInput.value) return;
      const latest = result.latest_report;
      const rows = [
        ['App 用户编号', result.user_id || '尚未绑定 App'],
        ['H5 访客编号', result.visitor_number ?? '未记录'],
        ['发码时的报告领取编号', result.issued_claim_code ?? '未记录'],
      ];
      if (latest) rows.push(
        ['最新报告领取编号', latest.claim_code],
        ['创建时间', fullDate(latest.created)],
        ['预览', generation[latest.preview_state] || label(latest.preview_state)],
        ['完整版', generation[latest.full_state] || label(latest.full_state)],
      );
      lookupResult.innerHTML = `<dl class="detail-fields">${rows.map(([title, value]) =>
        `<div><dt class="field-label">${title}</dt><dd class="field-value mono">${esc(value)}</dd></div>`).join('')}</dl>
        ${latest ? '' : '<p>这个用户目前没有报告。</p>'}`;
    } catch (error) {
      if (!lookupInput.value) lookupResult.textContent = error.message;
    } finally {
      lookupButton.disabled = false;
    }
  });
  $('#line-search').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('#line-report-id');
    const query = input.value.trim();
    if (/^[A-Za-z0-9]{6}$/.test(query)) {
      input.value = state.q;
      lookupInput.value = query.toUpperCase();
      lookupResult.textContent = '已移到「回查过期 App 登录码」，请点击「查用户和报告」。';
      lookupInput.focus();
      return;
    }
    state.q = query;
    state.page = 1;
    loadView();
  });
  $('#line-prev').addEventListener('click', () => { state.page--; loadView(); });
  $('#line-next').addEventListener('click', () => { state.page++; loadView(); });
  $('#content').querySelectorAll('[data-line-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      state.lineDelivery = button.dataset.lineTab;
      state.q = '';
      state.page = 1;
      loadView();
    });
  });
  $('#content').querySelectorAll('[data-line-action]').forEach((button) => {
    button.addEventListener('click', async () => {
      const session = state.session;
      const project = state.project;
      const stillViewing = () => button.isConnected && state.session === session && state.project === project;
      const action = button.dataset.lineAction;
      const path = `/line-contacts/${encodeURIComponent(button.dataset.lineReport)}`;
      const label = button.textContent;
      button.disabled = true;
      try {
        if (action === 'download') {
          button.textContent = '正在准备 PDF…';
          const report = await api(path + '/report', { method: 'POST', project });
          if (!stillViewing()) return;
          const result = await downloadReport(project, report, stillViewing);
          if (stillViewing() && result !== 'cancelled') toast('PDF 下载已开始，请在浏览器下载列表中查看。');
        } else {
          const result = await api(path + '/actions', { method: 'POST', body: { action }, project });
          if (!stillViewing()) return;
          toast(action === 'mark_sent' ? '已标记发送'
            : result.full_state === 'ready' ? '报告可下载'
            : result.full_state === 'limited' ? '生成额度已满，可稍后重试'
            : '已提交生成，稍后刷新查看。');
          if (state.view === 'line-contacts') await loadView();
        }
      } catch (error) {
        if (stillViewing()) toast(errors[error.message] || error.message);
      } finally {
        button.textContent = label;
        button.disabled = false;
      }
    });
  });
}
const reportLink = (row) =>
  row.action?.startsWith('tarot_receipt_')
    ? `<span class="mono">${esc(row.report_id || '未关联')}</span>`
    : row.report_id === null
    ? '<span class="muted">报告尚未创建 / 无关联</span>'
    : row.report_exists === false
      ? `<span class="muted" title="${esc(row.report_id)}">报告已删除</span>`
      : `<button class="link mono row-detail" data-report="${esc(row.report_id || row.id)}" title="${esc(row.report_id || row.id)}">${esc(short(row.report_id || row.id))} ↗</button>`;
const visitorId = (row) =>
  row.visitor_number ? `<small class="mono">${esc(row.visitor_number)}</small>` : '';
const sourceCell = (row) => {
  const region = 'entry_region' in row ? row.entry_region : row.region_code;
  return `<strong>${esc(sourceName(row))}</strong><small>${esc(row.campaign || '无活动标签')}${region ? ' · ' + esc(region) : ''}</small>`;
};
const table = (headers, rows, compact = false) =>
  `<div class="table-wrap"><table class="${compact ? 'compact' : ''}"><thead><tr>${headers.map((value) => `<th scope="col">${value}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
function reportTable(rows) {
  return rows.length
    ? table(
        ['报告 / 访客', '首次来源', '生成状态', '解锁权限', '创建时间', '处理进度'],
        rows.map(
          (row) =>
            `<tr><td>${reportLink(row)}${visitorId(row)}<small>${esc(row.name || '匿名访客')} · ${esc(label(row.language))}</small></td><td>${sourceCell(row)}</td><td>${badge(row.status)}</td><td>${badge(
              row.unlocked ? 'resolved' : 'pending',
            )
              .replace('已处理', '已解锁')
              .replace(
                '待处理 / 未核验',
                '未解锁',
              )}</td><td>${date(row.created)}</td><td>${badge(row.case_status)}<small><button class="link" data-report="${esc(row.id)}">详情 →</button></small></td></tr>`,
        ),
      )
    : empty('当前范围没有报告');
}
function renderPageDiagnostics(data) {
  const pageRows = data.pages.map(row => `<tr><td>${esc(visitPages[row.page] || row.page)}</td><td>${number(row.entries)}</td><td>${duration(row.average_ms)}</td><td>${duration(row.visible_ms)}</td></tr>`);
  const errorRows = data.errors.map(row => `<tr><td>${date(row.created)}</td><td>${esc(label(row.category))}<small>${esc(issueLocation(row))}${row.http_status ? ' · HTTP ' + number(row.http_status) : ''}</small></td>
    <td>${esc(errorReason(row))}<small class="mono">${esc(row.code)}</small></td><td>${visitorId(row)}${visitLink(row.visit_id)}${row.report_id ? reportLink(row) : ''}${!row.visit_id && !row.report_id ? '未关联' : ''}</td></tr>`);
  $('#content').innerHTML = `<section class="panel table-panel"><div class="panel-header"><div><h3>各页面停留时间</h3><p class="muted">按访问开始时间筛选。平均每次停留按有记录的页面打开次数计算，只累计前台可见时间。</p></div><a href="${viewHref('visits')}">逐次访问 ↗</a></div>
    ${pageRows.length ? table(['页面', '有记录的打开次数', '平均每次停留', '累计前台停留'], pageRows) : empty('这段时间没有采到页面停留记录')}</section>
    <section class="panel table-panel"><div class="panel-header"><div><h3>最近的程序错误</h3><p class="muted">按记录时间展示最近 25 条。同次打开页面的同类前端异常只记首次；模型失败按单次调用记录。</p></div><a href="${viewHref('issues')}">全部异常 ↗</a></div>
    ${errorRows.length ? table(['北京时间', '出错环节', '记录到的原因', '关联访问或报告'], errorRows) : empty('这段时间没有记录到程序错误')}</section>
    <p class="data-note">最多显示最近 30 天。浏览器关闭前未送达的记录可能缺失。<a href="${viewHref('sources')}">查看统计口径 ↗</a></p>`;
}
const tarotPages = {
    home: '塔罗首页 / 首次提问', spread: '问题分析 / 选择牌阵', draw: '选牌页', reflection: '选牌后填写问题',
    report_loading: '报告加载页', report: '基础报告页', archive: '我的塔罗报告',
    line_receipt: 'LINE 领取弹窗', chat: '塔罗对话页',
    report_full: '完整报告页', report_error: '报告加载失败页', privacy: '隐私说明', guide: '塔罗小知识',
    checkout: '付款弹窗', wallet_return: '支付返回与报告恢复页',
};
const tarotActions = {
  question_submit:'首页提交问题', reveal:'点击查看解读', measurement_start:'开始测算', question_submitted:'提交问题',
  question_skipped:'跳过问题', draw_start:'开始抽牌', draw_complete:'完成抽牌', draw_save_error:'抽牌保存失败', report_requested:'请求报告',
  preview_received:'客户端收到基础报告', preview_visible:'基础报告实际展示', full_visible:'完整报告实际展示',
  report_client_error:'客户端请求报告失败', wallet_link_ready:'取得钱包链接', wallet_navigation:'发起钱包跳转',
  wallet_returned:'钱包返回本站', wallet_error:'钱包操作异常', line_message_copied:'成功复制领取码',
};
const tarotProducts = {t32:'32 泰铢', t59:'59 泰铢'};
const tarotDomains = {t32:'fatehoro.top', t59:'fatecard.top'};
function renderTarotProducts() {
  const group = document.createElement('div');
  group.className = 'tarot-products';
  group.innerHTML = '<div role="group" aria-label="塔罗版本">' +
    Object.entries(tarotProducts).map(([key,label]) =>
      '<button type="button" data-product="' + key + '" aria-pressed="' + (key === state.tarotProduct) + '">' +
      label + '<small>' + tarotDomains[key] + '</small></button>'
    ).join('') + '</div>' + (state.overview?.environment === 'production' ? '' :
      '<p>本机测试数据。缺少站点依据的旧测试访问不计入两站。</p>');
  group.addEventListener('click', async event => {
    const key = event.target.closest('button')?.dataset.product;
    if (!key || key === state.tarotProduct) return;
    state.tarotProduct = key;
    state.page = 1;
    await loadView();
    if (state.tarotProduct === key) document.querySelector('.tarot-products [aria-pressed="true"]')?.focus({preventScroll:true});
  });
  $('#content').prepend(group);
}

function renderTarotActivityTotals(data) {
  const pages = tarotPages;
  const actions = {
    reading_start: '点击开始抽牌', draw_first_started: '开始先抽牌流程', draw_first_resumed: '继续先抽牌流程',
    card_selected: '选中一张牌', draw_first_question_confirmed: '选牌后确认问题', draw_resumed: '恢复已有选牌',
    question_confirmed: '首次确认问题', spread_matched: '匹配牌阵', clarification_shown: '展示追问',
    question_clarified: '确认追问', spread_changed: '更换牌阵', spread_confirmed: '确认牌阵',
    free_report_generated: '生成基础报告', line_message_copied: '成功复制领取码', line_open_clicked: '点击打开 LINE',
    report_export: '导出报告', app_handoff: '点击进入塔罗对话', companion_message: '发送对话消息',
    plan_checked: '切换行动项勾选', suggestion_refresh: '更换问题建议',
    consultation_example_selected: '选择示例问题', consultation_cta: '点击使用示例问题',
  };
  const visits = data.visits;
  const historical = [
    ...data.pages.filter(row => row.event === 'line_receipt').map(row => [row,pages[row.event]]),
    ...data.actions.filter(row => actions[row.event]).map(row => [row,actions[row.event]]),
    ...(data.buttons || []).filter(row => row.historical).map(row => [row,row.label]),
  ];
  state.page = visits.page;
  $('#content').innerHTML = `
    <section class="panel table-panel" aria-label="塔罗访问记录">
      <div class="panel-header"><h3>塔罗访问记录</h3></div>
      ${visits.items.length ? table(['访问时间', '访问设备', '访问编号'], visits.items.map(row =>
        `<tr><td>${fullDate(row.created)}</td><td>${esc(deviceLabel(row.device_type))}</td><td class="mono">${esc(row.id)}</td></tr>`), true)
        : '<p class="data-note">所选日期内暂无访问记录。</p>'}
      <div class="pagination">
        <button class="button" id="previous-page" ${visits.page <= 1 ? 'disabled' : ''}>上一页</button>
        <span>第 ${number(visits.page)} / ${number(visits.last_page)} 页 · 共 ${number(visits.total)} 次访问</span>
        <button class="button" id="next-page" ${visits.page >= visits.last_page ? 'disabled' : ''}>下一页</button>
      </div>
    </section>
    <p class="data-note">从启用设备统计后，每次打开塔罗并显示页面记为一条访问。站内切换页面计入下方页面统计。</p>
    <section class="panel table-panel" aria-label="塔罗页面访问">
      <div class="panel-header"><h3>塔罗页面访问</h3></div>
      ${table(['页面', '进入人数（去重）', '进入次数', '总可见停留', '平均每次停留'], data.pages.filter(row => row.event !== 'line_receipt').map(row =>
        `<tr><th scope="row">${esc(pages[row.event])}</th><td>${number(row.people)}</td><td>${number(row.times)}</td>
        <td>${duration(row.total_ms)}</td><td>${duration(row.average_ms)}</td></tr>`), true)}
    </section>
    <p class="data-note">每页人数按匿名浏览器去重，重复进入照常计次。只累计页面可见时间，切到后台暂停计时。按服务器首次收到记录的时间筛选，从启用埋点后开始统计。</p>
    <section class="panel table-panel" aria-label="塔罗操作统计">
      <div class="panel-header"><h3>塔罗操作统计</h3></div>
      ${table(['操作', '操作人数（去重）', '操作次数'], data.actions.filter(row => !actions[row.event]).map(row =>
        `<tr><th scope="row">${esc(tarotActions[row.event] || row.event)}</th><td>${number(row.people)}</td><td>${number(row.times)}</td></tr>`), true)}
    </section>
    <p class="data-note">同一浏览器重复操作照常计次。部分按钮仅在特定条件下显示，0 表示本期未收到点击。打开 LINE 仅代表站内点击。</p>
    <section class="panel table-panel" aria-label="塔罗按钮点击统计">
      <div class="panel-header"><h3>塔罗按钮点击统计</h3></div>
      ${table(['所在位置', '按钮', '按钮 ID', '点击人数（去重）', '点击次数'], (data.buttons ?? []).filter(row => !row.historical).map(row =>
        `<tr><td>${esc(row.group)}</td><th scope="row">${esc(row.label)}</th><td><code>${esc(row.id)}</code></td>
          <td>${number(row.people)}</td><td>${number(row.times)}</td></tr>`), true)}
    </section>
    <details class="panel table-panel"><summary>历史页面、操作和按钮（${historical.length} 项）</summary>
      ${table(['名称','事件','人数','次数','页面可见停留'], historical.map(([row,label]) =>
        `<tr><th scope="row">${esc(label)}</th><td>${esc(row.event)}</td><td>${number(row.people)}</td><td>${number(row.times)}</td><td>${tarotDuration(row.total_ms)}</td></tr>`), true)}
    </details>`;
  renderTarotProducts();
  $('#previous-page').addEventListener('click', () => { state.page--; loadView(); });
  $('#next-page').addEventListener('click', () => { state.page++; loadView(); });
}
const tarotPath = {draw_first: '先抽牌后提问', question_first: '先提问后抽牌'};
const tarotSource = {ad: '广告', organic: '自然访问', direct: '直接访问', unknown: '未知来源'};
const tarotAdPlatforms = {facebook: 'Facebook', instagram: 'Instagram'};
const tarotVisitStates = {reading: '正在前台阅读', away: '暂时离开', unconverted: '未转化', converted: '已转化', lost: '推定流失'};
const tarotStages = {visit: '进入页面', start: '开始测算', question: '完成提问环节', draw: '完成抽牌',
  draw_question: '完成抽牌及提问环节', ready: '报告生成成功', view: '实际查看报告',
  payment_click: '点击支付', wallet: '获取支付链接', paid: '支付成功', line: '点击添加好友'};
const tarotLabels = {none: '未操作', generating: '生成中', ready: '成功', failed: '失败', prepared: '预建单', pending: '待支付',
  paid: '已到账', cancelled: '已取消', clicked: '已点击', not_clicked: '未点击'};
const tarotDuration = value => value == null ? '—' : value < 1000 ? number(value) + ' 毫秒' : duration(value);
function tarotAttempt(attempt) {
  const rules = {unsupported_fact:'缺少事实依据',unsupported_counterpart:'缺少人物依据',draw_mismatch:'牌面不符',
    continuation_length:'续写超长',language:'语言不符',format:'格式不符',guarantee:'保证性表述'};
  const issues = (attempt.issues || []).map(issue => issue.field.replace(/^cards\.(\d+)\./, (_,i) => '第' + (+i + 1) + '张牌 · ') +
    (issue.sentence ? ' 第' + issue.sentence + '句' : '') + ' ' + (rules[issue.type] || issue.type));
  return [tarotStamp(attempt.at),attempt.phase,attempt.stage,tarotDuration(attempt.duration_ms),
    attempt.validated ? '校验通过' : attempt.code || '未通过',...issues].filter(Boolean).join(' · ');
}
const tarotPercent = value => value == null ? '—' : (value * 100).toFixed(1) + '%';
const tarotRate = (numerator, denominator) => denominator ? numerator / denominator : null;
const tarotStamp = value => value == null ? '—' : fullDate(value);
const tarotYesNo = value => value == null ? '—' : value ? '是' : '否';
const tarotStatus = (value, fallback = '未生成') => {
  const color = ['ready', 'paid'].includes(value) ? 'success' : ['pending','generating'].includes(value) ? 'warning'
    : value === 'failed' ? 'danger' : '';
  return '<span class="badge ' + color + '">' + esc(value && value !== 'none' ? tarotLabels[value] : fallback) + '</span>';
};

function tarotParams(mode) {
  const params = new URLSearchParams({mode, page: state.page, ...(state.tarotFilters[mode] ?? {})});
  if (mode === 'h5_payment') params.set('product', state.tarotProduct);
  return params;
}

const miraPeriods = [['today','今天'], ['yesterday','昨天'], ['7','近 7 天'], ['30','近 30 天'], ['custom','自定义']];
const miraDay = seconds => new Date((seconds + 28800) * 1000).toISOString().slice(0, 10);

function renderMiraFilters() {
  const active = state.tarotFilters.mira ??= {period:'7', exclude_test:true};
  const today = beijingDay().toISOString().slice(0,10);
  $('#content').innerHTML = `<div class="mira-board">
    <form id="mira-filter" class="mira-filter" aria-label="塔罗 AI 日期和测试流量">
      <div class="mira-presets" role="group" aria-label="日期范围">
        ${miraPeriods.map(([value,label]) => `<button type="button" value="${value}" aria-pressed="${active.period === value}">${label}</button>`).join('')}
      </div>
      <label class="mira-test"><input name="exclude" type="checkbox" ${active.exclude_test ? 'checked' : ''}>排除测试数据</label>
      <span id="mira-freshness" role="status"></span>
      <div class="mira-dates" ${active.period === 'custom' ? '' : 'hidden'}>
        <label>从 <input type="date" required name="start" max="${today}" value="${esc(active.start_date ?? today)}"></label>
        <label>至 <input type="date" required name="end" max="${today}" value="${esc(active.end_date ?? today)}"></label>
        <button class="button" type="submit">应用日期</button>
      </div>
    </form>
    <div id="mira-results"></div>
  </div>`;
  const form = $('#mira-filter');
  const dates = form.querySelector('.mira-dates');
  const buttons = form.querySelectorAll('.mira-presets button');
  function apply(period) {
    const filters = {period, exclude_test:form.elements.exclude.checked};
    if (period === 'custom') {
      filters.start_date = form.elements.start.value;
      filters.end_date = form.elements.end.value;
    }
    state.tarotFilters.mira = filters;
    buttons.forEach(button => button.setAttribute('aria-pressed', String(button.value === period)));
    dates.hidden = period !== 'custom';
    return refreshMira();
  }
  buttons.forEach(button => button.onclick = () => {
    if (button.value !== 'custom') return apply(button.value);
    dates.hidden = false;
    form.elements.start.focus();
  });
  form.onsubmit = event => {
    event.preventDefault();
    if (!dates.hidden) apply('custom');
  };
  form.elements.exclude.onchange = () => {
    state.tarotFilters.mira.exclude_test = form.elements.exclude.checked;
    refreshMira();
  };
}

async function refreshMira(background = false) {
  if (!state.session || state.view !== 'tarot-mira' || !$('#mira-results')) return;
  clearTimeout(state.miraTimer);
  const revision = ++state.revision;
  const output = $('#mira-results');
  const freshness = $('#mira-freshness');
  if (!background) {
    output.innerHTML = '<div class="loading">正在读取米拉的访问与订单…</div>';
    freshness.textContent = '';
    $('#page-error').hidden = true;
  }
  try {
    const data = await api('/tarot-mira?' + new URLSearchParams(state.tarotFilters.mira));
    if (revision !== state.revision) return;
    renderMiraMetrics(output, data);
    $('#page-error').hidden = true;
    freshness.textContent = '更新于 ' + fullDate(data.as_of) + ' · 每 30 秒刷新';
    $('#updated-at').textContent = '更新于 ' + fullDate(data.as_of);
  } catch (error) {
    if (revision !== state.revision) return;
    if (background && output.querySelector('.mira-summary')) {
      showPageError(Error('刷新失败，仍显示上次数据。' + error.message));
    } else {
      output.innerHTML = empty('本次数据读取失败');
      showPageError(error);
    }
  } finally {
    if (revision === state.revision && !document.hidden) {
      state.miraTimer = setTimeout(() => refreshMira(true), 30000);
    }
  }
}

document.addEventListener('visibilitychange', () => {
  if (state.view !== 'tarot-mira') return;
  if (document.hidden) clearTimeout(state.miraTimer);
  else refreshMira(true);
});

function renderMiraMetrics(output, data) {
  const {summary:m, ledger, events} = data;
  const people = key => events?.[key]?.people ?? 0;
  const activityCount = key => number(people(key))+' 人 · '+number(events?.[key]?.times)+' 次';
  const percent = count => tarotPercent(tarotRate(count, m.visitors));
  const start = miraDay(data.start), end = miraDay(data.end - 1);
  const stages = [
    ['访问米拉',m.visitors], ['选出第一张牌',people('first_pick')], ['选齐全部牌',people('draw_complete')],
    ['提交问题',people('question_submitted')], ['展示免费预览',m.preview], ['点击支付入口',people('payment_open')],
    ['发起或继续付款',m.submitted], ['服务端生成订单',m.buyers_started], ['核验到账',m.buyers],
  ];
  const details = [
    ['page_open','打开页面（含刷新）'],['first_pick','开始选牌'],['draw_complete','选齐全部牌'],
    ['question_submitted','提交问题（含重新提交表单）'],['preview_visible','免费预览展示'],['preview_error','预览请求失败'],
    ['preview_retry','点击重试预览'],
    ['free_question','提交免费追问'],['free_reply','收到免费追问回复'],['free_chat_error','免费追问失败'],
    ['payment_open','点击支付入口'],['payment_submit','发起或继续付款'],['payment_error','付款请求或保存出错'],
    ['payment_check','手动查询付款状态'],['payment_check_error','手动查单请求失败'],
    ['payment_auto_check_error','自动查单请求失败'],['wallet_navigation','发起钱包跳转'],
    ['payment_refresh_check_success','刷新自动查单成功'],['wallet_return','钱包链接返回'],
    ['full_visible','完整报告展示'],['report_restored','完整报告恢复成功'],
    ['paid_question','提交付费追问（含重试）'],['paid_chat_error','付费追问失败'],
    ['chat_error','旧版追问失败（未区分）'],['line_open','打开 LINE 弹窗'],['line_link','点击 LINE 链接（含支付客服）'],
  ];
  const buttons = {
    'line-direct':'LINE 好友链接','line-support':'支付客服链接',line:'底部 LINE 按钮','closeout-line':'追问结束页 LINE 按钮',
    checkout:'底部解锁按钮',cards:'解锁下一步建议','closeout-buy':'追问结束页解锁按钮','purchase-offer':'逐牌下方解锁按钮',
    pay:'继续付款','check-payment':'查询付款状态','retry-preview':'重试预览',
  };
  const failureLabels = {
    rate_limit:'请求限流', provider_missing:'模型未配置', model_limit:'模型服务限流', upstream:'服务暂不可用',
    validation:'预览内容校验失败', network:'网络或传输中断', timeout:'请求超时', draw:'抽牌记录异常',
    other:'其他错误', unknown:'未记录原因',
  };
  const failures = Object.entries(data.preview_failures || {}).map(([reason,n]) =>
    esc(failureLabels[reason] || '未记录原因') + ' ' + number(n) + ' 次').join('，');
  const row = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
  const groupTable = (title, label, list) => `<section class="panel mira-group">
    <h2>${title}</h2><div class="table-wrap" tabindex="0" role="region" aria-label="${title}">
      <table><thead><tr><th>${label}</th><th>访客</th><th>预览</th><th>发起付款</th><th>到账</th><th>付款率</th></tr></thead>
      <tbody>${(list || []).map(s => `<tr><th scope="row">${esc(s.day || ({facebook:'Facebook 广告',instagram:'Instagram 广告',
        ad:'其他广告',organic:'自然访问',direct:'直接访问',unknown:'未知来源'})[s.source])}</th>
        <td data-label="访客">${number(s.visitors)}</td><td data-label="预览">${number(s.preview)}</td>
        <td data-label="发起付款">${number(s.submitted)}</td><td data-label="到账">${number(s.buyers)}</td>
        <td data-label="付款率">${tarotPercent(tarotRate(s.buyers,s.visitors))}</td></tr>`).join('')}
      </tbody></table></div></section>`;
  const flags = [
    [events?.delivery_rejected?.times,'条事件上报被拒绝'],
    ...Object.entries(data.missing_buttons || {}).map(([key,n]) => [n,'次点击未触发埋点（'+esc(buttons[key] || key)+'）']),
    [data.gaps,'条事件序号暂缺'], [data.repeated,'条事件序号重复'], [m.no_click,'笔关联订单未收到发起付款事件'],
    [ledger.unmatched,'笔期间到账未匹配访问'], [ledger.undated,'笔期间建单已核验但缺到账时间，未计入期间实收'],
  ].filter(([count]) => count).map(([count,label]) => number(count) + ' ' + label);
  const expanded = output.querySelector('details')?.open;
  const scrolls = Array.from(output.querySelectorAll('.table-wrap'), node => [node.scrollLeft, node.scrollTop]);
  const focus = Array.from(output.querySelectorAll('.table-wrap, summary')).indexOf(document.activeElement);
  output.innerHTML = `
    <div class="mira-range"><strong>${start === end ? start : start + ' 至 ' + end}</strong>
      <span>${data.data_source === 'standalone' ? '米拉独立站' : '当前站点'}</span>
      ${data.exclude_test ? '已排除测试数据' : '<b>含测试数据，金额可能包含模拟支付</b>'}</div>
    <dl class="panel mira-summary">
      ${row('独立访客',number(m.visitors)+'<small>人</small><span>共 '+number(m.visits)+' 次访问</span>')}
      ${row('免费预览展示',number(m.preview)+'<small>人</small><span>占访客 '+percent(m.preview)+'</span>')}
      ${row('核验付款',number(m.buyers)+'<small>人</small><span>关联 '+number(m.paid)+' 笔到账订单</span>')}
      ${row('访客付款率',percent(m.buyers)+'<span>付款人数 ÷ 访客人数</span>')}
    </dl>
    ${flags.length ? `<div class="mira-check" role="status"><strong>待核对</strong>　${flags.join('，')}。
      ${ledger.review?.length ? '订单号 ' + ledger.review.map(esc).join('、') : ''}</div>` : ''}
    ${!m.visitors ? '<p class="mira-empty">所选日期未收到符合条件的米拉访问记录。埋点启用前的访客无法补算，到账仍按订单独立统计。</p>' : ''}
    <div class="mira-grid">
      <section class="panel mira-reach">
        <h2>访客走到了哪一步</h2><p>按访问开始日筛选。每一步独立去重，占比均以全部访客为分母。</p>
        <div class="mira-step mira-columns"><span>操作</span><span></span><span>人数</span><span>占访客</span></div>
        ${stages.map(([name,count]) => `<div class="mira-step"><span>${name}</span>
          <progress aria-hidden="true" value="${count}" max="${m.visitors || 1}"></progress>
          <strong>${number(count)}</strong><span>${percent(count)}</span></div>`).join('')}
      </section>
      <div class="mira-side">
        <section class="panel mira-cash">
          <h2>期间核验实收</h2><strong>฿${money(ledger.amount)}</strong>
          <p>按到账核验时间统计，共 ${number(ledger.paid)} 笔。含此前访问、期间才付款的订单。</p>
        </section>
        <section class="panel mira-follow">
          <h2>这批访客的后续结果</h2><p>跟踪至本次更新，含跨天到账和追问。</p>
          <dl class="mira-pairs">
            ${row('建单记录',number(m.orders)+' 笔')}
            ${row('关联到账金额','฿'+money(m.amount))}
            ${row('到账后完整报告已生成',number(m.ready)+' / '+number(m.paid)+' 份')}
            ${row('收到免费追问回复',activityCount('free_reply'))}
            ${row('免费追问失败',activityCount('free_chat_error'))}
            ${row('付费 AI 已回复',number(m.chatters)+' 人 · '+number(m.turns)+' 轮')}
            ${row('付费追问失败',activityCount('paid_chat_error'))}
            ${row('刷新自动查单成功',activityCount('payment_refresh_check_success'))}
            ${row('完整报告恢复成功',activityCount('report_restored'))}
            ${row('点击 LINE 链接',number(people('line_link'))+' 人 · '+number(events?.line_link?.times)+' 次')}
            ${row('其中，支付客服链接',number(data.support_clicks)+' 次')}
          </dl>
        </section>
      </div>
    </div>
    <section class="panel mira-quality"><h2>数据核对</h2>
      <p>查单请求失败　手动 ${number(events?.payment_check_error?.times)} 次 · 自动 ${number(events?.payment_auto_check_error?.times)} 次。待支付不计失败。</p>
      <p>最近收到操作记录 ${tarotStamp(data.received)}　延迟超过 60 秒的记录 ${number(data.delayed)} 条　校正设备时间 ${number(data.corrected)} 条</p>
      <p>同一浏览器算一人，同一标签页 30 分钟内重开沿用访问。未收到的整次访问无法从事件序号判断。</p>
    </section>
    ${m.visitors ? `<div class="mira-breakdown">
      ${groupTable('按访问日看人数','日期',data.daily)}
      ${groupTable('按访问来源看人数','来源',data.sources)}
    </div><p>只列有访问的日期。每次访问沿用首次进入时的来源。每天、每个来源各自去重，同一访客可能出现在多行。</p>` : ''}
    <details class="panel mira-events" ${expanded ? 'open' : ''}>
      <summary>操作明细与统计口径</summary>
      <p>重试预览只计点击聊天页的重试按钮。重新提交问题表单计入提交问题。失败后重试成功会保留失败次数，展示人数按访客去重。</p>
      ${failures ? `<p class="mira-preview-failures"><strong>预览失败原因</strong>　${failures}</p>` : ''}
      <p>展示按页面在前台完成渲染计，同一页面同一报告只记一次。点击支付、钱包跳转、返回均不代表付款成功。LINE 点击无法证明已添加好友。</p>
      <p>刷新后首次自动查到订单状态计一次成功，含待支付。手动查单、轮询和钱包回跳不计入此项。</p>
      <p>重新打开或刷新已有订单，核验后展示完整报告才计恢复成功。已计入完整报告展示，不含钱包直接回跳或本页重新发起付款。</p>
      <p>手动查单包含点击刷新报告进度。自动查单包含钱包返回、轮询和继续付款前的查询。查单请求失败单独记录，不能据此判定付款失败。</p>
      <p>LINE 点击包含好友弹窗和支付客服入口。客服次数已计入总数。新增埋点启用前的点击和查单失败无法补算。</p>
      <p>建单包含已创建的本地订单记录。按访问统计的付款只关联建单时记录的浏览器与访问。期间实收只认服务端核验到账，未匹配到访问的款项也计入。</p>
      <p>免费回复按页面收到的次数统计。付费 AI 按已核验订单中保存的完整问答计轮，查询历史、失败和重放不增加轮数。</p>
      <p>追问失败按每次提交未收到匹配回复统计，重试成功保留原失败记录。旧版失败单列，不并入免费或付费。新增项目从启用后开始计数。</p>
      <table><thead><tr><th>操作</th><th>人数</th><th>次数</th></tr></thead><tbody>
      ${details.map(([key,label]) => `<tr><th scope="row">${label}</th><td>${number(people(key))}</td>
         <td>${number(events?.[key]?.times)}</td></tr>`).join('')}</tbody></table>
    </details>`;
  output.querySelectorAll('.table-wrap').forEach((node, i) => {
    if (scrolls[i]) node.scrollTo(...scrolls[i]);
  });
  if (focus >= 0) output.querySelectorAll('.table-wrap, summary')[focus]?.focus({preventScroll:true});
}

function watchPaidReports(site) {
  const banner = document.createElement('div');
  banner.className = 'error-banner';
  banner.setAttribute('role', 'alert');
  banner.hidden = true;
  $('#content').prepend(banner);
  async function check() {
    if (!state.session || !banner.isConnected) return;
    try {
      if (document.hidden) return;
      const {orders} = await api('/tarot-report-alerts?site=' + encodeURIComponent(site));
      if (!banner.isConnected) return;
      const manual = orders.filter(order => order.manual).length;
      const label = site === 'mira' ? '米拉' : tarotProducts[site];
      const text = orders.length ? label + ' · 已付款未交付 ' + orders.length + ' 笔，待人工处理 ' + manual +
        ' 笔。订单尾号 ' + orders.slice(0, 10).map(order => order.suffix).join('、') +
        (orders.length > 10 ? ' 等' : '') + '。包含生成失败或到账超过 10 分钟仍无全文的订单，不受日期筛选影响。' : '';
      if (banner.textContent !== text) banner.textContent = text;
      banner.hidden = !text;
    } catch {
      banner.hidden = false;
      banner.textContent = '暂时无法检查已付款报告的交付情况，将在一分钟后重试。';
    } finally {
      if (state.session && banner.isConnected) state.tarotAlertTimer = setTimeout(check, 60000);
    }
  }
  void check();
}

function journeySelect(name, title, options, selected) {
  return '<label>' + title + '<select name="' + name + '">' +
    (Array.isArray(options) ? options : Object.entries(options)).map(([value, label]) => '<option value="' + esc(value) + '"' +
      (value === selected ? ' selected' : '') + '>' + esc(label) + '</option>').join('') + '</select></label>';
}

function natalLineParams() {
  const {period = '7', start_date, end_date, ...filters} = state.natalLineFilters;
  const today = beijingDay().getTime();
  const day = (offset) => new Date(today - offset * 86400000).toISOString().slice(0, 10);
  const first = {today: 0, yesterday: 1, '7': 6, '30': 29}[period];
  const range = period === 'custom' ? {start_date, end_date}
    : {start_date: day(first), end_date: day(period === 'yesterday' ? 1 : 0)};
  return new URLSearchParams({...filters, ...range, page: state.page});
}

function renderNatalLineFriends(data) {
  const filters = state.natalLineFilters;
  const range = natalLineParams();
  const today = beijingDay().toISOString().slice(0, 10);
  const platforms = {facebook: 'Facebook', instagram: 'Instagram'};
  const stepLabels = {form: '进入资料填写页', generate: '点击生成报告', preview: '看到报告预览', line: '点击添加好友'};
  const m = data.summary;
  const rate = (row) => tarotPercent(tarotRate(row.line_people, row.visitors));
  const cards = [
    ['投放访问人数', number(m.visitors)], ['投放访问人次', number(m.visits)],
    ['报告生成成功人数', number(m.ready_people)], ['看到报告人数', number(m.preview_people)],
    ['点击添加好友人数', number(m.line_people)], ['点击添加好友次数', number(m.line_clicks)],
    ['添加好友按钮点击率', rate(m)], ['平均报告等待', tarotDuration(m.wait_ms)],
  ];
  const numeric = (values) => values.map(value => '<td class="tarot-number">' + esc(value) + '</td>').join('');
  const counts = (times, people) => number(times) + ' / ' + number(people);
  const sourceRows = data.sources.map(row => '<tr><th scope="row">' + esc(platforms[row.source]) + '</th>' +
    numeric([counts(row.form_views, row.form_people), counts(row.generate_clicks, row.generate_people),
      number(row.ready_people), counts(row.preview_views, row.preview_people), counts(row.line_clicks, row.line_people),
      rate(row), tarotDuration(row.wait_ms), tarotDuration(row.p50_ms), tarotDuration(row.p95_ms), tarotDuration(row.reading_ms)]) + '</tr>');
  const flowRows = data.funnel.map(step => '<tr><th scope="row">' + esc(stepLabels[step.step]) + '</th>' +
    numeric([number(step.reached), step.lost == null ? '—' : number(step.lost), tarotPercent(step.rate),
      tarotPercent(step.overall_rate)]) + '</tr>');
  const visitRows = data.items.map(row => '<tr><td class="tarot-time">' + fullDate(row.visited_at) +
    '</td><td>' + esc(platforms[row.source]) + '</td><td>' + esc(deviceLabel(row.device)) + '</td><td>' +
    tarotStatus(row.report_state) + '</td>' + numeric([tarotDuration(row.wait_ms), tarotDuration(row.visible_ms), number(row.line_clicks)]) +
    '<td>' + (row.line_at ? fullDate(row.line_at) : '—') + '</td><td>' + visitLink(row.visit_id) + '</td></tr>');
  state.page = data.page;

  $('#content').innerHTML =
    '<form id="natal-line-filters" class="panel tarot-filters" aria-label="LINE 好友添加筛选">' +
    journeySelect('period', '日期', [['today','今日'],['yesterday','昨日'],['7','最近 7 天'],['30','最近 30 天'],['custom','自定义日期']], filters.period || '7') +
    '<div id="tarot-custom-range" ' + (filters.period === 'custom' ? '' : 'hidden') +
    '><label>开始日期<input type="date" name="start_date" required max="' + today + '" value="' + esc(range.get('start_date')) +
    '"></label><label>结束日期<input type="date" name="end_date" required max="' + today + '" value="' + esc(range.get('end_date')) + '"></label></div>' +
    journeySelect('device', '设备', {all: '全部设备', mobile: '手机', desktop: '电脑', unknown: '未知设备'}, filters.device || 'all') +
    journeySelect('source', '投放来源', {all: '全部投放', ...platforms}, filters.source || 'all') +
    journeySelect('conversion', '转化状态', {all: '全部', clicked: '已点击', not_clicked: '未点击'}, filters.conversion || 'all') +
    journeySelect('sort', '排序', {recent: '最新访问', oldest: '最早访问', wait: '报告等待', stay: '页面停留'}, filters.sort || 'recent') +
    '<button class="primary" type="submit">应用筛选</button></form>' +
    '<section class="panel tarot-panel"><div class="panel-header"><div><h3>核心数据</h3>' +
    '<p class="muted">按访问日期归属（北京时间）。LINE 转化统计网站按钮点击。</p></div></div><dl class="tarot-stat-grid">' +
    cards.map(([label, value]) => '<div class="tarot-stat"><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join('') +
    '</dl></section>' +
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>行为转化漏斗</h3>' +
    '<p class="muted">按同一次访问的先后顺序匹配，按浏览器去重。30 分钟无新记录且未到下一步才计入流失。</p></div></div>' +
    (data.total ? table(['环节','到达人数','流失人数','环节转化率','整体转化率'], flowRows, true) : empty('当前筛选没有访问数据')) + '</section>' +
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><h3>投放来源对比</h3></div>' +
    (sourceRows.length ? table(['平台','资料页次数 / 人数','生成点击次数 / 人数','生成成功人数','预览次数 / 人数','LINE 次数 / 人数',
      'LINE 点击率','平均等待','P50 等待','P95 等待','平均报告阅读'], sourceRows, true) : empty('当前筛选没有投放数据')) + '</section>' +
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><h3>访问明细</h3></div>' +
    (visitRows.length ? table(['访问时间','投放来源','访问设备','报告状态','报告等待','页面停留','LINE 点击次数','最后点击 LINE','操作'], visitRows, true)
      : empty('当前筛选没有访问记录')) +
    '<div class="pagination"><button class="button" id="natal-line-previous" type="button" ' + (data.page <= 1 ? 'disabled' : '') +
    '>上一页</button><span>第 ' + number(data.page) + ' / ' + number(data.last_page) + ' 页 · 共 ' + number(data.total) +
    ' 条</span><button class="button" id="natal-line-next" type="button" ' + (data.page >= data.last_page ? 'disabled' : '') +
    '>下一页</button></div></section>';

  const form = $('#natal-line-filters');
  form.elements.period.onchange = () => { $('#tarot-custom-range').hidden = form.elements.period.value !== 'custom'; };
  form.onsubmit = (event) => {
    event.preventDefault();
    state.natalLineFilters = Object.fromEntries(new FormData(form));
    state.page = 1;
    void loadView();
  };
  $('#natal-line-previous').onclick = () => { state.page--; void loadView(); };
  $('#natal-line-next').onclick = () => { state.page++; void loadView(); };
}

function renderTarotActivity(data, mode) {
  const h5 = mode === 'h5_payment';
  const filters = state.tarotFilters[mode] ?? {};
  const control = journeySelect;
  const conversion = h5 ? {all:'全部',none:'未下单',prepared:'预建单（未点击）',pending:'待支付',paid:'支付成功',failed:'支付失败',cancelled:'已取消'}
    : {all:'全部',clicked:'已点击',not_clicked:'未点击'};
  const selectedSource = filters.source || 'all';
  const platformSelected = Object.hasOwn(tarotAdPlatforms, selectedSource);
  const sourceOptions = {all:'全部来源', ...tarotSource};
  if (!h5) {
    for (const [key, name] of Object.entries(tarotAdPlatforms)) sourceOptions[key] = name + ' 广告';
  }
  const today = beijingDay().toISOString().slice(0,10);
  state.page = data.page;
  const m = data.summary;
  const cards = [
    ['独立访问人数', m.visitors], ['访问次数', m.visits], ['开始测算人数', m.started],
    ['完成抽牌人数', m.drawn], ['报告生成成功人数', m.generated], ['实际查看报告人数', m.viewed],
    ...(h5 ? [['点击支付人数', m.pay_clicked], ['点击后到账人数', m.pay_clicked_paid],
      ['点击后未到账人数', m.pay_clicked - m.pay_clicked_paid], ['支付成功人数', m.paid],
      ['支付转化率', tarotPercent(tarotRate(m.paid,m.visitors))], ['支付成功总金额', '฿' + money(m.paid_amount)]]
      : [['点击添加好友人数', m.line_clicked], ['未点击添加好友人数', m.visitors - m.line_clicked],
        ['添加好友按钮点击转化率', tarotPercent(tarotRate(m.line_clicked,m.visitors))]]),
    ...(h5 ? [['取得钱包链接人数',m.linked],['发起跳转人数',m.navigated],['返回本站人数',m.returned],
      ['核验到账订单',m.paid_orders],['已保存完整报告的到账订单',m.delivered_orders],
      ['同访客已展示完整版的到账订单',m.seen_orders],['完整报告失败的到账订单',m.failed_orders]] : []),
    ['生成计时覆盖（份）',number(m.timed_reports) + ' / ' + number(m.ready_reports)],
    ['平均报告生成耗时', tarotDuration(m.average_ms)],
    ['静态库平均组装（' + number(m.library_reports) + ' 份）',tarotDuration(m.library_ms)],
    ['AI 平均生成（' + number(m.ai_reports) + ' 份）',tarotDuration(m.ai_ms)],
    ['平均等待首次展示',tarotDuration(m.waiting_ms)],['未采集停留的访问',m.missing_dwell],['停留为零的访问',m.zero_dwell],
  ];
  const metricCard = ([label,value]) => '<div class="tarot-stat"><dt>' + esc(label) + '</dt><dd>' +
    esc(typeof value === 'number' ? number(value) : value) + '</dd></div>';
  const overview = card => metricCard(data.total ? card : [card[0],'—']);
  const rowTime = value => '<td class="tarot-number">' + tarotDuration(value) + '</td>';
  const unmatched = h5 && data.unattributed_payments;
  const unmatchedNote = unmatched?.count ? '<div class="summary-line"><details><summary><strong>另有 ' +
    number(unmatched.count) + ' 笔已到账订单无法确定所属访问，共 ฿' + money(unmatched.amount) + '</strong></summary>' +
    '<p>按北京时间的到账日期列出，未计入上方访问统计和访问明细导出。' +
    (unmatched.missing_paid_at ? '其中 ' + number(unmatched.missing_paid_at) + ' 笔缺少到账时间，按报告凭据创建日期列出。' : '') +
    '</p><p>待核对订单号　' + unmatched.references.map(esc).join('、') + '</p></details></div>' : '';
  const delivery = data.payment_delivery;
  const deliveryPanel = h5 && delivery ?
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>站内支付点击对账</h3>' +
    '<p class="muted">点击次数 = 站内已入库 + 未确认。未确认表示仅收到对账记录，补报不增加点击次数。</p>' +
    (delivery.script_clicks != null ? '<p class="muted">浏览器触发 ' + number(delivery.browser_clicks) +
      ' 次，脚本模拟 ' + number(delivery.script_clicks) + ' 次，未标记 ' +
      number(delivery.clicks - delivery.browser_clicks - delivery.script_clicks) + ' 次。以上均计入点击次数。</p>' : '') +
    (state.tarotProduct === 't59' ? '<p class="muted">59 泰铢版已关闭 Meta 广告回传，站内支付点击照常统计。</p>'
      : delivery.meta_linked != null ? '<p class="muted">观察到 AddToCart 编号的点击 ' + number(delivery.meta_linked) +
      ' 次，其中关联多个编号 ' + number(delivery.meta_multiple) + ' 次。未观察到编号 ' +
      number(delivery.clicks - delivery.meta_linked) + ' 次。编号仅表示浏览器观察结果，无法确认 Meta 收件。</p>' : '') +
    '<p class="muted"><strong>未关联访问的支付点击 ' + number(delivery.unlinked ?? 0) + ' 次</strong>，已计入点击次数。' +
    '这些点击按点击时间归入来源未知，关联成功后按访问时间和来源统计。</p>' +
    '<p class="muted">已收到 ' + number(delivery.audited) + ' 条独立对账记录。失败和补报按请求计次，缺少对账记录时无法追溯。两路都未送达的点击无法统计。</p>' +
    '</div></div><dl class="tarot-stat-grid">' +
    [['点击次数',delivery.clicks],['站内已入库',delivery.received],['未确认',delivery.unconfirmed],
      ['上报失败次数',delivery.audited ? delivery.failures : '—'],['补报次数',delivery.audited ? delivery.retries : '—'],
      ['补报后已入库的点击',delivery.audited ? delivery.recovered : '—']].map(metricCard).join('') +
    '</dl></section>' : '';
  const platformRows = (data.ad_platforms || []).map(row => {
    const counts = [[row.visits,row.visitors], [row.draws,row.drawn_visitors],
      [row.reports,row.report_visitors], [row.line_clicks,row.line_visitors]];
    return '<tr><th scope="row">' + esc(tarotAdPlatforms[row.platform]) + '</th>' +
      counts.map(([total, people]) => '<td class="tarot-number">' + number(total) + '／' + number(people) + '</td>').join('') + '</tr>';
  });
  const browserRows = (data.payment_browsers || []).map(row =>
    '<tr><th scope="row">' + esc(row.payment_browser) + '</th><td class="tarot-number">' + number(row.clicked) +
    '</td><td class="tarot-number">' + number(row.paid) + '</td><td class="tarot-number">' + number(row.clicked - row.paid) +
    '</td><td class="tarot-number">' + tarotPercent(tarotRate(row.paid,row.clicked)) + '</td></tr>');
  const ratio = (value, base) => number(value) + ' · ' + tarotPercent(tarotRate(value,base));
  const pathRows = Object.entries(tarotPath).map(([id,name]) => {
    const row = data.paths.find(item => item.path === id);
    const nameCell = '<th scope="row">' + name + '</th>';
    const cells = row ? [number(row.visitors), ratio(row.started,row.visitors), ratio(row.drawn,row.started),
      tarotPercent(tarotRate(row.generated,row.drawn)), tarotDuration(row.average_ms), tarotDuration(row.p50_ms),
      tarotDuration(row.p95_ms), tarotDuration(row.waiting_ms), tarotDuration(row.reading_ms),
      number(h5 ? row.pay_clicked : row.line_clicked), tarotPercent(tarotRate(h5 ? row.pay_clicked : row.line_clicked,row.visitors)),
      ...(h5 ? [number(row.paid), tarotPercent(tarotRate(row.paid,row.visitors)), '฿' + money(row.paid_amount)] : [])]
      : Array(h5 ? 14 : 11).fill('—');
    return '<tr>' + nameCell + cells.map(c => '<td class="tarot-number">' + esc(c) + '</td>').join('') + '</tr>';
  });
  const rowHeaders = ['访问时间','访问设备','测算路径','测算问题','报告状态','报告耗时','页面停留',
    ...(h5 ? ['点击支付','首次点击支付的浏览器','支付状态','到账金额'] : ['点击添加好友']), '操作'];
  const eventRows = data.existing_stats.map(row => '<tr><th scope="row">' + esc(tarotPages[row.event] || tarotActions[row.event] || row.label) +
    '</th><td class="tarot-number">' + number(row.people) + '</td><td class="tarot-number">' + number(row.times) + '</td>' +
    rowTime(row.total_ms) + rowTime(row.average_ms) + '</tr>');
  const visitRows = data.items.map(row => '<tr><td class="tarot-time">' + tarotStamp(row.created) +
    '</td><td>' + esc(deviceLabel(row.device_type)) + '</td><td>' + esc(row.return_only ? '钱包返回' : tarotPath[row.path] || '—') +
    '</td><td class="tarot-question"><span>' + esc(row.return_only ? row.report_id || '未关联报告' : row.question || '—') +
    '</span></td><td>' + (row.return_only ? '—' : tarotStatus(row.report_state)) + '</td>' +
    rowTime(row.generation_ms) + rowTime(row.visible_ms) +
    (h5 ? '<td>' + tarotYesNo(row.return_only ? null : row.payment_clicked) + '</td><td>' + esc(row.payment_browser || '—') +
      '</td><td>' + (row.return_only ? '—' : tarotStatus(row.payment_state,'未下单')) +
      '</td><td class="tarot-number">' + (row.paid_amount == null ? '—' : '฿' + money(row.paid_amount)) + '</td>'
      : '<td>' + tarotYesNo(row.line_clicks > 0) + '</td>') +
    '<td><button type="button" class="link" data-tarot-visit="' + esc(row.visit_id) + '" data-measurement="' + esc(row.measurement_id || '') +
    '" data-tarot-report="' + esc(row.report_id || '') + '">查看详情</button></td></tr>');
  const historyLabels = {visit: '访问', reveal: '点击查看解读', line_open_clicked: '点击打开 LINE'};
  const historyRows = !h5 && data.line_history?.length ? Object.entries(historyLabels).map(([event, title]) => {
    const row = data.line_history.find(item => item.event === event);
    return '<tr><th scope="row">' + title + '</th><td class="tarot-number">' + number(row?.people || 0) +
      '</td><td class="tarot-number">' + number(row?.times || 0) + '</td></tr>';
  }) : [];
  $('#content').innerHTML = '<form id="tarot-filters" class="panel tarot-filters" aria-label="塔罗访问筛选">' +
    control('period','日期',[['today','今日'],['yesterday','昨日'],['7','最近 7 天'],['30','最近 30 天'],['custom','自定义时间']],filters.period || '7') +
    '<div id="tarot-custom-range" ' + (filters.period === 'custom' ? '' : 'hidden') + '><label>开始日期<input type="date" name="start_date" max="' +
    today + '" value="' + esc(filters.start_date || today) + '"></label><label>结束日期<input type="date" name="end_date" max="' +
    today + '" value="' + esc(filters.end_date || today) + '"></label></div>' +
    control('path','测算路径',{all:'全部路径',...tarotPath},filters.path || 'all') +
    control('device','设备',{all:'全部设备',mobile:'手机',desktop:'电脑',tablet:'平板',unknown:'未知设备'},filters.device || 'all') +
    control('source','访问来源',sourceOptions,selectedSource) +
    control('conversion','转化状态',conversion,filters.conversion || 'all') +
    control('sort','排序',{recent:'最新访问',oldest:'最早访问',report_time:'报告耗时',stay:'页面停留',...(h5 ? {amount:'到账金额'} : {})},filters.sort || 'recent') +
    '<label class="tarot-exclude"><input type="checkbox" name="exclude_test" ' + (filters.exclude_test !== 'false' ? 'checked' : '') +
    '> 排除内部测试</label><button class="primary" type="submit">应用筛选</button></form>' +
    (historyRows.length ? '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>旧版埋点</h3>' +
      '<p class="muted">仅按日期筛选。旧记录缺少访问轨迹，各指标独立去重。</p></div></div>' +
      table(['记录','浏览器数','次数'],historyRows,true) + '</section>' : '') +
    '<section class="panel tarot-panel"><div class="panel-header"><h3>核心数据</h3></div><dl class="tarot-stat-grid">' +
    cards.map(overview).join('') + '</dl><p class="data-note">生成耗时按成功报告编号去重，只计算有计时的报告。等待时间只取同一浏览器首次看到该报告预览时的记录。重看保留访问记录，不增加测算次数。' +
    (h5 ? '支付各项独立统计，跳转或返回不代表到账。展示按同一浏览器和报告编号跨访问核对。'
        : 'LINE 仅统计按钮点击，无法据此确认新增好友。轻量版不采集问题原文、牌面和阅读深度。') + '</p>' +
    unmatchedNote + '</section>' +
    deliveryPanel +
    (h5 ? '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>各浏览器支付成功率</h3>' +
      '<p class="muted">按当前筛选的报告统计。每份报告只算一次，归入首次点击支付时的浏览器。成功率 = 核实到账份数 ÷ 点击支付份数。</p>' +
      (filters.conversion && filters.conversion !== 'all' ? '<p class="muted">已筛选转化状态，比较成功率时请选择“全部”。</p>' : '') +
      '</div></div>' +
      (browserRows.length ? table(['首次点击时的浏览器','点击支付（份）','核实到账（份）','尚未核实到账（份）','支付成功率'],browserRows,true)
        : empty('当前筛选没有可关联到报告的支付点击')) + '</section>' : '') +
    (!h5 && (selectedSource === 'all' || selectedSource === 'ad' || platformSelected) ?
      '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>广告渠道汇总</h3>' +
      '<p class="muted">按首次访问日期归属（北京时间），人数按浏览器去重。</p></div></div>' +
      (platformRows.length ? table(['平台','访问次数／人数','完成抽牌次数／人数','免费报告份数／人数',
        'LINE 按钮点击次数／人数'],platformRows,true) : empty('当前筛选没有可归因的 Facebook 或 Instagram 广告访问')) +
      '</section>' : '') +
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>行为转化漏斗</h3>' +
    '<p class="muted">按浏览器去重。30 分钟无新记录且尚未到达下一步，才计入该步流失。</p></div></div>' +
    (data.total ? table(['环节','到达人数','流失人数','环节转化率','整体转化率'],data.funnel.map(step =>
      '<tr><th scope="row">' + esc(tarotStages[step.step]) + '</th><td class="tarot-number">' + number(step.reached) +
      '</td><td class="tarot-number">' + (step.lost == null ? '—' : number(step.lost)) + '</td><td class="tarot-number">' +
      tarotPercent(step.rate) + '</td><td class="tarot-number">' + tarotPercent(step.overall_rate) + '</td></tr>'),true)
      : empty('当前筛选没有访问数据')) + '</section>' +
    '<section class="panel table-panel tarot-panel tarot-path-panel"><div class="panel-header"><h3>测算路径对比</h3></div>' +
    table(['路径','访问人数','开始人数 · 比例','抽牌人数 · 比例','报告成功率','平均生成','P50 生成','P95 生成','实际等待','平均阅读',
      '转化按钮点击人数','点击率',...(h5 ? ['支付成功人数','支付率','支付总金额'] : [])],pathRows,true) + '</section>' +
    '<section class="panel table-panel tarot-panel"><div class="panel-header"><div><h3>访问明细</h3><p class="muted">按首次访问日期归属（北京时间）。当前范围记录 ' + number(m.measurements) + ' 次测算。</p></div>' +
    '<a class="button" href="/api/admin/tarot-journeys/export?' + esc(tarotParams(mode).toString()) + '" download>导出 Excel</a></div>' +
    (visitRows.length ? table(rowHeaders,visitRows,true) : empty('当前筛选没有访问记录')) +
    '<div class="pagination"><button class="button" type="button" id="tarot-previous" ' + (data.page <= 1 ? 'disabled' : '') +
    '>上一页</button><span>第 ' + number(data.page) + ' / ' + number(data.last_page) + ' 页 · 共 ' + number(data.total) +
    ' 条</span><button class="button" type="button" id="tarot-next" ' + (data.page >= data.last_page ? 'disabled' : '') +
    '>下一页</button></div></section>' +
    '<details class="panel tarot-panel"><summary class="panel-header">页面、操作与按钮统计</summary>' +
    (eventRows.length ? table(['记录','人数','次数','累计可见停留','平均可见停留'],eventRows,true) : empty('没有采集到操作')) + '</details>' +
    '<p class="data-note">' + (data.line_history || platformSelected || h5 ? '' : '本日期范围内有 ' + number(data.unknown_visits) + ' 条访问模式未知。') +
    (h5 ? '钱包返回按访客和报告去重，未关联报告的返回记录单列。预建单在点击支付后计入待支付。到账以服务端核验为准。' : '本页跟踪 LINE 好友按钮点击及次数。') + '</p>';
  if (h5) renderTarotProducts();
  if (h5) watchPaidReports(state.tarotProduct);
  const form = $('#tarot-filters');
  form.elements.period.addEventListener('change', () => {
    $('#tarot-custom-range').hidden = form.elements.period.value !== 'custom';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    values.exclude_test = String(form.elements.exclude_test.checked);
    if (values.period !== 'custom') { delete values.start_date; delete values.end_date; }
    state.tarotFilters[mode] = values;
    state.page = 1;
    void loadView();
  });
  $('#tarot-previous').onclick = () => { state.page--; void loadView(); };
  $('#tarot-next').onclick = () => { state.page++; void loadView(); };
  document.querySelectorAll('[data-tarot-visit]').forEach(button => {
    button.onclick = () => openTarotJourney(button.dataset.tarotVisit,button.dataset.measurement,button.dataset.tarotReport,mode);
  });
}

async function openTarotJourney(visit, measurement, reportId, mode) {
  const request = Symbol();
  state.detailRequest = request;
  state.detail = null;
  $('#detail-title').textContent = '塔罗访问详情';
  $('#detail-content').innerHTML = '<div class="loading">正在读取详情…</div>';
  if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
  try {
    const data = await api('/tarot-journeys/' + encodeURIComponent(visit) + '?' + tarotParams(mode));
    if (state.detailRequest !== request || !state.session) return;
    const row = data.visits.find(item => (item.measurement_id || '') === measurement &&
      (measurement || (item.report_id || '') === reportId));
    if (!row) throw new Error('访问记录已更新，请刷新列表后重试。');
    const info = row.visit_info || {};
    const visitBrowser = info.browser && !info.browser_rules ? info.browser + '（旧版，未区分内置浏览器）' : info.browser;
    const attribution = info.attribution || {};
    const field = ([name,value]) => '<div><dt class="field-label">' + esc(name) +
      '</dt><dd class="field-value">' + esc(value == null || value === '' ? '—' : value) + '</dd></div>';
    const section = (title,pairs) => '<section class="detail-section"><h3>' + title +
      '</h3><dl class="detail-fields">' + pairs.map(field).join('') + '</dl></section>';
    const eventNames = {session_opened:'进入塔罗',measurement_start:'开始测算',question_submitted:'提交问题',question_skipped:'跳过可选问题',
      draw_start:'开始抽牌',draw_complete:'完成抽牌',draw_save_error:'抽牌保存失败',report_requested:'请求报告',generation_started:'服务端开始生成',
      generation_succeeded:'服务端生成成功',generation_failed:'服务端生成失败',report_response_succeeded:'报告接口成功',
      report_response_failed:'报告接口失败',preview_visible:'基础报告实际展示',full_visible:'完整报告实际展示',
      report_client_error:'报告请求失败',report_depth:'报告阅读深度',wallet_link_ready:'取得钱包链接',
      wallet_navigation:'发起钱包跳转',wallet_returned:'钱包返回本站',order_created:'服务端建单',payment_verified:'服务端核实到账','button:payment_open':'点击支付',
      payment_click_audit:'支付点击上报对账','button:payment_submit':'确认支付','button:line_open':'点击添加 LINE 好友','button:line_register':'点击打开 LINE',
      'button:report_preview_retry':'点击重试报告'};
    const timeline = data.timeline.filter(e => {
      if (e.event === 'wallet_returned' && !e.measurement_id) {
        return e.report_id ? e.report_id === row.report_id : row.return_only && !row.report_id;
      }
      return (!e.measurement_id || e.measurement_id === row.measurement_id)
        && (!e.report_id || e.report_id === row.report_id || (!row.return_only && !row.report_id));
    });
    const serverNames = {library_assembled:'静态库组装完成',library_failed:'静态库组装失败',model_attempt:'模型调用'};
    const eventLabel = event => eventNames[event] || serverNames[event] || tarotPages[event] || tarotActions[event] ||
      (/^button:draw_card_\d+$/.test(event) ? '点击牌堆第 ' + event.split('_').at(-1) + ' 张牌' : event);
    const checkLabels = {callback:'支付回调查单',admin:'管理员核验',reconciliation:'后台自动核验',
      wallet_retry:'钱包重试查单',checkout_recovery:'恢复支付查单',poll:'支付状态查询'};
    const recordedClicks = new Set(timeline.map(event => event.click_id).filter(Boolean));
    const clickNumbers = event => {
      const key = event.click_id || event.context?.click_id;
      if (!key || (!event.click_id && recordedClicks.has(key))) return '';
      const ids = event.context?.meta_event_ids || [];
      return '<details><summary>查看点击编号' + (state.tarotProduct === 't59' ? '' : ' · ' +
        (ids.length ? ids.length + ' 个 AddToCart 编号' : '未观察到 AddToCart 编号')) +
        '</summary><pre>站内点击编号\n<code>' + esc(key) + '</code>' +
        ids.map(id => '\nAddToCart\n<code>' + esc(id) + '</code>').join('') + '</pre></details>';
    };
    const events = timeline.map((event,index) => '<tr><td>' + tarotStamp(event.at) + '</td><td>' +
      esc(event.event === 'payment_check' ? checkLabels[event.context?.source] || '服务端支付核验' : eventLabel(event.event)) +
      (event.context?.click_trigger === 'script' ? ' · 脚本模拟' : event.context?.click_trigger === 'browser' ? ' · 浏览器触发' : '') +
      clickNumbers(event) +
      (event.event === 'payment_click_audit' ? ' · 尝试 ' + number(event.context.attempts) + ' 次，失败 ' + number(event.context.failures) + ' 次' +
        (event.context.failures ? '，最近一次失败为' + (event.context.last_error ? ' HTTP ' + number(event.context.last_error) : '网络异常') : '') : '') +
      (event.context?.depth ? ' · ' + number(event.context.depth) + '%' : '') +
      '</td><td class="tarot-number">' + tarotDuration(event.visible_ms ?? event.context?.duration_ms ?? (index ? Math.max(0, (event.at - timeline[index-1].at)*1000) : null)) + '</td></tr>');
    const attempts = timeline.filter(event => event.event === 'model_attempt')
      .map((event,index) => ['第 ' + (index + 1) + ' 次',tarotAttempt({...event.context,at:event.at})]);
    const failure = timeline.filter(event => event.context?.code).map(event => [tarotStamp(event.at),event.context.code]);
    const cardNames = ['愚人','魔术师','女祭司','皇后','皇帝','教皇','恋人','战车','力量','隐士','命运之轮',
      '正义','倒吊人','死神','节制','恶魔','高塔','星星','月亮','太阳','审判','世界'];
    const cards = row.cards?.map(card => (cardNames[card.id] || '#' + card.id) + (card.reversed ? ' 逆位' : ' 正位')).join('、');
    const lineClick = timeline.find(event => ['button:line_open','button:line_register'].includes(event.event));
    const conversions = row.return_only
      ? [['钱包返回时间',tarotStamp(row.recovery_at)],['关联报告',row.report_id || '未关联报告']]
      : mode === 'h5_payment'
      ? [['本次访问点击支付次数', row.payment_clicks],
        [row.payment_browser ? '报告首次点击支付时间' : '本次访问首次点击支付时间',tarotStamp(row.first_payment)],
        ['首次点击支付的浏览器',row.payment_browser],
        ['订单号',row.reference],['建单时间',tarotStamp(row.order_created)],
        ['支付渠道',row.wallet_channel],['支付状态',tarotLabels[row.payment_state] || '未下单'],['订单金额',row.amount == null ? '—' : '฿' + money(row.amount)],
        ['到账时间',tarotStamp(row.paid_at)],['支付失败原因',row.payment_error],['取链接耗时',tarotDuration(row.wallet_link_ms)],['已发起钱包跳转',tarotYesNo(row.wallet_navigation)],
        ['已返回本站',tarotYesNo(row.wallet_returned)],
        ...(row.returned_elsewhere ? [['同访客在其他访问中返回',tarotStamp(row.recovery_at)]] : []),
        ['完整报告状态',tarotLabels[row.full_state]],['完整报告生成',tarotDuration(row.full_ms)],
        ['完整报告失败原因',row.full_error],['已保存完整报告',tarotYesNo(row.full_stored)],
        ['本次完整报告已展示',tarotYesNo(row.full_visible)],['同访客跨访问已展示',tarotYesNo(row.full_seen)]]
      : [['点击次数',row.line_clicks],['首次点击',tarotStamp(row.first_line)],['最后点击',tarotStamp(row.last_line)],['点击前页面',lineClick?.context?.page],
        ['从报告看到点击',tarotDuration(row.first_line && row.preview_at && row.first_line >= row.preview_at ? (row.first_line - row.preview_at)*1000 : null)]];
    $('#detail-content').innerHTML = section('基础信息', [['访问编号',row.visit_id],['访问时间',tarotStamp(row.created)],
      ['业务模式',mode === 'h5_payment' ? tarotProducts[state.tarotProduct] + ' · ' + tarotDomains[state.tarotProduct] : 'LINE 好友添加'],
      ...(mode === 'h5_payment' && info.site_origin ? [['访问地址',info.site_origin]] : []),['设备',deviceLabel(row.device_type)],
      ['操作系统',info.system],['访问浏览器',visitBrowser],['国家 / 地区',[info.country,info.region].filter(Boolean).join(' / ')],
      ['访问来源',tarotSource[attribution.entry] || tarotSource.unknown],['引荐来源',attribution.referrer_origin],
      ['UTM 来源',attribution.source],['UTM 媒介',attribution.medium],['广告系列',attribution.campaign_id || attribution.campaign],
      ['广告组',attribution.ad_set],['素材',attribution.creative],['UTM 内容',attribution.content],['点击标记',attribution.click_tag],
      ['测算路径',tarotPath[row.path]],['停留',tarotDuration(row.visible_ms)]]) +
      section('测算信息',[['问题',row.question],['问题分类',({love:'感情',career:'事业',wealth:'财运',other:'其他'})[row.topic]],['抽牌结果',cards],
        ['报告编号',row.report_id],['报告状态',row.return_only ? null : tarotLabels[row.report_state]],['服务端开始',tarotStamp(row.preview_started)],
        ['成功记录时间',tarotStamp(row.preview_ok)],['静态库组装',tarotDuration(row.library_ms)],['AI 生成',tarotDuration(row.ai_ms)],
        ['首次成功响应',tarotDuration(row.response_ms)],['用户等待',tarotDuration(row.waiting_ms)],
        ['抽牌耗时',tarotDuration(row.draw_start && row.drawn ? (row.drawn-row.draw_start)*1000 : null)],['报告阅读深度',row.reading_depth == null ? null : row.reading_depth + '%']]) +
      (attempts.length ? section('模型调用与校验',attempts) : '') +
      '<section class="detail-section"><h3>用户行为时间轴</h3>' +
      (events.length ? table(['时间','事件','停留 / 耗时 / 距上一步'],events,true) : empty('当前访问没有后续事件')) + '</section>' +
      section('转化信息',conversions) + section('异常与重试',[['重试次数',row.retries],['最后前台活动',tarotStamp(row.last_active)],
        ['用户最后操作',eventLabel(row.last_action)],['操作时间',tarotStamp(row.last_action_at)],
        ['会话状态',tarotVisitStates[row.visit_state]],['流失环节',row.lost_after ? '停在' + tarotStages[row.lost_after] : null],...failure]);
  } catch (error) {
    if (state.detailRequest === request) $('#detail-content').innerHTML = '<div class="error-banner">' + esc(error.message) + '</div>';
  }
}
const visibilityMarkers = {
  prerendered: { label: '确认预渲染', tone: 'success', detail: '浏览器明确报告曾在后台预渲染这个页面。' },
  initial_hidden: { label: '首屏隐藏 · 原因未知', tone: '', detail: '首次页面打开时已隐藏，缺少该页面的预渲染确认信号。' },
  quick_exit: { label: '首屏快速离开', tone: 'warning', detail: '首次页面打开后 2 秒内，浏览器报告该页面已离开。' },
  backgrounded: { label: '转入后台', tone: 'info', detail: '页面从可见转为隐藏，之后恢复可见，或在 2 秒内没有离开记录。切换应用和锁屏都可能产生此状态。' },
};
const visibilityBadge = ({label, tone, detail}) =>
  `<span class="badge ${tone}" title="${esc(detail)}">${esc(label)}</span>`;
const visitStateLabel = (value) => state.project === 'zx' && value === 'hidden' ? '上报时页面隐藏' : visitStates[value];

function visitVisibility(visit, details = false) {
  if (state.project !== 'zx' || !visit.visibility_markers?.length) return '';
  const markers = Object.entries(visibilityMarkers).filter(([key]) => visit.visibility_markers.includes(key));
  if (!details) return markers.map(([, marker]) => visibilityBadge(marker)).join(' ');
  return `<section class="detail-section"><h3>访问标识</h3>${markers.map(([, marker]) =>
    `<p>${visibilityBadge(marker)} ${esc(marker.detail)}</p>`).join('')}</section>`;
}
function visibilitySummary(metrics) {
  if (state.project !== 'zx' || !metrics.visibility_markers) return '';
  return `<section class="panel table-panel" aria-label="投放访问标识">
    <div class="panel-header"><h3>投放访问标识</h3></div>
    ${table(['标识', '访问人次', '判断依据'], Object.entries(visibilityMarkers).map(([key, marker]) =>
      `<tr><th scope="row">${visibilityBadge(marker)}</th><td>${number(metrics.visibility_markers[key])}</td><td>${esc(marker.detail)}</td></tr>`), true)}
    <p class="data-note">含尚未上报首屏可见的投放访问，每次访问可有多个标识。<a href="${viewHref('visits')}">查看访问明细 ↗</a></p>
  </section>`;
}
const zxLineChannels = {facebook:'Facebook 广告', instagram:'Instagram 广告', other_ad:'其他投放', unattributed:'未归因'};
const zxLinePaths = {complete:'出生资料完整', partial:'已跳过时刻或地点', unsubmitted:'未关联提交'};
const zxLineSteps = {entry:'首屏或资料页可见', start:'开始占星问卷', submit:'完成问卷并提交', ready:'免费报告生成成功',
  view:'实际看到免费报告', line:'点击添加 LINE 好友'};
const zxLineGoals = {family:'家庭和睦',career:'事业发展',health:'身体健康',marriage:'步入婚姻',travel:'环游世界',education:'继续深造',friends:'结交新朋友',children:'养育孩子'};
const zxLineDevices = {mobile:'移动端（含平板）', desktop:'电脑', unknown:'未识别'};
const zxLineStates = {none:'未生成',generating:'生成中',ready:'成功',failed:'失败'};
const zxLineActions = {click_welcome_start:'选择性别并开始',select_birth_date:'确认生日',select_birth_time:'完成出生时刻步骤',
  select_birthplace:'完成出生地步骤',click_generate_report:'提交问卷生成报告',generate:'进入生成页',retry_generation:'重试生成',
  generation_failed:'生成失败',report_ready:'报告展示',click_line:'点击添加 LINE 好友',line_qr_shown:'打开 LINE 二维码'};
const zxLineParams = () => new URLSearchParams({...state.zxLineFilters, page:state.page});

function renderZxLineFriends(data) {
  const f = state.zxLineFilters || {}, m = data.summary, today = beijingDay().toISOString().slice(0,10);
  const pct = v => v == null ? '—' : (v*100).toFixed(1)+'%';
  const ratio = (a,b) => pct(b ? a/b : null);
  const ms = v => v == null ? '—' : duration(v);
  const counts = (n,u) => number(n)+' / '+number(u);
  const select = (name,title,options,defaultValue) => '<label>'+esc(title)+'<select name="'+name+'">'+
    Array.from(options instanceof Array ? options : Object.entries(options), ([k,v]) => '<option value="'+esc(k)+'" '+
    ((f[name]||defaultValue)===k?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>';
  const period = f.period || '7';
  const row = cols => '<tr><th scope="row">'+esc(cols[0])+'</th>'+cols.slice(1).map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>';
  const panel = (title,description,body) => '<section class="panel table-panel tarot-panel" aria-label="'+esc(title)+'">'+
    '<div class="panel-header"><div><h3>'+esc(title)+'</h3>'+(description?'<p class="muted">'+esc(description)+'</p>':'')+'</div></div>'+body+'</section>';
  const signal = '<p class="data-note">LINE 点击、打开二维码和客服确认分别统计。客服可凭领取码确认扫码添加的好友，所以确认人数并非点击漏斗的下一步。</p>';
  const cards = [['独立访问人数',number(m.visitors)],['访问次数',number(m.visits)],['开始问卷人数',number(m.started)],
    ['完成问卷人数',number(m.submitted)],['报告生成成功人数',number(m.generated)],['实际查看报告人数',number(m.viewed)],
    ['点击添加好友人数',number(m.line_people)],['未点击添加好友人数',number(m.visitors-m.line_people)],['添加好友点击次数',number(m.clicks)],
    ['添加好友按钮点击率',ratio(m.line_people,m.visitors)],['客服已确认好友人数',number(m.confirmed)],
    ['平均报告生成耗时',ms(m.generation_ms)]];
  const channelRows = data.channels.map(r=>row([zxLineChannels[r.channel],counts(r.visits,r.visitors),counts(r.submit_count,r.submitted),
    counts(r.reports,r.generated),counts(r.view_count,r.viewed),counts(r.clicks,r.line_people),ratio(r.line_people,r.visitors),number(r.confirmed)]));
  const pathRows = data.paths.map(r=>row([zxLinePaths[r.path],number(r.visitors),number(r.started),number(r.submitted),number(r.generated),
    number(r.viewed),number(r.line_people),ratio(r.line_people,r.visitors),ms(r.generation_ms),ms(r.p50_ms),ms(r.p95_ms),
    ms(r.wait_ms),ms(r.reading_ms)]));
  const visits = data.items.map(r=>'<tr><td>'+esc(fullDate(r.visited_at))+'</td><td>'+esc(zxLineChannels[r.channel])+'</td><td>'+
    esc(zxLineDevices[r.device] || '未识别')+'</td><td>'+esc(zxLinePaths[r.path])+'</td><td>'+esc((r.goals||[]).map(key=>zxLineGoals[key]).filter(Boolean).join('、')||'—')+
    '</td><td>'+esc(zxLineStates[r.report_state])+'</td><td>'+ms(r.generation_ms)+'</td><td>'+ms(r.wait_ms)+'</td><td>'+ms(r.visible_ms)+
    '</td><td>'+number(r.clicks)+'</td><td>'+(r.last_line_at?esc(fullDate(r.last_line_at)):'—')+'</td><td>'+(r.confirmed?'已确认':'未确认')+
    '</td><td>'+visitLink(r.id)+'</td></tr>');
  const eventRows = data.logs.map(r=>row([r.kind==='page'?'页面':'操作', (r.kind==='page'?visitPages[r.key]:zxLineActions[r.key])||r.key,
    number(r.people),number(r.events),ms(r.total_ms),ms(r.average_ms)]));
  const headOrEmpty = (headers, rows) => rows.length ? table(headers,rows,true) : empty('当前筛选没有记录');
  state.page = data.page;
  $('#content').innerHTML =
    '<form id="zx-line-filters" class="panel tarot-filters" aria-label="占星 2.0 LINE 好友添加筛选">'+
    select('period','日期',[['today','今日'],['yesterday','昨日'],['7','最近 7 天'],['30','最近 30 天'],['custom','自定义日期']],'7')+
    '<div id="zx-line-range" '+(period==='custom'?'':'hidden')+'><label>开始日期<input type="date" name="start_date" max="'+today+'" value="'+esc(f.start_date||today)+
    '"></label><label>结束日期<input type="date" name="end_date" max="'+today+'" value="'+esc(f.end_date||today)+'"></label></div>'+
    select('path','测算路径',{all:'全部资料路径',...zxLinePaths},'all')+select('device','设备',{all:'全部设备',...zxLineDevices},'all')+
    select('source','访问来源',{ad:'全部投放',facebook:'Facebook 广告',instagram:'Instagram 广告',other_ad:'其他投放',all:'全部线上访问',unattributed:'未归因访问'},'ad')+
    select('conversion','转化状态',{all:'全部',clicked:'已点击 LINE',not_clicked:'未点击 LINE'},'all')+
    select('sort','排序',{recent:'最新访问',oldest:'最早访问',report_time:'报告耗时',stay:'页面停留'},'recent')+
    '<label class="tarot-exclude"><input type="checkbox" name="exclude_test" '+(f.exclude_test==='false'?'':'checked')+'> 排除已标记的内部测试</label>'+
    '<button type="submit" class="primary">应用筛选</button></form>'+
    panel('核心数据','按北京时间的首次访问日期统计。人数按匿名浏览器去重，默认仅看投放。','<dl class="tarot-stat-grid">'+
      cards.map(([k,v])=>'<div class="tarot-stat"><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>'+signal)+
    panel('渠道汇总','每组分别列出次数和去重人数，同一访客跨渠道可能重复出现。',headOrEmpty(
      ['来源','访问次数 / 人数','提交次数 / 人数','成功报告份数 / 人数','报告查看次数 / 人数','LINE 点击次数 / 人数','LINE 点击率','客服确认人数'],channelRows))+
    panel('投放行为转化漏斗','只统计同时带来源和活动标签的访问。在同一次访问内按顺序匹配，30 分钟无新活动才判定该步流失。未上报首屏或资料页可见的访问不进入漏斗。',
      data.funnel[0].reached ? table(['环节','到达人数','流失人数','环节转化率','整体转化率'],
        data.funnel.map(r=>row([zxLineSteps[r.step],number(r.reached),r.lost==null?'—':number(r.lost),pct(r.rate),pct(r.overall)])),true):empty('当前筛选没有可见的投放访问'))+
    panel('测算路径对比','按本次访问关联的首份占星问卷区分出生资料完整、已跳过时刻或地点、未关联提交。',headOrEmpty(
      ['资料路径','访客','开始问卷','完成问卷','生成成功','实际查看','点击 LINE','LINE 点击率','平均生成','P50 生成','P95 生成','提交后到查看','平均报告阅读'], pathRows))+
    panel('访问明细','生成、查看与点击时间仅显示已采集记录。打开访问轨迹可核对具体事件。',
      '<p class="data-note"><a class="button" download href="/api/admin/zx/line-friends/export?'+esc(zxLineParams().toString())+'">导出 Excel</a></p>'+
      headOrEmpty(['访问时间','来源','设备','资料路径','问卷目标','报告状态','生成耗时','到查看用时','可见停留','LINE 点击次数','最后点击 LINE','客服确认','操作'],visits)+
      '<div class="pagination"><button type="button" class="button" id="zx-line-prev" '+(data.page<=1?'disabled':'')+'>上一页</button><span>'+
      number(data.page)+' / '+number(data.last_page)+' 页 · 共 '+number(data.total)+' 次访问</span><button type="button" class="button" id="zx-line-next" '+
      (data.page>=data.last_page?'disabled':'')+'>下一页</button></div>')+
    '<details class="panel tarot-panel"><summary class="panel-header">页面、操作与按钮统计</summary>'+
      headOrEmpty(['类型','记录','人数','次数','累计可见停留','平均可见停留'],eventRows)+'</details>'+
    '<details class="panel tarot-panel"><summary class="panel-header">数据来源与统计口径</summary><div class="panel-body">'+
    '<p>数据只来自占星 2.0 线上库。来源和活动标签同时存在才计入投放。没有完整归因时，历史记录无法区分直接访问和自然访问。设备沿用已有采集口径，平板计入移动端。</p>'+
    '<p>访问和可见停留来自站内事件。报告生成成功、客服确认好友来自同一访客关联的占星 2.0 报告。人数按浏览器去重，成功报告按报告编号去重。点击率为点击人数除以所选范围内的独立访客数。</p>'+
    '<p>生成耗时从服务端免费报告写作日志的首次请求开始，到最后成功写作调用完成，不含排队。到查看用时从生成页发起生成或重试，到报告实际可见，包含用户等待点击的时间。缺少观测时显示「—」。</p>'+
    '<p>排除内部测试只识别来源或活动标签里独立的 test、qa、internal、smoke、e2e 标记。访问明细受 30 天保留期限限制。</p></div></details>';
  const form=$('#zx-line-filters'), range=$('#zx-line-range');
  const updateRange=()=>{const custom=form.elements.period.value==='custom';range.hidden=!custom;
    for(const name of ['start_date','end_date']){form.elements[name].disabled=!custom;form.elements[name].required=custom;}
    form.elements.end_date.min=custom?form.elements.start_date.value:'';};
  updateRange(); form.elements.period.onchange=updateRange;form.elements.start_date.onchange=updateRange;
  form.onsubmit=e=>{e.preventDefault();state.zxLineFilters=Object.fromEntries(new FormData(form));
    state.zxLineFilters.exclude_test=String(form.elements.exclude_test.checked);state.page=1;void loadView();};
  $('#zx-line-prev').onclick=()=>{state.page--;void loadView();};$('#zx-line-next').onclick=()=>{state.page++;void loadView();};
}

function renderVisitFunnel(metrics) {
  const measure = state.funnelMeasure;
  const steps = [
    ['进入资料填写页', { people: metrics.birth_form_people, visits: metrics.birth_form_visits, events: metrics.birth_form_views }, '次打开'],
    ['点击生成报告', { people: metrics.generate_click_people, visits: metrics.generate_click_visits, events: metrics.generate_clicks }, '次点击'],
    ['点击 LINE 按钮', { people: metrics.line_click_people, visits: metrics.line_click_visits, events: metrics.line_clicks }, '次点击'],
  ];
  const devices = [['mobile', '手机 / 平板'], ['desktop', '电脑'], ['unknown', '未识别']];
  $('#content').innerHTML = `
    <section class="panel" aria-label="H5 访问步骤"><div class="panel-body">
      <dl class="visit-funnel">${steps.map(([name, counts, eventUnit]) => `
        <div class="visit-funnel-step">
          <dt>${name}</dt>
          <dd><strong>${number(counts[measure])}</strong> ${{ people: '人', visits: '人次', events: eventUnit }[measure]}</dd>
        </div>`).join('')}</dl>
    </div></section>
    <p class="data-note">仅统计同时带有来源和活动标签的投放访问。按北京时间的访问开始日期筛选，包含起止当天。人数按浏览器去重，人次按访问去重，次数按打开或点击累计。访问记录保留最近 30 天。<a href="${viewHref('sources')}">统计口径 ↗</a></p>
    <section class="panel table-panel" aria-labelledby="visit-device-title">
      <div class="panel-header"><h3 id="visit-device-title">进入设备</h3></div>
      ${table(['设备类型', '人数', '人次', '次数'], devices.map(([key, label]) => {
        const {people, visits, events} = metrics.devices[key] ?? {};
        return `<tr><th scope="row">${label}</th><td>${number(people)}</td><td>${number(visits)}</td><td>${number(events)}</td></tr>`;
      }), true)}
    </section>
    <p class="data-note">按实际打开资料填写页统计。缺少设备信息的访问计入「未识别」。</p>${visibilitySummary(metrics)}`;
}
function renderReportButtons(data) {
  $('#content').innerHTML = `
    <section class="panel table-panel" aria-labelledby="report-buttons-title">
      <div class="panel-header"><h3 id="report-buttons-title">各按钮点击统计</h3></div>
      ${table(['所属页面／区域', '按钮位置', '按钮 ID', '点击次数（未去重）', '点击人数（去重）'], data.items.map(item => `
        <tr><td>${esc(item.group || 'LINE 报告领取')}</td><th scope="row">${esc(item.label)}</th><td><code>${esc(item.id)}</code></td>
        <td>${number(item.clicks)} 次</td><td>${number(item.people)} 人</td></tr>`), true)}
    </section>
    <p class="data-note">按北京时间的实际点击日期筛选，包含起止当天及所有来源。点击次数累计每次点击；人数按「同一浏览器访客 + 按钮 ID」在所选范围内去重，刷新、重复点击或打开另一份报告不会重复计人。不同按钮分别计数，人数列不能相加当作总用户数。</p>
    <p class="data-note">新增按钮从本版启用后开始统计，历史未标记点击不补算。原 LINE 按钮保留历史数据。明细随所属访问保留，自访问开始起 30 天到期。语言切换项及五个主题分别计数；城市选项、同列滚轮选项、星盘依据等重复控件按功能合计，不采集所选出生资料。目录兼容现有及历史报告版本，未展示的入口为零。站内支付点击不代表到账，LINE 点击不代表已加好友；此表不等于 Meta 转化事件。</p>`;
}
function renderAdFunnel(metrics) {
  const steps = [
    ['广告进入 H5', metrics.entry_people, `页面访问 ${number(metrics.entry_visits)} 次<small>广告链接点击数：未接入</small>`],
    ['到达个人信息填写页', metrics.birth_form_people, '打开填写页即计入'],
    ['点击生成报告', metrics.generate_click_people, '从新版启用后记录，含校验未通过的点击'],
    ['点击 LINE', metrics.line_click_people, '从新版启用后记录打开 LINE 的按钮点击'],
  ];
  $('#content').innerHTML =
    `<p class="data-note">统计同时带有来源和活动标签的 H5 访问，包括历史欢迎页访问和直接打开填写页。按访问开始时间筛选，最多查看最近 30 天。同一步每个浏览器计一次。<a href="${viewHref('sources')}">统计口径 ↗</a></p>
    ${metrics.welcome_visits ? `<p class="data-note">历史欢迎页记录 ${number(metrics.welcome_people)} 人访问，${number(metrics.welcome_click_people)} 人点击欢迎页按钮。</p>` : ''}
    <section class="panel table-panel" aria-label="广告转化步骤">${table(
      ['步骤', '已记录人数', '说明'],
      steps.map(([name, people, detail]) =>
        `<tr><td><strong>${name}</strong></td><td>${number(people)} 人</td><td>${detail}</td></tr>`),
      true,
    )}</section>${visibilitySummary(metrics)}`;
}
function renderOverview(reports) {
  const { metrics: m, channels, trend } = state.overview;
  const cards = [
    [
      'visits', '访问人数', number(m.visitors), '人',
      '范围内每个浏览器计一次', `访问次数 ${number(m.visits)} 次`, 'visits',
    ],
    [
      'visits', '次日回访人数', m.next_day_return_visitors == null ? null : number(m.next_day_return_visitors), '人',
      '连续两天有访问记录的浏览器', '按回访日期筛选，范围内去重',
    ],
    [
      'reports', '报告创建量', number(m.reports), '份',
      '按报告创建日期统计', `已解锁 ${number(m.unlocked)} 份`, 'reports',
    ],
    [
      'visits', '报告创建（去重）', m.first_report_creators == null ? null : number(m.first_report_creators), '人',
      '按首次创建报告的时间统计', '同一浏览器访客只计一次', firstReportsRoute,
    ],
    [
      'reports', lineSentTitle, number(m.line_sent), '份',
      '按发送登记时间筛选，每份报告计一次', '查看 LINE 发放明细', lineSentRoute,
    ],
    [
      'orders', '核验实收', money(m.revenue), '泰铢',
      '按服务端核验通过时间统计正式到账', `已到账订单 ${number(m.paid)} 笔`, verifiedOrdersRoute,
    ],
    [
      'issues', '当前异常报告', number(m.report_failures), '份',
      '范围内当前失败或中断的报告', `待核查订单 ${number(m.order_issues)} 笔`, 'issues',
    ],
  ];
  const max = Math.max(1, ...trend.map((row) => row.reports));
  const chart = trend.length
    ? `<div class="bar-chart" role="img" aria-label="最近 30 天报告创建量和当前异常报告数">${trend.map((row) => `<div class="chart-day" title="${esc(row.day)}：${row.reports} 份报告，${row.failed} 份当前异常"><div class="chart-bar" style="height:${(row.reports / max) * 92}%"></div><div class="chart-bar failed" style="height:${(row.failed / max) * 92}%"></div></div>`).join('')}</div><div class="chart-labels"><span>${esc(trend[0].day)}</span><span>${esc(trend.at(-1).day)}</span></div>`
    : empty('暂无趋势数据');
  $('#content').innerHTML =
    `<section aria-labelledby="overview-metrics-title">
      <div class="data-group-heading"><h2 id="overview-metrics-title">关键指标</h2><a href="${viewHref('sources')}">统计口径 ↗</a></div>
      <div class="stats-grid">${cards.map(([symbol, title, value, unit, description, foot, view]) => `
        <section class="stat-card${view === firstReportsRoute ? ' stat-card-linked' : ''}">
          <div class="stat-top"><h3>${title}</h3><span class="stat-icon">${icon(symbol)}</span></div>
          <div class="stat-value">${value ?? '—'}${value == null ? '' : `<span class="unit">${unit}</span>`}</div>
          <p class="stat-hint">${description}</p>
          <div class="stat-foot">${foot}${view ? `<a href="${viewHref(view)}" aria-label="查看${title}明细">↗</a>` : ''}</div>
        </section>`).join('')}</div>
    </section>
    <div class="notice-strip"><span class="notice-icon">!</span><span>${m.report_failures + m.order_issues ? `有 ${number(m.report_failures)} 份报告异常、${number(m.order_issues)} 笔订单需要核查。` : '当前范围没有报告或订单异常。'} 历史模型失败尝试单独归类，已解锁数量不作为实收依据。</span><a href="${viewHref('issues')}">查看异常 →</a></div>
    <div class="overview-grid"><section class="panel"><div class="panel-header"><div><h3>报告生成概况</h3><p class="muted">按创建日期统计 · 图表最多展示最近 30 天</p></div><div class="legend"><span>报告</span><span class="failed">当前异常</span></div></div><div class="panel-body">${chart}<div class="chart-caption"><span>数据来源：life_reports</span><a href="${viewHref('reports')}">查看报告明细 ↗</a></div></div></section>
    <section class="panel"><div class="panel-header"><div><h3>访问转化</h3><p class="muted">每一步都按访问次数计</p></div><a href="${viewHref('visits')}">明细 ↗</a></div><div class="panel-body">${[
      ['访问 H5', m.visits],
      ['提交出生信息', m.submitted],
      ['查看免费预览', m.seen],
    ]
      .map(
        ([name, value]) =>
          `<div class="funnel-row"><div class="funnel-label">${name}<strong>${number(value)} 次</strong></div><div class="track"><span style="width:${m.visits ? Math.min(100, (value / m.visits) * 100) : 0}%"></span></div></div>`,
      )
      .join(
        '',
      )}<p class="funnel-note">每次访问在各阶段最多计一次，保留最近 30 天。</p></div></section></div>
    <div class="overview-grid"><section class="panel table-panel"><div class="panel-header"><div><h3>流量从哪里来</h3><p class="muted">渠道与活动标签 · ${channels.length ? '按访问人数排序' : '等待访问记录'}</p></div><a href="${viewHref('visits')}">全部访问 →</a></div>${
      channels.length
        ? table(
            ['来源 / 活动', '访问人数', '访问次数', '提交次数', '预览次数'],
            channels
              .slice(0, 5)
              .map(
                (row) =>
                  `<tr><td><div class="source-cell"><span class="channel-icon">${esc((row.source || '?').slice(0, 1).toUpperCase())}</span><div>${sourceCell(row)}</div></div></td><td>${number(row.visitors)}</td><td>${number(row.visits)}</td><td>${number(row.submitted)}</td><td>${number(row.seen)}</td></tr>`,
              ),
          )
        : empty('暂无渠道记录')
    }<div class="table-footer">各渠道分别去重，同一访客可能出现在多个渠道。未标记表示链接缺少来源参数。</div></section>
    <section class="panel"><div class="panel-header"><div><h3>模型调用记录</h3><p class="muted">关联当前 H5 报告的实际调用</p></div><a href="${viewHref('calls')}">查看 →</a></div><div class="panel-body"><div class="detail-fields"><div><p class="field-label">调用次数</p><h2>${number(m.calls)}</h2></div><div><p class="field-label">未通过的尝试</p><h2>${number(m.failed_calls)}</h2></div><div><p class="field-label">已记录 Token</p><h2>${number(m.tokens)}</h2></div><div><p class="field-label">上游未返回用量</p><h2>${number(m.missing_usage)}</h2></div></div><p class="funnel-note">一次失败尝试可能被后续重试修复。用量未返回时不估算消耗或费用。</p></div></section></div>
    <section class="panel table-panel"><div class="panel-header"><div><h3>最近创建的报告</h3><p class="muted">查看状态，进入详情追踪来源与处理记录</p></div><a href="${viewHref('reports')}">全部报告 →</a></div>${reportTable(reports)}</section>`;
}
const notes = {
  visits: '每行是一次访问，保留最近 30 天。停留只累计页面在前台可见的时间。最后记录以服务器收到的上报为准。',
  reports: '按报告创建时间筛选。首次来源、活动和地区取创建时保存的值。',
  orders:
    '按建单时间筛选。历史缺少建单时间时使用报告创建时间。来源筛选使用建单来源。',
  calls: '按调用时间筛选；只展示 H5 关联调用。历史未记录的原因、耗时显示未知。',
  issues: '报告/订单按创建时间、模型尝试按调用时间筛选；“异常记录”与“异常报告数”是不同口径。',
  audit: '按管理员操作时间筛选；“已处理”仅表示内部跟进进度，不代表付款或生成成功。',
};
const recordUnits = {
  visits: '次访问', reports: '份报告', orders: '笔订单', calls: '次调用', issues: '条异常记录', audit: '条操作记录',
};
function renderRecords(data) {
  const kind = state.view;
  const statusLabel = kind === 'orders' ? orderStatusLabel : label;
  const verified = kind === 'orders' && state.timeBasis === 'verified';
  const note = verified
    ? '只查看正式渠道核验到账的订单，按核验时间筛选。历史缺核验时间的订单可在全部记录中查看。'
    : notes[kind];
  let recordsViewLink = '';
  if (state.firstReportsOnly) {
    recordsViewLink = `<a href="${viewHref('reports')}">查看全部报告 ↗</a> `;
  } else if (kind === 'orders') {
    recordsViewLink = `<a href="${viewHref(verified ? 'orders' : verifiedOrdersRoute)}">${verified ? '按建单时间' : '按核验时间'} ↗</a> `;
  }
  const sources = [...data.source_options];
  const selectedSource = state.source === '__untagged' ? '' : state.source;
  if (state.source && !sources.includes(selectedSource)) sources.push(selectedSource);
  const headers = {
    visits: ['访客与访问时间', '访问设备', '本次访问来源', '填写与转化', '前台停留', '最后记录', '关联报告'],
    orders: ['订单 / 报告', '报告首次来源', '建单来源', '金额', '环境', '支付状态', '建单时间', '核验时间'],
    calls: ['请求 / 报告', '阶段 / 内容', '模型', '校验', 'Token 输入 / 输出', '耗时', '调用时间'],
    issues: ['异常分类', '关联报告', '来源渠道', '状态 / 原因', '记录时间'],
    audit: ['操作 / 管理员', '关联报告', '结果', '处理原因', '操作时间'],
  };
  const renderRow = (row) => {
    if (kind === 'visits') {
      const progress = row.form_progress === 'form_progress_complete' && !row.submitted_at
        ? '已填完 · 暂无提交记录'
        : formProgress[row.form_progress];
      const reports = JSON.parse(row.report_ids || '[]').map((id) => reportLink({ report_id: id })).join('');
      return `<tr>
        <td><div class="visit-record-id"><span class="mono">${esc(row.visitor_number || '暂无编号')}</span><small>访问时间 ${date(row.created)}</small>${visitLink(row.id)}</div>${row.dropped_events ? `<small>轨迹缺失 ${number(row.dropped_events)} 条</small>` : ''}</td>
        <td>${esc(deviceLabel(row.device_type))}</td>
        <td>${sourceCell(row)}</td>
        <td>${badge(row.status)}${progress ? `<small class="visit-form-status">${esc(progress)}</small>` : ''}</td>
        <td>${duration(row.visible_ms)}</td>
        <td class="visit-last-record">
          <strong>${esc(visitPages[row.last_page] || '未采集')}</strong>
          ${visitActions[row.last_action] ? `<small>操作 ${esc(visitActions[row.last_action])}</small>` : ''}
          ${visitStateLabel(row.last_state) ? `<small>${esc(visitStateLabel(row.last_state))}</small>` : ''}
          ${visitVisibility(row)}
          ${row.last_activity_at ? `<small>接收于 ${fullDate(row.last_activity_at)}</small>` : ''}
        </td>
        <td>${row.reports ? `${number(row.reports)} 份` : '未关联'}${reports}</td>
      </tr>`;
    }
    if (kind === 'orders') {
      const firstSource = sourceCell({
        source: row.report_source, campaign: row.report_campaign,
        region_code: row.report_region_code, attribution: row.report_attribution,
      });
      return `<tr><td><strong class="mono">${esc(row.id)}</strong>${reportLink(row)}${visitorId(row)}<small>${esc(row.order_number || '尚无平台单号')}</small></td><td>${firstSource}</td><td>${sourceCell(row)}</td><td><strong>฿ ${money(row.amount)}</strong></td><td>${badge(row.environment)}</td><td>${badge(row.status, orderStatusLabel(row.status))}</td><td>${date(row.created)}</td><td>${date(row.paid_at)}</td></tr>`;
    }
    if (kind === 'calls')
      return `<tr><td><span class="mono" title="${esc(row.request_id)}">${esc(short(row.request_id) || '未返回请求号')}</span>${reportLink(row)}${visitorId(row)}</td><td>${esc(label(row.phase))}<small>${esc(row.reading)}</small></td><td>${esc(row.provider)}<small>${esc(row.model)}</small></td><td>${badge(row.status)}<small title="${esc(row.code)}">${esc(label(row.code))}</small></td><td>${row.usage_received ? number(row.prompt_tokens) + ' / ' + number(row.completion_tokens) : '未返回用量'}<small>缓存命中 ${number(row.cached_tokens)}</small></td><td>${row.duration_ms == null ? '历史未记录' : (row.duration_ms / 1000).toFixed(1) + ' 秒'}</td><td>${date(row.created)}</td></tr>`;
    if (kind === 'issues')
      return `<tr><td><strong>${esc(label(row.category))}</strong><small>${row.category === 'model' ? '单次调用 · 报告可能已恢复' : row.category === 'request' ? row.http_status === 0 ? '客户端异常 · 无 HTTP 响应确认' : 'HTTP ' + row.http_status + ' · ' + (row.duration_ms / 1000).toFixed(2) + ' 秒' : row.category === 'runtime' ? '浏览器记录' : '当前业务状态'}</small></td><td>${reportLink(row)}${visitorId(row)}${visitLink(row.visit_id)}<small title="${esc(row.path)}">${esc(issueLocation(row) || row.name || '匿名访客')}</small></td><td>${sourceCell(row)}</td><td>${badge(row.status)}<small title="${esc(row.code)}">${esc(row.category === 'runtime' || row.code?.startsWith('server_') ? errorReason(row) : errors[row.code] || label(row.code))}</small></td><td>${date(row.created)}<small>${row.case_status ? '跟进：' + esc(label(row.case_status)) : '暂无关联报告'}</small></td></tr>`;
    return `<tr><td><strong>${esc(label(row.action))}</strong><small>${esc(row.actor)}</small></td><td>${reportLink(row)}${visitorId(row)}</td><td>${badge(row.status)}<small>${esc(label(row.code))}</small></td><td title="${esc(row.note)}">${esc(row.note)}</td><td>${date(row.created)}</td></tr>`;
  };
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  $('#content').innerHTML =
    `<p class="data-note">${esc(note)} ${recordsViewLink}<a href="${viewHref('sources')}">查看来源 ↗</a></p><section class="panel table-panel${kind === 'visits' ? ' visit-records' : ''}"><form id="filters" class="filters"><div class="search"><span aria-hidden="true">⌕</span><input id="search-input" aria-label="搜索记录" placeholder="搜索访客编号、报告、订单号或关键词…" value="${esc(state.q)}" maxlength="100"></div><select id="status-filter" aria-label="状态筛选"><option value="">全部状态</option>${data.facets.map((row) => `<option value="${esc(row.status)}" ${row.status === state.status ? 'selected' : ''}>${esc(statusLabel(row.status))} (${row.count})</option>`).join('')}</select>${kind !== 'audit' ? `<select id="source-filter" aria-label="来源筛选"><option value="">全部来源</option>${sources.map((source) => `<option value="${esc(source || '__untagged')}" ${(source || '__untagged') === state.source ? 'selected' : ''}>${esc(source || '未标记 / 未归因')}</option>`).join('')}</select>` : ''}<button class="button" type="submit">查询</button><button class="button" id="clear-filters" type="button">重置</button><button id="export" type="button" class="button export">↓ 导出当前页</button></form><div class="summary-line"><span>筛选结果 <strong>${number(data.total)}</strong> ${recordUnits[kind]}</span>${kind === 'issues' ? '<span>模型尝试与当前业务异常分别标注</span>' : ''}</div>${kind === 'reports' ? reportTable(data.items) : data.items.length ? table(headers[kind], data.items.map(renderRow)) : empty('没有符合条件的记录')}<div class="table-footer"><span>每页 ${data.page_size} 条</span><div class="pagination"><button id="previous-page" class="button" ${state.page <= 1 ? 'disabled' : ''}>上一页</button><span>${state.page} / ${pages}</span><button id="next-page" class="button" ${state.page >= pages ? 'disabled' : ''}>下一页</button></div></div></section>`;
  if (kind === 'issues')
    $('#status-filter').insertAdjacentHTML(
      'afterend',
      `<select id="category-filter" aria-label="异常分类"><option value="">全部异常分类</option>${['report', 'payment', 'model', 'request', 'runtime'].map((value) => `<option value="${value}" ${state.category === value ? 'selected' : ''}>${label(value)}</option>`).join('')}</select>`,
    );
  if (['reports', 'issues'].includes(kind))
    $('#status-filter').insertAdjacentHTML(
      'afterend',
      `<select id="case-filter" aria-label="处理进度"><option value="">全部处理进度</option>${['untracked', 'open', 'investigating', 'resolved'].map((value) => `<option value="${value}" ${state.caseStatus === value ? 'selected' : ''}>${label(value)}</option>`).join('')}</select>`,
    );
  $('#filters').addEventListener('submit', (event) => {
    event.preventDefault();
    state.q = $('#search-input').value.trim();
    state.status = $('#status-filter').value;
    state.source = $('#source-filter')?.value || '';
    state.category = $('#category-filter')?.value || '';
    state.caseStatus = $('#case-filter')?.value || '';
    state.page = 1;
    loadView();
  });
  $('#clear-filters').addEventListener('click', () => {
    state.q = '';
    state.status = '';
    state.source = '';
    state.category = '';
    state.caseStatus = '';
    state.page = 1;
    loadView();
  });
  $('#previous-page').addEventListener('click', () => {
    state.page--;
    loadView();
  });
  $('#next-page').addEventListener('click', () => {
    state.page++;
    loadView();
  });
  $('#export').addEventListener('click', exportPage);
}
function renderSources(items) {
  $('#content').innerHTML =
    `<p class="data-note">以下均为当前业务表与调用链的真实口径。空值表示未知，不用演示数据填充。</p><div class="source-grid">${items.map((row, index) => `<section class="panel source-card"><span class="source-number">0${index + 1}</span><h3>${esc(row.name)}</h3><code>${esc(row.table)}</code><p>${esc(row.rule)}</p><small>写入来源：${esc(row.origin)}</small></section>`).join('')}</div>`;
}
function exportPage() {
  const items = state.records?.items || [];
  if (!items.length) {
    toast('当前页没有可导出的数据');
    return;
  }
  const keys = Object.keys(items[0]);
  const columnNames = {
    id: '记录编号',
    report_id: '报告编号',
    report_exists: '关联报告仍可查询',
    created: '创建时间(Unix秒)',
    name: '用户填写姓名',
    visitor: '匿名浏览器标识',
    visitor_number: '访客编号',
    region_code: '首次访问地区标签',
    entry_region: '本次访问地区标签',
    first_visit_date: '首次访问日期（北京时间）',
    last_page: '最后页面',
    last_action: '最后操作',
    last_activity_at: '最后记录时间(服务器接收Unix秒)',
    last_state: '最后上报页面状态',
    form_progress: '最近填写进度',
    visible_ms: '累计前台可见停留(毫秒)',
    dropped_events: '待发队列溢出条数',
    visit_id: '关联访问编号',
    landing_visit_id: '建单访问编号',
    source: state.view === 'orders' ? '建单来源' : '来源渠道',
    report_source: '报告首次来源',
    report_campaign: '报告首次活动',
    report_region_code: '报告首次投放地区',
    report_attribution: '报告首次来源状态',
    campaign: '活动标签',
    status: '业务状态代码',
    case_status: '内部处理进度',
    amount: '订单金额(分)',
    currency: '币种',
    environment: '支付环境',
    order_number: '平台单号',
    paid_at: '核验到账时间(Unix秒)',
    duration_ms: '耗时(毫秒)',
    code: '结果或错误码',
    note: '处理备注',
    actor: '管理员',
    action: '操作代码',
    prompt_tokens: '输入Token',
    completion_tokens: '输出Token',
    cached_tokens: '缓存Token',
  };
  const cell = (value) => {
    const text = String(value ?? '');
    return '"' + (/^[\s]*[=+@\-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  const csv =
    '\ufeff' +
    [
      keys.map((key) => cell(columnNames[key] || key)).join(','),
      ...items.map((row) => keys.map((key) => {
        const dictionary = { last_page: visitPages, last_action: visitActions, last_state: visitStates, form_progress: formProgress }[key];
        return cell(dictionary ? dictionary[row[key]] || '未采集' : row[key]);
      }).join(',')),
    ].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `FATE-${state.project ? state.project + "-" : ""}${state.view}-page${state.page}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const field = (name, value, source) =>
  `<div><div class="field-label">${esc(name)}</div><div class="field-value">${esc(value)}<small>${esc(source)}</small></div></div>`;
async function openVisit(id, page = 1) {
  const request = Symbol();
  state.detailRequest = request;
  state.detail = null;
  $('#detail-title').textContent = '访问轨迹';
  $('#detail-content').innerHTML = '<div class="loading">正在读取轨迹…</div>';
  if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
  try {
    const data = await api('/visits/' + encodeURIComponent(id) + '?page=' + page);
    if (state.detailRequest !== request || !state.session) return;
    const v = data.visit, pages = Math.max(1, Math.ceil(data.total / data.page_size));
    const hasLastRecord = v.last_page || v.last_action || v.last_state || v.last_activity_at;
    const profiles = data.submitted_profiles || [];
    $('#detail-title').textContent = (v.visitor_number || '暂无编号') + ' · 访问轨迹';
    $('#detail-content').innerHTML = `<div class="visit-detail-meta"><span>访问编号 <code>${esc(v.id)}</code></span><span>北京时间</span></div>
      <div class="visit-detail-summary">
        <section class="detail-section"><h3>本次访问</h3><div class="detail-fields">
          ${field('访问时间', fullDate(v.created), '')}
          ${field('访问设备', deviceLabel(v.device_type), '')}
          ${field('前台停留总时长', duration(v.visible_ms), '')}
          ${field('填写进度', formProgress[v.form_progress] || '未采集', '')}
          ${field('资料提交', v.submitted_at ? '已提交' : '暂无提交记录', v.submitted_at ? fullDate(v.submitted_at) : '')}
        </div></section>
        <section class="detail-section"><h3>最后记录</h3>${hasLastRecord ? `<div class="detail-fields">
          ${field('最后页面', visitPages[v.last_page] || '未采集', '')}
          ${field('最后操作', visitActions[v.last_action] || '未采集', '')}
          ${field('当时页面状态', visitStateLabel(v.last_state) || '未采集', '')}
          ${field('服务器接收时间', v.last_activity_at ? fullDate(v.last_activity_at) : '未采集', '')}
        </div>` : '<p class="visit-detail-note muted">这条访问没有采到最后的页面和操作。</p>'}</section>
      </div>
      ${visitVisibility(v, true)}
      ${v.dropped_events ? `<p class="error-banner">该访问有 ${number(v.dropped_events)} 条事件因浏览器待发队列溢出而未保留，轨迹不完整。</p>` : ''}
      <section class="detail-section visit-data-section">
        <header class="visit-section-heading"><h3>页面停留时间</h3><p>只累计页面在前台可见的时间。同一页面多次进入会合计。</p></header>
        ${data.pages.length ? table(['页面', '进入次数', '前台停留时间'], data.pages.map(row => `<tr><td>${esc(visitPages[row.page] || row.page)}</td><td>${number(row.entries)} 次</td><td>${duration(row.visible_ms)}</td></tr>`), true) : '<p class="visit-detail-note muted">这条访问没有采到页面停留时间。</p>'}
      </section>
      <section class="detail-section"><h3>已提交的出生资料</h3>${profiles.length
        ? table(['出生日期', '出生时间', '出生地点', '关联报告'], profiles.map(row =>
            `<tr><td>${esc(row.birth_date || '未记录')}</td><td>${esc(row.birth_time || (row.birth_time_unknown ? '不清楚时间' : '未记录'))}</td><td>${esc(row.birthplace || '未记录')}</td><td>${reportLink(row)}</td></tr>`), true)
        : `<p class="visit-detail-note muted">${v.submitted_at ? '提交已记录，暂无关联资料可查看。' : '暂无已提交的资料。'}</p>`}
      ${v.reports > profiles.length && profiles.length ? `<p class="visit-detail-note muted">显示 ${number(profiles.length)} 份，按报告创建时间排序。</p>` : ''}
      </section>
      <section class="detail-section visit-data-section">
        <header class="visit-section-heading"><h3>操作轨迹 · ${number(data.total)} 条记录</h3><p>操作时间来自浏览器，接收时间是服务器收到上报的时间。</p></header>
        ${data.events.length ? table(['页面与操作', '当时页面状态', '本次进入累计停留', '操作与接收时间'], data.events.map(row => `<tr><td>${esc(visitPages[row.page] || row.page)}<small>${esc(visitActions[row.action] || row.action)}${row.kind === 'state' ? ' · 页面状态变化' : ''}</small>${row.button_id ? `<code>${esc(row.button_id)}</code>` : ''}</td><td>${esc(visitStateLabel(row.state) || row.state)}</td><td>${duration(row.visible_ms)}</td><td>操作 ${fullDate(row.occurred_at)}<small>接收 ${fullDate(row.received_at)}</small></td></tr>`), true) : '<p class="visit-detail-note muted">这条访问没有采到操作轨迹。</p>'}
        ${pages > 1 || page > 1 ? `<div class="pagination visit-detail-pagination"><button class="button" data-visit="${esc(id)}" data-visit-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button><span>${page} / ${pages}</span><button class="button" data-visit="${esc(id)}" data-visit-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>下一页</button></div>` : ''}
      </section>
      <section class="detail-section"><h3>关联失败 · 最近 ${data.failures.length} 条</h3>${data.failures.length ? table(['出错环节', '原因', '记录时间'], data.failures.map(row => `<tr><td>${esc(issueLocation(row))}<small>${row.category === 'runtime' ? '前端程序错误' : row.http_status === 0 ? '客户端异常' : 'HTTP ' + row.http_status}</small></td><td>${esc(errorReason(row))}<small class="mono">${esc(row.code)}</small></td><td>${fullDate(row.created)}</td></tr>`), true) : '<p class="visit-detail-note muted">暂无已记录的关联失败，不代表从未发生错误。</p>'}</section>`;
  } catch (error) {
    if (state.detailRequest === request) $('#detail-content').innerHTML = `<div class="error-banner">${esc(error.message)}</div>`;
  }
}
async function openDetail(id) {
  const request = Symbol();
  state.detailRequest = request;
  $('#detail-content').innerHTML = '<div class="loading">正在读取详情…</div>';
  if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
  try {
    const data = await api('/reports/' + encodeURIComponent(id));
    if (state.detailRequest !== request || !state.session) return;
    state.detail = data;
    renderDetail(data);
  } catch (error) {
    if (state.detailRequest === request)
      $('#detail-content').innerHTML = `<div class="error-banner">${esc(error.message)}</div>`;
  }
}
function reportDocumentSection(editions) {
  const available = Object.keys(reportEditionNames).filter((edition) => editions?.includes(edition));
  const controls = available.map((edition) => {
    const name = reportEditionNames[edition];
    return `<button type="button" class="button" data-report-edition="${edition}">查看${name}</button>
      <button type="button" class="button" data-report-edition="${edition}" data-report-pdf>下载${name} PDF</button>`;
  }).join('');
  return `<section class="detail-section"><h3>报告正文</h3>
    ${controls ? `<div class="report-document-tools">${controls}</div>
      <p class="report-document-status muted" role="status"></p>
      <iframe class="report-document-frame" title="报告正文" sandbox referrerpolicy="no-referrer" hidden></iframe>`
    : '<p class="panel-body muted">正文生成并保存后可查看和下载。</p>'}
  </section>`;
}

async function openReportDocument(button) {
  if (!state.detail || button.disabled) return;
  const reportId = state.detail.report.id;
  const request = state.detailRequest;
  const edition = button.dataset.reportEdition;
  const pdf = button.hasAttribute('data-report-pdf');
  const section = button.closest('.detail-section');
  const controls = section.querySelectorAll('[data-report-edition]');
  const status = section.querySelector('.report-document-status');
  const frame = section.querySelector('.report-document-frame');
  const current = () => request === state.detailRequest && section.isConnected && $('#detail-dialog').open;
  for (const control of controls) control.disabled = true;
  status.classList.remove('error-text');
  status.textContent = pdf ? '正在准备 PDF…' : '正在读取报告正文…';
  try {
    const project = state.project;
    const report = await api(`/reports/${encodeURIComponent(reportId)}/content?edition=${encodeURIComponent(edition)}`, { project });
    if (!current()) return;
    if (pdf) {
      const result = await downloadReport(project, report, current);
      if (current()) status.textContent = {
        saved: 'PDF 已保存。',
        downloaded: 'PDF 下载已开始。',
        cancelled: '已取消保存。',
      }[result];
    } else {
      const html = isZxBook(project, report)
        ? await (await import('/zx/report-export.js')).renderRelationshipPreview(report)
        : (await loadReportRuntime(project)).renderReportHtml(JSON.stringify(report));
      if (!current()) return;
      frame.title = reportEditionNames[edition] + '正文';
      frame.srcdoc = html;
      frame.hidden = false;
      status.textContent = '';
    }
  } catch (error) {
    if (current()) {
      status.classList.add('error-text');
      status.textContent = errors[error.message] || error.message;
    }
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

function renderDetail(data) {
  const r = data.report,
    p = data.input.profile || {},
    order = data.payment[0];
  $('#detail-title').textContent = (r.name || '匿名访客') + ' · 报告详情';
  const canRetry =
    !['queued', 'generating'].includes(r.status) &&
    r.full_state !== 'ready' &&
    (r.preview_state !== 'ready' || r.unlocked);
  const calls = data.calls.map(
    (row) =>
      `<tr><td>${esc(label(row.phase))}<small>${esc(row.reading)}</small></td><td>${badge(row.status)}<small>${esc(label(row.code))}</small></td><td>${row.duration_ms == null ? '未记录' : (row.duration_ms / 1000).toFixed(1) + ' 秒'}</td><td>${date(row.created)}</td></tr>`,
  );
  $('#detail-content').innerHTML =
    `<p class="detail-id mono">${esc(r.id)}</p><div class="detail-actions">${state.project ? '' : `<button class="button" data-action="check_payment" ${order && order.environment !== 'simulation' ? '' : 'disabled'}>核对到账</button>`}<button class="button" data-action="retry_report" ${canRetry ? '' : 'disabled'} title="已解锁的失败报告可重试；未解锁只可重试免费预览">重试失败报告</button><button class="primary" data-action="note">添加处理记录</button><button class="button" data-report="${esc(r.id)}">↻ 刷新详情</button></div>
    ${reportDocumentSection(data.content_editions)}
    <section class="detail-section"><h3>报告状态与来源 ${badge(r.status)}</h3><div class="detail-fields">${field('预览状态', label(r.preview_state), 'life_reports.preview_state')}${field('完整报告', label(r.full_state), 'life_reports.full_state')}${field('权限', r.unlocked ? '已解锁（不等同于实收）' : '未解锁', 'life_reports.unlocked')}${field('访客编号', r.visitor_number || '暂无编号', 'landing_visitors.visitor_number')}${field('创建时间', fullDate(r.created), 'life_reports.created')}${field('首次来源', sourceName(r), '报告创建时记录')}${field('首次活动', r.campaign || '未记录', '报告创建时记录')}${field('首次投放地区', r.region_code || '未知', '首次链接的地区标签')}${field('已完成内容', `${data.completed_chapters.length} 个章节${data.has_plan ? ' + 行动计划' : ''}`, 'life_reports.chapters / plan')}${field('内部跟进', label(data.case.status), 'admin_cases.status')}</div><details><summary>查看当前生成进度记录</summary><pre>${esc(JSON.stringify(data.progress, null, 2))}</pre></details></section>
    <section class="detail-section"><h3>用户提交信息</h3><div class="detail-fields">${field('姓名', p.display_name || '未填写', 'input.profile.display_name')}${field('报告语言', label(p.language), 'input.profile.language')}${field('出生日期', p.birth_date || '未记录', 'input.profile.birth_date')}${field('出生时间', p.birth_time || '未知', 'input.profile.birth_time')}${field('出生地', p.birthplace || '未记录', 'input.profile.birthplace')}${field('时区', p.timezone || '未记录', 'input.profile.timezone')}</div></section>
    <section class="detail-section"><h3>订单与服务端回执 ${order ? badge(order.status, orderStatusLabel(order.status)) : ''}</h3>${order ? `<div class="detail-fields">${field('订单编号', order.id, 'life_card_payments.reference')}${field('订单金额', 'THB ' + money(order.amount), 'life_card_payments.amount / 100')}${field('建单来源', sourceName(order), 'life_card_payments.landing_source')}${field('建单访问编号', order.landing_visit_id || '未归因', 'life_card_payments.landing_visit_id')}${field('平台单号', order.order_number || '未返回', 'sunlands_order_number')}${field('运行环境', label(order.environment), '支付网关与商户类型')}${field('支付状态', orderStatusLabel(order.status), '占星支付订单记录')}${field('核验到账时间', fullDate(order.paid_at), 'sunlands_order.paidAt')}</div><details><summary>查看已脱敏的建单与查单回执</summary><pre>${esc(JSON.stringify(data.receipt, null, 2))}</pre></details>` : '<div class="panel-body muted">没有关联支付订单。报告解锁本身不能证明收款。</div>'}</section>
    <section class="detail-section"><h3>模型调用 · 最近 ${data.calls.length} 条</h3>${calls.length ? table(['阶段', '校验 / 原因', '耗时', '时间'], calls, true) : '<div class="panel-body muted">暂无与该报告关联的调用记录。</div>'}</section>
    <section class="detail-section"><h3>管理员处理记录 · 最近 ${data.audit.length} 条</h3><div class="timeline">${data.audit.length ? data.audit.map((row) => `<div class="timeline-item"><strong>${esc(row.actor)} · ${esc(label(row.action))} ${badge(row.status)}</strong><p>${esc(row.note)}</p><p>结果：${esc(errors[row.code] || label(row.code))}</p><small>${fullDate(row.created)}</small></div>`).join('') : '<p class="muted">还没有处理记录。</p>'}</div></section>`;
}
function openAction(action) {
  if (!state.detail) return;
  state.action = action;
  state.requestId = crypto.randomUUID();
  $('#action-title').textContent = label(action);
  $('#action-description').textContent = {
    check_payment: '重新向支付网关查询这笔已有订单，校验到账后由原业务流程更新报告权益。',
    retry_report: '重试当前报告的失败部分，已完成内容保留。可能产生模型调用费用。',
    note: '记录本次跟进情况，供之后查看与交接。',
  }[action];
  $('#case-status-wrap').hidden = action !== 'note';
  $('#case-status').value =
    state.detail.case.status === 'untracked' ? 'open' : state.detail.case.status;
  $('#action-note').value = '';
  $('#action-error').textContent = '';
  $('#confirm-action').disabled = false;
  $('#cancel-action').disabled = false;
  $('#action-dialog').showModal();
  $('#action-note').focus();
}
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#login-form button');
  button.disabled = true;
  $('#login-error').textContent = '';
  try {
    state.session = await api('/login', {
      method: 'POST',
      body: { username: $('#username').value.trim(), password: $('#password').value },
    });
    $('#password').value = '';
    await openWorkspace();
  } catch (error) {
    $('#login-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
async function logout() {
  try {
    await api('/logout', { method: 'POST' });
    showLogin();
  } catch (error) {
    toast(error.message);
  }
}
$('#logout').addEventListener('click', logout);
$('#mobile-logout').addEventListener('click', logout);
$('#refresh').addEventListener('click', async () => {
  const button = $('#refresh');
  button.disabled = true;
  try {
    await loadView({ refresh: true });
  } finally {
    button.disabled = false;
  }
});
$('#days').addEventListener('change', () => {
  state.days = Number($('#days').value);
  state.page = 1;
  loadView();
});
$('#visit-funnel-range').addEventListener('submit', (event) => {
  event.preventDefault();
  const start = $('#visit-range-start').value;
  const end = $('#visit-range-end').value;
  if (start > end) {
    const error = $('#visit-range-error');
    error.textContent = '开始日期不能晚于结束日期。';
    error.hidden = false;
    return;
  }
  state[state.view === 'report-buttons' ? 'buttonRange' : 'visitRange'] = { start_date: start, end_date: end };
  loadView();
});
$('#visit-range-reset').addEventListener('click', () => {
  state[state.view === 'report-buttons' ? 'buttonRange' : 'visitRange'] = null;
  loadView();
});
const funnelMeasureButtons = document.querySelectorAll('[data-funnel-measure]');
funnelMeasureButtons.forEach((button) => {
  button.addEventListener('click', () => {
    state.funnelMeasure = button.dataset.funnelMeasure;
    funnelMeasureButtons.forEach((option) => option.setAttribute('aria-pressed', String(option === button)));
    if (state.funnelMetrics) renderVisitFunnel(state.funnelMetrics);
  });
});
document.querySelectorAll('[data-line-range]').forEach((button) => {
  button.addEventListener('click', () => {
    state.lineRange = { preset: button.dataset.lineRange };
    loadView();
  });
});
$('#line-range-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const start = $('#line-range-start').value;
  const end = $('#line-range-end').value;
  const from = lineEpoch(start);
  const until = lineEpoch(end);
  if (!Number.isFinite(from) || !Number.isFinite(until) || from < 0 || from >= until) {
    const error = $('#line-range-error');
    error.textContent = errors.admin_line_range_invalid;
    error.hidden = false;
    return;
  }
  state.lineRange = { start, end };
  loadView();
});
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
document.addEventListener('click', (event) => {
  const visit = event.target.closest('[data-visit]');
  if (visit && !visit.disabled) openVisit(visit.dataset.visit, Number(visit.dataset.visitPage || 1));
  const report = event.target.closest('[data-report]');
  if (report) openDetail(report.dataset.report);
  const action = event.target.closest('[data-action]');
  if (action) openAction(action.dataset.action);
  const reportDocument = event.target.closest('[data-report-edition]');
  if (reportDocument) openReportDocument(reportDocument);
});
$('#close-detail').addEventListener('click', () => $('#detail-dialog').close());
$('#detail-dialog').addEventListener('close', (event) => {
  if (!event.target.open) {
    state.detail = null;
    state.detailRequest = null;
    $('#detail-content').replaceChildren();
  }
});
$('#cancel-action').addEventListener('click', () => $('#action-dialog').close());
$('#action-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const note = $('#action-note').value.trim();
  if (!note || !state.detail) return;
  const project = state.project;
  const request = state.detailRequest;
  const isCurrent = () => state.project === project && state.detailRequest === request;
  $('#confirm-action').disabled = true;
  $('#cancel-action').disabled = true;
  $('#action-error').textContent = '';
  const id = state.detail.report.id;
  try {
    const result = await api('/reports/' + encodeURIComponent(id) + '/actions', {
      method: 'POST',
      project,
      body: {
        request_id: state.requestId,
        action: state.action,
        note,
        case_status: $('#case-status').value,
      },
    });
    if (!isCurrent()) return;
    $('#action-dialog').close();
    toast(state.action === 'retry_report' && result.code === 'queued'
      ? '已加入生成队列，稍后刷新查看进度。'
      : label(result.code) + (state.action === 'retry_report' ? '，稍后刷新查看结果。' : ''));
    await openDetail(id);
    await loadView({ refresh: true });
  } catch (error) {
    if (isCurrent()) $('#action-error').textContent = error.message;
  } finally {
    if (isCurrent()) {
      $('#confirm-action').disabled = false;
      $('#cancel-action').disabled = false;
    }
  }
});
$('#action-dialog').addEventListener('cancel', (event) => {
  if ($('#confirm-action').disabled) event.preventDefault();
});
(async () => {
  try {
    state.session = await api('/session');
    await openWorkspace();
  } catch (error) {
    showLogin();
    if (!error.message.includes('登录已过期')) $('#login-error').textContent = error.message;
  }
})();
