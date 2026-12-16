"""Fateastra operating metrics. All dates and boundaries use Beijing time."""
from collections import Counter, defaultdict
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
    'Instagram（INS）': ('instagram', 'ins', 'ig', 'instagram.com'),
    'Facebook（FB）': ('facebook', 'fb', 'facebook.com'),
    'LINE': ('line', 'line.me'),
    'TikTok': ('tiktok', 'tt', 'tik_tok'),
    'Google': ('google', 'googleads', 'adwords'),
    'YouTube': ('youtube', 'yt', 'youtu.be'),
}
SOURCE_LABELS = {tag: name for name, tags in CHANNELS.items() for tag in tags}
DEFAULT_SOURCES = (*CHANNELS, '自然 / 未标记', '未归因')
PAGE_SIZE = 20


def source_label(tag, platform=''):
    """Keep custom UTMs intact. Only an untagged visit may inherit its Meta browser."""
    if not tag:
        return SOURCE_LABELS[platform] if platform in ('instagram', 'facebook') else '自然 / 未标记'
    key = tag.lower()
    for suffix in ('_ads', '-ads', '.ads'):
        if key.endswith(suffix):
            key = key[:-len(suffix)]
            break
    return SOURCE_LABELS.get(key, tag)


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

    @classmethod
    def parse(cls, args):
        today = datetime.now(BJ).date()
        start = date.fromisoformat(args.get('start', (today - 29 * DAY).isoformat()))
        end = date.fromisoformat(args.get('end', today.isoformat()))
        unit, view = args.get('unit', 'day'), args.get('view', 'overview')
        page = int(args.get('page', '1'))
        source, platform = (args.get(k, '') for k in ('source', 'platform'))
        if not (date(2026, 1, 1) <= start <= end <= today and (end - start).days < 366
                and unit in UNITS and view in VIEWS and 1 <= page <= 1000000
                and len(source) <= 64 and len(platform) <= 64):
            raise ValueError('Invalid filters')
        return cls(start, end, unit, view, page, source_label(source) if source else '', platform)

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

    def event(self, row):
        key = {'view': 'views', 'line_offer_shown': 'offers', 'line_qr_shown': 'qr',
               'click_line': 'lineClicks', 'close_line_offer': 'closed',
               'open_payment': 'payClicks', 'cashier_failed': 'cashierErrors',
               'share_lot': 'shares', 'save_lot': 'saves', 'open_guidance': 'guidance'}.get(row['action'])
        if key:
            self.counts[key] += 1
            self.unique[key].add(row['visit'])

    def draw(self, row):
        count = self.counts
        count['draws'] += 1
        self.unique['owners'].add(row['owner'])
        if row['visit']:
            self.unique['sessions'].add(row['visit'])
        count['clicked'] += int(row['clicked_at'] is not None)
        count['cashiers'] += row['opened']
        count['unpaid'] += int(row['status'] == 'unpaid')
        count['pending'] += int(row['status'] == 'pending')
        count['abnormal'] += int(row['remote'] == 'unknown')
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
                  'attempts retryOrders th offers qr lineClicks closed payClicks cashierErrors shares saves guidance abnormal')
        return {**{key: c[key] for key in fields.split()},
                'revenue': c['revenue'] / 100, 'visits': len(u['views']), 'owners': len(u['owners']),
                'payers': len(u['payers']), 'visitDraws': len(u['sessions'] & u['views']),
                'conversion': fraction(c['converted'], c['draws']),
                'completion': fraction(c['ready'], c['converted']),
                'offerVisits': len(u['offers']), 'lineVisits': len(u['lineClicks']),
                'lineRate': fraction(len(u['offers'] & u['lineClicks']), len(u['offers']))}


def detail(row):
    title, grade = LOTS[row['number']]
    return {'id': row['id'][:12], 'created': display(row['created_at']), 'number': row['number'],
            'title': title, 'grade': grade, 'topic': TOPICS[row['topic']], 'price': row['amount'] / 100,
            'state': STATES[row['status']], 'clickedAt': display(row['clicked_at']), 'paidAt': display(row['paid_at']),
            'amount': row['amount'] / 100 if row['status'] == 'paid' else 0,
            'delivery': DELIVERY[row['delivery']] if row['status'] == 'paid' else '未解锁',
            'attempts': row['attempts'], 'language': '泰文' if row['language'] == 'th' else '中文',
            'failure': FAILURES.get(row['failure'], ''), 'started': display(row['job_started'])}


