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
from backend.tests.test_lunamu import ANSWERS, COLOR_ONLY, GOALS_ONLY

client = test_life_reports.client
sunlands_phone_response = test_life_reports.sunlands_phone_response


def test_swapped_domains_only_allow_old_wallet_origin_for_existing_zx_orders():
    from types import SimpleNamespace
    new, old = "https://fateluma.top", "https://fatescope.top"
    service = SimpleNamespace(settings=SimpleNamespace(sunlands_h5_return_url=new + "/zx/"))
    def url(origin, existing=True, lunamu=True):
        return LifeCardPayments.report_return_url(service, "sample", "th-TH", origin,
                                                  lunamu=lunamu, existing_order=existing)
    suffix = "/zx/?id=sample&lang=th&payment_return=1"
    assert url(new, False) == url(new) == url(None, False) == new + suffix
    assert url(old) == old + suffix
    assert url(old, False) is None
    assert url(old, lunamu=False) is None
    assert url("https://fatescope.top.example.org") is None
    service.settings.sunlands_h5_return_url = "https://zx.example.test/zx/"
    assert url(old) is None


@pytest.mark.parametrize("preload,device_headers,device_type", [
    (False, {"User-Agent": "Mozilla/5.0 (Linux; Android 13)"}, "Android"),
    (True, {"Sec-CH-UA-Platform": '"iOS"'}, "iOS"),
    ("wallet", {"User-Agent": "Mozilla/5.0 (Linux; Android 13) FBAV/123"}, "Android"),
    ("revoked", {"Sec-CH-UA-Platform": '"iOS"'}, "iOS"),
    *((case, {"User-Agent": "Mozilla/5.0 (Linux; Android 13) FBAV/123"}, "Android") for case in
      ("not-sent", "unknown", "recover", "reconcile", "quote-error", "wallet-connect", "wallet-unknown", "wallet-closed")),
], ids=["cold-android", "preloaded-ios", "direct-wallet", "auto-revoked", "not-sent", "unknown", "recover",
        "reconcile", "quote-error", "wallet-connect", "wallet-unknown", "wallet-closed"])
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
            if calls.count(SUNLANDS_CREATE_ORDER) == 1:
                if preload == "not-sent":
                    raise httpx.ConnectTimeout("before send")
                if preload == "unknown":
                    raise httpx.ReadTimeout("response lost")
                if preload in ("recover", "reconcile"):
                    incomplete = {**order_phone["data"], "totalAmount": None}
                    return httpx.Response(200,json={**order_phone, "data": incomplete})
            assert form["mobile"] == ["13000000000"]
            assert form["itemPrice"] == form["totalAmount"] == [amount]
            assert form["returnUrl"] == [f"{origin}/zx/?id={report_id}&lang=zh&payment_return=1"]
            return httpx.Response(200, json=order_phone)
        if request.method == "HEAD":
            return httpx.Response(302, headers={"Location":
                f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test-signature"})
        if request.url.path == SUNLANDS_LOAD_CHECKOUT:
            if preload == "quote-error" and calls.count(SUNLANDS_LOAD_CHECKOUT) == 1:
                return httpx.Response(503)
            assert form["deviceType"] == [device_type]
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "currency": "THB", "totalAmount": amount, "waitPaidAmount": amount,
                "paymentStatus": "UNPAID", "payBankList": [{"payMethodCode": SUNLANDS_TRUEMONEY}],
            }})
        if request.url.path == SUNLANDS_PAY_SINGLE:
            if calls.count(SUNLANDS_PAY_SINGLE) == 1:
                if preload == "wallet-connect":
                    raise httpx.ConnectError("connection unavailable")
                if preload in ("wallet-unknown", "wallet-closed"):
                    raise httpx.ReadTimeout("response lost")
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
    preferences = GOALS_ONLY if preload in ("wallet", "revoked") else COLOR_ONLY if preload else ANSWERS
    with payments.store.connect() as db:
        db.execute("UPDATE life_reports SET input=(input::jsonb || %s::jsonb)::text WHERE id=%s",
                   (json.dumps({"lunamu": preferences}), report_id))
    admin = app.state.h5_admin
    original = report["claim_code"]
    paid_code = "Z" + original
    unpaid = http.get(path, headers=headers).json()
    assert unpaid["line_delivery"] == "payment_required" and "claim_code" not in unpaid
    assert unpaid["input"]["lunamu"] == preferences
    assert unpaid["payment_prepare_enabled"]
    assert unpaid["price"] == {"amount": 3200, "currency": "THB", "display": "฿32", "mode": "sunlands_order_only"}
    assert http.post(path + "/unlock", headers=headers).status_code == 402
    with pytest.raises(HTTPException, match="admin_delivery_payment_required"):
        http.portal.call(admin.line_delivery_action, report_id, "confirm", "test")

    if isinstance(preload, str) and preload not in ("wallet", "revoked"):
        prepare = path + "/payment?prepare=true&wallet=true"
        def request():
            return http.post(prepare, headers=headers, json={})
        failed = request()
        before = payments.order_for(report_id)
        if preload == "unknown":
            assert failed.status_code == request().status_code == 409
            assert calls == [SUNLANDS_CREATE_ORDER]
            assert payments._claim_lunamu_reconciliation() == []
            return
        assert failed.status_code == 503, failed.text
        if preload in ("not-sent", "recover", "reconcile"):
            assert failed.json()["code"] == "life_order_prepare_retry"
        if preload == "reconcile":
            with payments.store.connect() as db:
                db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                    '{attemptStartedAt}', to_jsonb(%s::double precision))::text WHERE report_id=%s""",(time()-90,report_id))
            claimed = payments._claim_lunamu_reconciliation()
            assert len(claimed) == 1 and not payments._claim_lunamu_reconciliation()
            assert not http.portal.call(payments.confirm_sunlands, claimed[0])
        cancelled = preload == "wallet-closed"
        recovered = request()
        assert recovered.status_code == 200, recovered.text
        assert payments.order_for(report_id)["reference"] == before["reference"]
        assert calls.count(SUNLANDS_CREATE_ORDER) == (2 if preload=="not-sent" else 1)
        assert calls.count(SUNLANDS_QUERY_ORDER) == int(preload in ("recover","reconcile","wallet-unknown","wallet-closed"))
        assert calls.count(SUNLANDS_PAY_SINGLE) == (2 if preload in ("wallet-connect","wallet-closed") else 1)
        if preload == "wallet-unknown":
            assert recovered.json()["redirect_url"] is None and not wallet_count
        else:
            assert recovered.json()["redirect_url"].endswith("fixture-1") and recovered.json()["reuse_seconds"] > 0
            assert request().json()["redirect_url"] == recovered.json()["redirect_url"] and wallet_count == 1
        from h5_admin.lunamu_line_stats import PaymentFilters, read_journey
        assert read_journey(payments.store,PaymentFilters())["summary"]["orders"] == 0
        return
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
