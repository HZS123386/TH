import asyncio
from dataclasses import replace
import json
from time import time
from unittest.mock import patch
from urllib.parse import parse_qs

from fastapi import HTTPException
import httpx
import pytest

from backend.app.life_card_payments import (
    SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_TRUEMONEY,
)
from backend.tests import test_life_reports
from backend.tests.test_life_reports import HEADERS, PROFILE, finish, sunlands_order_only
from backend.tests.test_lunamu import ANSWERS, COLOR_ONLY

client = test_life_reports.client
sunlands_phone_response = test_life_reports.sunlands_phone_response


@pytest.mark.parametrize("preload,device_headers,device_type", [
    (False, {"User-Agent": "Mozilla/5.0 (Linux; Android 13)"}, "Android"),
    (True, {"Sec-CH-UA-Platform": '"iOS"'}, "iOS"),
], ids=["cold-android", "preloaded-ios"])
def test_lunamu_truemoney_returns_to_verified_line_delivery(
    client, monkeypatch, sunlands_phone_response, preload, device_headers, device_type,
):
    http, app, _, _ = client
    response = http.post("/api/life-reports", headers=HEADERS, json={"profile": PROFILE, "year": 2027, "report_kind": "fortune"})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["preview_state"] == "ready"
    report_id = report["id"]
    origin = "https://zx.example.test"
    path = f"/api/life-reports/{report_id}"
    order_phone = json.loads(sunlands_phone_response)
    amount = "32.00"
    order_phone["data"]["totalAmount"] = amount
    order_phone["data"]["orderDetails"][0]["itemPrice"] = amount
    number = order_phone["data"]["orderNumber"]
    item = order_phone["data"]["orderDetails"][0]["itemNo"]
    headers = {**HEADERS, **device_headers, "Origin": origin}
    calls = []
    wallet_count = 0
    paid, cancelled = False, False

    def gateway(request):
        nonlocal wallet_count
        calls.append(request.url.path)
        form = parse_qs(request.content.decode())
        if request.url.path == SUNLANDS_CREATE_ORDER:
            assert form["mobile"] == ["13000000000"]
            assert form["itemPrice"] == form["totalAmount"] == [amount]
            assert form["returnUrl"] == [f"{origin}/zx/?id={report_id}&lang=zh&payment_return=1"]
            return httpx.Response(200, json=order_phone)
        if request.method == "HEAD":
            return httpx.Response(302, headers={"Location":
                f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test-signature"})
        if request.url.path == SUNLANDS_LOAD_CHECKOUT:
            assert form["deviceType"] == [device_type]
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "currency": "THB", "totalAmount": amount, "waitPaidAmount": amount,
                "paymentStatus": "UNPAID", "payBankList": [{"payMethodCode": SUNLANDS_TRUEMONEY}],
            }})
        if request.url.path == SUNLANDS_PAY_SINGLE:
            assert form["payMethodCode"] == [SUNLANDS_TRUEMONEY] and form["payAmountInput"] == [amount]
            assert form["deviceType"] == [device_type] and "payBizContent" not in form
            if wallet_count == 0:
                # The click reserves a wallet attempt before a direct cashier link exists.
                assert admin.detail(report_id)["payment"][0]["status"] == "unpaid"
            wallet_count += 1
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "actionType": "REDIRECT", "payUrl": f"https://wallet.example.test/{wallet_count}",
            }})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        state, received, due = ("PAID", amount, "0.00") if paid else ("UNPAID", "0.00", amount)
        attempts = [{"bankOrderNumber": "CLOSED_1", "payStatus": "CANCELLED", "tradeStatus": "fail",
                     "methodCode": SUNLANDS_TRUEMONEY, "amount": amount}] if cancelled else []
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": 12345, "channelCode": "sunlands_fb_fate", "currency": "THB",
            "orderType": "OVERSEAS_NORMAL", "orderStatus": state, "totalAmount": amount,
            "paidAmount": received, "unpaidAmount": due, "orderDetails": [{
                "subOrderSerialNo": number + "_1", "subOrderStatus": state, "itemNo": item, "totalAmount": amount,
                "payInfo": {"currency": "THB", "paidAmount": received, "totalAmount": amount, "payDetails": attempts},
            }],
        }]})

    payments = sunlands_order_only(app, monkeypatch, gateway)
    monkeypatch.setattr(payments, "settings", replace(payments.settings, sunlands_order_mobile="13000000000",
                                                       sunlands_h5_return_url=origin + "/zx/"))
    with payments.store.connect() as db:
        db.execute("UPDATE life_reports SET input=(input::jsonb || %s::jsonb)::text WHERE id=%s",
                   (json.dumps({"lunamu": COLOR_ONLY if preload else ANSWERS}), report_id))
    admin = app.state.h5_admin
    original = report["claim_code"]
    paid_code = "Z" + original
    unpaid = http.get(path, headers=headers).json()
    assert unpaid["line_delivery"] == "payment_required" and "claim_code" not in unpaid
    assert unpaid["payment_prepare_enabled"]
    assert unpaid["price"] == {"amount": 3200, "currency": "THB", "display": "฿32", "mode": "sunlands_order_only"}
    assert http.post(path + "/unlock", headers=headers).status_code == 402
    with pytest.raises(HTTPException, match="admin_delivery_payment_required"):
        http.portal.call(admin.line_delivery_action, report_id, "confirm", "test")

    if preload:
        first = http.post(path + "/payment?prepare=true", headers=headers, json={})
        assert first.status_code == 200
        assert http.post(path + "/payment?prepare=true", headers=headers, json={}).json()["reference"] == first.json()["reference"]
        assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == 1
        assert SUNLANDS_PAY_SINGLE not in calls and SUNLANDS_QUERY_ORDER not in calls
        assert admin.detail(report_id)["payment"][0]["status"] == "unpaid"
        assert admin.line_contacts(7, paid_code, "pending", 1)["total"] == 0
    previous = len(calls)
    start = path + "/payment/start"
    body = {"method": SUNLANDS_TRUEMONEY, "checkout": "pay"}
    assert http.post(start, headers={**headers, "X-Report-Key": "z" * 48}, json=body).status_code == 404
    with patch.object(payments, "report_return_url", wraps=payments.report_return_url) as return_url, \
            patch.object(payments, "order_for", wraps=payments.order_for) as lookup:
        assert http.post(start, headers=headers, json=body).json() == {"redirect_url": "https://wallet.example.test/1"}
        return_url.assert_called_once()
        if preload:
            lookup.assert_called_once_with(report_id)
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == 1
    if preload:
        assert calls[previous:] == [SUNLANDS_PAY_SINGLE]
    assert admin.detail(report_id)["payment"][0]["status"] == "pending"
    assert http.post(path + "/payment/check", headers=headers).json() == {"paid": False}
    assert admin.detail(report_id)["payment"][0]["status"] == "pending"
    assert http.post(start, headers=headers, json=body).json()["redirect_url"] == "https://wallet.example.test/1"
    assert wallet_count == 1

    cancelled = True
    assert http.post(start, headers=headers, json=body).json()["redirect_url"] == "https://wallet.example.test/2"
    assert wallet_count == 2 and calls.count(SUNLANDS_CREATE_ORDER) == 1
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "subOrderNumber": number + "_1",
              "orderNumber": number, "userId": "12345", "itemNo": item, "amount": amount,
              "orderType": "OVERSEAS_NORMAL", "currency": "THB"}
    notify = "/api/life-reports/payment/sunlands/notify"
    assert http.post(notify, data=notice).status_code == 409
    assert "claim_code" not in http.get(path, headers=headers).json()
    paid = True
    if preload:
        with payments.store.connect() as db:
            db.execute("""
                UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                    '{lunamuWallet,startedAt}', to_jsonb(%s::double precision))::text WHERE report_id=%s
            """, (time() - 60, report_id))

        async def recover():
            stop = asyncio.Event()
            await asyncio.wait_for(payments.recover_lunamu_payments(stop, stop.set), timeout=4)

        http.portal.call(recover)
        assert payments.verified_sunlands_order(payments.order_for(report_id))
    assert http.post(notify, data=notice).json()["code"] == 1
    assert http.post(path + "/payment/check", headers=headers).json() == {"paid": True, "claim_code": paid_code}
    assert admin.detail(report_id)["payment"][0]["status"] == "paid"
    assert http.post(start, headers=headers, json=body).json() == {"paid": True, "claim_code": paid_code, "redirect_url": None}
    assert wallet_count == 2
    for query in (original, paid_code, paid_code.lower()):
        contacts = admin.line_contacts(7, query, "pending", 1)
        assert contacts["total"] == 1
        assert contacts["items"][0]["id"] == report_id and contacts["items"][0]["claim_code"] == paid_code
    finish(http, app)
    public = http.get(path, headers=headers).json()
    assert public["claim_code"] == paid_code
    assert public["line_delivery"] == "paid" and public["access"] == "full"
    assert public["full_state"] == "ready" and public["generation_progress"]["percent"] == 100
    assert http.get(path, headers={**headers, "X-Report-Key": "x" * 48}).status_code == 404
    assert admin.report(report_id)["line_confirmed_at"] is None
    http.portal.call(admin.line_delivery_action, report_id, "confirm", "test")
    finish(http, app)
    delivered = admin.line_contact_report(report_id)
    assert delivered["access"] == "full" and delivered["claim_code"] == paid_code
    public = http.get(path, headers=headers).json()
    assert public["line_delivery"] == "paid" and public["access"] == "full"
    assert public["chapters"] == delivered["chapters"]
