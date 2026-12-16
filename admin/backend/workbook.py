"""Native Excel export built from exactly the same filtered snapshot as the dashboard."""
from io import BytesIO
from datetime import datetime
import xlsxwriter
from statistics_lots import UNITS, VIEWS

PERIOD = [
    ('views', '页面浏览'), ('visits', '访问会话'), ('visitDraws', '有出签的访问'), ('draws', '出签数'),
    ('owners', '出签设备标识'), ('unpaid', '未支付'), ('clicked', '点支付订单'), ('cashiers', '取得收银台链接'),
    ('pending', '待支付'), ('converted', '出签后已付'), ('conversion', '出签支付率'),
    ('payments', '当期到账单量'), ('payers', '付款设备标识'), ('revenue', '当期实收 (THB)'),
    ('ready', '解签完成'), ('completion', '解签完成率'), ('generating', '生成中'), ('waiting', '待生成'),
    ('error', '生成失败'), ('attempts', '模型尝试次数'), ('retryOrders', '重试订单'), ('th', '泰文付费订单'),
    ('offers', 'LINE 弹窗展示'), ('offerVisits', '展示会话'), ('qr', '二维码加载'), ('lineClicks', '添加好友点击'),
    ('lineVisits', '点击会话'), ('lineRate', '邀请点击率'), ('closed', '关闭按钮点击'), ('payClicks', '支付点击次数'),
    ('cashierErrors', '收银台异常事件'), ('abnormal', '建单结果待核实'), ('guidance', '展开解读'), ('saves', '保存签文'), ('shares', '分享签文'),
]
ORDER = [('id', '订单前缀'), ('created', '出签时间'), ('number', '签号'), ('title', '签题'), ('grade', '签级'),
         ('topic', '关注主题'), ('language', '语言'), ('state', '支付状态'), ('clickedAt', '首次点击支付'),
         ('paidAt', '核实到账时间'), ('price', '定价 (THB)'), ('amount', '实付 (THB)'), ('delivery', '报告状态'),
         ('attempts', '生成次数'), ('started', '最近生成开始'), ('failure', '异常类别'),
         ('source', '来源'), ('platform', '平台')]
BREAKDOWN = [('draws', '出签数'), ('clicked', '点击支付'), ('converted', '已付订单'),
             ('conversion', '出签支付率'), ('ready', '完成解签')]
CHANNELS = [('name', '维度'), ('views', '页面浏览'), ('visits', '访问会话'), *BREAKDOWN,
            ('payments', '当期到账单量'), ('revenue', '当期实收 (THB)'), ('offers', 'LINE 展示'),
            ('lineClicks', '添加好友点击'), ('lineRate', '邀请点击率')]
NOTES = [
    ('统计时间', '使用北京时间，起止日期均包含。自然周从周一开始，首尾仅计所选日期内数据。'),
    ('出签', '每次出签建立一笔本地订单，按出签时间分组，点击、已付和解签为同批订单的当前状态。'),
    ('出签支付率', '同批已付订单 ÷ 出签数。此处已付订单可在选定日期之后到账。'),
    ('实收', '只计服务端确认已支付的 THB 订单，按核实到账时间归属，包括此前出签、本期到账的订单。'),
    ('会话', '访问按上报页面浏览的 visit 去重，设备标识按订单持有人去重，不代表自然人数。各周期去重数不可相加。'),
    ('渠道来源', '按会话首个可用事件的 utm_source 归类。无标签时参考 Instagram 或 Facebook 内置浏览器标记，其余访问归入自然 / 未标记。'),
    ('埋点留存', '埋点保存 30 天，缺少会话记录的订单归入未归因。历史事件可能不完整。'),
    ('LINE', '点击并非好友添加成功。邀请点击率为周期内既展示又点击的会话数 ÷ 展示会话数。'),
    ('解签', '仅统计付费订单，按原订单出签时间分组。完成率为完成解签数 ÷ 同批已付订单。'),
    ('空值', '分母为 0 时比例留空。订单前缀仅用于核对，不包含用户问题、解签正文和支付凭证。'),
]


