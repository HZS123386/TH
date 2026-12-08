"""Restore the JY checkout contract with synthetic gateways and isolated report owners."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
from time import monotonic, sleep, time
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.accounts import password_hash
from backend.app.config import ProviderConfig, Settings
from backend.app.life_report_content import LifeWriter
from backend.app.main import create_app
from backend.app.life_card_payments import (
    LifeCardPayments, SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER,
)
from backend.app.tarot_readings import TarotReadings
from backend.tests.test_life_reports import HEADERS, client, finish, preview, story_for, thai_story_for, sunlands_phone_response


def test_line_mode_does_not_offer_checkout_with_a_configured_gateway(client, monkeypatch):
    http, app, _, _ = client
    def no_gateway(request):
        pytest.fail("Disabled checkout must never call the payment gateway")
    sunlands_order_only(app, monkeypatch, no_gateway)
    monkeypatch.setattr(app.state.life_reports.settings, "h5_checkout_enabled", False)
    report = preview(http)
    assert report["checkout_enabled"] is False
    assert report["price"]["mode"] == "sunlands_order_only"
    path = f"/api/life-reports/{report['id']}/payment"
    assert http.get(path, headers=HEADERS).status_code == 404
    assert http.post(path, headers=HEADERS, json={}).status_code == 404
    assert http.get(path + "/methods", headers=HEADERS).status_code == 404
    assert http.post(path + "/start", headers=HEADERS, json={"method": "FM_PAYPAL"}).status_code == 404


@pytest.mark.parametrize(("origin", "wallet_user_agent", "wallet_device", "first_wallet", "lost_response", "prepare_first", "late"), [
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
                 "iOS", "FM_ANTOM_TRUEMONEY", False, False, False, id="https-ios-truemoney-direct"),
    pytest.param("http://192.168.50.37:61885", "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36",
                 "Android", "FM_ANTOM_LINEPAY", False, True, False, id="lan-android-linepay"),
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                 "other", "FM_ANTOM_TRUEMONEY", True, True, False, id="lost-wallet-response"),
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36",
                 "Android", "FM_ANTOM_TRUEMONEY", True, True, True, id="original-wallet-settles-during-switch"),
])
def test_tarot_checkout_delivers_saved_reading_only_after_verification(
    postgres_url, monkeypatch, sunlands_phone_response, origin, wallet_user_agent, wallet_device, first_wallet, lost_response, prepare_first, late,
):
    lan_preview = origin.startswith("http:")
    primary_origin = "http://127.0.0.1:8000" if lan_preview else origin
    item = "123456789"
    number = "OFFLINE_PHONE_ORDER_001"
    form_data = {"question": "这件事应该怎么处理？", "spread_id": "single", "language": "zh", "topic": "general",
                 "cards": [{"id": 0, "reversed": True}], "request_key": "a" * 32, "report_id": "MIRA-CHECKOUT-1"}
    checkout_key = {name: form_data[name] for name in ("request_key", "report_id")}
    story = {"language": "zh", "summary": "测试用合成塔罗解读。", "next_step": "写下能确认的事实。",
             "cards": [{"id": 0, "reversed": True, "meaning": "测试牌意内容。", "interpretation": "测试付费解读内容。"}]}
    amount, amount_thb = 3200, "32.00"
    settings = Settings(database_url=postgres_url, app_env="development" if lan_preview else "production",
                        sunlands_order_only=True, sunlands_app_secret="synthetic-secret",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4", tarot_checkout_enabled=True,
                        tarot_sunlands_return_url=primary_origin + "/tarot/", sunlands_item_no=item,
                        tarot_sunlands_dev_return_url="http://192.168.50.37:61885/tarot/",
                        sunlands_product_no="123456", sunlands_item_title="Shared fixture product",
                        sunlands_merchant_notify_uri="/api/life-reports/payment/sunlands/notify",
                        tarot_unlock_meta_capi_access_token="synthetic-meta-token")
    calls = []
    return_keys = []
    wallet_launches = []
    checkout_devices = []
    signed_requests = []
    purchase_calls = []
    line_pay = "FM_ANTOM_LINEPAY"
    true_money = "FM_ANTOM_TRUEMONEY"
    state = {"amount": amount_thb, "status": "UNPAID", "enabled": False, "generation_attempts": 0,
             "release_reading": False, "unavailable": True, "truemoney_limit": "1.00", "deny_create": lost_response,
             "connect_timeout": not prepare_first}

    def send_purchase(pixel, token, event):
        assert pixel == "1021036334378854" and token == "synthetic-meta-token"
        purchase_calls.append(event)
        return not lost_response or len(purchase_calls) > 1

    monkeypatch.setattr("backend.app.life_card_payments.send_meta_event", send_purchase)

    async def read(self, body, network):
        from fastapi import HTTPException
        assert body.cards[0].reversed and body.question == form_data["question"]
        state["generation_attempts"] += 1
        while not state["release_reading"]:
            await asyncio.sleep(.01)
        if state["unavailable"]:
            raise HTTPException(503, "upstream_unavailable")
        return story

    def gateway(request):
        calls.append(request.url.path)
        if request.url.path == SUNLANDS_CREATE_ORDER:
            form = parse_qs(request.content.decode())
            assert form["itemNo"] == [item] and form["mobile"] == ["13000000000"]
            assert form["itemPrice"] == form["totalAmount"] == [amount_thb]
            assert form["itemTitle"] == ["Shared fixture product"]
            page = urlsplit(form["returnUrl"][0])
            assert page._replace(query="", fragment="").geturl() == origin + "/tarot/"
            assert parse_qs(page.query) == {"id": [form_data["report_id"]], "lang": ["zh"], "payment_return": ["1"]}
            return_keys.append({"report_id": form_data["report_id"], "return_token": parse_qs(page.fragment)["payment-return"][0]})
            if state.pop("connect_timeout", False):
                raise httpx.ConnectTimeout("fixture connection was not established", request=request)
            if state.pop("deny_create", False):
                return httpx.Response(403, json={"message": "You cannot consume this service"})
            payload = json.loads(sunlands_phone_response)
            payload["data"]["totalAmount"] = 32
            payload["data"]["orderDetails"][0].update(itemNo=item, itemPrice=32)
            return httpx.Response(200, json=payload, headers={"Set-Cookie": "fixture_session=1; Path=/"})
        if request.method == "HEAD":
            assert request.url.params["orderNumber"] == number
            return httpx.Response(302, headers={"Location": f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test"})
        if request.url.path in {SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE}:
            assert "cookie" not in request.headers
            form = parse_qs(request.content.decode())
            assert form["orderNumber"] == [number] and form["sign"] == ["test"]
            checkout_devices.append((request.url.path, form.get("deviceType", [None])[0]))
            if request.url.path == SUNLANDS_LOAD_CHECKOUT:
                if state.pop("settle_on_quote", False):
                    state["status"] = "PAID"
                return httpx.Response(200, json={"code": "1", "data": {
                    "orderNumber": number, "currency": "THB", "totalAmount": amount_thb, "waitPaidAmount": amount_thb,
                    "paymentStatus": state.get("checkout_payment_status", "WAIT_FOR_PAYMENT"),
                    "payBankList": [{"payMethodCode": line_pay, "payMaxLimitAmount": amount_thb},
                                    {"payMethodCode": true_money, "payMaxLimitAmount": state["truemoney_limit"]}],
                }})
            method, = form["payMethodCode"]
            assert form["payAmountInput"] == [amount_thb] and method in (line_pay, true_money)
            wallet_launches.append(method)
            if lost_response and len(wallet_launches) == 1:
                raise httpx.ReadTimeout("Synthetic lost wallet response", request=request)
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "payMethodCode": method, "actionType": "REDIRECT",
                "redirectMethod": "GET", "payUrl": f"https://wallet.example.test/{method}",
            }})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        assert parse_qs(request.content.decode())["orderSerialNos"] == [json.dumps([number])]
        if state.get("query_error") == "timeout":
            raise httpx.ReadTimeout("Synthetic order query timeout", request=request)
        if state.get("query_error") == "unavailable":
            return httpx.Response(503)
        settled = state["status"] == "PAID"
        amount = state["amount"]
        received = state.get("paid_amount", amount) if settled else "0.00"
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": 12345, "channelCode": settings.sunlands_app_key, "currency": "THB",
            "orderType": "NORMAL", "orderStatus": state["status"], "totalAmount": amount,
            "paidAmount": received, "unpaidAmount": "0.00" if settled else amount,
            "orderDetails": [{"itemNo": item, "subOrderSerialNo": number + "_1", "subOrderStatus": state["status"],
                              "totalAmount": amount, "payInfo": {"currency": "THB", "totalAmount": amount,
                                  "paidAmount": received, "payDetails": state.get("pay_details", [])}}],
        }]})

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda self: state["enabled"]))
    monkeypatch.setattr(TarotReadings, "read", read)
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, gateway)
    original_gateway = payments.sunlands_gateway

    def tracked_gateway():
        client = original_gateway()

        async def record_request(request):
            signed_requests.append((request.url.path, client))

        client.event_hooks["request"].append(record_request)
        return client

    monkeypatch.setattr(payments, "sunlands_gateway", tracked_gateway)
    with TestClient(app, base_url=origin) as http:
        path = "/api/tarot/payment"
        checkout = {**form_data, "method": line_pay}
        assert http.get(path).json() == {"enabled": True, "amount": amount}
        unknown_origin = "http://192.168.50.38:61885" if lan_preview else "https://preview.example.test"
        if lan_preview:
            assert http.get(primary_origin + path).json() == {"enabled": True, "amount": amount}
            assert http.get("http://localhost:8000" + path).json() == {"enabled": True, "amount": amount}
        else:
            assert http.get("http://192.168.50.37:61885" + path).status_code == 403
        assert http.get(unknown_origin + path).json() == {
            "enabled": False, "amount": amount, "reason": "return_origin_mismatch",
        }
        assert http.post(unknown_origin + path, json=checkout).status_code == 409
        assert http.post(unknown_origin + path + "/prepare", json=form_data).status_code == 409
        assert http.post("/api/tarot/receipts", json=form_data).status_code == 403
        assert http.post(path, json={**checkout, "method": "FM_PAYPAL"}).status_code == 422
        preparation_failed = http.post(path, json=checkout)
        assert preparation_failed.status_code == 503 and preparation_failed.json()["code"] == "tarot_checkout_reading_unavailable"
        assert calls == []
        state.update(enabled=True, truemoney_limit=amount_thb)
        wallet_headers = {"User-Agent": wallet_user_agent}
        first_checkout = {**checkout, "method": first_wallet}
        other_checkout = {**checkout, "method": line_pay if first_wallet == true_money else true_money}
        status = path + "/status"
        if lost_response:
            denied = http.post(path + "/prepare", json=form_data, headers=wallet_headers)
            assert denied.status_code == 503 and denied.json()["code"] == "life_order_access_denied"
            rejected = payments.order_for(None, tarot_receipt_hash=payments.store.hash(form_data["request_key"]))
            assert rejected["sunlands_order_number"] is None and wallet_launches == []
            assert [endpoint for endpoint, _ in signed_requests] == [SUNLANDS_CREATE_ORDER]
            signed_requests.clear()
        if prepare_first:
            preparation = http.post(path + "/prepare", json=form_data, headers=wallet_headers)
            assert preparation.status_code == 200
            prepared_reference = preparation.json()["order_reference"]
            prepared = {"state": "prepared", "amount": amount, "order_reference": prepared_reference}
            assert preparation.json() == http.post(status, json=checkout_key).json() == prepared
            assert http.post(path + "/prepare", json=form_data, headers=wallet_headers).json() == prepared
            first_client = signed_requests[0][1]
            assert signed_requests == [(SUNLANDS_CREATE_ORDER, first_client), (SUNLANDS_LOAD_CHECKOUT, first_client)]
            assert state["generation_attempts"] == 0 and wallet_launches == []
            monkeypatch.setattr(payments, "tarot_amount", 3500)
            assert http.get(path).json() == {"enabled": True, "amount": 3500}
        if prepare_first:
            started = http.post(path, json=first_checkout, headers=wallet_headers)
        else:
            with ThreadPoolExecutor(max_workers=2) as tabs:
                responses = list(tabs.map(
                    lambda _: http.post(path, json=first_checkout, headers=wallet_headers), range(2)
                ))
            assert all(response.status_code in (200, 409) for response in responses)
            started = next(response for response in responses if response.json().get("redirect_url"))
        assert started.status_code == 200
        reference = started.json()["order_reference"]
        assert len(reference) == 12 and reference.isdigit()
        if prepare_first:
            assert reference == prepared_reference
        if lost_response:
            assert reference == rejected["reference"]
        order_info = {"amount": amount, "order_reference": reference}
        pending = {**order_info, "state": "pending", "wallet_method": first_wallet,
                   "wallet_state": "check_only" if lost_response else "resume"}
        redirect_url = None if lost_response else f"https://wallet.example.test/{first_wallet}"
        assert started.json() == {**pending, "redirect_url": redirect_url}
        first_client = signed_requests[0][1]
        assert signed_requests == [(SUNLANDS_CREATE_ORDER, first_client)] * (1 if prepare_first else 2) + [
            (SUNLANDS_LOAD_CHECKOUT, first_client), (SUNLANDS_PAY_SINGLE, first_client),
        ]
        assert not first_client.is_closed and not first_client.cookies
        assert http.post(path + "/prepare", json=form_data, headers=wallet_headers).json() == pending
        assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {**pending, "redirect_url": redirect_url}
        assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {**pending, "redirect_url": None}
        order = payments.from_sunlands_number(number)
        other_worker = LifeCardPayments(payments.store, settings)
        assert asyncio.run(other_worker.start_sunlands_payment(
            None, first_wallet, "zh-CN", tarot_receipt_hash=order["tarot_receipt_hash"], device_type=wallet_device,
        )) == {"redirect_url": redirect_url}
        assert wallet_launches == [first_wallet]
        assert checkout_devices == [(SUNLANDS_LOAD_CHECKOUT, wallet_device), (SUNLANDS_PAY_SINGLE, wallet_device)]
        other_key = {**checkout_key, "request_key": "b" * 32}
        assert http.post(path, json={**checkout, **other_key}).status_code == 409
        assert http.post(path + "/prepare", json={**form_data, **other_key}).status_code == 409
        assert http.post(status + "?payment_return=1&paid=true", json=checkout_key).json() == pending
        asyncio.run(payments.report_tarot_purchases())
        assert purchase_calls == []
        assert http.post(status + "?check=true", json=other_key).json() == {"state": "none"}
        assert http.post(status + "?check=true", json=checkout_key).json() == pending
        assert http.post(status + "?check=true", json=return_keys[-1]).json() == {"state": "pending"}
        assert http.post(status, json={**return_keys[-1], "return_token": "0" * 64}).json() == {"state": "none"}
        if lost_response:
            for error in ("timeout", "unavailable"):
                state["query_error"] = error
                assert http.post(status + "?check=true", json=checkout_key).status_code == 503
                review = http.post(status, json=checkout_key).json()
                assert review == {**pending, "state": "review"}
                assert http.post(path, json=other_checkout, headers=wallet_headers).json() == review
                assert wallet_launches == [first_wallet]
            state.pop("query_error")
            state["pay_details"] = [{"bankOrderNumber": "FIXTURE-CLOSED-WALLET", "methodCode": first_wallet,
                                     "amount": amount_thb, "payStatus": "CANCELLED", "tradeStatus": "fail"}]
            # The bank flow has closed, but the cashier still allows the old payment to continue.
            assert http.post(status + "?check=true", json=checkout_key).json() == pending
            assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {**pending, "redirect_url": None}
            state["checkout_payment_status"] = "CANCELLED"
            retry = {**order_info, "state": "pending", "wallet_state": "retry"}
            assert http.post(status + "?check=true", json=checkout_key).json() == retry
            assert http.post(path + "/prepare", json=form_data, headers=wallet_headers).json() == retry
            state["checkout_payment_status"] = "WAIT_FOR_PAYMENT"
            assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {**pending, "redirect_url": None}
            assert wallet_launches == [first_wallet]
            state["checkout_payment_status"] = "CANCELLED"
            assert http.post(status + "?check=true", json=checkout_key).json() == retry
            if late:
                state["settle_on_quote"] = True
                result = http.post(path, json=other_checkout, headers=wallet_headers).json()
                assert result["state"] == "paid_generating" and "redirect_url" not in result
                assert result["order_reference"] == reference and wallet_launches == [first_wallet]
                return
            state["query_error"] = "unavailable"
            result = http.post(path, json=other_checkout, headers=wallet_headers).json()
            assert result["state"] == "review" and result["redirect_url"] is None
            assert wallet_launches == [first_wallet]
            state.pop("query_error")
            assert http.post(status + "?check=true", json=checkout_key).json() == retry
            resumed = {**pending, "wallet_state": "resume", "wallet_method": other_checkout["method"]}
            resumed_url = f"https://wallet.example.test/{other_checkout['method']}"
            assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {**resumed, "redirect_url": resumed_url}
            # A late copy of the first closed flow cannot release the new reservation.
            assert http.post(status + "?check=true", json=checkout_key).json() == resumed
            assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {**resumed, "redirect_url": None}
            assert wallet_launches == [first_wallet, other_checkout["method"]]
        order = payments.from_sunlands_number(number)
        assert order["reference"] == reference
        assert return_keys[-1]["return_token"] not in order["sunlands_order"]
        reconciliation = {"reference": reference, "sunlands_order_number": number, "amount": amount, "state": "pending"}
        assert app.state.h5_admin.lookup_tarot_receipt(reference, "fixture") == {"payment": reconciliation}
        with payments.store.connect() as db:
            code = db.execute("SELECT claim_code FROM tarot_receipts WHERE request_hash=%s",
                              (order["tarot_receipt_hash"],)).fetchone()["claim_code"]
        assert app.state.h5_admin.lookup_tarot_receipt(code, "fixture") is None
        state.update(status="PAID", amount="31.00")
        assert http.post(status + "?check=true", json=checkout_key).status_code == 409
        review = http.post(status, json=checkout_key).json()
        assert review["state"] == "review" and review["order_reference"] == reference
        assert http.post(path, json=first_checkout, headers=wallet_headers).json() == review
        asyncio.run(payments.report_tarot_purchases())
        assert purchase_calls == []
        state["amount"] = amount_thb
        notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number, "userId": "12345",
                  "itemNo": item, "currency": "THB", "amount": amount_thb, "orderType": "NORMAL", "subOrderNumber": number + "_1"}
        if lost_response:
            state["pay_details"][0].update(payStatus="PAYMENT_SUCCESS", tradeStatus="success")
            with payments.store.connect() as db:
                db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,"
                           "'{createdAt}', to_jsonb(%s::double precision))::text WHERE reference=%s", (time()-60, reference))
            asyncio.run(payments.reconcile_tarot_orders())
            asyncio.run(payments.reconcile_tarot_orders())
            checked = json.loads(payments.from_sunlands_number(number)["sunlands_order"])["paymentChecks"][-1]
            assert checked["status"] == "PAID" and checked["source"] == "reconciliation"
        else:
            assert http.post(settings.sunlands_merchant_notify_uri, data=notice).json() == {"code": 1, "msg": "success"}
        purchase = http.post(status, json=checkout_key).json()["purchase_event"]
        assert purchase == {"event_id": purchase["event_id"], "currency": "THB", "value": 32}
        assert len(purchase["event_id"]) == 64 and reference not in purchase["event_id"]
        asyncio.run(payments.report_tarot_purchases())
        if lost_response:
            asyncio.run(payments.report_tarot_purchases())
            assert len(purchase_calls) == 1
            with payments.store.connect() as db:
                db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,"
                           "'{tarotWallet,metaPurchase,nextAttemptAt}', '0')::text WHERE reference=%s", (reference,))
            asyncio.run(other_worker.report_tarot_purchases())
            assert purchase_calls[0] == purchase_calls[1]
        asyncio.run(other_worker.report_tarot_purchases())
        assert len(purchase_calls) == (2 if lost_response else 1)
        reported = purchase_calls[0]
        assert reported["event_name"] == "Purchase" and reported["event_id"] == purchase["event_id"]
        assert reported["custom_data"] == {"currency": "THB", "value": 32}
        assert reported["event_source_url"] == origin + "/tarot/"
        assert reported["user_data"]["client_user_agent"] == wallet_user_agent
        completed_order = json.loads(payments.from_sunlands_number(number)["sunlands_order"])
        assert completed_order["tarotWallet"]["metaPurchase"] == {}
        generating = {**order_info, "state": "paid_generating", "claim_code": code, "purchase_event": purchase}
        assert http.post(status, json=checkout_key).json() == generating
        assert http.post(path, json=checkout).json() == generating
        assert app.state.h5_admin.lookup_tarot_receipt(code, "fixture") == {
            "payment": {**reconciliation, "state": "paid_waiting_report"},
        }
        assert state["generation_attempts"] == 1

    assert first_client.is_closed
    # In the local preview, verify that a paid status request can resume the job before a recovery scan.
    if lan_preview:
        async def wait_without_scanning(self, stop):
            await stop.wait()

        monkeypatch.setattr(TarotReadings, "recover_checkout_jobs", wait_without_scanning)
    restarted = create_app(settings)
    with TestClient(restarted, base_url=origin) as http:
        def wait_for_state(expected):
            deadline = monotonic() + 3
            while monotonic() < deadline:
                result = http.post(status, json=checkout_key).json()
                if result["state"] == expected:
                    return result
                sleep(.01)
            pytest.fail(f"Expected checkout state {expected}")

        state["release_reading"] = True
        assert wait_for_state("paid_report_failed") == {**generating, "state": "paid_report_failed"}
        assert state["generation_attempts"] == 2
        with payments.store.connect() as db:
            db.execute("UPDATE bazi_reports SET retry_after=1 WHERE cache_key=%s",
                       ("tarot-checkout:" + order["tarot_receipt_hash"],))
        state["unavailable"] = False
        assert http.post(status + "?retry_report=true", json=checkout_key).json() == generating
        paid = {**generating, "state": "paid", "reading": story}
        assert wait_for_state("paid") == paid
        restored = http.post(status, json=return_keys[-1]).json()
        report_snapshot = restored.pop("report")
        assert restored == paid and report_snapshot.pop("created_at") > 0
        assert report_snapshot == {field: form_data[field] for field in ("question", "topic", "spread_id", "language", "cards")}
        assert http.post(path, json=checkout).json() == paid
        assert restarted.state.h5_admin.lookup_tarot_receipt(code, "fixture")["paid_reading"] == story
        assert restarted.state.h5_admin.lookup_tarot_receipt(reference, "fixture")["payment"] == {**reconciliation, "state": "paid"}
        assert state["generation_attempts"] == 3
        assert calls.count(SUNLANDS_CREATE_ORDER) == (2 if lost_response or not prepare_first else 1)
        assert calls.count(SUNLANDS_QUERY_ORDER) == (13 if lost_response else 4)
        assert calls.count(SUNLANDS_PAY_SINGLE) == (2 if lost_response else 1)
        if lost_response:
            state["pay_details"].append({"bankOrderNumber": "FIXTURE-SECOND-WALLET", "methodCode": other_checkout["method"],
                                         "amount": amount_thb, "payStatus": "PAYMENT_SUCCESS", "tradeStatus": "success"})
            state.update(amount="64.00", paid_amount="64.00")
            assert http.post(settings.sunlands_merchant_notify_uri, data=notice).json() == {"code": 1, "msg": "success"}
            flagged = restarted.state.h5_admin.lookup_tarot_receipt(reference, "fixture")["payment"]
            assert flagged["state"] == "paid"
            assert flagged["settlement_review"] == {
                "code": "duplicate_settlement", "bankOrderNumbers": ["FIXTURE-CLOSED-WALLET", "FIXTURE-SECOND-WALLET"],
                "reportedPaidAmount": "64.00", "checkedAt": flagged["settlement_review"]["checkedAt"],
            }
            assert http.post(settings.sunlands_merchant_notify_uri, data=notice).json() == {"code": 1, "msg": "success"}
            assert http.post(status, json=checkout_key).json() == paid
            assert restarted.state.h5_admin.lookup_tarot_receipt(reference, "fixture")["payment"] == flagged
            state["query_error"] = "unavailable"
            audit = asyncio.run(restarted.state.h5_admin.recheck_tarot_receipt(reference, "fixture"))
            assert audit["payment"] == flagged and audit["check_error"] == "life_payment_check_unavailable"
            assert state["generation_attempts"] == 3
            asyncio.run(other_worker.report_tarot_purchases())
            assert len(purchase_calls) == 2


@pytest.mark.parametrize("outcome", ["reply-lost", "group-number-known", "before-send"])
def test_tarot_uncertain_creation_reuses_the_original_order(postgres_url, monkeypatch, sunlands_phone_response, outcome):
    origin = "http://127.0.0.1:8000"
    item = "123456789"
    number = "OFFLINE_PHONE_ORDER_001"
    settings = Settings(database_url=postgres_url, app_env="development", sunlands_order_only=True,
                        sunlands_app_secret="fixture-secret", sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        sunlands_item_no=item, sunlands_product_no="123456", tarot_checkout_enabled=True,
                        tarot_sunlands_return_url=origin + "/tarot/")
    key = {"report_id": "MIRA-REVIEW", "request_key": "a" * 32}
    checkout = {**key, "question": "测试订单", "spread_id": "single", "language": "zh", "topic": "general",
                "cards": [{"id": 0, "reversed": False}], "method": "FM_ANTOM_TRUEMONEY"}
    seen = []
    settled = False
    has_group_number = outcome == "group-number-known"

    def upstream(request):
        seen.append(request.url.path)
        if request.url.path == SUNLANDS_CREATE_ORDER:
            if outcome == "before-send" and len(seen) <= 2:
                raise httpx.PoolTimeout("fixture never acquired a connection", request=request)
            if not has_group_number:
                raise httpx.ReadTimeout("fixture response lost after sending", request=request)
            payload = json.loads(sunlands_phone_response)
            payload["data"].update(totalAmount=None, payDirectUrl=None)
            payload["data"]["orderDetails"][0].update(itemNo=item, itemPrice=32)
            return httpx.Response(200, json=payload)
        assert request.url.path == SUNLANDS_QUERY_ORDER
        assert parse_qs(request.content.decode())["orderSerialNos"] == [json.dumps([number])]
        payment_status = "PAID" if settled else "UNPAID"
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": 12345, "channelCode": settings.sunlands_app_key,
            "currency": "THB", "orderType": "NORMAL", "orderStatus": payment_status,
            "totalAmount": "32.00", "paidAmount": "32.00" if settled else "0.00", "unpaidAmount": "0.00" if settled else "32.00",
            "orderDetails": [{"itemNo": item, "subOrderSerialNo": number + "_1", "subOrderStatus": payment_status,
                              "totalAmount": "32.00", "payInfo": {"currency": "THB", "paidAmount": "32.00", "totalAmount": "32.00"}}],
        }]})

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *_: None)
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, upstream)
    path = "/api/tarot/payment"
    with TestClient(app, base_url=origin) as http:
        result = http.post(path, json=checkout)
        assert result.status_code == 200
        if outcome == "before-send":
            retryable = result.json()
            assert retryable == {"state": "retryable", "amount": 3200, "order_reference": retryable["order_reference"]}
            assert seen == [SUNLANDS_CREATE_ORDER] * 2
            result = http.post(path, json=checkout)
            assert result.status_code == 200 and result.json()["order_reference"] == retryable["order_reference"]
        review = result.json()
        assert review == {"state": "review", "amount": 3200, "order_reference": review["order_reference"]}
        trace = [SUNLANDS_CREATE_ORDER] * (3 if outcome == "before-send" else 1)
        if has_group_number:
            trace.append(SUNLANDS_QUERY_ORDER)
        assert seen == trace
        assert http.post(path + "/status", json=key).json() == review
        lookup = app.state.h5_admin.lookup_tarot_receipt(review["order_reference"], "fixture")["payment"]
        assert lookup["state"] == "review" and lookup["review"]["createdAt"] > 0
        assert lookup["sunlands_order_number"] == (number if has_group_number else None)
        if not has_group_number:
            assert http.post(path, json=checkout).json() == review
            assert http.post(path + "/status?check=true", json=key).json() == review
            assert seen == trace
        settled = True
        checked = asyncio.run(app.state.h5_admin.recheck_tarot_receipt(review["order_reference"], "fixture"))["payment"]
        assert checked["state"] == ("paid_waiting_report" if has_group_number else "review")
        assert seen == (trace + [SUNLANDS_QUERY_ORDER] if has_group_number else trace)
        order = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
        assert payments.verified_sunlands_order(order) == has_group_number


def test_tarot_gateway_keeps_parallel_orders_and_cookies_separate(monkeypatch):
    settings = Settings(sunlands_order_only=True, sunlands_app_secret="fixture-secret")
    payments = LifeCardPayments(None, settings)
    http_client = httpx.AsyncClient

    async def run():
        both_received = asyncio.Event()
        signatures = {}

        async def upstream(request):
            assert "cookie" not in request.headers
            order, = parse_qs(request.content.decode())["orderNumber"]
            if order != "WARMUP":
                signatures[order] = request.headers["proxy-authorization"]
                if len(signatures) == 2:
                    both_received.set()
                await asyncio.wait_for(both_received.wait(), 2)
            return httpx.Response(200, json={"orderNumber": order}, headers={"Set-Cookie": f"order={order}; Path=/"})

        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: http_client(**kwargs, transport=httpx.MockTransport(upstream)))
        async with payments.sunlands_gateway() as gateway:
            async def send(order):
                return await payments._sunlands_post(SUNLANDS_PAY_SINGLE, f"orderNumber={order}".encode(),
                                                     "application/x-www-form-urlencoded", gateway=gateway)

            await send("WARMUP")
            assert not gateway.cookies
            first, second = await asyncio.gather(send("FIRST"), send("SECOND"))
            assert first.json() == {"orderNumber": "FIRST"}
            assert second.json() == {"orderNumber": "SECOND"}
            assert signatures["FIRST"] != signatures["SECOND"]
            assert not gateway.cookies

    asyncio.run(run())


def sunlands_order_only(app, monkeypatch, handler):
    payments = app.state.life_reports.card_payments
    if not payments.order_only:
        settings = Settings(sunlands_order_only=True, sunlands_app_secret="integration-test-secret",
                            sunlands_order_mobile="13000000000", sunlands_province_id="4")
        monkeypatch.setattr(payments, "settings", settings)
        monkeypatch.setattr(payments, "order_only", True)
    original_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: original_client(
        **kwargs, transport=httpx.MockTransport(handler)))
    return payments


@pytest.fixture
def sunlands_settlement(client, monkeypatch, sunlands_phone_response, request):
    from dataclasses import replace
    from urllib.parse import parse_qs, urlsplit
    from backend.app import life_card_payments
    from backend.app.life_card_payments import (
        SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER,
    )
    http, app, _, _ = client
    calls = []
    number = "OFFLINE_PHONE_ORDER_001"
    default_price = life_card_payments.SUNLANDS_AMOUNT // 100
    price, language = getattr(request, "param", (default_price, "zh"))
    amount = f"{price:.2f}"
    return_page = "https://ipplay.top/thai-landing/report.html"
    phone_response = json.loads(sunlands_phone_response)
    phone_response["data"]["totalAmount"] = price
    phone_response["data"]["orderDetails"][0]["itemPrice"] = price
    row = {"orderSerialNo": number, "stuId": 12345, "channelCode": "sunlands_fb_fate", "currency": "THB",
           "orderType": "OVERSEAS_NORMAL", "orderStatus": "PAID", "totalAmount": amount,
           "paidAmount": amount, "unpaidAmount": "0.00", "paymentDate": "2026-11-13 12:00:00",
           "orderDetails": [{"subOrderSerialNo": number + "_1", "subOrderStatus": "PAID",
                             "itemNo": "193261112000101", "totalAmount": amount,
                             "payInfo": {"currency": "THB", "paidAmount": amount, "totalAmount": amount}}]}
    state = {"response": {"retCode": "0", "data": [row]}, "status": 200, "error": None, "checkout_total": amount,
             "start_method": "FM_ANTOM_LINEPAY", "pay_url": "https://checkout.example.test/synthetic",
             "cashier_url": f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=fixture#/",
             "pix_limit": price - 1, "true_money_limit": None}
    def upstream(request):
        calls.append(request.url.path)
        if request.url.path == SUNLANDS_CREATE_ORDER:
            form = parse_qs(request.content.decode())
            assert form["merchantNotifyUrl"] == ["/api/life-reports/payment/sunlands/notify"]
            assert form["itemPrice"] == form["totalAmount"] == [amount]
            state["order_return_url"] = form["returnUrl"][0]
            target = urlsplit(state["order_return_url"])
            assert target._replace(query="").geturl() == return_page
            assert parse_qs(target.query) == {"id": [report["id"]], "lang": [language], "payment_return": ["1"]}
            return httpx.Response(200, json=phone_response)
        if request.method == "HEAD":
            assert request.url.scheme == "https" and request.url.params["orderNumber"] == number
            return httpx.Response(302, headers={
                "Location": f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=fixture_signature#/",
            })
        if request.url.path in (SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE):
            assert request.headers["Accept-Language"] == ("th-TH" if language == "th" else "zh-CN")
            form = parse_qs(request.content.decode())
            assert form["orderNumber"] == [number] and "payNumber" not in form
            assert form["termType"] == ["mobile"] and form["sign"] == ["fixture_signature"]
            if "device_type" in state:
                assert form["deviceType"] == [state["device_type"]]
            if request.url.path == SUNLANDS_LOAD_CHECKOUT:
                banks = [
                    {"payMethodCode": "FM_PAYPAL", "payMaxLimitAmount": amount},
                    {"payMethodCode": "FM_ANTOM_LINEPAY", "payMaxLimitAmount": amount},
                    {"payMethodCode": "FM_ANTOM_PIX", "payMaxLimitAmount": state["pix_limit"]},
                ]
                if state["true_money_limit"] is not None:
                    banks.append({"payMethodCode": "FM_ANTOM_TRUEMONEY", "payMaxLimitAmount": state["true_money_limit"]})
                return httpx.Response(200, json={"flag": "1", "data": {"code": "1", "data": {
                    "orderNumber": number, "currency": "THB", "totalAmount": state["checkout_total"],
                    "waitPaidAmount": state["response"]["data"][0]["unpaidAmount"],
                    "payBankList": banks,
                }}})
            assert form["payMethodCode"] == [state["start_method"]] and form["payAmountInput"] == [amount]
            if state["start_method"] in {"FM_PAYPAL", "FM_ANTOM_PIX"}:
                content = json.loads(form["payBizContent"][0])
                assert content["versionCode"] == "NEW"
                assert content["successRedirectUrl"] == state["order_return_url"]
            else:
                assert "payBizContent" not in form
            return httpx.Response(200, json={"code": "1", "data": {
                "actionType": "REDIRECT", "redirectMethod": "get", "payUrl": state["pay_url"],
                "cashierUrl": state["cashier_url"], "payMethodCode": state["start_method"],
            }})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        assert parse_qs(request.content.decode()) == {"orderSerialNos": [json.dumps([number])], "orderContent": ['["PAY","ITEM"]']}
        assert request.headers["proxy-authorization"].startswith('hmac username="sunlands_fb_fate",')
        if state["error"] == "timeout":
            raise httpx.ReadTimeout("offline timeout", request=request)
        return httpx.Response(state["status"], json=state["response"])
    payments = sunlands_order_only(app, monkeypatch, upstream)
    monkeypatch.setattr(payments, "settings", replace(payments.settings,
        sunlands_merchant_notify_uri="/api/life-reports/payment/sunlands/notify",
        sunlands_h5_return_url=return_page))
    report = preview(http, language=language)
    assert report["checkout_enabled"] is True
    path = f"/api/life-reports/{report['id']}"
    with monkeypatch.context() as previous_pricing:
        if price != default_price:
            previous_pricing.setattr(life_card_payments, "SUNLANDS_AMOUNT", price * 100)
        created = http.post(path + "/payment", headers={**HEADERS, "Origin": "https://ipplay.top"},
                            json={})
    assert created.status_code == 200 and created.json()["amount"] == price * 100
    assert created.json()["checkout_url"] == phone_response["data"]["payDirectUrl"].replace("http://", "https://", 1)
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "subOrderNumber": number + "_1",
              "orderNumber": number, "userId": "12345", "itemNo": "193261112000101", "amount": amount,
              "orderType": "OVERSEAS_NORMAL", "currency": "THB", "eventTime": "2026-11-13 12:00:00"}
    return http, app, payments, report, path, state, calls, notice


@pytest.mark.parametrize("sunlands_settlement", [(10, "zh"), (10, "th"), (30, "th")], indirect=True,
                         ids=["zh-new", "th-new", "th-previous"])
def test_sunlands_method_selection_uses_the_saved_order_and_requires_verified_payment(sunlands_settlement):
    from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_PAY_SINGLE
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    payment_path = path + "/payment"
    receipt = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    wrong_owner = {"X-Report-Key": "z" * 48}
    saved_price = http.get(path, headers=HEADERS).json()["price"]
    assert saved_price["display"] == "฿" + notice["amount"].split(".", 1)[0]
    assert http.get(payment_path + "/methods", headers=wrong_owner).status_code == 404
    assert http.post(payment_path + "/start", headers=wrong_owner, json={"method": "FM_ANTOM_LINEPAY"}).status_code == 404
    methods = http.get(payment_path + "/methods", headers=HEADERS)
    assert methods.json() == {"methods": ["FM_ANTOM_LINEPAY", "FM_PAYPAL"], "check_payment": False}
    rejected = http.post(payment_path + "/start", headers=HEADERS, json={"method": "FM_ANTOM_PIX"})
    assert rejected.status_code == 409 and rejected.json()["code"] == "life_checkout_method_unavailable"
    state["checkout_total"] = "1.00"
    assert http.post(payment_path + "/start", headers=HEADERS, json={"method": "FM_ANTOM_LINEPAY"}).status_code == 409
    assert SUNLANDS_PAY_SINGLE not in calls
    state["checkout_total"] = notice["amount"]
    started = http.post(payment_path + "/start", headers=HEADERS, json={"method": "FM_ANTOM_LINEPAY"})
    assert started.json() == {"redirect_url": "https://checkout.example.test/synthetic"}
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert http.post(payment_path + "/check", headers=HEADERS).json() == {"paid": False}
    assert http.post(path + "/unlock", headers=HEADERS).status_code == 402
    assert payments.order_for(report["id"])["provider_order"] is None
    state["response"] = receipt
    assert http.post(payment_path + "/check", headers=HEADERS).json() == {"paid": True}
    assert http.get(path, headers=HEADERS).json()["line_delivery"] == "paid"


@pytest.mark.parametrize("production_required", [False, True], ids=["local-checkout-flag", "production-required"])
def test_paid_astrology_report_is_claimed_and_exported_through_line(sunlands_settlement, monkeypatch, production_required):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    http.base_url = httpx.URL("https://testserver")
    settings = app.state.life_reports.settings
    monkeypatch.setattr(settings, "sunlands_payment_required", production_required)
    monkeypatch.setattr(settings, "report_support_username", "support-test")
    password = "synthetic-support-password"
    monkeypatch.setattr(settings, "report_support_password_hash", password_hash(password))
    signed_in = http.post("/api/admin/login", headers={"X-Admin-Request": "1"},
                          json={"username": "support-test", "password": password})
    assert signed_in.status_code == 200
    csrf = {"X-CSRF-Token": signed_in.json()["csrf"]}
    line = "/api/admin/line-contacts"
    actions = f"{line}/{report['id']}/actions"
    payment = path + "/payment"
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(device_type="Android", start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    old_origin = {**HEADERS, "Origin": "https://129.226.126.212"}
    for endpoint, payload in ((payment, {}), (payment + "/start", {"method": "FM_ANTOM_TRUEMONEY"})):
        rejected = http.post(endpoint, headers=old_origin, json=payload)
        assert rejected.status_code == 503 and rejected.json()["code"] == "life_checkout_return_unavailable"
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1 and SUNLANDS_PAY_SINGLE not in calls
    wallet_headers = {**HEADERS, "Origin": "https://ipplay.top",
                      "User-Agent": "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36"}
    methods = http.get(payment + "/methods", headers=wallet_headers).json()["methods"]
    assert {"FM_ANTOM_TRUEMONEY", "FM_ANTOM_LINEPAY"}.issubset(methods)
    if production_required:
        assert len(methods) == 2
        unsupported = http.post(payment + "/start", headers=wallet_headers, json={"method": "FM_PAYPAL"})
        assert unsupported.status_code == 409 and unsupported.json()["code"] == "life_checkout_method_unavailable"
    assert SUNLANDS_PAY_SINGLE not in calls
    assert http.post(payment + "/start", headers=wallet_headers, json={"method": "FM_ANTOM_TRUEMONEY"}).json() == {
        "redirect_url": state["pay_url"],
    }

    assert http.post(payment + "/check", headers=HEADERS).json() == {"paid": False}
    locked = http.get(path, headers=HEADERS).json()
    assert locked["checkout_origin"] == "https://ipplay.top"
    assert locked["price"]["display"] == "฿32" and notice["amount"] == "32.00"
    assert locked["line_delivery"] == "payment_required" and "claim_code" not in locked
    assert http.post(actions, headers=csrf, json={"action": "confirm"}).json()["code"] == "admin_delivery_payment_required"

    state["response"] = settled
    assert http.post(payment + "/check", headers=HEADERS).json() == {"paid": True}
    claimable = http.get(path, headers=HEADERS).json()
    assert claimable["line_delivery"] == "paid" and claimable["access"] == "preview"
    assert "claim_code" not in report
    assert len(claimable["claim_code"]) == 5 and claimable["claim_code"].isdigit()
    listed, = http.get("/api/life-reports", headers=HEADERS).json()["items"]
    assert listed["id"] == report["id"] and listed["access"] == "preview"
    found, = http.get(line, params={"report_id": claimable["claim_code"]}).json()["items"]
    assert found["id"] == report["id"]
    assert http.post(actions, headers=csrf, json={"action": "confirm"}).status_code == 200
    finish(http, app)
    delivered = http.post(f"{line}/{report['id']}/report", headers=csrf).json()
    assert delivered["access"] == "full" and delivered["chapters"]
    assert http.get(path, headers=HEADERS).json()["chapters"] == []
    monkeypatch.setattr(settings, "h5_checkout_enabled", False)
    monkeypatch.setattr(settings, "sunlands_payment_required", False)
    rolled_back = http.get(path, headers=HEADERS).json()
    assert rolled_back["line_delivery"] == "paid" and rolled_back["claim_code"] == claimable["claim_code"]
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1


def test_truemoney_uses_the_sunlands_quote_and_verified_callback(sunlands_settlement):
    from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_PAY_SINGLE

    http, _, _, _, path, state, calls, notice = sunlands_settlement
    method = "FM_ANTOM_TRUEMONEY"
    endpoint = path + "/payment"
    callback = "/api/life-reports/payment/sunlands/notify"
    notice = {**notice, "payMethodCode": method}
    paid = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])

    for limit in (None, "1.00"):
        state["true_money_limit"] = limit
        assert method not in http.get(endpoint + "/methods", headers=HEADERS).json()["methods"]
        assert http.post(endpoint + "/start", headers=HEADERS, json={"method": method}).status_code == 409
    assert SUNLANDS_PAY_SINGLE not in calls

    state.update(start_method=method, true_money_limit=notice["amount"])
    assert method in http.get(endpoint + "/methods", headers=HEADERS).json()["methods"]
    assert http.post(endpoint + "/start", headers=HEADERS, json={"method": method}).json() == {
        "redirect_url": state["pay_url"],
    }
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert http.post(callback, data=notice).json()["code"] == 0
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"

    state["response"] = paid
    assert http.post(callback, data=notice).json()["code"] == 1
    assert http.get(path, headers=HEADERS).json()["line_delivery"] == "paid"


@pytest.mark.parametrize("sunlands_settlement", [(10, "zh"), (10, "th")], indirect=True, ids=["zh", "th"])
@pytest.mark.parametrize("method", ["FM_ANTOM_LINEPAY", "FM_PAYPAL", "FM_ANTOM_PIX"])
def test_sunlands_start_distinguishes_the_general_cashier_from_channel_links(sunlands_settlement, method):
    http, _, payments, report, path, state, _, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method=method, pix_limit=notice["amount"])
    if method == "FM_ANTOM_LINEPAY":
        language = report["input"]["profile"]["language"]
        directory = "/epay-h5" if language == "zh" else "/epay-pc/"
        state["pay_url"] = f"https://epay.sunlands.com{directory}?orderNumber={notice['orderNumber']}&sign=fixture#/"
    result = http.post(path + "/payment/start", headers=HEADERS, json={"method": method})
    if method == "FM_ANTOM_LINEPAY":
        assert result.status_code == 503 and result.json()["code"] == "life_checkout_channel_link_missing"
        assert "redirect_url" not in result.json()
    else:
        assert result.status_code == 200 and result.json() == {"redirect_url": state["pay_url"]}
    assert payments.order_for(report["id"])["provider_order"] is None
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"


@pytest.mark.parametrize("sunlands_settlement", [(10, "zh"), (10, "th")], indirect=True, ids=["zh", "th"])
@pytest.mark.parametrize("method,pay_url", [
    ("FM_PAYPAL", "https://www.sandbox.paypal.com/checkoutnow?token=private-fixture-token&useraction=CONTINUE"),
    ("FM_ANTOM_PIX", "https://pix.example.test/authorize"),
], ids=["paypal", "pix"])
def test_custom_checkout_returns_to_the_same_report(sunlands_settlement, monkeypatch, caplog, method, pay_url):
    from backend.app.life_card_payments import PAYMENT_LOG, SUNLANDS_CREATE_ORDER, SUNLANDS_PAY_SINGLE

    http, _, payments, _, path, state, calls, _ = sunlands_settlement
    paid = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount="10.00")
    state.update(start_method=method, pay_url=pay_url, pix_limit=10)
    headers = {**HEADERS, "Origin": "https://ipplay.top"}
    start = path + "/payment/start"
    payload = {"method": method}

    with monkeypatch.context() as missing:
        missing.setattr(payments.settings, "sunlands_h5_return_url", "")
        assert http.post(start, headers=headers, json=payload).json()["code"] == "life_checkout_return_unavailable"
    different_origin = {**HEADERS, "Origin": "http://127.0.0.1:8885"}
    assert http.post(start, headers=different_origin, json=payload).json()["code"] == "life_checkout_return_unavailable"
    assert SUNLANDS_PAY_SINGLE not in calls

    with caplog.at_level("INFO", logger=PAYMENT_LOG.name):
        assert http.post(start, headers=headers, json=payload).json() == {"redirect_url": state["pay_url"]}
    if method == "FM_PAYPAL":
        assert "wallet_action=CONTINUE" in caplog.text and "private-fixture-token" not in caplog.text
    assert http.post(path + "/payment/check", headers=headers).json() == {"paid": False}
    assert http.get(path, headers=headers).json()["access"] == "preview"
    state["response"] = paid
    assert http.post(path + "/payment/check", headers=headers).json() == {"paid": True}
    assert http.get(path, headers=headers).json()["line_delivery"] == "paid"
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


def test_sunlands_preserves_the_epay_entry_for_the_original_order(client, monkeypatch, sunlands_phone_response):
    http, app, _, _ = client
    response = json.loads(sunlands_phone_response)
    number = response["data"]["orderNumber"]
    entry = f"https://epay.sunlands.com/epay-war/ep_pay/epayPay/payDirect.action?orderNumber={number}&termType=mobile"
    response["data"]["payDirectUrl"] = entry
    calls = []
    def upstream(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=response)
    sunlands_order_only(app, monkeypatch, upstream)
    path = f"/api/life-reports/{preview(http)['id']}/payment"
    assert http.post(path, headers=HEADERS).json()["checkout_url"] == entry
    assert http.get(path, headers=HEADERS).json()["checkout_url"] == entry
    assert calls == ["/tradeApi/trade/externalCreateOrder"]


@pytest.mark.parametrize("overrides,error", [
    ({"sunlands_base_url": "https://api-test.sunlands.com"}, "SUNLANDS_BASE_URL"),
    ({"sunlands_order_mobile": ""}, "Incomplete Sunlands payment configuration"),
    ({"sunlands_h5_return_url": "http://127.0.0.1:8885/thai-landing/report.html"}, "SUNLANDS_H5_RETURN_URL"),
])
def test_sunlands_production_rejects_invalid_checkout_configuration(overrides, error):
    from dataclasses import replace
    from backend.app.life_card_payments import LifeCardPayments

    settings = Settings(app_env="production", sunlands_payment_required=True, sunlands_order_only=True,
                        sunlands_app_secret="integration-test-secret", sunlands_order_mobile="13000000000",
                        sunlands_province_id="4", sunlands_h5_return_url="https://fate.example.test/thai-landing/report.html")
    with pytest.raises(RuntimeError, match=error):
        LifeCardPayments(None, replace(settings, **overrides))


@pytest.mark.parametrize("language", ["zh", "th"])
def test_paid_h5_rejects_bad_startup_config_and_recovers_the_original_report(
        language, postgres_url, monkeypatch, sunlands_phone_response):
    from dataclasses import replace
    from urllib.parse import parse_qs
    from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_QUERY_ORDER

    settings = Settings(database_url=postgres_url, app_env="production", sunlands_payment_required=True,
                        sunlands_order_only=True, sunlands_app_secret="integration-test-secret",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        sunlands_h5_return_url="https://ipplay.top/thai-landing/report.html",
                        providers={"qwen": ProviderConfig("test-key", "https://model.example/v1", "test")})

    async def write(self, bundle, **kwargs):
        fixture = thai_story_for if language == "th" else story_for
        return self.validate(json.dumps(fixture(bundle), ensure_ascii=False), bundle)

    monkeypatch.setattr(LifeWriter, "write", write)
    order_data = json.loads(sunlands_phone_response)["data"]
    number = order_data["orderNumber"]
    calls = []
    paid = False

    def gateway(request):
        assert request.url.host == "api-prod.sunlands.com"
        path = request.url.path
        calls.append(path)
        form = parse_qs(request.content.decode())
        if path == SUNLANDS_CREATE_ORDER:
            assert form["mobile"] == [settings.sunlands_order_mobile] and form["totalAmount"] == ["32.00"]
            assert form["returnUrl"] == [f"{settings.sunlands_h5_return_url}?id={report['id']}&lang={language}&payment_return=1"]
            return httpx.Response(200, content=sunlands_phone_response)
        assert path == SUNLANDS_QUERY_ORDER and json.loads(form["orderSerialNos"][0]) == [number]
        status = "PAID" if paid else "UNPAID"
        received, remaining = ("32.00", "0.00") if paid else ("0.00", "32.00")
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": order_data["stuId"], "channelCode": settings.sunlands_app_key,
            "currency": "THB", "orderType": "OVERSEAS_NORMAL", "orderStatus": status,
            "totalAmount": "32.00", "paidAmount": received, "unpaidAmount": remaining,
            "orderDetails": [{"subOrderSerialNo": number + "_1", "subOrderStatus": status,
                              "itemNo": settings.sunlands_item_no, "totalAmount": "32.00",
                              "payInfo": {"currency": "THB", "paidAmount": received, "totalAmount": "32.00"}}],
        }]})

    original = create_app(settings)
    sunlands_order_only(original, monkeypatch, gateway)
    with TestClient(original) as http:
        report = preview(http, language=language)
        assert report["checkout_enabled"] is True
        path = f"/api/life-reports/{report['id']}"
        assert http.get(path + "/payment", headers=HEADERS).status_code == 204

    for overrides, error in (
        ({"sunlands_order_only": False}, "Paid H5 requires SUNLANDS_ORDER_ONLY=true"),
        ({"sunlands_app_secret": ""}, "Incomplete Sunlands payment configuration"),
        ({"sunlands_order_mobile": ""}, "Incomplete Sunlands payment configuration"),
        ({"sunlands_h5_return_url": ""}, "SUNLANDS_H5_RETURN_URL"),
        ({"app_env": "development"}, "Paid H5 requires APP_ENV=production"),
    ):
        with pytest.raises(RuntimeError, match=error):
            create_app(replace(settings, **overrides))
    assert calls == []

    with TestClient(create_app(settings)) as recovered:
        current = recovered.get(path, headers=HEADERS).json()
        assert current["id"] == report["id"] and current["access"] == "preview"
        assert current["input"]["profile"]["language"] == language
        assert recovered.post(path + "/unlock", headers=HEADERS).status_code == 402
        wrong_origin = {**HEADERS, "Origin": "https://old-site.example.test"}
        invalid = recovered.post(path + "/payment", headers=wrong_origin, json={})
        assert invalid.status_code == 503 and invalid.json()["code"] == "life_checkout_return_unavailable"
        assert recovered.get(path + "/payment", headers=HEADERS).status_code == 204 and not calls
        response = recovered.post(path + "/payment", headers={**HEADERS, "Origin": "https://ipplay.top"}, json={})
        assert response.status_code == 200
        order = response.json()
        assert order["checkout_url"] == order_data["payDirectUrl"].replace("http://", "https://", 1)
        assert order["amount"] == 3200
        assert recovered.post(path + "/payment", headers=HEADERS, json={}).json() == order
        assert recovered.post(path + "/payment", headers=wrong_origin, json={}).json()["code"] == "life_checkout_return_unavailable"
        assert recovered.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
        assert recovered.get(path, headers=HEADERS).json()["access"] == "preview"
        paid = True
        assert recovered.post(path + "/payment/check", headers=HEADERS).json() == {"paid": True}
        claimed = recovered.get(path, headers=HEADERS).json()
        assert claimed["access"] == "preview" and claimed["line_delivery"] == "paid" and claimed["claim_code"]
    assert calls == [SUNLANDS_CREATE_ORDER, SUNLANDS_QUERY_ORDER, SUNLANDS_QUERY_ORDER]
