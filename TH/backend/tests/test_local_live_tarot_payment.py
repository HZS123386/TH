"""Real local mode keeps the production checkout contract without contacting it in tests."""
from collections import Counter
from dataclasses import replace
import json
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.config import Settings
from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER
from backend.app.main import create_app
from backend.app.tarot_readings import TarotReadings
from backend.tests.test_sunlands_checkout import save_tarot_preview, sunlands_order_only
from backend.tests.test_life_reports import sunlands_phone_response as phone_response_fixture


def live_settings(url):
    return Settings(database_url=url,tarot_local_payment_live=True,tarot_checkout_enabled=True,
                    tarot_prepare_enabled=True,sunlands_order_only=True,
                    sunlands_app_key='fixture_live_app',sunlands_app_secret='fixture-live-secret',
                    sunlands_order_mobile='13000000000',sunlands_province_id='4',
                    tarot_sunlands_return_url='http://127.0.0.1:8000/tarot/')


@pytest.mark.parametrize('url',[
    'postgresql://u@server/fate_test_tarot_live',
    'postgresql://u@127.0.0.1/fate_test_tarot_local',
    'postgresql://u@127.0.0.1/fate',
    'postgresql://u@127.0.0.1/fate_test_tarot_live?hostaddr=43.152.247.82',
    'postgresql://u@127.0.0.1/fate_test_tarot_live?service=production',
])
def test_live_local_mode_requires_its_dedicated_local_database(url):
    with pytest.raises(RuntimeError,match='local'):
        live_settings(url)


@pytest.mark.parametrize('change',[
    {'app_env':'production'}, {'tarot_payment_test_mode':True},
    {'sunlands_app_secret':'local-payment-test-only'}, {'sunlands_app_key':'local_payment_test'},
    {'sunlands_base_url':'https://api-test.sunlands.com'},
    {'tarot_sunlands_return_url':'https://fatehoro.top/tarot/'},
    {'tarot_meta_capi_access_token':'fixture-ad-token'}, {'admin_natal_database_url':'postgresql://remote/fate'},
])
def test_live_local_mode_rejects_unsafe_profiles(postgres_url,change):
    with pytest.raises(RuntimeError,match='local'):
        replace(live_settings(postgres_url),**change)


@pytest.mark.parametrize(('name','value'),[('PGHOSTADDR','43.152.247.82'),('PGSERVICE','production')])
def test_live_local_mode_rejects_environment_routing(postgres_url,monkeypatch,name,value):
    monkeypatch.setenv(name,value)
    with pytest.raises(RuntimeError,match='local'):
        live_settings(postgres_url)


LAN_ORIGIN = 'https://172.16.55.1:8443'
LAN_PASSWORD = 'offline-fixture-only'
WALLETS = ['FM_ANTOM_TRUEMONEY', 'FM_ANTOM_LINEPAY']


def lan_settings(url, **changes):
    options = dict(tarot_live_lan_interface='172.16.55.1/22', tarot_live_lan_password=LAN_PASSWORD,
                   tarot_sunlands_return_url=LAN_ORIGIN + '/tarot/', tarot_line_pay_enabled=True, tarot_prepare_enabled=False)
    return replace(live_settings(url), **(options | changes))


@pytest.mark.parametrize('change', [
    {'tarot_sunlands_return_url': 'http://172.16.55.1:8443/tarot/'},
    {'tarot_sunlands_return_url': 'https://172.16.55.2:8443/tarot/'},
    {'tarot_live_lan_interface': '172.16.55.1/0'},
    {'tarot_live_lan_password': ''}, {'tarot_local_payment_live': False},
    {'tarot_live_lan_password': 'short'}, {'tarot_checkout_enabled': False},
])
def test_lan_requires_protected_private_https(change):
    with pytest.raises(RuntimeError):
        lan_settings('postgresql://u@127.0.0.1/fate_test_tarot_live', **change)


@pytest.mark.parametrize('prepare,links,line', [(True,True,False), (True,False,False),
                                               (True,True,True), (False,True,False)])
def test_lan_payment_options_follow_live_profile(postgres_url, prepare, links, line):
    app = create_app(lan_settings(postgres_url, tarot_prepare_enabled=prepare, tarot_line_pay_enabled=line,
                                  tarot_local_live_wallet_links=links))
    with TestClient(app, base_url=LAN_ORIGIN, client=('172.16.54.4', 3000)) as http:
        result = http.get('/api/tarot/payment?report_id=MIRA-LAN-OPTIONS', auth=('tarot', LAN_PASSWORD))
        assert result.status_code == 200
        options = result.json()
        assert options['enabled'] and options['local_live_mode'] and 'test_mode' not in options
        assert options['methods'] == (WALLETS if line else WALLETS[:1])
        assert options.get('prepare_enabled', False) is prepare
        assert options.get('wallet_prefetch_enabled', False) is (prepare and links and not line)


