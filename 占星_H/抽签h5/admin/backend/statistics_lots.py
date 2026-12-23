"""Fateastra operating metrics. All dates and boundaries use Beijing time."""
from collections import Counter, defaultdict
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3

BJ = timezone(timedelta(hours=8))
DAY = timedelta(days=1)
ROOT = Path(__file__).resolve().parent
CATALOG = ROOT / 'lingqian100.json'
if not CATALOG.is_file():
    CATALOG = ROOT.parents[1] / 'src' / 'data' / CATALOG.name
LOTS = {x['number']: (x['title'], x['grade']) for x in json.loads(CATALOG.read_text(encoding='utf-8'))}
TOPICS = {'general': '综合', 'career': '事业', 'relationship': '感情', 'money': '财运', 'study': '学业'}
STATES = {'unpaid': '未支付', 'pending': '待支付', 'paid': '已支付'}
DELIVERY = {'ready': '已完成', 'waiting': '待生成', 'generating': '生成中', 'error': '生成失败'}
FAILURES = {'timeout': '请求超时', 'unavailable': '模型暂不可用', 'incomplete': '内容不完整'}
UNITS = {'day': '日', 'week': '周', 'month': '月'}
VIEWS = {'overview': '数据看板', 'funnel': '转化漏斗', 'fortunes': '百签分析', 'orders': '订单与支付',
         'reports': '解签报告', 'line': 'LINE 转化', 'sources': '来源与按钮'}
PLATFORMS = {'instagram': 'Instagram', 'facebook': 'Facebook', 'ios': 'iOS', 'android': 'Android', 'web': 'Web'}
CHANNELS = {
    'Instagram（INS）': ('instagram', 'ins', 'ig', 'instagram.com', 'instagramads', 'igads', 'insads'),
    'Facebook（FB）': ('facebook', 'fb', 'facebook.com', 'facebookads', 'fbads', '脸书'),
    'LINE': ('line', 'line.me'),
    'TikTok': ('tiktok', 'tt', 'tik_tok'),
    'Google': ('google', 'googleads', 'adwords'),
    'YouTube': ('youtube', 'yt', 'youtu.be'),
}
SOURCE_LABELS = {tag: name for name, tags in CHANNELS.items() for tag in tags}
DEFAULT_SOURCES = (*CHANNELS, '自然 / 未标记', '未归因')
PAGE_SIZE = 20
LINE_IMPRESSIONS = {
    'line_offer_return_shown': 'returnOffers',
    'line_offer_paid_shown': 'paidOffers',
    'line_offer_stayed_shown': 'stayedOffers',
    'line_offer_reopen_shown': 'reopenedOffers',
}


def line_impression(action, page):
    # Old clients tagged the dialog variant on the event itself. An order
    # can be paid later, so its current status cannot classify that impression.
    if action == 'line_offer_shown':
        return {'preview_report': 'returnOffers', 'full_report': 'paidOffers'}.get(page, 'otherOffers')
    return LINE_IMPRESSIONS.get(action)


def source_label(tag, platform=''):
    """Keep custom UTMs intact. Only an untagged visit may inherit its Meta browser."""
    if not tag:
        return SOURCE_LABELS[platform] if platform in ('instagram', 'facebook') else '自然 / 未标记'
    key = tag.strip().lower().replace(' ', '_')
    for suffix in ('_ads', '-ads', '.ads'):
        if key.endswith(suffix):
            key = key[:-len(suffix)]
            break
    return SOURCE_LABELS.get(key, tag)


def environment(raw):
    # Old Meta events identify only the browser. Do not guess the phone OS.
    browser, _, system = (raw or '').lower().partition('.')
    if browser in ('ios', 'android', 'web'):
        system = browser
    return (PLATFORMS.get(browser, '其他' if browser else '未记录'),
            {'ios': 'iOS', 'android': 'Android', 'web': '其他 / Web', 'other': '其他 / Web'}.get(system, '未记录'))


def timestamp(day):
    return int(datetime.combine(day, datetime.min.time(), BJ).timestamp() * 1000)


def local(ms):
    return datetime.fromtimestamp(ms / 1000, BJ)


def display(ms):
    return local(ms).strftime('%Y-%m-%d %H:%M:%S') if ms else ''


