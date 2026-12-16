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
from statistics_lots import BJ, Selection, read_database
from workbook import workbook
import lot_admin


def stamp(s):
    return int(datetime.fromisoformat(s).replace(tzinfo=BJ).timestamp()*1000)


def example(db):
    code = (ROOT / 'server' / 'orders.ts').read_text(encoding='utf8')
    db.executescript(code[code.index('CREATE TABLE IF NOT EXISTS orders'):code.index('CREATE INDEX IF NOT EXISTS activity_time')])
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
    assert (a['clicked'],a['cashiers'],a['payments'],a['revenue']) == (2,2,1,32)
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
    assert len(b.sheetnames) == 11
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
