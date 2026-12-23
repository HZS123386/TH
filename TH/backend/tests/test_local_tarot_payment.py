"""Local payment mode uses real checkout validation and an offline wallet transport."""
from dataclasses import replace
import json
import os
from pathlib import Path
import socket
import subprocess
from threading import Thread
from time import monotonic, sleep
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
import pytest
import uvicorn

from backend.app.config import Settings
from backend.app.main import create_app
from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER
from backend.app.tarot_readings import TarotReadings
from backend.tests.postgres_fixture import mira_settings
from backend.tests.test_sunlands_checkout import save_tarot_preview


def local_settings(url):
    return Settings(database_url=url, tarot_payment_test_mode=True, tarot_checkout_enabled=True,
                    tarot_prepare_enabled=True, sunlands_order_only=True,
                    sunlands_app_secret='local-payment-test-only', sunlands_app_key='local_payment_test',
                    sunlands_order_mobile='13000000000', sunlands_province_id='4',
                    tarot_sunlands_return_url='http://127.0.0.1:8000/tarot/')


@pytest.mark.parametrize('url', [
    'postgresql://u@server/fate_test_local', 'postgresql://u@127.0.0.1/fate',
    'postgresql://u@127.0.0.1/fate_test_local?hostaddr=43.152.247.82',
    'postgresql://u@127.0.0.1/fate_test_local?service=production',
])
def test_local_payment_mode_rejects_nonisolated_database(url):
    with pytest.raises(RuntimeError, match='local'):
        local_settings(url)


def test_local_payment_mode_rejects_production_and_real_merchant_settings(postgres_url):
    settings=local_settings(postgres_url)
    for changes in [{'app_env':'production'}, {'sunlands_app_secret':'a-real-merchant-secret'},
                    {'tarot_sunlands_return_url':'https://fatehoro.top/tarot/'},
                    {'tarot_meta_capi_access_token':'real-marketing-token'}]:
        with pytest.raises(RuntimeError, match='local'):
            replace(settings, **changes)


@pytest.mark.parametrize(('name', 'value'), [('PGHOSTADDR', '43.152.247.82'), ('PGSERVICE', 'production')])
def test_local_payment_mode_rejects_ambient_libpq_routing(postgres_url, monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(RuntimeError, match='local'):
        local_settings(postgres_url)


@pytest.mark.parametrize("site,amount", [("t32", 3200), ("t59", 5900), ("mira", 3200)])
@pytest.mark.parametrize("interrupted", [False, True])
def test_early_wallet_keeps_product_and_order(postgres_url, monkeypatch, site, amount, interrupted):
    from backend.app.mira_chat import PAID_TURNS
    from backend.tests.test_tarot_readings import staged_draw

    settings = replace(mira_settings(postgres_url, wallet_port=8000, tarot_preview=True), tarot_web_copy=site == "t59")
    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *_args, **_kwargs: None)
    app = create_app(settings)
    payments = app.state.life_reports.card_payments
    gateway = payments.local_test
    draft, body = staged_draw()
    key = {"request_key": "b" * 32, "report_id": draft["report_id"]}
    first = {**key, "draw_reference": body["draw_reference"], "first_card": body["cards"][0], "language": "zh"}
    form = {**key, **body, "method": "FM_ANTOM_TRUEMONEY"}
    entry = {"entry": "mira"} if site == "mira" else {}
    path = "/api/tarot/payment"
    with TestClient(app, base_url="http://127.0.0.1:8000") as http:
        options = http.get(path, params={**entry, "report_id": key["report_id"]}).json()
        assert options["amount"] == amount and options["wallet_prefetch_enabled"]
        prepared = http.post(path + "/prepare", params=entry, json=first).json()
        assert prepared["state"] == "prepared" and prepared["amount"] == amount
        ref = prepared["order_reference"]
        assert http.post(path + "/prepare", params=entry, json=first).json()["order_reference"] == ref
        assert http.post(path + "/prepare", params={} if entry else {"entry": "mira"}, json=first).status_code == 409
        assert gateway.calls[SUNLANDS_CREATE_ORDER] == 1 and not gateway.calls[SUNLANDS_PAY_SINGLE]
        if interrupted:
            assert http.post(path, params=entry, json={**form, "prefetch": True}).status_code == 409
            assert http.post(path + "/status?check=true", json=key).json() == {"state": "none"}
        assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        save_tarot_preview(app, settings, {**body, **key})
        launch = {**form, **({"recover_prepared_reference": ref} if interrupted else {"prefetch": True})}
        assert http.post(path, params={} if entry else {"entry": "mira"}, json=launch).status_code == 409
        assert not gateway.calls[SUNLANDS_PAY_SINGLE]
        result = http.post(path, params=entry, json=launch)
        assert result.status_code == 200, result.text
        wallet = result.json()
        assert wallet["order_reference"] == ref and wallet["amount"] == amount and wallet["redirect_url"]
        assert http.post(path, params=entry, json=launch).status_code == 409
        assert gateway.calls[SUNLANDS_CREATE_ORDER] == gateway.calls[SUNLANDS_PAY_SINGLE] == 1
        if interrupted:
            assert gateway.calls[SUNLANDS_QUERY_ORDER] >= 1
        order = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
        assert order["provider_order"] is None
        details = json.loads(order["sunlands_order"])
        assert urlsplit(details["requestSummary"]["returnUrl"]).path == ("/tarot/mira/" if entry else "/tarot/")
        if entry:
            assert details["miraChatLimit"] == PAID_TURNS and "tarotProduct" not in details
        else:
            assert details["tarotProduct"] == site and "miraChatLimit" not in details