def workbook(report, filters):
    stream = BytesIO()
    book = xlsxwriter.Workbook(stream, {'in_memory': True, 'strings_to_formulas': False, 'strings_to_urls': False})
    title = book.add_format({'bold': True, 'font_size': 15, 'font_color': 'white', 'bg_color': '#302D59', 'valign': 'vcenter', 'indent': 1})
    note = book.add_format({'font_color': '#5445A4', 'bg_color': '#F2EFFF', 'valign': 'vcenter', 'indent': 1, 'text_wrap': True})
    heading = book.add_format({'bold': True, 'font_color': 'white', 'bg_color': '#6557CF', 'valign': 'vcenter', 'indent': 1})
    formats = {}
    for stripe, color in enumerate(('#FFFFFF', '#F4F6FC')):
        for kind, number in [('money', '#,##0.00'), ('int', '#,##0'), ('ratio', '0.00%'),
                             ('text', '@'), ('day', 'yyyy-mm-dd'), ('time', 'yyyy-mm-dd hh:mm:ss')]:
            formats[stripe, kind] = book.add_format({'bg_color': color, 'num_format': number, 'valign': 'vcenter',
                'font_color': '#173D45' if kind == 'money' else '#2E344B', 'align': 'left' if kind == 'text' else 'right',
                'indent': 1, 'text_wrap': kind == 'text'})
    unit = UNITS[filters.unit]
    scope = (f'{filters.start} 至 {filters.end}   ·   按{unit}   ·   北京时间   ·   '
             f'来源 {filters.source or "全部"}   ·   平台 {filters.platform or "全部"}   ·   {report["generated"]}')

    def table(name, fields, rows):
        if len(rows) > 1048573:
            raise ValueError('Too many rows')
        sheet = book.add_worksheet(name)
        sheet.hide_gridlines(2)
        sheet.set_tab_color('#6659DF')
        sheet.set_row(0, 33)
        sheet.set_row(1, 34)
        sheet.set_row(2, 26)
        sheet.merge_range(0, 0, 0, len(fields)-1, '抽签  /  ' + name + '     ·     ' + VIEWS[filters.view], title)
        sheet.merge_range(1, 0, 1, len(fields)-1, scope, note)
        sheet.freeze_panes(3, 1)
        for col, (key, text) in enumerate(fields):
            width = {'rule': 100, 'name': 27, 'action': 29, 'page': 25, 'source': 27, 'id': 20,
                     'title': 21, 'created': 26, 'paidAt': 26, 'clickedAt': 26, 'started': 26}.get(key, max(17, len(text)*2 + 6))
            sheet.set_column(col, col, width)
            sheet.write_string(2, col, text, heading)
        for pos, item in enumerate(rows, 3):
            sheet.set_row(pos, 38 if 'rule' in item else 22)
            for col, (key, _) in enumerate(fields):
                val = item.get(key)
                kind = 'text' if isinstance(val, str) else 'int'
                if key in ('revenue', 'amount', 'price'):
                    kind = 'money'
                elif key in ('conversion', 'completion', 'lineRate'):
                    kind = 'ratio'
                elif val and key in ('start', 'end', 'created', 'clickedAt', 'paidAt', 'started'):
                    kind = 'day' if key in ('start', 'end') else 'time'
                    val = datetime.fromisoformat(val)
                fmt = formats[pos % 2, kind]
                if isinstance(val, str):
                    sheet.write_string(pos, col, val, fmt)
                else:
                    sheet.write(pos, col, val, fmt)
        sheet.autofilter(2, 0, len(rows)+2, len(fields)-1)
        sheet.set_landscape()
        sheet.fit_to_pages(1, 0)
        sheet.repeat_rows(0, 2)

    table('按' + unit + '统计', [('start', '周期开始'), ('end', '周期结束'), *PERIOD], report['periods'])
    table('区间汇总', [('start', '起始日期'), ('end', '结束日期'), *PERIOD],
          [dict(report['summary'], start=report['start'], end=report['end'])])
    table('百签分析', [('number', '签号'), ('title', '签题'), ('grade', '签级'), *BREAKDOWN], report['lots'])
    table('关注主题', [('name', '主题'), *BREAKDOWN], report['topics'])
    table('签级分布', [('name', '签级'), *BREAKDOWN], report['grades'])
    table('渠道来源', CHANNELS, report['sources'])
    table('访问平台', CHANNELS, report['platforms'])
    table('按钮事件', [('page', '页面标识'), ('action', '事件标识'), ('count', '事件次数'), ('visits', '涉及会话')], report['events'])
    table('付费报告明细' if filters.view == 'reports' else '出签明细', ORDER, report['records'])
    table('当期到账明细', ORDER, report['receipts'])
    table('统计口径', [('name', '指标'), ('rule', '说明')], [dict(name=k, rule=v) for k, v in NOTES])
    book.close()
    return stream.getvalue()