@dataclass(frozen=True)
class Selection:
    start: date
    end: date
    unit: str
    view: str
    page: int
    source: str
    platform: str
    system: str = ''

    @classmethod
    def parse(cls, args):
        today = datetime.now(BJ).date()
        start = date.fromisoformat(args.get('start', (today - 29 * DAY).isoformat()))
        end = date.fromisoformat(args.get('end', today.isoformat()))
        unit, view = args.get('unit', 'day'), args.get('view', 'overview')
        page = int(args.get('page', '1'))
        source, platform, system = (args.get(k, '') for k in ('source', 'platform', 'system'))
        if not (date(2026, 1, 1) <= start <= end <= today and (end - start).days < 366
                and unit in UNITS and view in VIEWS and 1 <= page <= 1000000
                and len(source) <= 64 and len(platform) <= 64 and system in ('', 'iOS', 'Android', '其他 / Web', '未记录')):
            raise ValueError('Invalid filters')
        return cls(start, end, unit, view, page, source_label(source) if source else '', platform, system)

    def periods(self):
        left = self.start
        while left <= self.end:
            right = left
            if self.unit == 'week':
                right = left + (6 - left.weekday()) * DAY
            if self.unit == 'month':
                right = (left.replace(day=28) + 4 * DAY).replace(day=1) - DAY
            right = min(right, self.end)
            yield left, right
            left = right + DAY


def fraction(count, total):
    return count / total if total else None


class Metric:
    def __init__(self):
        self.counts = Counter()
        self.unique = defaultdict(set)

    def event(self, row, late, followed, impression):
        key = 'offers' if impression else {'view': 'views', 'line_qr_shown': 'qr',
               'click_line': 'lineClicks', 'close_line_offer': 'closed',
               'open_payment': 'firstPayClicks', 'reopen_wallet': 'resumeClicks', 'resume_payment': 'resumeClicks',
               'wallet_browser': 'walletBrowser', 'wallet_store': 'walletStore', 'wallet_copy': 'walletCopy',
               'save_success': 'saved', 'share_success': 'shared', 'share_cancelled': 'shareCancelled',
               'share_copied': 'shareCopied', 'share_manual': 'shareManual', 'cashier_failed': 'cashierErrors',
               'share_lot': 'shares', 'save_lot': 'saves', 'open_guidance': 'guidance'}.get(row['action'])
        if key:
            self.counts[key] += 1
            if key in ('views','offers','lineClicks'):
                self.unique[key].add(row['visit'])
            if impression:
                self.counts[impression] += 1
                if row['order_id']:
                    self.unique['offerOrders'].add(row['order_id'])
                    if followed:
                        self.unique['lineOrders'].add(row['order_id'])
        if late:
            self.counts['lateEvents'] += 1

    def draw(self, row, issue):
        count = self.counts
        count['draws'] += 1
        self.unique['owners'].add(row['owner'])
        if row['visit']:
            self.unique['sessions'].add(row['visit'])
        count['clicked'] += int(row['clicked_at'] is not None)
        count['cashiers'] += row['opened']
        count['unpaid'] += int(row['status'] == 'unpaid')
        count['pending'] += int(row['status'] == 'pending')
        if issue:
            count[issue] += 1
            count['abnormal'] += int(issue != 'cancelled')
        if row['status'] == 'paid' and row['paid_at'] is not None:
            count['converted'] += 1
            count[row['delivery']] += 1
            count['attempts'] += row['attempts']
            count['retryOrders'] += int(row['attempts'] > 1)
            count['th'] += int(row['language'] == 'th')

    def receipt(self, row):
        self.counts['payments'] += 1
        self.counts['revenue'] += row['amount']
        self.unique['payers'].add(row['owner'])

    def result(self):
        c, u = self.counts, self.unique
        fields = ('views draws clicked cashiers unpaid pending converted payments ready waiting generating error '
                  'attempts retryOrders th offers returnOffers paidOffers stayedOffers reopenedOffers otherOffers '
                  'qr lineClicks closed firstPayClicks resumeClicks walletBrowser '
                  'walletStore walletCopy cashierErrors shares saves saved shared shareCancelled shareCopied shareManual '
                  'guidance abnormal lateEvents checkErrors overdue missingWallet remoteErrors cancelled')
        return {**{key: c[key] for key in fields.split()},
                'revenue': c['revenue'] / 100, 'visits': len(u['views']), 'owners': len(u['owners']),
                'payers': len(u['payers']), 'visitDraws': len(u['sessions'] & u['views']),
                'conversion': fraction(c['converted'], c['draws']),
                'completion': fraction(c['ready'], c['converted']),
                'payClicks': c['firstPayClicks'] + c['resumeClicks'],
                'offerVisits': len(u['offers']), 'lineVisits': len(u['lineClicks']),
                'offerOrders': len(u['offerOrders']), 'lineOrders': len(u['lineOrders']),
                'lineOrderRate': fraction(len(u['lineOrders']), len(u['offerOrders'])),
                'lineRate': fraction(len(u['offers'] & u['lineClicks']), len(u['offers']))}


