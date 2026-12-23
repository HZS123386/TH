from hashlib import scrypt
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
from threading import Thread
import time

import openpyxl
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import worker
from sessions import Sessions, COOKIE
from test_lots import example


def verifier():
    salt = bytes(range(16))
    digest = scrypt(b'fixture-only', salt=salt, n=2**15, r=8, p=3, maxmem=67108864)
    return 'scrypt-v1$' + salt.hex() + '$' + digest.hex()


@pytest.fixture
def request_admin(monkeypatch, tmp_path):
    db = tmp_path / 'test.sqlite'
    with sqlite3.connect(db) as conn:
        example(conn)
        conn.execute("INSERT INTO line_claim_codes(order_id,code) VALUES(?,?)", ('1'*32,'C58291436'))
    conn.close()
    monkeypatch.setattr(worker,'database',lambda:db)
    with ThreadingHTTPServer(('127.0.0.1',0),worker.Handler) as server:
        server.sessions = Sessions('test-user',verifier())
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def send(endpoint, data=None, session='', host=worker.HOST, origin='https://'+worker.HOST, site='same-origin'):
            headers = {'Host':host,'Sec-Fetch-Site':site,'Cookie':session,'Content-Type':'application/json'}
            if origin:
                headers['Origin'] = origin
            c = HTTPConnection(*server.server_address,timeout=6)
            try:
                path = endpoint if endpoint.startswith('/') else worker.BASE + endpoint
                c.request('GET' if data is None else 'POST',path,
                          None if data is None else json.dumps(data),headers)
                r = c.getresponse()
                return r.status, r.headers, r.read()
            finally:
                c.close()
        try:
            yield send, server.sessions
        finally:
            server.shutdown()
            thread.join()


LOGIN = {'username':'test-user','password':'fixture-only'}


def test_independent_admin_boundary(request_admin):
    send, auth = request_admin
    assert send('lots/claim', {'code':'C58291436'})[0] == 401
    for endpoint in ('session','lots/stats','lots/export'):
        status, headers, _ = send(endpoint,session='fate_session=irrelevant')
        assert status == 401 and 'no-store' in headers['Cache-Control']
    for endpoint in ('/stats','/export','lots/other'):
        assert send(endpoint)[0] == 404
    assert send('login', LOGIN, origin='https://fatehoro.top')[0] == 403
    assert send('login', LOGIN, host='fatehoro.top')[0] == 403
    assert send('login', LOGIN, origin=None)[0] == 403
    assert send('login', LOGIN, site='cross-site')[0] == 403
    assert send('login', dict(LOGIN,username='support'))[0] == 401
    assert send('login', dict(LOGIN,password='incorrect'))[0] == 401
    status, headers, data = send('login', LOGIN)
    assert status == 200 and json.loads(data) == {'username':'test-user'}
    value = headers['Set-Cookie']
    assert value.startswith(COOKIE + '=') and all(k in value for k in
        ('HttpOnly','Secure','SameSite=Strict','Path=/','Max-Age=28800'))
    assert 'Domain=' not in value
    token = value.split(';')[0]
    assert send('session',session=token)[0] == 200
    status, _, result = send('lots/claim', {'code':' c58291436 '}, session=token)
    assert status == 200
    row = json.loads(result)
    assert row['order'] == '1'*12 and row['amount'] == 32 and row['number'] == 2
    assert set(row) == {'order','number','title','paidAt','amount'}
    assert send('lots/claim', {'code':'C00000001'}, session=token)[0] == 404
    assert send('lots/claim', {'code':'C123'}, session=token)[0] == 422
    assert send('lots/claim', {'code':'C58291436'}, session=token, site='cross-site')[0] == 403
    assert send('lots/stats',session=token,site='cross-site')[0] == 403
    assert send('lots/stats',session=token,origin='https://fatehoro.top')[0] == 403
    assert send('lots/stats?unit=day&unit=week',session=token)[0] == 422
    for unit in ('day','week','month'):
        params = '?view=orders&start=2026-01-31&end=2026-02-02&unit='+unit
        status, _, data = send('lots/stats'+params,session=token)
        assert status == 200 and json.loads(data)['summary']['draws']
        status, headers, data = send('lots/export'+params,session=token)
        assert status == 200 and 'spreadsheetml.sheet' in headers['Content-Type']
        assert openpyxl.load_workbook(BytesIO(data)).sheetnames
    assert send('logout',{},session=token)[0] == 200
    assert send('session',session=token)[0] == 401
    assert not auth.active


def test_expiry_and_rate_limits(request_admin):
    send, auth = request_admin
    _, headers, _ = send('login',LOGIN)
    token = headers['Set-Cookie'].split(';')[0]
    for key in auth.active:
        auth.active[key] = time.monotonic()-1
    assert send('lots/export',session=token)[0] == 401
    for _ in range(6):
        auth.attempts.append((time.monotonic(),''))
    assert send('login', LOGIN)[0] == 429
    with pytest.raises(ValueError):
        Sessions('test-user','not-a-verifier')