def group_metrics(items):
    return sorted(({'name': name, **m.result()} for name, m in items.items()),
                  key=lambda r: (-r['draws'], -r['visits'], r['name']))


def query(db, f, export=False):
    """One SQLite snapshot. No question, report, payment link or auth material leaves the worker."""
    db.row_factory = sqlite3.Row
    start, stop = timestamp(f.start), timestamp(f.end + DAY)
    total = Metric()
    periods, calendar = [], {}
    for left, right in f.periods():
        m = Metric()
        periods.append((left.isoformat(), right.isoformat(), m))
        for i in range((right - left).days + 1):
            calendar[left + i * DAY] = m
    sources, platforms, topics, grades = (defaultdict(Metric) for _ in range(4))
    by_lot = {n: Metric() for n in LOTS}
    event_counts, event_people = Counter(), defaultdict(set)
    attributes = {}
    source_options, platform_options = set(), set()
    unattributed = ('未归因', '未记录')
    # Attribution is fixed to the first observable event of each session.
    for r in db.execute('SELECT visit,source,platform FROM activities WHERE received_at < ? ORDER BY received_at, rowid', (stop,)):
        if r['visit'] not in attributes:
            platform = r['platform'].lower()
            attributes[r['visit']] = (source_label(r['source'], platform), PLATFORMS.get(platform, '其他'))

    def targets(row, when):
        src, platform = attributes.get(row['visit'], unattributed)
        source_options.add(src)
        platform_options.add(platform)
        if (f.source and f.source != src) or (f.platform and f.platform != platform):
            return ()
        return total, calendar[local(when).date()], sources[src], platforms[platform]

    for r in db.execute('''SELECT visit,action,page,received_at FROM activities
                          WHERE received_at >= ? AND received_at < ?''', (start, stop)):
        cells = targets(r, r['received_at'])
        if not cells:
            continue
        for metric in cells:
            metric.event(r)
        key = (r['page'], r['action'])
        event_counts[key] += 1
        event_people[key].add(r['visit'])

    def attributed_detail(row):
        source, platform = attributes.get(row['visit'], unattributed)
        return {**detail(row), 'source': source, 'platform': platform}

    records = []
    count = 0
    columns = '''id, owner, visit, number, topic, status, delivery, amount, language, attempts, failure,
                 created_at, clicked_at, paid_at, job_started, remote,
                 (wallet IS NOT NULL OR closed != '[]' OR status='paid') AS opened'''
    for r in db.execute(f'''SELECT {columns} FROM orders WHERE currency='THB'
                           AND created_at >= ? AND created_at < ? ORDER BY created_at DESC, id''', (start, stop)):
        cells = targets(r, r['created_at'])
        if not cells:
            continue
        _, grade = LOTS[r['number']]
        for metric in (*cells, by_lot[r['number']], grades[grade], topics[TOPICS[r['topic']]]):
            metric.draw(r)
        if f.view == 'reports' and r['status'] != 'paid':
            continue
        count += 1
        if export or ((f.page - 1) * PAGE_SIZE < count <= f.page * PAGE_SIZE and f.view in ('orders', 'reports')):
            records.append(attributed_detail(r))
    receipts = []
    for r in db.execute(f'''SELECT {columns} FROM orders WHERE currency='THB' AND status='paid'
                           AND paid_at >= ? AND paid_at < ? ORDER BY paid_at DESC, id''', (start, stop)):
        cells = targets(r, r['paid_at'])
        if not cells:
            continue
        for metric in cells:
            metric.receipt(r)
        if export:
            receipts.append(attributed_detail(r))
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
            'sources': group_metrics(sources), 'platforms': group_metrics(platforms),
            'topics': group_metrics(topics), 'grades': group_metrics(grades), 'lots': lot_counts,
            'events': [{'page': key[0], 'action': key[1], 'count': c, 'visits': len(event_people[key])}
                       for key, c in event_counts.most_common()],
            'sourceOptions': [*DEFAULT_SOURCES, *sorted(source_options.difference(DEFAULT_SOURCES))],
            'platformOptions': sorted(platform_options | ({f.platform} if f.platform else set())),
            'records': records, 'receipts': receipts, 'count': count, 'pageSize': PAGE_SIZE,
            'generated': datetime.now(BJ).strftime('%Y-%m-%d %H:%M:%S')}


def read_database(path, filters, export=False):
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=4)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        return query(db, filters, export)
    finally:
        db.close()