def issue_for(row, now):
    if row['status'] == 'paid':
        return ''
    if row['remote'] == 'unknown' or (row['remote'] in ('creating','idle') and now - row['created_at'] >= 120000):
        return 'remoteErrors'
    if row['status'] != 'pending':
        return ''
    if row['check_failed_at']:
        return 'checkErrors'
    if row['wallet_started'] and now - row['wallet_started'] >= 86400000:
        return 'overdue'
    if not row['wallet_started'] and row['closed'] != '[]':
        return 'cancelled'
    if not row['has_wallet'] and now - (row['wallet_started'] or row['clicked_at']) >= 120000:
        return 'missingWallet'
    return ''


ISSUES = {'remoteErrors':'建单待核实', 'checkErrors':'查单失败', 'overdue':'超过 24 小时待核实',
          'cancelled':'渠道已取消，可重试', 'missingWallet':'未取得收银台链接'}


def detail(row, now):
    title, grade = LOTS[row['number']]
    return {'id': row['id'][:12], 'created': display(row['created_at']), 'number': row['number'],
            'title': title, 'grade': grade, 'topic': TOPICS[row['topic']], 'price': row['amount'] / 100,
            'state': STATES[row['status']], 'clickedAt': display(row['clicked_at']), 'paidAt': display(row['paid_at']),
            'amount': row['amount'] / 100 if row['status'] == 'paid' else 0,
            'delivery': DELIVERY[row['delivery']] if row['status'] == 'paid' else '未解锁',
            'attempts': row['attempts'], 'language': {'th': '泰文', 'zh': '中文', 'en': '英文'}.get(row['language'], '未知'),
            'failure': FAILURES.get(row['failure'], ''), 'started': display(row['job_started']),
            'issue': ISSUES.get(issue_for(row, now), ''), 'verifiedAt': display(row['verified_at']),
            'checkFailedAt': display(row['check_failed_at']), 'walletAt': display(row['wallet_received_at']),
            'cancelledAt': display(row['wallet_closed_at']),
            'pendingHours': round(max(0,now-row['clicked_at'])/3600000,2) if row['status']=='pending' else None}


def group_metrics(items):
    return sorted(({'name': name, **m.result()} for name, m in items.items()),
                  key=lambda r: (-r['draws'], -r['visits'], r['name']))