@pytest.mark.parametrize(('channel', 'copy_site', 'amount'), [
    (None, False, 3200), ('LOCAL_CUSTOM', False, 3200), (None, True, 5900),
])
def test_local_wallet_retains_checkout_and_authoritative_verification(postgres_url, monkeypatch, channel, copy_site, amount):
    settings=replace(mira_settings(postgres_url, wallet_port=8000, tarot_preview=True),
                     sunlands_channel_code=channel, tarot_web_copy=copy_site)
    monkeypatch.setattr(TarotReadings,'enabled',property(lambda _:True))
    monkeypatch.setattr(TarotReadings,'queue_checkout',lambda *_args,**_kwargs:None)
    async def no_historical_recovery(*_):
        pytest.fail('Local snapshot must not start historical recovery')
    monkeypatch.setattr(TarotReadings,'recover_checkout_jobs',no_historical_recovery)
    monkeypatch.setattr(TarotReadings,'recover_formal_jobs',no_historical_recovery)
    app=create_app(settings)
    form={'report_id':'MIRA-LOCAL-TEST','request_key':'f'*32,'language':'zh','topic':'general',
          'question':'Synthetic local test','spread_id':'single','cards':[{'id':0,'reversed':False}]}
    save_tarot_preview(app,settings,form)
    payments=app.state.life_reports.card_payments
    with TestClient(app,base_url='http://127.0.0.1:8000') as http:
        assert app.state.life_reports.dispatcher is None
        options=http.get('/api/tarot/payment?report_id='+form['report_id']).json()
        assert options['enabled'] and options['amount']==amount and options['test_mode'] is True
        assert options['methods']==['FM_ANTOM_TRUEMONEY'] and options['prepare_enabled']
        assert http.get('/api/tarot/payment',headers={'Host':'localhost:8000'}).json()['enabled'] is False
        prepared=http.post('/api/tarot/payment/prepare',json=form)
        assert prepared.status_code==200, prepared.text
        assert prepared.json()['state']=='prepared' and prepared.json()['quote_expires_in']>0
        gateway=payments.local_test
        assert gateway.calls[SUNLANDS_CREATE_ORDER]==1 and gateway.calls[SUNLANDS_PAY_SINGLE]==0
        assert prepared.json()['amount']==amount
        rejected=http.post('/api/tarot/payment',json={**form,'method':'FM_ANTOM_LINEPAY'})
        assert rejected.status_code==409 and rejected.json()['code']=='life_checkout_method_unavailable'
        assert gateway.calls[SUNLANDS_PAY_SINGLE]==0
        launch=http.post('/api/tarot/payment',json={**form,'expected_amount':amount})
        assert launch.status_code==200, launch.text
        result=launch.json()
        target=result['redirect_url']
        assert target.startswith('http://127.0.0.1:8000/api/tarot/payment/test-wallet/')
        assert gateway.calls[SUNLANDS_PAY_SINGLE]==1 and gateway.calls[SUNLANDS_CREATE_ORDER]==1
        repeated=http.post('/api/tarot/payment',json={**form,'expected_amount':amount})
        assert repeated.status_code==200 and repeated.json()['redirect_url']==target
        assert gateway.calls[SUNLANDS_PAY_SINGLE]==1
        assert http.get(target).status_code==200
        row=payments.order_for(None,tarot_receipt_hash=payments.store.hash(form['request_key']))
        assert not payments.verified_sunlands_order(row)
        details=json.loads(row['sunlands_order'])
        request=details['requestSummary']
        assert row['amount']==result['amount']==amount
        assert details['productNo']==('1932612160015' if copy_site else '1932612160016')
        assert request['itemNo']==details['itemNo']==('193261216001501' if copy_site else '193261216001601')
        assert request['itemTitle']==('FATE-T59' if copy_site else 'FATE-T32')
        assert details['tarotProduct']==('t59' if copy_site else 't32')
        assert request['itemPrice']==request['totalAmount']==('59.00' if copy_site else '32.00')
        received=gateway.orders[row['sunlands_order_number']]
        assert received['method']=='FM_ANTOM_TRUEMONEY'
        assert received['item']==request['itemNo'] and received['amount']==request['totalAmount']
        cancelled=http.post('/api/tarot/payment/status',json={'report_id':form['report_id'],'request_key':form['request_key']})
        assert cancelled.json()['state']!='paid'
        assert http.post(target,headers={'Origin':'https://foreign.example'},follow_redirects=False).status_code==403
        success=http.post(target,headers={'Origin':'http://127.0.0.1:8000'},follow_redirects=False)
        assert success.status_code==303
        # The simulator never edits the payment ledger; the existing inquiry must verify it.
        row=payments.order_for(None,tarot_receipt_hash=payments.store.hash(form['request_key']))
        assert not payments.verified_sunlands_order(row)
        paid=http.post('/api/tarot/payment/status?check=true',json={'report_id':form['report_id'],'request_key':form['request_key']})
        assert paid.status_code==200 and paid.json()['state']=='paid', paid.text
        assert paid.json()['amount']==amount
        assert 'purchase_event' not in paid.json()
        assert gateway.calls[SUNLANDS_QUERY_ORDER]>0
        row=payments.order_for(None,tarot_receipt_hash=payments.store.hash(form['request_key']))
        assert payments.verified_sunlands_order(row)
        # Foreign origins and historical platform IDs cannot turn into live requests or links.
        async def unknown():
            async with payments.sunlands_gateway() as client:
                response=await client.get('https://unexpected.example/anything')
                assert response.status_code==503
        import asyncio
        asyncio.run(unknown())
        assert http.get('/api/tarot/payment/test-wallet/'+'a'*32).status_code==404
        assert http.get(urlsplit(target).path,headers={'Host':'public.example'}).status_code==403


