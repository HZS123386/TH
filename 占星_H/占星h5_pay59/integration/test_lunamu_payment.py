import asyncio
from dataclasses import replace
import json
from time import time
from unittest.mock import patch
from urllib.parse import parse_qs
from uuid import uuid4

from fastapi import HTTPException
import httpx
import pytest

from backend.app.life_card_payments import (
    LifeCardPayments,
    SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_TRUEMONEY,
)
from backend.tests import test_life_reports
from backend.tests.test_life_reports import HEADERS, PROFILE, finish, sunlands_order_only
from backend.tests.test_lunamu import ANSWERS, COLOR_ONLY, CURRENT

client = test_life_reports.client
sunlands_phone_response = test_life_reports.sunlands_phone_response


def test_pay59_keeps_returns_on_the_configured_origin_or_its_local_vite_port():
    from types import SimpleNamespace
    origin = "http://127.0.0.1:8059"
    settings = SimpleNamespace(sunlands_h5_return_url=origin + "/zx/", app_env="development")
    service = SimpleNamespace(settings=settings)
    def url(value):
        return LifeCardPayments.report_return_url(service, "sample", "th-TH", value, lunamu=True)
    assert url(origin) == origin + "/zx/?id=sample&lang=th&payment_return=1"
    for local in ("http://127.0.0.1:5159", "http://127.0.0.1:4159", "http://localhost:8059"):
        assert url(local) == local + "/zx/?id=sample&lang=th&payment_return=1"
    assert url("http://localhost:5159.example.test") is None
    assert url("http://127.0.0.1:8019") is None
    settings.app_env = "production"
    assert url("http://127.0.0.1:5159") is None
    assert url("https://other.example.test") is None