def test_protected_lan_scope(postgres_url):
    app = create_app(lan_settings(postgres_url))
    path = '/api/tarot/payment'
    auth = ('tarot', LAN_PASSWORD)
    with TestClient(app, base_url=LAN_ORIGIN, client=('172.16.54.4', 3000)) as http:
        assert http.get(path).status_code == 401
        assert http.get(path, auth=('tarot', 'wrong')).status_code == 401
        assert http.get('/admin/', auth=auth).status_code == 404
        assert http.get('/api/config', auth=auth).status_code == 404
        assert http.get(path, headers={'Host': 'localhost'}, auth=auth).status_code == 403
        assert http.post(path, auth=auth, json={}).status_code == 403
        assert http.post(path, auth=auth, headers={'Origin': 'https://other.example'}, json={}).status_code == 403
    with TestClient(app, base_url=LAN_ORIGIN, client=('172.16.56.1', 3000)) as http:
        assert http.get(path, auth=auth, headers={'X-Forwarded-For': '172.16.55.2'}).status_code == 403


@pytest.mark.parametrize('lost_response,wallet', [(False,None), (True,None), *[(False,w) for w in WALLETS]])
def test_live_local_checkout_uses_real_client_and_existing_verification(postgres_url,monkeypatch,lost_response,wallet):
    settings=live_settings(postgres_url)
    if wallet:
        settings=lan_settings(postgres_url)
    monkeypatch.setattr(TarotReadings,'enabled',property(lambda _:True))
    monkeypatch.setattr(TarotReadings,'queue_checkout',lambda *_args,**_kwargs:None)
    async def forbidden_recovery(*_):
        pytest.fail('Local live mode cannot recover historical tasks')
    monkeypatch.setattr(TarotReadings,'recover_checkout_jobs',forbidden_recovery)
    monkeypatch.setattr(TarotReadings,'recover_formal_jobs',forbidden_recovery)
    app=create_app(settings)
    payments=app.state.life_reports.card_payments
    assert settings.tarot_local_payment_isolated is True
    assert payments.local_test is None
    async def inspect_transport():
        async with payments.sunlands_gateway() as gateway:
            assert not isinstance(gateway._transport,httpx.MockTransport)
    import asyncio
    asyncio.run(inspect_transport())
    assert payments._wallet_redirect('http://127.0.0.1:8000/api/tarot/payment/test-wallet/'+'a'*32) is None
    assert payments._wallet_redirect('https://wallet.example.test/live-checkout')=='https://wallet.example.test/live-checkout'
    calls=Counter()
    state={'paid':False}
    phone_response=json.loads(phone_response_fixture.__wrapped__())
    phone_response['data']['orderDetails'][0]['itemNo']='193261216001601'
    number='OFFLINE_PHONE_ORDER_001'
    def gateway(request):
        calls[request.url.path]+=1
        if request.url.path==SUNLANDS_CREATE_ORDER:
            form=parse_qs(request.content.decode())
            assert form['itemNo']==['193261216001601'] and form['itemTitle']==['FATE-T32']
            assert form['itemPrice']==form['totalAmount']==['32.00']
            if wallet:
                page = urlsplit(form['returnUrl'][0])
                assert page._replace(query='',fragment='').geturl()==LAN_ORIGIN+'/tarot/'
            return httpx.Response(200,json=phone_response)
        if request.method=='HEAD':
            return httpx.Response(302,headers={'Location':'https://epay.sunlands.com/epay-h5/index.html?orderNumber='+number+'&sign=fixture'})
        if request.url.path==SUNLANDS_LOAD_CHECKOUT:
            return httpx.Response(200,json={'code':'1','data':{'orderNumber':number,'currency':'THB',
                'totalAmount':'32.00','waitPaidAmount':'32.00','paymentStatus':'UNPAID',
                'payBankList':[{'payMethodCode':w,'payMaxLimitAmount':'32.00'} for w in WALLETS]}})
        if request.url.path==SUNLANDS_PAY_SINGLE:
            submitted = parse_qs(request.content.decode())
            assert submitted['payAmountInput']==['32.00']
            assert submitted['payMethodCode']==[wallet or WALLETS[0]]
            if lost_response:
                raise httpx.ReadTimeout('Synthetic lost response',request=request)
            return httpx.Response(200,json={'code':'1','data':{'orderNumber':number,'actionType':'REDIRECT','payMethodCode':wallet or WALLETS[0],
                'payUrl':'https://wallet.example.test/live-checkout'}})
        assert request.url.path==SUNLANDS_QUERY_ORDER
        assert json.loads(parse_qs(request.content.decode())['orderSerialNos'][0])==[number]
        status='PAID' if state['paid'] else 'UNPAID'
        return httpx.Response(200,json={'retCode':'0','data':[{'orderSerialNo':number,'stuId':12345,
            'channelCode':settings.sunlands_app_key,'currency':'THB','orderType':'NORMAL','orderStatus':status,
            'totalAmount':'32.00','paidAmount':'32.00' if state['paid'] else '0.00','unpaidAmount':'0.00' if state['paid'] else '32.00',
            'orderDetails':[{'itemNo':'193261216001601','subOrderSerialNo':number+'_1','subOrderStatus':status,
                'totalAmount':'32.00','payInfo':{'currency':'THB','totalAmount':'32.00','paidAmount':'32.00' if state['paid'] else '0.00'}}]}]})
    sunlands_order_only(app,monkeypatch,gateway)
    form={'report_id':'MIRA-LIVE-FIXTURE','request_key':'c'*32,'language':'zh','topic':'general',
          'question':'Synthetic local live test','spread_id':'single','cards':[{'id':0,'reversed':False}]}
    save_tarot_preview(app,settings,form)
    origin = LAN_ORIGIN if wallet else 'http://127.0.0.1:8000'
    with TestClient(app,base_url=origin,client=('172.16.54.4' if wallet else '127.0.0.1',3000)) as http:
        if wallet:
            http.auth=('tarot',LAN_PASSWORD)
            http.headers['Origin']=origin
        assert app.state.life_reports.dispatcher is None
        options=http.get('/api/tarot/payment?report_id='+form['report_id']).json()
        assert options['enabled'] and options['amount']==3200 and options['local_live_mode'] is True
        assert 'test_mode' not in options
        assert http.get('/api/tarot/payment/test-wallet/'+'a'*32).status_code==404
        assert http.get('/api/tarot/payment',headers={'Host':'public.example'}).status_code==403
        prepared=http.post('/api/tarot/payment/prepare',json=form)
        if wallet:
            assert options['methods']==WALLETS and 'prepare_enabled' not in options
            assert prepared.status_code==404 and not calls
            form={**form,'method':wallet}
        else:
            assert prepared.status_code==200,prepared.text
            assert calls[SUNLANDS_CREATE_ORDER]==1 and calls[SUNLANDS_PAY_SINGLE]==0
            payments._checkout_quotes={key:(0,quote) for key,(_,quote) in payments._checkout_quotes.items()}
            refreshed=http.post('/api/tarot/payment/prepare',json=form)
            assert refreshed.status_code==200 and refreshed.json()['order_reference']==prepared.json()['order_reference']
            assert calls[SUNLANDS_CREATE_ORDER]==1 and calls[SUNLANDS_LOAD_CHECKOUT]==2
        launch=http.post('/api/tarot/payment',json={**form,'expected_amount':3300})
        assert launch.status_code==200,launch.text
        assert launch.json()['amount']==3200 and calls[SUNLANDS_PAY_SINGLE]==1
        assert launch.json().get('redirect_url')== (None if lost_response else 'https://wallet.example.test/live-checkout')
        repeated=http.post('/api/tarot/payment',json=form)
        assert repeated.status_code==200 and calls[SUNLANDS_PAY_SINGLE]==1
        assert calls[SUNLANDS_CREATE_ORDER]==1
        before=http.post('/api/tarot/payment/status?check=true',json={'report_id':form['report_id'],'request_key':form['request_key']})
        assert before.status_code==200 and before.json()['state']!='paid'
        state['paid']=True
        verified=http.post('/api/tarot/payment/status?check=true',json={'report_id':form['report_id'],'request_key':form['request_key']})
        assert verified.status_code==200 and verified.json()['state']=='paid',verified.text
        assert 'purchase_event' not in verified.json()
        row=payments.order_for(None,tarot_receipt_hash=payments.store.hash(form['request_key']))
        assert payments.verified_sunlands_order(row)