def test_options_and_checkout_have_separate_bounded_limits(postgres_url):
    app = create_app(mira_settings(postgres_url, wallet_port=8000))
    path = "/api/tarot/payment"
    with TestClient(app, base_url="http://127.0.0.1:8000") as http:
        for _ in range(60):
            assert http.get(path).status_code == 200
        blocked = http.get(path + "?entry=mira")
        assert blocked.status_code == 429 and 1 <= int(blocked.headers["Retry-After"]) <= 60
        for _ in range(30):
            assert http.post(path, json={}).status_code in (400, 422)
        blocked = http.post(path + "?entry=mira", json={})
        assert blocked.status_code == 429 and 1 <= int(blocked.headers["Retry-After"]) <= 60


def test_normal_application_does_not_register_test_wallet(postgres_url):
    with TestClient(create_app(Settings(database_url=postgres_url))) as http:
        assert http.get('/api/tarot/payment/test-wallet/'+'a'*32).status_code==404


def test_local_snapshot_disables_shared_historical_dispatcher(postgres_url):
    app=create_app(local_settings(postgres_url))
    service=app.state.life_reports
    assert service.dispatch_jobs is False
    service.start()
    assert service.dispatcher is None


@pytest.mark.parametrize(('page','origin'), [
    ('http://LOCALHOST:8000/tarot/','http://localhost:8000'),
    ('http://localhost:80/tarot/','http://localhost'),
    ('http://localhost:08000/tarot/','http://localhost:8000'),
])
def test_local_wallet_origin_matches_advertised_payment_origin(postgres_url, page, origin):
    settings=replace(local_settings(postgres_url),tarot_sunlands_return_url=page)
    app=create_app(settings)
    payments=app.state.life_reports.card_payments
    assert origin in payments.tarot_return_pages
    assert payments.local_test.origin==origin


