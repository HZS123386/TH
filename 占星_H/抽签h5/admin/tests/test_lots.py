from datetime import datetime
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
import openpyxl
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'admin' / sub) for sub in ('backend', 'integration')]
from statistics_lots import BJ, Selection, read_database, snapshot, query
from workbook import workbook
import lot_admin


def stamp(s):
    return int(datetime.fromisoformat(s).replace(tzinfo=BJ).timestamp()*1000)


def example(db):
    code = (ROOT / 'server' / 'orders.ts').read_text(encoding='utf8')
    db.executescript(code[code.index('CREATE TABLE IF NOT EXISTS orders'):code.index('`);',code.index('CREATE INDEX IF NOT EXISTS activity_time'))])
    t = stamp('2026-02-01 23:59:59')
    for i, (visit, action) in enumerate([('a','view'),('a','view'),('a','line_offer_shown'),('a','line_qr_shown'),
                                           ('a','click_line'),('a','click_line'),('b','view')]):
        db.execute('INSERT INTO activities VALUES(?,?,?,?,NULL,?,?,?,?,?)',
                   (str(i),visit,'home',action,t+i,t+i,'instagram' if visit=='a' else 'ios','ig' if visit=='a' else '', 'test'))
    for i, (visit, created, state, paid, progress) in enumerate([
        ('z', stamp('2026-01-31 12:00'), 'paid', t-3, 'ready'),
        ('a', t, 'paid', t+1000, 'ready'),
        ('a', t+10, 'pending', None, 'waiting'),
        ('b', t+999, 'unpaid', None, 'waiting'),
        ('c', t+1000, 'paid', t+1010, 'error'),
        ('e', stamp('2026-02-03 00:00'), 'unpaid', None, 'waiting'),
    ]):
        db.execute("""INSERT INTO orders(id,owner,visit,number,language,topic,amount,created_at,status,clicked_at,
            paid_at,delivery,attempts,question,report,wallet,failure)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (str(i)*32, 'owner-private-' + visit,visit,i+1,'th','general',3200,created,state,
             created if state!='unpaid' else None,paid,progress,2 if paid else 0,
             'secret question','secret report','secret wallet' if state=='pending' else None,'timeout' if progress=='error' else None))
    db.commit()


@pytest.fixture
def path(tmp_path):
    p = tmp_path / 'db.sqlite'
    db = sqlite3.connect(p)
    example(db)
    db.close()
    return p


def params(**over):
    return Selection.parse(dict({'start':'2026-02-01','end':'2026-02-02','unit':'week','view':'orders'}, **over))


def test_week_boundary_and_cohorts(path):
    data = read_database(path, params())
    a,b = data['periods']
    assert (a['start'],a['end'],b['start']) == ('2026-02-01','2026-02-01','2026-02-02')
    assert (a['views'], a['visits'], a['draws'], a['owners'], a['visitDraws']) == (3,2,3,2,2)
    assert (a['unpaid'],a['pending'],a['converted'],a['conversion']) == (1,1,1,1/3)
    # Only the pending order has evidence of obtaining a wallet URL in this fixture.
    assert (a['clicked'],a['cashiers'],a['payments'],a['revenue']) == (2,1,1,32)
    assert (b['draws'],b['payments'],b['revenue'],b['conversion'],b['completion']) == (1,2,64,1,0)
    assert (a['lineClicks'],a['lineVisits'],a['lineRate'],b['lineRate']) == (2,1,1,None)
    assert (data['summary']['ready'],data['summary']['error'],data['summary']['retryOrders']) == (1,1,2)
    assert len(data['lots']) == 100 and sum(x['draws'] for x in data['lots']) == 4
    assert data['records'][0]['failure'] == '请求超时'
    assert 'secret' not in json.dumps(data) and 'owner-private' not in json.dumps(data)
    assert read_database(path, params(view='reports'))['count'] == 2
    assert len(read_database(path, params(unit='month',start='2026-01-31'))['periods']) == 2


def test_source_missing_and_zero(path):
    m = read_database(path,params(platform='Instagram',source='ig'))['summary']
    assert (m['visits'],m['draws'],m['payments'],m['revenue']) == (1,2,1,32)
    assert read_database(path,params(source='未归因'))['summary']['draws'] == 1
    d = read_database(path,params(start='2026-01-01',end='2026-01-01'))
    assert d['summary']['conversion'] is None and d['summary']['draws'] == 0 and len(d['periods']) == 1


def test_source_menu_is_stable_even_on_empty_dates(path):
    menu = ['Instagram（INS）', 'Facebook（FB）', 'LINE', 'TikTok', 'Google', 'YouTube', '自然 / 未标记', '未归因']
    d = read_database(path, params(start='2026-01-01', end='2026-01-01'))
    assert d['sourceOptions'] == menu and not d['sources']
    d = read_database(path, params(source='Facebook（FB）', platform='iOS'))
    assert d['sourceOptions'] == menu and not d['records'] and d['summary']['visits'] == 0
    assert read_database(path, params(source='自然 / 未标记'))['summary']['draws'] == 1


@pytest.mark.parametrize('tag,browser,expected', [
    ('', 'instagram', 'Instagram（INS）'), ('', 'facebook', 'Facebook（FB）'),
    ('InS', 'ios', 'Instagram（INS）'), ('IG', 'facebook', 'Instagram（INS）'),
    ('fb_ads', 'instagram', 'Facebook（FB）'), ('Facebook', 'web', 'Facebook（FB）'),
    ('line', 'instagram', 'LINE'), ('TikTok', 'web', 'TikTok'), ('google-ads', 'ios', 'Google'),
    ('yt', 'web', 'YouTube'), ('Partner_1', 'facebook', 'Partner_1'),
])
def test_source_precedence_and_excel(path,tag,browser,expected):
    with sqlite3.connect(path) as db:
        db.execute("UPDATE activities SET source=?, platform=? WHERE visit='a'", (tag,browser))
    f = params(source=expected)
    data = read_database(path, f, True)
    assert data['sourceOptions'].count(expected) == 1
    assert [s['name'] for s in data['sources']] == [expected]
    assert data['summary']['visits'] == 1 and data['summary']['lineClicks'] == 2
    assert data['summary']['revenue'] == 32 and data['summary']['draws'] == 2
    b = openpyxl.load_workbook(BytesIO(workbook(data, f)))
    assert b['渠道来源']['A4'].value == expected
    assert b['出签明细']['Q4'].value == b['当期到账明细']['Q4'].value == expected
    assert expected in b['区间汇总']['A2'].value


def test_source_aliases_merge_and_custom_sources_are_preserved(path):
    with sqlite3.connect(path) as db:
        db.execute("UPDATE activities SET source='Instagram' WHERE visit='b'")
    data = read_database(path, params(source='ins'))
    assert data['sourceOptions'].count('Instagram（INS）') == 1 and 'ig' not in data['sourceOptions']
    assert len(data['sources']) == 1 and data['sources'][0]['visits'] == 2
    with sqlite3.connect(path) as db:
        db.execute("UPDATE activities SET source='Partner_A' WHERE visit='b'")
    assert read_database(path, params())['sourceOptions'][-1] == 'Partner_A'


@pytest.mark.parametrize('bad',[dict(unit='notvalid'),dict(page='0'),dict(start='2026-02-04'),dict(end='bad'),
                                dict(view='invalid'),dict(end='2999-01-01'),dict(source='a'*65)])
def test_invalid(bad):
    with pytest.raises(ValueError):
        params(**bad)


@pytest.mark.parametrize('unit', ['day','week','month'])
def test_excel(path,unit):
    f = params(unit=unit)
    d = read_database(path, f, True)
    d['records'][0]['source'] = '=FOO()'
    b = openpyxl.load_workbook(BytesIO(workbook(d,f)))
    assert len(b.sheetnames) == 12 and '设备系统' in b.sheetnames
    first = b.worksheets[0]
    assert first.title == {'day':'按日统计','week':'按周统计','month':'按月统计'}[unit]
    assert first.max_row == 3 + len(d['periods']) and first.freeze_panes == 'B4'
    assert first.cell(4,1).value == datetime(2026,2,1)
    assert b['百签分析'].max_row == 103 and b['当期到账明细'].max_row == 6
    assert b['出签明细'].cell(4,17).data_type == 's'
    assert b['区间汇总'].cell(4,16).value == 96
    assert b['区间汇总'].cell(4,13).value == .5
    assert not any('secret' in str(c.value) for s in b for row in s for c in row)


def test_paged_and_export(path):
    with sqlite3.connect(path) as db:
        for i in range(26):
            db.execute("""INSERT INTO orders(id,owner,visit,number,language,topic,amount,created_at)
                VALUES (?,?,?,1,'zh','general',3200,?)""", ('other'+str(i),'owner','a',stamp('2026-02-01 12:00')))
    assert len(read_database(path,params())['records']) == 20
    assert len(read_database(path,params(page='2'))['records']) == 10
    assert len(read_database(path,params(page='2'),True)['records']) == 30


def test_stored_source_and_draw_system_survive_purge(path):
    with sqlite3.connect(path) as db:
        db.execute("""UPDATE orders SET entry_source='FacebookAds',entry_platform='web',draw_platform='instagram.ios',
                      attributed_at=created_at WHERE visit='a'""")
        db.execute('DELETE FROM activities')
    f = params(source='fb',platform='Instagram',system='iOS')
    data = read_database(path,f)
    assert data['summary']['draws']==2 and data['summary']['payments']==1
    assert data['records'][0]['entryPlatform']=='Web' and data['records'][0]['system']=='iOS'
    assert read_database(path,params(system='Android'))['summary']['draws']==0
    with snapshot(path) as db:
        stream = query(db,f,True,stream=True)
        book = openpyxl.load_workbook(BytesIO(workbook(stream, f)))
    assert book['出签明细'].max_row==5 and book['当期到账明细'].max_row==4
    assert book['出签明细']['S4'].value=='iOS' and book['出签明细']['T4'].value=='Web'
    assert book['设备系统']['A4'].value=='iOS'


def test_event_time_payment_action_totals_and_line_cohort(path):
    t = stamp('2026-02-01 23:59:59')
    with sqlite3.connect(path) as db:
        db.execute('DELETE FROM activities')
        for i,action in enumerate(['view','open_payment','reopen_wallet','resume_payment','wallet_copy','wallet_store',
                                  'wallet_browser','share_lot','share_cancelled','save_lot','save_success',
                                  'line_offer_shown','click_line']):
            db.execute('INSERT INTO activities VALUES(?,?,?,?,?,?,?,?,?,?)',
                (str(i),'a','preview_report',action,'1'*32,t+(2000 if action=='click_line' else 0),
                 t+2500,'instagram.android','ig',''))
    data = read_database(path,params(unit='day',system='Android'))
    first, second = data['periods']
    assert (first['firstPayClicks'],first['resumeClicks'],first['payClicks'])==(1,2,3)
    assert (first['walletCopy'],first['walletStore'],first['walletBrowser'],first['lateEvents'])==(1,1,1,12)
    assert (first['shares'],first['shared'],first['shareCancelled'],first['saved'])==(1,0,1,1)
    assert first['lineOrderRate']==1 and first['lineRate']==0 and second['lineClicks']==1
    assert second['lineOrderRate'] is None and second['lineRate'] is None
    assert read_database(path,params(end='2026-02-01'))['summary']['lineOrderRate']==1
    with sqlite3.connect(path) as db:
        db.execute("UPDATE activities SET order_id='2' WHERE action='click_line'")
    assert read_database(path,params())['summary']['lineOrderRate']==0


@pytest.mark.parametrize('unit', ['day','week','month'])
def test_line_dialog_impressions_by_trigger_and_export(path, unit):
    t = stamp('2026-02-01 23:59:59')
    with sqlite3.connect(path) as db:
        db.execute('DELETE FROM activities')
        # The first two returns and the eventual payment belong to one order.
        for i, (action, page, offset) in enumerate([
            ('line_offer_return_shown', 'preview_report', 0),
            ('line_offer_return_shown', 'preview_report', 500),
            ('line_offer_paid_shown', 'full_report', 1500),
            ('line_offer_reopen_shown', 'full_report', 2000),
            ('click_line', 'full_report', 3000),
        ]):
            db.execute('INSERT INTO activities VALUES(?,?,?,?,?,?,?,?,?,?)',
                       (str(i), 'a', page, action, '1'*32, t+offset, t+5000, 'instagram.ios', 'ig', 'sale'))
        for i, (action, page) in enumerate([
            ('line_offer_shown', 'preview_report'), ('line_offer_shown', 'full_report'),
            ('line_offer_shown', 'home'), ('line_offer_stayed_shown', 'preview_report'),
        ]):
            db.execute('INSERT INTO activities VALUES(?,?,?,?,?,?,?,?,?,?)',
                       ('b'+str(i), 'b', page, action, '2'*32, t, t, 'facebook.android', 'fb', ''))

    filters = params(view='line', unit=unit)
    data = read_database(path, filters, True)
    keys = ('returnOffers', 'paidOffers', 'stayedOffers', 'reopenedOffers', 'otherOffers')
    def counts(row):
        values = tuple(row[k] for k in keys)
        assert row['offers'] == sum(values)
        return values
    assert counts(data['summary']) == (3,2,1,1,1)
    assert (data['summary']['offerOrders'],data['summary']['offerVisits'],data['summary']['lineOrders']) == (2,2,1)
    assert data['summary']['lineOrderRate'] == data['summary']['lineRate'] == .5
    if unit != 'month':
        first,second = data['periods']
        assert counts(first) == (3,1,1,0,1)
        assert counts(second) == (0,1,0,1,0)
        assert first['lineOrders'] == 1 and second['lineOrders'] == 1
    else:
        assert counts(data['periods'][0]) == (3,2,1,1,1)
    for split in ['sources','platforms','systems']:
        # Rows that only have unrelated orders can also be present in each breakdown.
        assert sum(row['offers'] for row in data[split]) == data['summary']['offers']
        assert sorted(counts(row) for row in data[split] if row['offers']) == [(1,1,1,0,1),(2,1,0,1,0)]
    filtered = read_database(path, params(view='line', source='ig', system='iOS', platform='Instagram'))
    assert counts(filtered['summary']) == (2,1,0,1,0)
    assert filtered['summary']['lineOrderRate'] == 1
    book = openpyxl.load_workbook(BytesIO(workbook(data,filters)))
    for tab,rows in [(book.worksheets[0],data['periods']), (book['区间汇总'],[data['summary']]),
                     (book['渠道来源'],data['sources']), (book['访问平台'],data['platforms']), (book['设备系统'],data['systems'])]:
        heads = {c.value:c.column for c in tab[3]}
        for idx,item in enumerate(rows,4):
            assert tab.cell(idx, heads['LINE 未支付返回弹窗次数']).value == item['returnOffers']
            assert tab.cell(idx, heads['LINE 支付成功弹窗次数']).value == item['paidOffers']


def test_payment_issues_are_distinct_and_no_inferred_cashier(path):
    with sqlite3.connect(path) as db:
        db.execute("UPDATE orders SET remote='ready'")
        db.execute("UPDATE orders SET remote='creating' WHERE status='unpaid'")
        db.execute("""UPDATE orders SET wallet=NULL,closed='["cancel"]',wallet_closed_at=created_at
                      WHERE status='pending'""")
    report = read_database(path,params())
    assert report['summary']['abnormal']==report['summary']['remoteErrors']==1
    assert report['summary']['cashiers']==0 and report['summary']['cancelled']==1
    with sqlite3.connect(path) as db:
        db.execute("UPDATE orders SET wallet_started=clicked_at,check_failed_at=clicked_at WHERE status='pending'")
    assert read_database(path,params())['summary']['checkErrors']==1
    with sqlite3.connect(path) as db:
        db.execute("UPDATE orders SET check_failed_at=NULL,wallet_received_at=clicked_at WHERE status='pending'")
    r=read_database(path,params())
    assert r['summary']['overdue']==1 and r['summary']['cashiers']==1 and r['summary']['cancelled']==0


def test_protected(monkeypatch):
    class Auth:
        def session(self, request: Request):
            if not request.headers.get('role'):
                raise HTTPException(401)
            return {'role':request.headers['role']}

        def same_origin(self, request):
            if request.headers.get('origin') == 'https://other.invalid':
                raise HTTPException(403)

    monkeypatch.setenv('ADMIN_LOTS_HOST','admin.test')
    app = FastAPI()
    app.include_router(lot_admin.routes(Auth()),prefix='/api/admin')
    transport = httpx.MockTransport(lambda req: httpx.Response(200,content=b'ok', headers={
        'Content-Type':'application/json','Content-Disposition':'attachment; filename="stats.xlsx"'}))
    with TestClient(app,base_url='https://admin.test') as client:
        monkeypatch.setattr(httpx,'HTTPTransport',lambda uds: transport)
        for endpoint in ('/stats','/export'):
            url = '/api/admin/lots' + endpoint
            assert client.get(url).status_code == 401
            assert client.get(url,headers={'role':'report_support'}).status_code == 403
            assert client.get(url,headers={'role':'admin','host':'wrong.test'}).status_code == 403
            assert client.get(url,headers={'role':'admin','origin':'https://other.invalid'}).status_code == 403
            ok = client.get(url,headers={'role':'admin'})
            assert ok.status_code == 200 and 'no-store' in ok.headers['cache-control']
            assert ('content-disposition' in ok.headers) == (endpoint=='/export')
        monkeypatch.delenv('ADMIN_LOTS_HOST')
        assert client.get(url,headers={'role':'admin'}).status_code == 403