def query(db, f, export=False, stream=False):
    """One SQLite snapshot. No question, report, payment link or auth material leaves the worker."""
    db.row_factory = sqlite3.Row
    start, stop = timestamp(f.start), timestamp(f.end + DAY)
    now = int(datetime.now(BJ).timestamp() * 1000)
    total = Metric()
    periods, calendar = [], {}
    for left, right in f.periods():
        m = Metric()
        periods.append((left.isoformat(), right.isoformat(), m))
        for i in range((right - left).days + 1):
            calendar[left + i * DAY] = m
    sources, platforms, systems, topics, grades = (defaultdict(Metric) for _ in range(5))
    by_lot = {n: Metric() for n in LOTS}
    event_counts, event_people = Counter(), defaultdict(set)
    attributes = {}
    source_options, platform_options, system_options = set(), set(), set()

    def first_touch(visit):
        if visit not in attributes:
            first = db.execute('''SELECT source,platform FROM activities WHERE visit=?
                ORDER BY received_at,rowid LIMIT 1''', (visit,)).fetchone() if visit else None
            attributes[visit] = (first['source'], first['platform']) if first else (None, None)
        return attributes[visit]

    def dimensions(row, event=False):
        legacy = not event and row['entry_source'] is None and row['attributed_at'] is None
        if event or legacy:
            tag, entry = first_touch(row['visit'])
        else:
            tag, entry = row['entry_source'], row['entry_platform']
        source = '未归因' if tag is None else source_label(tag, (entry or '').partition('.')[0])
        actual = row['platform'] if event else row['draw_platform']
        if legacy and not actual:
            actual = entry
        return source, *environment(actual), environment(entry)[0]

    def matches(dims):
        src, platform, system, _ = dims
        return (not f.source or f.source == src) and (not f.platform or f.platform == platform) and (
            not f.system or f.system == system)

    def targets(dims, when):
        src, platform, system, _ = dims
        source_options.add(src)
        platform_options.add(platform)
        system_options.add(system)
        if not matches(dims):
            return ()
        return total, calendar[local(when).date()], sources[src], platforms[platform], systems[system]

    # Accept delayed uploads for up to 24 h. Clock skew outside that window uses server time.
    def event_time(r):
        return r['occurred_at'] if 0 <= r['received_at'] - r['occurred_at'] <= 86400000 else r['received_at']

    for r in db.execute('''SELECT visit,action,page,order_id,platform,occurred_at,received_at FROM activities
                          WHERE received_at >= ? AND received_at < ?''', (start, stop + 86400000)):
        when = event_time(r)
        if not start <= when < stop:
            continue
        cells = targets(dimensions(r, True), when)
        if not cells:
            continue
        late = local(when).date() != local(r['received_at']).date()
        followed = False
        impression = line_impression(r['action'], r['page'])
        if impression and r['order_id']:
            clicks = db.execute("""SELECT occurred_at,received_at FROM activities WHERE order_id=? AND visit=?
                AND action='click_line' AND received_at BETWEEN ? AND ?""",
                (r['order_id'], r['visit'], when, when + 2 * 86400000))
            followed = any(when <= event_time(click) < when + 86400000 for click in clicks)
        for metric in cells:
            metric.event(r, late, followed, impression)
        key = (r['page'], r['action'])
        event_counts[key] += 1
        event_people[key].add(r['visit'])

    columns = '''id, owner, visit, number, topic, status, delivery, amount, language, attempts, failure,
                 created_at, clicked_at, paid_at, job_started, remote, entry_source, entry_platform, draw_platform, attributed_at,
                 wallet_started, wallet_received_at, wallet_closed_at, verified_at, check_failed_at, closed,
                 (wallet IS NOT NULL) AS has_wallet,
                 (wallet_received_at IS NOT NULL OR wallet IS NOT NULL) AS opened'''
    draws_sql = f"""SELECT {columns} FROM orders WHERE currency='THB'
                    AND created_at >= ? AND created_at < ? ORDER BY created_at DESC, id"""
    paid_sql = f"""SELECT {columns} FROM orders WHERE currency='THB' AND status='paid'
                    AND paid_at >= ? AND paid_at < ? ORDER BY paid_at DESC, id"""

    def attributed_detail(row, dims):
        src, platform, system, first = dims
        return {**detail(row, now), 'source': src, 'platform': platform, 'system': system, 'entryPlatform': first}

    def order_rows(sql):
        for row in db.execute(sql, (start, stop)):
            dims = dimensions(row)
            if matches(dims) and (f.view != 'reports' or row['status'] == 'paid'):
                yield attributed_detail(row, dims)

    records = []
    alerts = []
    count = 0
    for r in db.execute(draws_sql, (start, stop)):
        dims = dimensions(r)
        cells = targets(dims, r['created_at'])
        if not cells:
            continue
        _, grade = LOTS[r['number']]
        issue = issue_for(r, now)
        if f.view == 'orders' and not export and issue and issue != 'cancelled' and len(alerts) < 20:
            alerts.append(attributed_detail(r, dims))
        for metric in (*cells, by_lot[r['number']], grades[grade], topics[TOPICS[r['topic']]]):
            metric.draw(r, issue)
        if f.view == 'reports' and r['status'] != 'paid':
            continue
        count += 1
        if not stream and (export or ((f.page - 1) * PAGE_SIZE < count <= f.page * PAGE_SIZE and f.view in ('orders', 'reports'))):
            records.append(attributed_detail(r, dims))
    receipts = []
    for r in db.execute(paid_sql, (start, stop)):
        dims = dimensions(r)
        cells = targets(dims, r['paid_at'])
        if not cells:
            continue
        for metric in cells:
            metric.receipt(r)
        if export and not stream:
            receipts.append(attributed_detail(r, dims))
    if stream:
        records, receipts = order_rows(draws_sql), order_rows(paid_sql)
    lot_counts = []
    for n, metric in by_lot.items():
        title, grade = LOTS[n]
        result = metric.result()
        lot_counts.append({'number': n, 'title': title, 'grade': grade,
                           **{k: result[k] for k in ('draws', 'clicked', 'converted', 'ready', 'conversion')}})
    lot_counts.sort(key=lambda r: (-r['draws'], r['number']))
    if f.source:
        source_options.add(f.source)
    return {'summary': total.result(),
            'periods': [{'start': a, 'end': b, **m.result()} for a, b, m in periods],
            'unit': f.unit, 'start': str(f.start), 'end': str(f.end), 'view': f.view,
            'sources': group_metrics(sources), 'platforms': group_metrics(platforms), 'systems': group_metrics(systems),
            'topics': group_metrics(topics), 'grades': group_metrics(grades), 'lots': lot_counts,
            'events': [{'page': key[0], 'action': key[1], 'count': c, 'visits': len(event_people[key])}
                       for key, c in event_counts.most_common()],
            'sourceOptions': [*DEFAULT_SOURCES, *sorted(source_options.difference(DEFAULT_SOURCES))],
            'platformOptions': sorted(platform_options | ({f.platform} if f.platform else set())),
            'systemOptions': sorted(system_options | {'iOS', 'Android', '其他 / Web', '未记录'}),
            'records': records, 'alerts': alerts, 'receipts': receipts, 'count': count, 'pageSize': PAGE_SIZE,
            'generated': datetime.now(BJ).strftime('%Y-%m-%d %H:%M:%S')}


@contextmanager
def snapshot(path):
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=4)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        yield db
    finally:
        db.close()


def read_database(path, filters, export=False):
    with snapshot(path) as db:
        return query(db, filters, export)