@pytest.mark.skipif(os.environ.get('FATE_LOCAL_WALLET_BROWSER') != '1', reason='Explicit Chrome browser integration')
@pytest.mark.parametrize('copy_site', [False, True])
def test_real_local_wallet_form_submits_and_verifies(postgres_url, monkeypatch, copy_site):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    settings=replace(local_settings(postgres_url),tarot_sunlands_return_url=origin+'/tarot/',tarot_web_copy=copy_site)
    monkeypatch.setattr(TarotReadings,'enabled',property(lambda _:True))
    monkeypatch.setattr(TarotReadings,'queue_checkout',lambda *_args,**_kwargs:None)
    app=create_app(settings)
    form={'report_id':'MIRA-LOCAL-BROWSER','request_key':'e'*32,'language':'zh','topic':'general',
          'question':'Synthetic browser test','spread_id':'single','cards':[{'id':0,'reversed':False}]}
    save_tarot_preview(app,settings,form)
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,log_level='error'))
    thread=Thread(target=server.run,daemon=True)
    thread.start()
    try:
        end=monotonic()+6
        while not server.started and thread.is_alive() and monotonic()<end:
            sleep(.02)
        assert server.started
        script=r'''
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
const [origin,raw,price]=process.argv.slice(1), form=JSON.parse(raw);
const amount=Number(price)*100;
const post=async(path,body)=>{
 const r=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(r.status,200,await r.clone().text());return r.json();
};
const prepared=await post('/api/tarot/payment/prepare',form);
assert.equal(prepared.amount,amount);
const payment=await post('/api/tarot/payment',{...form,expected_amount:amount});
assert.equal(payment.amount,amount);
const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'chrome'});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const meta=[];
 page.on('request',request=>{
   if(/facebook\.(com|net)|\/pixel\/reveal/.test(request.url()))meta.push(request.url());
 });
 await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 {
   const report={id:'MIRA-T59-PRICE',question:form.question,spreadId:form.spread_id,topic:form.topic,
     cards:form.cards,created:Date.now(),unlocked:false,plan:[],messages:[]};
   await page.addInitScript(report=>localStorage.setItem('fate-mira-react-v2',
     JSON.stringify({language:'zh',reports:[report]})),report);
   await page.route('**/api/tarot/readings',route=>route.fulfill({json:{
     language:route.request().postDataJSON().language,summary:'Preview',card_previews:['Test card'],
   }}));
   for(const [lang,label] of [['zh',price+'泰铢'],['th',price+' บาท']]){
     await page.goto(origin+'/tarot/?lang='+lang+'#report/'+report.id);
     await expect(page.locator('[data-tarot-button="payment_open"]')).toContainText(label);
     assert.equal(await page.evaluate(()=>Boolean(window.fbq && window.TarotPixel)),price==='32');
   }
   if(price==='59')assert.deepEqual(meta,[]);
 }
 const walletResponse=await page.goto(payment.redirect_url);
 assert.equal(walletResponse.headers()['referrer-policy'],'strict-origin');
 await page.getByRole('heading',{name:'本地模拟钱包'}).waitFor();
 await expect(page.getByText('金额：'+price+'.00 泰铢')).toBeVisible();
 const submitted=page.waitForResponse(r=>r.url()===payment.redirect_url&&r.request().method()==='POST');
 await page.getByRole('button',{name:'模拟支付成功'}).click();
 const response=await submitted;
 assert.equal(response.status(),303);
 assert.equal(response.request().headers()['origin'],origin);
 const status=await post('/api/tarot/payment/status?check=true',{report_id:form.report_id,request_key:form.request_key});
 assert.equal(status.state,'paid');
 assert.equal(status.amount,amount);
 console.log('actual_wallet_form_and_verified_unlock_passed');
}finally{await browser.close()}
'''
        result=subprocess.run(['node','--input-type=module','-e',script,origin,json.dumps(form),'59' if copy_site else '32'],
                              cwd=Path(__file__).resolve().parents[2],capture_output=True,text=True,timeout=30)
        assert result.returncode==0,result.stdout+result.stderr
        assert 'actual_wallet_form_and_verified_unlock_passed' in result.stdout
    finally:
        server.should_exit=True
        thread.join(timeout=6)