@pytest.mark.parametrize("preload,device_headers,device_type", [
    (False, {"User-Agent": "Mozilla/5.0 (Linux; Android 13)"}, "Android"),
    (True, {"Sec-CH-UA-Platform": '"iOS"'}, "iOS"),
    ("wallet", {"User-Agent": "Mozilla/5.0 (Linux; Android 13) FBAV/123"}, "Android"),
    ("revoked", {"Sec-CH-UA-Platform": '"iOS"'}, "iOS"),
], ids=["cold-android", "preloaded-ios", "direct-wallet", "auto-revoked"])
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
    amount = "59.00"
    order_phone["data"]["totalAmount"] = amount
    order_phone["data"]["orderDetails"][0]["itemPrice"] = amount
    number = order_phone["data"]["orderNumber"]
    item = "193261216000901"
    order_phone["data"]["orderDetails"][0]["itemNo"] = item
    visit = str(uuid4())
    headers = {**HEADERS, **device_headers, "Origin": origin, "X-Visit-Id": visit}
    assert http.post("/api/landing/visits", json={"id": visit}, headers=headers).status_code == 200
    calls = []
    wallet_count = 0
    paid, cancelled, revoked = False, False, False

    def gateway(request):
        nonlocal wallet_count
        calls.append(request.url.path)
        form = parse_qs(request.content.decode())
        if request.url.path == SUNLANDS_CREATE_ORDER:
            assert form["mobile"] == ["13000000000"]
            assert form["itemNo"] == [item] and form["itemTitle"] == ["FATE·TAROT"]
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
                "orderNumber": number, "actionType": "REDIRECT", "payUrl": f"https://tmn.app.link/gncscanb?codeValue=fixture-{wallet_count}",
            }})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        state, received, due = ("PAID", amount, "0.00") if paid else ("UNPAID", "0.00", amount)
        if revoked:
            state = "REVOKED"
        attempts = [{"bankOrderNumber": "CLOSED_1", "payStatus": "CANCELLED", "tradeStatus": "fail",
                     "methodCode": SUNLANDS_TRUEMONEY, "amount": amount}] if cancelled else []
        return httpx.Response(200, json={"retCode": "0", "data": [{
            "orderSerialNo": number, "stuId": 12345, "channelCode": "sunlands_fb_fate", "currency": "THB",
            "orderType": "OVERSEAS_NORMAL", "orderStatus": state, "totalAmount": amount, "revokedReason": "AUTO" if revoked else "",
            "paidAmount": received, "unpaidAmount": due, "orderDetails": [{
                "subOrderSerialNo": number + "_1", "subOrderStatus": state, "itemNo": item, "totalAmount": amount,
                "payInfo": {"currency": "THB", "paidAmount": received, "totalAmount": amount, "payDetails": attempts},
            }],
        }]})

    payments = sunlands_order_only(app, monkeypatch, gateway)
    monkeypatch.setattr(payments, "settings", replace(payments.settings, sunlands_order_mobile="13000000000",
                                                       sunlands_h5_return_url=origin + "/zx/"))
    answers = {False: ANSWERS, True: COLOR_ONLY}.get(preload, CURRENT)
    with payments.store.connect() as db:
        db.execute("UPDATE life_reports SET input=(input::jsonb || %s::jsonb)::text WHERE id=%s",
                   (json.dumps({"lunamu": answers}), report_id))
    admin = app.state.h5_admin
    original = report["claim_code"]
    paid_code = "ZX" + original
    for query in (paid_code, "Z" + original):
        assert admin.line_contacts(7, query, "pending", 1)["total"] == 0
    unpaid = http.get(path, headers=headers).json()
    assert unpaid["line_delivery"] == "payment_required" and "claim_code" not in unpaid
    assert unpaid["payment_prepare_enabled"]
    assert unpaid["price"] == {"amount": 5900, "currency": "THB", "display": "฿59", "mode": "sunlands_order_only"}
    assert http.post(path + "/unlock", headers=headers).status_code == 402
    with pytest.raises(HTTPException, match="admin_delivery_payment_required"):
        http.portal.call(admin.line_delivery_action, report_id, "confirm", "test")

    warming = preload in ("wallet", "revoked")
    if warming:
        prepare = path + "/payment?prepare=true&wallet=true"
        warm_headers = {**headers, "X-ZX-Transfer":"1"}
        result = http.post(prepare, headers=warm_headers, json={})
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        assert result.json()["redirect_url"].endswith("fixture-1") and result.json()["ticket"]
        assert http.post(prepare, headers=headers, json={}).json()["redirect_url"] == result.json()["redirect_url"]
        assert calls.count(SUNLANDS_PAY_SINGLE) == 1 and SUNLANDS_QUERY_ORDER not in calls
        assert admin.detail(report_id)["payment"][0]["status"] == "unpaid"
        from h5_admin.lunamu_line_stats import PaymentFilters, read_journey
        def counts():
            return read_journey(payments.store, PaymentFilters())["summary"]
        assert counts()["orders"] == counts()["link_people"] == 0
        event = {"page":"preview_report", "action":"open_payment","kind":"action","state":"visible",
                 "page_view_id":str(uuid4()), "payment_report_id":report_id, "occurred_at":time(), "visible_ms":50}
        batch = {"id":visit, "events":[{**event,"sequence":1},{**event,"sequence":2}]}
        assert http.post("/api/landing/visits", json=batch, headers=headers).status_code == 200
        assert counts()["orders"] == counts()["link_people"] == 1
        assert admin.detail(report_id)["payment"][0]["status"] == "pending"
        if preload == "revoked":
            revoked = True
            with payments.store.connect() as db:
                db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                    '{lunamuWallet,startedAt}', to_jsonb(%s::double precision))::text WHERE report_id=%s""",
                           (time() - 25 * 3600, report_id))
            orders = payments._claim_lunamu_reconciliation()
            assert len(orders) == 1 and not http.portal.call(payments.confirm_sunlands, orders[0])
            assert admin.detail(report_id)["payment"][0]["status"] == "cancelled"
            assert http.post(path + "/payment/check",headers=headers).json()=={"paid":False,"wallet_state":"expired"}
            assert http.post(path + "/payment/start",headers=headers,json={"method":SUNLANDS_TRUEMONEY,"checkout":"pay"}).json()["wallet_state"] == "expired"
            assert "redirectUrl" not in payments.order_for(report_id)["sunlands_order"]
            assert "claim_code" not in http.get(path, headers=headers).json() and wallet_count==1
            return
    elif preload:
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
    if not warming:
        with patch.object(payments, "report_return_url", wraps=payments.report_return_url) as return_url, \
                patch.object(payments, "order_for", wraps=payments.order_for) as lookup:
            assert http.post(start, headers=headers, json=body).json() == {"redirect_url": "https://tmn.app.link/gncscanb?codeValue=fixture-1"}
            return_url.assert_called_once()
            if preload:
                lookup.assert_called_once_with(report_id)
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == 1
    if warming:
        assert calls[previous:] == []  # The first tap uses the prepared URL.
    elif preload:
        assert calls[previous:] == [SUNLANDS_PAY_SINGLE]
    assert admin.detail(report_id)["payment"][0]["status"] == "pending"
    assert http.post(path + "/payment/check", headers=headers).json() == {"paid": False}
    assert admin.detail(report_id)["payment"][0]["status"] == "pending"
    assert http.post(start, headers=headers, json=body).json()["redirect_url"] == "https://tmn.app.link/gncscanb?codeValue=fixture-1"
    assert wallet_count == 1

    transfer = {**headers, "X-ZX-Transfer": "1"}
    external = {**headers, "X-Report-Key": "j" * 48, "X-ZX-Report": report_id}
    other = {**external, "X-Report-Key": "o" * 48}
    redeem = path + "/payment/continue"
    result = http.post(start, headers=transfer, json=body).json()
    assert http.get(path, headers=external).status_code == 404
    ticket = {"ticket": result["ticket"]}
    with patch("backend.app.lunamu_handoff.time.time", return_value=time() + 310):
        assert http.post(redeem, headers=external, json=ticket).status_code == 410
    result = http.post(start, headers=transfer, json=body).json()
    assert http.post(redeem, headers=other, json=ticket).status_code == 410
    ticket = {"ticket": result["ticket"]}
    assert result["ticket"] not in payments.order_for(report_id)["sunlands_order"]
    previous = len(calls)
    continuation = http.post(redeem, headers=external, json=ticket)
    assert continuation.status_code == 200 and continuation.headers["cache-control"] == "no-store"
    assert continuation.json()["redirect_url"] == result["redirect_url"] and not continuation.json()["paid"]
    assert continuation.json()["visit_id"] == visit
    assert http.post(redeem, headers=other, json=ticket).status_code == 410
    assert http.get(path, headers=other).status_code == 404
    assert http.get(path, headers={**external,"X-ZX-Report":"other"}).status_code == 404
    assert http.get(path, headers=external).json()["line_delivery"] == "payment_required"
    assert http.post(path + "/app-login-code", headers=external).status_code == 404
    assert http.delete(path, headers=external).status_code == 404
    assert http.post(path + "/unlock", headers=external).status_code == 402
    assert http.post("/api/landing/visits",json={"id":visit},headers=external).status_code == 200
    assert len(calls) == previous and wallet_count == 1
    assert http.post(path + "/payment/check", headers=external).json() == {"paid": False}
    cancelled = True
    assert http.post(start, headers=headers, json=body).json()["redirect_url"] == "https://tmn.app.link/gncscanb?codeValue=fixture-2"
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
    for query in (original, paid_code, paid_code.lower(), "Z" + original, "z" + original):
        contacts = admin.line_contacts(7, query, "pending", 1)
        assert contacts["total"] == 1
        assert contacts["items"][0]["id"] == report_id and contacts["items"][0]["claim_code"] == paid_code
    finish(http, app)
    public = http.get(path, headers=headers).json()
    assert public["claim_code"] == paid_code
    assert public["line_delivery"] == "paid" and public["access"] == "full"
    assert public["full_state"] == "ready" and public["generation_progress"]["percent"] == 100
    assert http.get(path, headers={**headers, "X-Report-Key": "x" * 48}).status_code == 404
    assert http.get(path, headers=external).json()["claim_code"] == paid_code
    assert http.post(path + "/payment/check", headers=external).json() == {"paid": True, "claim_code": paid_code}
    with patch("backend.app.lunamu_handoff.time.time", return_value=time() + 86410):
        assert http.get(path, headers=external).status_code == 404
    assert admin.report(report_id)["line_confirmed_at"] is None
    http.portal.call(admin.line_delivery_action, report_id, "confirm", "test")
    finish(http, app)
    delivered = admin.line_contact_report(report_id)
    assert delivered["access"] == "full" and delivered["claim_code"] == paid_code
    public = http.get(path, headers=headers).json()
    assert public["line_delivery"] == "paid" and public["access"] == "full"
    assert public["chapters"] == delivered["chapters"]
