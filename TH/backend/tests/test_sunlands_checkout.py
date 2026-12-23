"""Restore the JY checkout contract with synthetic gateways and isolated report owners."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from copy import deepcopy
from hashlib import sha256
import json
from threading import Event
from time import monotonic, sleep, time
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from fastapi import HTTPException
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
from backend.app.tarot_readings import TarotOverviewRequest, TarotReadings
from backend.tests.test_life_reports import HEADERS, client, finish, preview, story_for, thai_story_for, sunlands_phone_response


def save_tarot_preview(app, settings, checkout, reading=None):
    body = TarotOverviewRequest.model_validate({
        name: value for name, value in checkout.items() if name in TarotOverviewRequest.model_fields
    })
    readings = TarotReadings(app.state.life_reports.store, settings, asyncio.Semaphore(1))
    key = (checkout["report_id"], readings.preview_input_hash(body))
    readings.formal_report(key, body=body)
    reading = reading or {"source": "word", "language": body.language, "summary": "Fixture summary",
                          "cards": [{**card.model_dump(), "meaning": "Fixture meaning",
                                     "interpretation": "Fixture preview, followed by a longer report."} for card in body.cards]}
    return readings.complete_formal(key, reading)["payload"]


@pytest.fixture
def tarot_quote_checkout(postgres_url, monkeypatch, sunlands_phone_response, request):
    origin, number, item = "http://127.0.0.1:8000", "OFFLINE_PHONE_ORDER_001", "123456789"
    product = getattr(request, "param", "t32")
    settings = Settings(database_url=postgres_url, sunlands_order_only=True, sunlands_app_secret="synthetic-secret",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4", tarot_sunlands_item_no=item,
                        tarot_sunlands_product_no="123456", tarot_checkout_enabled=True, tarot_prepare_enabled=True,
                        tarot_static_library_enabled=product == "mira", tarot_web_copy=product == "t59",
                        tarot_sunlands_return_url=origin + "/tarot/")
    price = 59 if product == "t59" else 32
    total = f"{price}.00"
    if settings.tarot_web_copy:
        item = json.loads((settings.tarot_web_dir / "checkout.json").read_text(encoding="utf-8"))["itemNo"]
    form = {"report_id": "MIRA-QUOTE-CHECK", "request_key": "a" * 32, "language": "zh", "topic": "general",
            "question": "Synthetic question", "spread_id": "single", "cards": [{"id": 0, "reversed": False}]}
    state = {"paid": False, "quote": {"orderNumber": number, "currency": "THB", "totalAmount": total,
             "waitPaidAmount": total, "paymentStatus": "UNPAID",
             "payBankList": [{"payMethodCode": "FM_ANTOM_TRUEMONEY", "payMaxLimitAmount": total}]}}
    calls = []

    async def gateway(request):
        calls.append(request.url.path)
        if request.method == "POST":
            assert request.url.host == "apigw.hillstg.com"
        if request.url.path == SUNLANDS_CREATE_ORDER:
            assert request.extensions["timeout"] == {"connect": 20, "read": 50, "write": 20, "pool": 20}
            page = urlsplit(parse_qs(request.content.decode())["returnUrl"][0])
            state["return_token"] = parse_qs(page.fragment)["payment-return"][0]
            data = json.loads(sunlands_phone_response)
            data["data"]["totalAmount"] = price
            data["data"]["orderDetails"][0].update(itemNo=item, itemPrice=price)
            return httpx.Response(200, json=data)
        if request.method == "HEAD":
            if state.get("head_timeouts", 0):
                state["head_timeouts"] -= 1
                raise httpx.ReadTimeout("cashier read", request=request)
            return httpx.Response(302, headers={"Location":
                f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=synthetic-signature"})
        if request.url.path == SUNLANDS_LOAD_CHECKOUT:
            if hook := state.get("at_quote"):
                await hook()
            return httpx.Response(200, json={"code": "1", "data": state["quote"]})
        if request.url.path == SUNLANDS_PAY_SINGLE:
            assert request.extensions["timeout"]["read"] == 20
            state.setdefault("pay_forms", []).append(parse_qs(request.content.decode()))
            await asyncio.sleep(state.get("pay_delay", 0))
            if hook := state.get("at_pay"):
                await hook()
            if reply := state.pop("pay_reply", None):
                return reply
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "actionType": "REDIRECT",
                "payUrl": state.get("wallet_url", "https://wallet.example.test/truemoney")}})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        if failures := state.get("query_failures"):
            failure = failures.pop(0)
            if isinstance(failure, int):
                return httpx.Response(failure)
            raise failure("synthetic query failure", request=request)
        paid, status = state["paid"], "PAID" if state["paid"] else "UNPAID"
        result = {
            "orderSerialNo": number, "stuId": 12345, "channelCode": settings.sunlands_app_key,
            "currency": "THB", "orderType": "NORMAL", "orderStatus": status, "totalAmount": total,
            "paidAmount": total if paid else "0.00", "unpaidAmount": "0.00" if paid else total,
            "orderDetails": [{"itemNo": item, "subOrderSerialNo": number + "_1", "subOrderStatus": status,
                              "totalAmount": total, "payInfo": {"currency": "THB", "totalAmount": total,
                                                                 "paidAmount": total if paid else "0.00"}}]}
        if change := state.get("change_query"):
            change(result)
        return httpx.Response(200, json={"retCode": "0", "data": [result]})

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *_: None)
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, gateway)
    save_tarot_preview(app, settings, form)
    with TestClient(app, base_url=origin) as http:
        yield http, payments, form, state, calls


def set_saved_gateway(payments, number, gateway):
    with payments.store.connect() as db:
        assert db.execute("""UPDATE life_card_payments SET sunlands_gateway=%s,
                         sunlands_order=jsonb_set(sunlands_order::jsonb,'{gateway}',to_jsonb(%s::text))::text
                         WHERE sunlands_order_number=%s AND provider_order IS NULL""",
                          (gateway, gateway, number)).rowcount == 1


def test_tarot_legacy_preparation_resumes_and_reconciles_on_new_gateway(tarot_quote_checkout):
    http, payments, form, state, calls = tarot_quote_checkout
    path = "/api/tarot/payment"
    assert http.post(path + "/prepare", json=form).json()["state"] == "prepared"
    number = state["quote"]["orderNumber"]
    legacy = "https://api-prod.sunlands.com"
    set_saved_gateway(payments, number, legacy)
    before = payments.from_sunlands_number(number)
    assert payments.prepared_tarot_order(before)["order_number"] == number
    launched = http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY"}).json()
    assert launched["order_reference"] == before["reference"]
    with payments.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(
                      sunlands_order::jsonb,'{tarotReconcileAfter}','0')::text WHERE reference=%s""",
                   (before["reference"],))
    state["paid"] = True
    asyncio.run(payments.reconcile_sunlands_orders())
    saved = payments.from_sunlands_number(number)
    assert payments.verified_sunlands_order(saved)
    assert saved["provider_order"] == legacy + "/" + number
    assert saved["sunlands_gateway"] == json.loads(saved["sunlands_order"])["gateway"] == legacy
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert json.loads(saved["sunlands_order"])["paymentChecks"][-1]["source"] == "reconciliation"


@pytest.mark.parametrize("timeouts", [1, 2])
def test_tarot_prepare_retries_only_cashier_head(tarot_quote_checkout, timeouts):
    http, payments, form, state, calls = tarot_quote_checkout
    state["head_timeouts"] = timeouts
    response = http.post("/api/tarot/payment/prepare", json=form)
    assert calls[0] == SUNLANDS_CREATE_ORDER
    assert calls[1] == calls[2] and calls[1].endswith("/payDirect.action")
    if timeouts == 1:
        assert response.status_code == 200 and response.json()["state"] == "prepared"
        assert calls[3:] == [SUNLANDS_LOAD_CHECKOUT]
    else:
        assert response.status_code == 503 and len(calls) == 3
        assert http.post("/api/tarot/payment/prepare", json=form).json()["state"] == "prepared"
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1
    assert SUNLANDS_PAY_SINGLE not in calls
    row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(form["request_key"]))
    assert not payments.verified_sunlands_order(row)


@pytest.fixture
def bound_tarot_checkout(tarot_quote_checkout):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, state, calls = tarot_quote_checkout
    draft, body = staged_draw()
    form = {**body, "report_id": draft["report_id"], "request_key": "b" * 32}
    assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    save_tarot_preview(http.app, payments.settings, form)
    prepared = http.post("/api/tarot/payment/prepare", json=form)
    assert prepared.status_code == 200 and prepared.json()["state"] == "prepared"
    calls.clear()
    return http, payments, form, state, calls


def test_tarot_direct_checkout_reuses_connections_without_holding_writer_at_gateway(tarot_quote_checkout):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, state, calls = tarot_quote_checkout
    draft, body = staged_draw()
    form = {**body, "report_id": draft["report_id"], "request_key": "b" * 32}
    assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    save_tarot_preview(http.app, payments.settings, form)
    store = payments.store
    locks, writes = store._tarot_lock_pool, store._tarot_checkout_pool
    assert locks is not writes and store._tarot_status_pool not in (locks, writes)
    at_gateway = []

    async def observe():
        at_gateway.append((locks.get_stats(), writes.get_stats()))

    state["at_quote"] = observe
    response = http.post("/api/tarot/payment", json=form)
    assert response.status_code == 200 and response.json()["redirect_url"] == "https://wallet.example.test/truemoney"
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    (held, free), = at_gateway
    assert held["pool_size"] - held["pool_available"] == 1
    assert free["pool_size"] == free["pool_available"] > 0
    assert locks.get_stats()["requests_num"] == 1
    assert writes.get_stats()["requests_num"] >= 7
    assert writes.get_stats()["connections_num"] < writes.get_stats()["requests_num"]
    for pool in (locks, writes):
        assert pool.get_stats()["pool_size"] == pool.get_stats()["pool_available"]


def test_tarot_checkout_can_finish_when_all_lock_slots_are_busy(bound_tarot_checkout):
    from contextlib import AsyncExitStack

    http, payments, form, _, calls = bound_tarot_checkout
    store = payments.store
    request_hash = store.hash(form["request_key"])
    pool = store._tarot_lock_pool

    async def extra_request():
        async with payments.tarot_checkout_lock("extra"):
            pytest.fail("No slot should be available")

    async def exercise():
        async with AsyncExitStack() as stack:
            db = await stack.enter_async_context(payments.tarot_checkout_lock(request_hash))
            for i in range(pool.max_size - 1):
                await stack.enter_async_context(payments.tarot_checkout_lock(f"other-{i}"))
            assert store.tarot_lock_slots.locked()
            blocked = asyncio.create_task(extra_request())
            try:
                await asyncio.sleep(0)
                assert not blocked.done()
                async with asyncio.timeout(5):
                    result = await payments.start_sunlands_payment(
                        None, "FM_ANTOM_TRUEMONEY", "zh-CN", tarot_receipt_hash=request_hash, checkout_db=db)
                assert result["redirect_url"] == "https://wallet.example.test/truemoney"
            finally:
                blocked.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await blocked

    http.portal.call(exercise)
    assert calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert pool.get_stats()["pool_available"] == pool.max_size
    assert not store.tarot_lock_slots.locked()


def test_tarot_link_prefetch_only_on_prepared_single_wallet(bound_tarot_checkout, monkeypatch):
    http, payments, form, _, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    params = {"report_id": form["report_id"]}
    preview = {**form, "method": "FM_ANTOM_TRUEMONEY", "prefetch": True}
    assert http.get(path, params=params).json()["wallet_prefetch_enabled"] is True
    for setting in ("tarot_line_pay_enabled", "tarot_local_payment_live"):
        with monkeypatch.context() as changed:
            changed.setattr(payments.settings, setting, True)
            assert not http.get(path, params=params).json().get("wallet_prefetch_enabled")
            assert http.post(path, json=preview).status_code == 409
    for overrides in ({"method": "FM_ANTOM_LINEPAY"}, {"request_key": "a" * 32}, {"draw_reference": None}):
        assert http.post(path, json={**preview, **overrides}).status_code == 409
    assert not calls
    ready = http.post(path, json=preview).json()
    assert ready["state"] == "pending" and ready["wallet_state"] == "resume"
    assert ready["redirect_url"] == "https://wallet.example.test/truemoney"
    assert 800 < ready["wallet_expires_in"] <= 840
    assert http.post(path, json=preview).status_code == 409
    original = payments.from_sunlands_number("OFFLINE_PHONE_ORDER_001")
    assert not payments.verified_sunlands_order(original)
    assert json.loads(original["sunlands_order"])["tarotWallet"]["prefetched"] is True
    assert http.post(path, json=form).json()["redirect_url"] == ready["redirect_url"]
    assert calls == [SUNLANDS_PAY_SINGLE]


@pytest.mark.parametrize("pay_info", [True, False])
def test_tarot_failed_prefetch_recovers_unbound_first_pick(tarot_quote_checkout, pay_info):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, state, calls = tarot_quote_checkout
    path = "/api/tarot/payment"
    draft, body = staged_draw()
    key = {"request_key": "b" * 32, "report_id": draft["report_id"]}
    first = {**key, "draw_reference": body["draw_reference"], "first_card": body["cards"][0], "language": "zh"}
    reference = http.post(path + "/prepare", json=first).json()["order_reference"]
    form = {**body, **key, "method": "FM_ANTOM_TRUEMONEY"}
    # Simulate the link request reaching checkout before the final draw can be bound.
    assert http.post(path, json={**form, "prefetch": True}).status_code == 409
    assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    save_tarot_preview(http.app, payments.settings, {**body, **key})
    assert http.post(path + "/status?check=true", json=key).json() == {"state": "none"}
    recovery = {**form, "recover_prepared_reference": reference}
    if not pay_info:
        state["change_query"] = lambda row: row["orderDetails"][0].pop("payInfo")
    assert http.post(path, json={**recovery, "request_key": "c" * 32}).status_code == 409
    assert http.post(path, json={**recovery, "draw_reference": {
        **body["draw_reference"], "request_key": "c" * 32,
    }}).status_code == 409
    assert SUNLANDS_QUERY_ORDER not in calls and SUNLANDS_PAY_SINGLE not in calls
    result = http.post(path, json=recovery)
    assert result.status_code == 200 and result.json()["order_reference"] == reference
    assert result.json()["redirect_url"] == "https://wallet.example.test/truemoney"
    assert calls[-2:] == [SUNLANDS_QUERY_ORDER, SUNLANDS_PAY_SINGLE]
    assert state["pay_forms"][0]["orderNumber"] == ["OFFLINE_PHONE_ORDER_001"]
    assert http.post(path, json=recovery).status_code == 409
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    saved = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
    assert saved["reference"] == reference and saved["provider_order"] is None


@pytest.mark.parametrize("case", [
    "paid", "wrong_order", "expired", "revoked", "partial", "active_bank_order", "bad_currency",
    "wrong_sub_order", "timeout", "different_reference", "prefetch", "no_draw", "other_method",
])
def test_tarot_prepared_recovery_never_pays_an_uncertain_order(bound_tarot_checkout, case):
    http, payments, form, state, calls = bound_tarot_checkout
    row = payments.from_sunlands_number("OFFLINE_PHONE_ORDER_001")
    body = {**form, "method": "FM_ANTOM_TRUEMONEY", "recover_prepared_reference": row["reference"]}
    if case == "paid":
        state["paid"] = True
    elif case == "wrong_order":
        state["change_query"] = lambda result: result.update(orderSerialNo="DIFFERENT")
    elif case == "expired":
        details = json.loads(row["sunlands_order"])
        details["createdAt"] = time() - 86401
        with payments.store.connect() as db:
            db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE reference=%s",
                       (json.dumps(details), row["reference"]))
    elif case == "revoked":
        state["change_query"] = lambda result: result.update(orderStatus="REVOKED")
    elif case == "partial":
        state["change_query"] = lambda result: result.update(paidAmount="1.00", unpaidAmount="31.00")
    elif case == "active_bank_order":
        state["change_query"] = lambda result: result["orderDetails"][0]["payInfo"].update(payDetails=[{
            "methodCode": "FM_ANTOM_TRUEMONEY", "amount": "32", "payStatus": "WAIT_FOR_CALLBACK",
            "tradeStatus": "pending", "bankOrderNumber": "ALREADY_OPEN",
        }])
    elif case == "bad_currency":
        state["change_query"] = lambda result: result.update(currency="USD")
    elif case == "wrong_sub_order":
        state["change_query"] = lambda result: result["orderDetails"][0].update(subOrderStatus="PAID")
    elif case == "timeout":
        state["query_failures"] = [httpx.ReadTimeout]
    elif case == "different_reference":
        body["recover_prepared_reference"] = "999999999999"
    elif case == "prefetch":
        body["prefetch"] = True
    elif case == "no_draw":
        body["draw_reference"] = None
    elif case == "other_method":
        body["method"] = "FM_ANTOM_LINEPAY"
    result = http.post("/api/tarot/payment", json=body)
    assert not result.json().get("redirect_url")
    if case == "paid":
        assert result.json()["state"] == "paid" and result.json()["order_reference"] == row["reference"]
    else:
        assert result.status_code in (409, 503)
    assert calls == ([] if case in {"expired", "different_reference", "prefetch", "no_draw", "other_method"}
                     else [SUNLANDS_QUERY_ORDER])
    saved = payments.from_sunlands_number("OFFLINE_PHONE_ORDER_001")
    assert payments.verified_sunlands_order(saved) == (case == "paid")


def test_tarot_resume_check_binds_the_current_wallet_without_returning_its_url(bound_tarot_checkout):
    http, _, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    key = {name: form[name] for name in ("report_id", "request_key")}
    first = http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY"}).json()
    calls.clear()
    ordinary = http.post(path + "/status?resume_wallet=true", json=key).json()
    assert not calls and "wallet_link_hash" not in ordinary
    check = path + "/status?check=true&resume_wallet=true"
    assert http.post(check, json={**key, "request_key": "e" * 32}).json() == {"state": "none"}
    current = http.post(check, json=key).json()
    assert calls == [SUNLANDS_QUERY_ORDER]
    assert current["wallet_link_hash"] == sha256(first["redirect_url"].encode()).hexdigest()
    assert 800 < current["wallet_expires_in"] <= 840
    assert first["redirect_url"] not in json.dumps(current)
    assert "wallet_link_hash" not in http.post(path + "/status?check=true", json=key).json()
    returning = {"report_id": key["report_id"], "return_token": state["return_token"]}
    assert http.post(check, json=returning).json() == {"state": "pending"}
    assert set(calls) == {SUNLANDS_QUERY_ORDER}


@pytest.mark.parametrize("outcome", ["expired", "failed", "closed", "paid"])
def test_tarot_link_prefetch_rechecks_before_replacement(bound_tarot_checkout, outcome):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    key = {name: form[name] for name in ("report_id", "request_key")}
    method = "FM_ANTOM_TRUEMONEY"
    first = http.post(path, json={**form, "method": method, "prefetch": True}).json()
    assert first["redirect_url"] and calls == [SUNLANDS_PAY_SINGLE]
    if outcome != "failed":
        with payments.store.connect() as db:
            db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                          '{tarotWallet,startedAt}', to_jsonb(%s::double precision))::text WHERE reference=%s""",
                       (time() - 841, first["order_reference"]))
        assert http.post(path + "/status", json=key).json()["wallet_state"] == "check_only"
    if outcome in ("failed", "closed"):
        def failed(result):
            result["orderDetails"][0]["payInfo"]["payDetails"] = [{
                "bankOrderNumber": "OLD-BANK-1", "methodCode": method, "amount": "32.00", "tradeStatus": "fail",
                "payStatus": "CANCELLED" if outcome == "closed" else "WAIT_FOR_CALLBACK",
            }]
        state["change_query"] = failed
        if outcome == "closed":
            state["quote"]["paymentStatus"] = "CANCELLED"
    state.update(paid=outcome == "paid", wallet_url="https://wallet.example.test/new-link")
    current = http.post(path + "/status?check=true&resume_wallet=true", json=key).json()
    assert "wallet_link_hash" not in current and "wallet_expires_in" not in current
    assert current["order_reference"] == first["order_reference"]
    assert calls.count(SUNLANDS_PAY_SINGLE) == 1
    if outcome == "paid":
        assert current["state"] == "paid" and current["reading"]
        assert http.post(path, json=form).json()["state"] == "paid"
    elif outcome == "closed":
        assert current["wallet_state"] == "retry"
        assert http.post(path, json={**form, "method": method, "prefetch": True}).status_code == 409
        new = http.post(path, json=form).json()
        assert new["order_reference"] == first["order_reference"] and new["redirect_url"] == state["wallet_url"]
        assert http.post(path + "/status?check=true", json=key).json()["wallet_state"] == "resume"
    else:
        assert current["wallet_state"] == "check_only"
        assert not http.post(path, json=form).json().get("redirect_url")
        assert not payments.existing_sunlands(None, tarot_receipt_hash=payments.store.hash(form["request_key"]))["resume_url"]
    assert calls.count(SUNLANDS_PAY_SINGLE) == (2 if outcome == "closed" else 1)
    assert SUNLANDS_CREATE_ORDER not in calls


@pytest.mark.parametrize("first", ["timeout", "empty", "failed", "no_bank_yet", "http504"])
def test_tarot_missing_link_reissues_once_on_original_order(bound_tarot_checkout, first):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    method = "FM_ANTOM_TRUEMONEY"
    key = {k: form[k] for k in ("request_key", "report_id")}
    attempts = [] if first == "no_bank_yet" else [{
        "bankOrderNumber": "ORIGINAL", "methodCode": method, "amount": "32.00",
        "tradeStatus": "fail" if first == "failed" else "pending", "payStatus": "WAIT_FOR_CALLBACK",
    }]
    state["change_query"] = lambda result: result["orderDetails"][0]["payInfo"].update(payDetails=attempts)
    state["quote"]["paymentStatus"] = "WAIT_FOR_PAYMENT"

    async def lose_first_link():
        if len(state["pay_forms"]) == 1:
            if first == "http504":
                state["pay_reply"] = httpx.Response(504)
                return
            if first != "empty":
                raise httpx.ReadTimeout("first response lost")
            state["wallet_url"] = ""
        else:
            state["wallet_url"] = "https://wallet.example.test/recovered"

    state["at_pay"] = lose_first_link
    result = http.post(path, json={**form, "method": method, "prefetch": True}).json()
    assert result["redirect_url"] == "https://wallet.example.test/recovered"
    assert result["wallet_state"] == "resume" and 800 < result["wallet_expires_in"] <= 840
    assert [p for p in calls if p in (SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_LOAD_CHECKOUT)] == [
        SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE,
    ]
    original, replacement = state["pay_forms"]
    for field in ("orderNumber", "payMethodCode", "payAmountInput"):
        assert original[field] == replacement[field]
    row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
    details = json.loads(row["sunlands_order"])
    assert "redirectUrl" not in details["tarotWalletHistory"][0]
    assert details["tarotWallet"]["prefetched"] is True
    assert details["tarotWallet"].get("previousBankOrders", []) == (["ORIGINAL"] if attempts else [])
    if attempts:
        attempts[0]["tradeStatus"] = "fail"
    assert http.post(path + "/resume", json=key).json()["redirect_url"] == result["redirect_url"]
    assert "redirect_url" not in http.post(path + "/status", json=key).json()
    assert calls.count(SUNLANDS_PAY_SINGLE) == 2 and SUNLANDS_CREATE_ORDER not in calls


@pytest.mark.parametrize("first,prefetch,query_failure", [
    ("http504", True, None), ("timeout", False, None),
    ("timeout", True, httpx.ReadTimeout), ("http504", False, 503),
])
def test_tarot_missing_link_without_pay_info(bound_tarot_checkout, first, prefetch, query_failure):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    request_hash = payments.store.hash(form["request_key"])
    original = payments.order_for(None, tarot_receipt_hash=request_hash)
    state["change_query"] = lambda row: row["orderDetails"][0].pop("payInfo")
    state["query_failures"] = [query_failure] if query_failure else []

    async def lose_first_link():
        if len(state["pay_forms"]) == 1:
            if first == "http504":
                state["pay_reply"] = httpx.Response(504)
            else:
                raise httpx.ReadTimeout("simulated wallet timeout")

    state["at_pay"] = lose_first_link
    result = http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY", "prefetch": prefetch}).json()
    assert result["order_reference"] == original["reference"]
    assert result["state"] == "pending" and result["wallet_state"] == "resume" and result["redirect_url"]
    expected_queries = 2 if query_failure else 1
    assert [p for p in calls if p in (SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_LOAD_CHECKOUT)] == [
        SUNLANDS_PAY_SINGLE, *([SUNLANDS_QUERY_ORDER] * expected_queries), SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE,
    ]
    for sent in state["pay_forms"]:
        assert sent["orderNumber"] == [original["sunlands_order_number"]]
        assert sent["payAmountInput"] == ["32.00"] and sent["payMethodCode"] == ["FM_ANTOM_TRUEMONEY"]
    saved = payments.order_for(None, tarot_receipt_hash=request_hash)
    assert saved["provider_order"] is None
    assert len(json.loads(saved["sunlands_order"])["tarotWalletHistory"]) == 1
    assert http.post(path, json=form).json()["redirect_url"] == result["redirect_url"]
    assert calls.count(SUNLANDS_PAY_SINGLE) == 2 and SUNLANDS_CREATE_ORDER not in calls


@pytest.mark.parametrize("case", [
    "wrong_order", "suborder_unknown", "partial_payment", "wrong_currency", "bad_pay_info",
    "cashier_paid", "cashier_wrong_amount", "no_channel", "query_failed", "paid_after_timeout", "lost_again",
])
def test_tarot_missing_link_without_pay_info_still_requires_confirmation(bound_tarot_checkout, case):
    http, _, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"

    def change_query(row):
        line = row["orderDetails"][0]
        line.pop("payInfo")
        if case == "wrong_order":
            row["orderSerialNo"] = "UNRELATED"
        elif case == "suborder_unknown":
            line["subOrderStatus"] = "UNKNOWN"
        elif case == "partial_payment":
            row.update(paidAmount="1.00", unpaidAmount="31.00")
        elif case == "wrong_currency":
            row["currency"] = "USD"
        elif case == "bad_pay_info":
            line["payInfo"] = []

    async def lose_link():
        if case == "cashier_paid":
            state["quote"].update(waitPaidAmount="0.00", paymentStatus="PAYMENT_SUCCESS")
        elif case == "cashier_wrong_amount":
            state["quote"]["waitPaidAmount"] = "31.00"
        elif case == "no_channel":
            state["quote"]["payBankList"] = []
        elif case == "query_failed":
            state["query_failures"] = [httpx.ReadTimeout, 504]
        elif case == "paid_after_timeout":
            state.update(paid=True, query_failures=[httpx.ConnectTimeout])
        raise httpx.ReadTimeout("simulated wallet timeout")

    state.update(at_pay=lose_link, change_query=change_query)
    response = http.post(path, json=form)
    assert response.status_code == 200 and not response.json().get("redirect_url")
    assert (response.json()["state"] == "paid") == (case == "paid_after_timeout")
    assert calls.count(SUNLANDS_QUERY_ORDER) == (2 if case in ("query_failed", "paid_after_timeout") else 1)
    if case == "lost_again":
        assert response.json()["wallet_state"] == "check_only"
        assert not http.post(path, json=form).json().get("redirect_url")
    assert calls.count(SUNLANDS_PAY_SINGLE) == (2 if case == "lost_again" else 1)
    assert SUNLANDS_CREATE_ORDER not in calls


@pytest.mark.parametrize("reply", [
    {"code": "0", "errorMsg": "rejected"},
    {"code": "1", "data": {"actionType": "REDIRECT", "orderNumber": "UNRELATED"}},
    {"code": "1", "data": {"actionType": "REDIRECT", "payUrl": "javascript:invalid"}},
    {"code": "1", "data": {"actionType": "RELOAD"}},
])
def test_tarot_no_reissue_on_rejected_or_invalid_wallet_response(bound_tarot_checkout, reply):
    http, _, form, state, calls = bound_tarot_checkout
    state["pay_reply"] = httpx.Response(200, json=reply)
    result = http.post("/api/tarot/payment", json=form)
    assert result.status_code == 200 and not result.json().get("redirect_url")
    assert calls == [SUNLANDS_PAY_SINGLE]


@pytest.mark.parametrize("case", ["paid", "unknown", "bank_paid", "cashier_paid", "lost_again", "paid_during_retry"])
def test_tarot_missing_link_stops_when_unsafe_or_already_retried(bound_tarot_checkout, case):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    key = {k: form[k] for k in ("request_key", "report_id")}

    async def lost_response():
        if len(state["pay_forms"]) == 1:
            if case == "paid":
                state["paid"] = True
            elif case == "unknown":
                state["change_query"] = lambda row: row.update(orderStatus="UNKNOWN")
            elif case == "bank_paid":
                state["change_query"] = lambda row: row["orderDetails"][0]["payInfo"].update(payDetails=[{
                    "bankOrderNumber": "ORIGINAL", "methodCode": "FM_ANTOM_TRUEMONEY", "amount": "32.00",
                    "tradeStatus": "success", "payStatus": "PAYMENT_SUCCESS",
                }])
            elif case == "cashier_paid":
                state["quote"].update(waitPaidAmount="0.00", paymentStatus="PAYMENT_SUCCESS")
        elif case == "paid_during_retry":
            state["paid"] = True
            order = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
            assert await payments.confirm_sunlands(order)
            return
        raise httpx.ReadTimeout("lost response")

    state["at_pay"] = lost_response
    result = http.post(path, json=form)
    assert result.status_code == 200 and not result.json().get("redirect_url")
    if case in {"paid", "paid_during_retry"}:
        assert result.json()["state"] == "paid"
    if case == "lost_again":
        assert result.json()["wallet_state"] == "check_only"
        assert not http.post(path + "/resume", json=key).json().get("redirect_url")
        assert not http.post(path, json=form).json().get("redirect_url")
    assert calls.count(SUNLANDS_PAY_SINGLE) == (2 if case in {"lost_again", "paid_during_retry"} else 1)
    assert SUNLANDS_CREATE_ORDER not in calls


def truemoney_retry_case(bound_tarot_checkout):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    key = {k: form[k] for k in ("request_key", "report_id")}
    method = "FM_ANTOM_TRUEMONEY"
    old = http.post(path, json={**form, "method": method, "prefetch": True}).json()
    assert old["redirect_url"]
    with payments.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                      '{tarotWallet,startedAt}', to_jsonb(%s::double precision))::text WHERE reference=%s""",
                   (time() - 855, old["order_reference"]))
    attempts = [{"bankOrderNumber": "BANK-1", "methodCode": method, "amount": "32.00",
                 "tradeStatus": "fail", "payStatus": "WAIT_FOR_CALLBACK"}]
    state["change_query"] = lambda result: result["orderDetails"][0]["payInfo"].update(payDetails=attempts)
    state["wallet_url"] = "https://wallet.example.test/reissued?codeValue=two"
    state["quote"]["paymentStatus"] = "WAIT_FOR_PAYMENT"
    calls.clear()
    return key, old, attempts


@pytest.mark.parametrize("bank_status,cashier_status,live_preview", [
    ("WAIT_FOR_CALLBACK", "WAIT_FOR_PAYMENT", False), ("CANCELLED", "CANCELLED", False),
    ("WAIT_FOR_CALLBACK", "WAIT_FOR_PAYMENT", True),
])
def test_tarot_resume_replaces_failed_link_once(bound_tarot_checkout, monkeypatch, bank_status, cashier_status, live_preview):
    http, payments, form, state, calls = bound_tarot_checkout
    if live_preview:
        monkeypatch.setattr(payments.settings, "tarot_local_payment_live", True)
        monkeypatch.setattr(payments.settings, "tarot_local_live_wallet_links", True)
        params = {"report_id": form["report_id"]}
        options = http.get("/api/tarot/payment", params=params).json()
        assert options["local_live_mode"] and options["prepare_enabled"]
        assert options["wallet_prefetch_enabled"] and options["wallet_resume_enabled"]
        with monkeypatch.context() as multiple:
            multiple.setattr(payments.settings, "tarot_line_pay_enabled", True)
            options = http.get("/api/tarot/payment", params=params).json()
            assert not options.get("wallet_prefetch_enabled") and not options.get("wallet_resume_enabled")
    key, old, attempts = truemoney_retry_case(bound_tarot_checkout)
    path = "/api/tarot/payment/resume"
    attempts[0]["payStatus"] = bank_status
    state["quote"]["paymentStatus"] = cashier_status
    state["pay_delay"] = .15
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: http.post(path, json=key), range(2)))
    for response in responses:
        value = response.json()
        assert response.status_code == 200 and value["order_reference"] == old["order_reference"]
        assert value["wallet_state"] == "resume" and value["redirect_url"] == state["wallet_url"]
        assert 800 < value["wallet_expires_in"] <= 840
    assert calls.count(SUNLANDS_LOAD_CHECKOUT) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert calls.count(SUNLANDS_QUERY_ORDER) == 2 and SUNLANDS_CREATE_ORDER not in calls
    original, replacement = state["pay_forms"]
    for field in ("orderNumber", "payMethodCode", "payAmountInput"):
        assert original[field] == replacement[field]
    row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
    details = json.loads(row["sunlands_order"])
    assert details["tarotWallet"]["previousBankOrders"] == ["BANK-1"]
    assert details["tarotWalletHistory"][0]["redirectUrl"] == old["redirect_url"]
    assert "redirect_url" not in http.post("/api/tarot/payment/status", json=key).json()
    # A later failure must belong to the replacement, not the previous bank record.
    attempts.append({**attempts[0], "bankOrderNumber": "BANK-2"})
    state["wallet_url"] = "https://wallet.example.test/reissued?codeValue=three"
    assert http.post(path, json=key).json()["redirect_url"] == state["wallet_url"]
    assert calls.count(SUNLANDS_PAY_SINGLE) == 2


@pytest.mark.parametrize("case", ["paid", "pending", "unknown", "mixed", "wrong_method", "no_bank", "no_detail",
                                  "no_method", "cashier_paid", "bad_balance", "old_order", "same_link", "wrong_key",
                                  "return_token", "live_preview", "other_origin", "paid_during_launch"])
def test_tarot_resume_rejects_unsafe_replacement(bound_tarot_checkout, case, monkeypatch):
    http, payments, _, state, calls = bound_tarot_checkout
    key, old, attempts = truemoney_retry_case(bound_tarot_checkout)
    if case == "paid":
        state["paid"] = True
    elif case == "pending":
        attempts[0]["tradeStatus"] = "pending"
    elif case == "unknown":
        attempts[0]["payStatus"] = "UNKNOWN"
    elif case == "mixed":
        attempts.append({**attempts[0], "bankOrderNumber": "BANK-2", "tradeStatus": "pending"})
    elif case == "wrong_method":
        attempts[0]["methodCode"] = "FM_ANTOM_LINEPAY"
    elif case == "no_bank":
        attempts[0].pop("bankOrderNumber")
    elif case == "no_detail":
        attempts.clear()
    elif case == "no_method":
        state["quote"]["payBankList"] = []
    elif case == "cashier_paid":
        state["quote"].update(waitPaidAmount="0.00", paymentStatus="PAID")
    elif case == "bad_balance":
        state["change_query"] = lambda result: result.update(paidAmount="1.00")
    elif case == "old_order":
        with payments.store.connect() as db:
            db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                          '{createdAt}',to_jsonb(%s::double precision))::text WHERE reference=%s""",
                       (time() - 86401, old["order_reference"]))
    elif case == "same_link":
        state["wallet_url"] = old["redirect_url"]
    elif case == "wrong_key":
        key["request_key"] = "d" * 32
    elif case == "return_token":
        key = {"report_id": key["report_id"], "return_token": state["return_token"]}
    elif case == "live_preview":
        monkeypatch.setattr(payments.settings, "tarot_local_payment_live", True)
    elif case == "paid_during_launch":
        async def settle():
            state["paid"] = True
            row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
            assert await payments.confirm_sunlands(row)
        state["at_pay"] = settle
    headers = {"origin": "https://elsewhere.test"} if case == "other_origin" else {}
    response = http.post("/api/tarot/payment/resume", json=key, headers=headers)
    assert response.status_code == {"bad_balance": 409, "return_token": 422, "live_preview": 404,
                                    "other_origin": 403}.get(case, 200)
    assert not response.json().get("redirect_url")
    if case in {"paid", "paid_during_launch"}:
        assert response.json()["state"] == "paid"
    if case in {"wrong_key", "return_token", "live_preview", "other_origin"}:
        assert not calls
    assert calls.count(SUNLANDS_PAY_SINGLE) == int(case in {"same_link", "paid_during_launch"})
    assert SUNLANDS_CREATE_ORDER not in calls


@pytest.mark.parametrize("stage", [
    "idle", "wallet_navigation", "expired", "handoff", "mira:payment_open", "mira:payment_submit",
    "mira:wallet_navigation", "mira:wallet_return",
])
def test_tarot_prefetch_reconciliation(bound_tarot_checkout, stage):
    http, payments, form, state, calls = bound_tarot_checkout
    path = "/api/tarot/payment"
    first = http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY", "prefetch": True}).json()
    assert calls == [SUNLANDS_PAY_SINGLE]
    started = time() - (841 if stage == "expired" else 60)
    with payments.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(jsonb_set(sunlands_order::jsonb,
                      '{createdAt}',to_jsonb(%s::double precision)), '{tarotWallet,startedAt}',
                      to_jsonb(%s::double precision))::text WHERE reference=%s""",
                   (started, started, first["order_reference"]))
        if stage == "wallet_navigation" or stage.startswith("mira:"):
            db.execute("""INSERT INTO tarot_activity(id,visitor_hash,event,report_id)
                          VALUES (%s,'fixture',%s,%s)""", (uuid4(), stage, form["report_id"]))
    key = {name: form[name] for name in ("report_id", "request_key")}
    if stage == "handoff":
        signal = {**key, "order_reference": first["order_reference"], "method": "FM_ANTOM_TRUEMONEY"}

        def details():
            order = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
            return json.loads(order["sunlands_order"])

        assert http.post(path + "/handoff", json=signal, headers={"Origin": "https://other.invalid"}).status_code == 403
        for invalid in ({"request_key": "f"*32}, {"report_id": "MIRA-OTHER"},
                        {"order_reference": "0"*12}, {"method": "FM_ANTOM_LINEPAY"}):
            assert http.post(path + "/handoff", json={**signal, **invalid}).status_code == 204
        assert "tarotHandoffAt" not in details()
        assert not payments._claim_sunlands_reconciliation()
        assert http.post(path + "/handoff", json=signal).status_code == 204
        handed = details()["tarotHandoffAt"]
        assert http.post(path + "/handoff", json=signal).status_code == 204
        assert details()["tarotHandoffAt"] == handed and details()["tarotWallet"]["prefetched"] is True
        assert http.post(path + "/status", json=key).json()["state"] == "pending"
    asyncio.run(payments.reconcile_sunlands_orders())
    assert calls.count(SUNLANDS_QUERY_ORDER) == (0 if stage in ("idle", "mira:payment_open") else 1)
    assert not payments._claim_sunlands_reconciliation()
    if stage == "expired":
        with payments.store.connect() as db:
            db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                          '{tarotReconcileAfter}',to_jsonb(%s::double precision))::text WHERE reference=%s""",
                       (time() - 60, first["order_reference"]))
        assert not payments._claim_sunlands_reconciliation()
    state["paid"] = True
    assert http.post(path + "/status?check=true", json=key).json()["state"] == "paid"
    assert calls.count(SUNLANDS_PAY_SINGLE) == 1


def test_limited_first_pick_does_not_claim_a_report(tarot_quote_checkout, monkeypatch):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, _, calls = tarot_quote_checkout
    draft, body = staged_draw()
    first = {"request_key": "b" * 32, "report_id": draft["report_id"], "language": "zh",
             "draw_reference": body["draw_reference"], "first_card": body["cards"][0]}
    monkeypatch.setattr(payments.store, "reserve_roxy", lambda *args, **kwargs: False)
    assert http.post("/api/tarot/payment/prepare", json=first).status_code == 429
    assert not calls
    with payments.store.connect() as db:
        assert not db.execute("SELECT 1 FROM tarot_receipts WHERE report_id=%s", (first["report_id"],)).fetchone()


@pytest.mark.parametrize("cards_first, prefetch", [(False, False), (True, False), (False, True)])
def test_first_pick_prepares_one_order_without_binding_the_report(tarot_quote_checkout, cards_first, prefetch):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, _, calls = tarot_quote_checkout
    draft, body = staged_draw()
    key = {"request_key": "b" * 32, "report_id": draft["report_id"]}
    first = {**key, "draw_reference": body["draw_reference"], "first_card": body["cards"][0], "language": "zh"}
    path = "/api/tarot/payment"
    if not cards_first:
        assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        other = {**body["draw_reference"], "request_key": "c" * 32}
        assert http.post(path + "/prepare", json={**first, "draw_reference": other}).status_code == 409
    assert http.post(path, json=first).status_code == 422
    assert not calls
    result = http.post(path + "/prepare", json=first)
    assert result.status_code == 200 and result.json()["state"] == "prepared"
    number = result.json()["order_reference"]
    assert http.post(path + "/prepare", json=first).json()["order_reference"] == number
    assert http.post(path + "/prepare", json={**first, "request_key": "c" * 32}).status_code == 409
    assert http.post(path + "/status", json=key).json()["state"] == "none"
    with payments.store.connect() as db:
        pending = db.execute("SELECT * FROM tarot_receipts WHERE report_id=%s", (key["report_id"],)).fetchone()
        assert pending["pending_draw_hash"] and not pending["checkout_requested"]
        assert pending["cards"] == [] and pending["claim_code"] is None
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == 1
    assert SUNLANDS_PAY_SINGLE not in calls
    if cards_first:
        assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    form = {**body, **key}
    save_tarot_preview(http.app, payments.settings, form)
    assert http.post(path, json={**form, "draw_reference": None}).status_code == 409
    if not cards_first and not prefetch:
        assert http.post(path + "/prepare", json=form).json()["order_reference"] == number
    assert SUNLANDS_PAY_SINGLE not in calls
    launch = http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY", "prefetch": True} if prefetch else form)
    assert launch.status_code == 200 and launch.json()["redirect_url"]
    assert launch.json()["order_reference"] == number
    if prefetch:
        assert http.post(path, json={**form, "method": "FM_ANTOM_TRUEMONEY", "prefetch": True}).status_code == 409
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert http.post(path + "/prepare", json=first).status_code == 409
    with payments.store.connect() as db:
        receipt = db.execute("SELECT * FROM tarot_receipts WHERE report_id=%s", (key["report_id"],)).fetchone()
        assert receipt["pending_draw_hash"] is None and receipt["checkout_requested"] and receipt["claim_code"]
        assert receipt["cards"] == form["cards"] and receipt["question"] == form["question"]


def test_tarot_click_during_first_quote_uses_the_reserved_order(tarot_quote_checkout):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, state, calls = tarot_quote_checkout
    draft, body = staged_draw()
    key = {"request_key": "b" * 32, "report_id": draft["report_id"]}
    first = {**key, "draw_reference": body["draw_reference"], "first_card": body["cards"][0], "language": "zh"}
    path = "/api/tarot/payment"
    entered, release = Event(), Event()

    async def hold_quote():
        entered.set()
        assert await asyncio.to_thread(release.wait, 5)

    assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    save_tarot_preview(http.app, payments.settings, {**body, **key})
    state["at_quote"] = hold_quote
    with ThreadPoolExecutor(max_workers=2) as pool:
        preparing = pool.submit(http.post, path + "/prepare", json=first)
        try:
            assert entered.wait(5)
            paying = pool.submit(http.post, path, json={**body, **key})
            with pytest.raises(TimeoutError):
                paying.result(timeout=.25)
            assert SUNLANDS_PAY_SINGLE not in calls
        finally:
            release.set()
        prepared, launch = preparing.result(timeout=5), paying.result(timeout=5)
    assert prepared.status_code == launch.status_code == 200
    assert prepared.json()["order_reference"] == launch.json()["order_reference"] and launch.json()["redirect_url"]
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == calls.count(SUNLANDS_PAY_SINGLE) == 1


@pytest.mark.parametrize("bound", [False, True])
def test_recover_preparation_only_with_original_draw(tarot_quote_checkout, bound):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, _, state, calls = tarot_quote_checkout
    draft, body = staged_draw()
    ref = body["draw_reference"]
    form = {**body, "request_key": "b" * 32, "report_id": draft["report_id"]}
    first = {"draw_reference": ref, "first_card": body["cards"][0], "language": "zh",
             "report_id": draft["report_id"], "request_key": form["request_key"]}
    path = "/api/tarot/payment"
    lookup = {"draw_reference": ref}
    assert http.post(path + "/status", json=lookup).json() == {"state": "none"}
    number = http.post(path + "/prepare", json=first).json()["order_reference"]

    def bind_draw():
        assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        save_tarot_preview(http.app, payments.settings, form)

    if bound:
        bind_draw()
        assert http.post(path + "/prepare", json=form).json()["order_reference"] == number
    before = calls.copy()
    for change in ({"request_key": "e" * 32}, {"revision": 2}):
        assert http.post(path + "/status", json={"draw_reference": {**ref, **change}}).status_code == 409
    assert http.post(path + "/status", json={"report_id": ref["report_id"]}).status_code == 422
    recovered = http.post(path + "/status", json=lookup).json()
    assert set(recovered) == ({"state", "recovery_key", "language"} if bound else {"state", "recovery_key"})
    assert recovered["state"] == "prepared" and recovered["recovery_key"] != form["request_key"]
    key = {"request_key": recovered["recovery_key"], "report_id": draft["report_id"]}
    assert http.post(path + "/status", json=lookup).json() == recovered
    assert http.post(path + "/status", json={**key, "report_id": "MIRA-OTHER"}).status_code == 409
    assert http.post(path, json={**form, "request_key": "restore-" + "f" * 64}).status_code == 409
    assert calls == before
    if not bound:
        assert http.post(path + "/prepare", json={**first, **key}).json()["order_reference"] == number
        bind_draw()
    assert http.post(path + "/prepare", json={**form, **key}).json()["order_reference"] == number
    assert http.post(path + "/status", json=key).json()["order_reference"] == number
    assert SUNLANDS_PAY_SINGLE not in calls
    launch = http.post(path, json={**form, **key})
    assert launch.json()["order_reference"] == number and launch.json()["redirect_url"]
    assert http.post(path + "/status", json=lookup).json() == {"state": "none"}
    assert http.post(path + "/status?check=true", json=key).json()["state"] == "pending"
    state["paid"] = True
    paid = http.post(path + "/status?check=true", json=key).json()
    assert paid["state"] in {"paid_generating", "paid"} and paid["order_reference"] == number
    original = http.post(path + "/status", json={**key, "request_key": form["request_key"]}).json()
    assert original["order_reference"] == number and original["claim_code"] == paid["claim_code"]
    assert http.post(path + "/status", json=lookup).json() == {"state": "none"}
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


@pytest.mark.parametrize("cache", ["hit", "after_267s", "missing", "expired", "different_device"])
def test_bound_tarot_start_reads_preparation_once(bound_tarot_checkout, monkeypatch, caplog, record_property, cache):
    import psycopg

    http, payments, form, state, calls = bound_tarot_checkout
    state["pay_delay"] = .05
    active = ContextVar("measure_checkout", default=False)
    sql, connections = [], []
    connect, execute = payments.store.connect, psycopg.Connection.execute

    @contextmanager
    def count_connection():
        with connect() as db:
            if active.get():
                connections.append(db)
            yield db

    def record_sql(db, query, *args, **kwargs):
        if active.get():
            sql.append(" ".join(str(query).lower().split()))
        return execute(db, query, *args, **kwargs)

    if cache == "missing":
        payments._checkout_quotes.clear()
    elif cache in {"after_267s", "expired"}:
        elapsed = 267 if cache == "after_267s" else 300
        payments._checkout_quotes = {key: (expiry - elapsed, quote)
                                     for key, (expiry, quote) in payments._checkout_quotes.items()}
    headers = {"User-Agent": "iPhone"} if cache == "different_device" else {}
    monkeypatch.setattr(payments.store, "connect", count_connection)
    monkeypatch.setattr(psycopg.Connection, "execute", record_sql)
    with caplog.at_level("INFO"):
        token = active.set(True)
        try:
            response = http.post("/api/tarot/payment", json=form, headers=headers)
        finally:
            active.reset(token)
    assert response.status_code == 200 and response.json()["redirect_url"] == "https://wallet.example.test/truemoney"
    cache_hit = cache in {"hit", "after_267s"}
    if cache_hit:
        assert calls == [SUNLANDS_PAY_SINGLE]
    else:
        assert calls[-2:] == [SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE] and SUNLANDS_CREATE_ORDER not in calls
    assert not connections
    assert not any(query.startswith(("insert ", "lock table", "update tarot_")) for query in sql)
    assert sum(query.startswith("update life_card_payments") for query in sql) == 2
    stages = [json.loads(record.getMessage().removeprefix("tarot_timing ")) for record in caplog.records
              if record.getMessage().startswith("tarot_timing ")]
    profile = next(stage for stage in stages if stage["event"] == "wallet_start_profile")
    assert profile["fast_path"] and profile["quote_source"] == ("prepared" if cache_hit else "fresh")
    for timing in ("lock_ms", "binding_ms", "wallet_lock_ms", "order_read_ms", "quote_ms", "marker_ms",
                   "before_pay_ms", "pay_ms", "save_link_ms", "duration_ms"):
        assert 0 <= profile[timing] <= profile["duration_ms"]
    assert profile["before_pay_ms"] >= profile["binding_ms"] + profile["marker_ms"] - .02
    assert "synthetic-signature" not in str(profile) and "https://" not in str(profile)
    record_property("tarot_checkout_profile", json.dumps({**profile, "connections": len(connections), "calls": calls}))


@pytest.mark.parametrize("tamper", ["credential", "omitted", "revision", "question", "topic", "language",
                                    "cards", "report", "request_key", "frozen_cards"])
def test_bound_tarot_start_rejects_changed_binding(bound_tarot_checkout, tamper):
    http, payments, original, _, calls = bound_tarot_checkout
    form = deepcopy(original)
    if tamper == "credential":
        form["draw_reference"]["request_key"] = "e" * 32
    elif tamper == "omitted":
        del form["draw_reference"]
    elif tamper == "revision":
        form["draw_reference"]["revision"] += 1
    elif tamper == "cards":
        form["cards"][0]["reversed"] = not form["cards"][0]["reversed"]
    elif tamper == "frozen_cards":
        with payments.store.connect() as db:
            db.execute("UPDATE tarot_draw_drafts SET drawn_cards='[]' WHERE report_id=%s", (form["report_id"],))
    else:
        field = "report_id" if tamper == "report" else tamper
        form[field] = {"report_id": "MIRA-OTHER", "question": "Changed question", "language": "th",
                       "topic": "work", "request_key": "e" * 32}[field]
    result = http.post("/api/tarot/payment", json=form)
    assert result.status_code == 409
    assert calls == []


@pytest.mark.parametrize("change", ["preview_missing", "plan_pending", "rollout_off", "preview_context_changed",
                                    "merchant_changed", "gateway_changed", "association_uncertain"])
def test_bound_tarot_recovers_incomplete_preparation(bound_tarot_checkout, caplog, change):
    http, payments, form, _, calls = bound_tarot_checkout
    edits = {
        "preview_missing": "UPDATE tarot_report_previews SET payload=NULL WHERE report_id=%s",
        "plan_pending": "UPDATE tarot_draw_drafts SET question_plan=NULL WHERE report_id=%s",
        "preview_context_changed": "UPDATE tarot_report_previews SET report_context=report_context || "
                                   """'{"question":"different"}'::jsonb WHERE report_id=%s""",
        "merchant_changed": "UPDATE life_card_payments SET merchant='other' WHERE tarot_receipt_hash=%s",
        "gateway_changed": "UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb || "
                           """'{"gateway":"other"}')::text WHERE tarot_receipt_hash=%s""",
        "association_uncertain": "UPDATE life_card_payments SET sunlands_order_number='OTHER' WHERE tarot_receipt_hash=%s",
    }
    if change == "rollout_off":
        payments.settings.tarot_prepare_percent = 0
    else:
        key = payments.store.hash(form["request_key"]) if "life_card_payments" in edits[change] else form["report_id"]
        with payments.store.connect() as db:
            db.execute(edits[change], (key,))
    with caplog.at_level("INFO", logger="uvicorn.error.tarot_timing"):
        response = http.post("/api/tarot/payment", json={**form, "expected_amount": 3200})
    if change in {"preview_context_changed", "merchant_changed", "gateway_changed"}:
        assert response.status_code == 409 and calls == []
    elif change == "association_uncertain":
        assert response.status_code == 200 and not response.json().get("redirect_url") and SUNLANDS_PAY_SINGLE not in calls
    else:
        assert response.status_code == 200 and response.json()["wallet_state"] == "resume"
        assert '"fast_path":false' in caplog.text
        assert calls == [SUNLANDS_PAY_SINGLE]


def observe_checkout_contention(monkeypatch, lock_params, held_field):
    import psycopg

    second_contended = Event()
    execute = psycopg.Connection.execute

    def observe_lock(db, query, params=None, **kwargs):
        cursor = execute(db, query, params, **kwargs)
        if params == lock_params and "pg_try_advisory_xact_lock" in query:
            # Observe the real query result, including its original row factory.
            factory = cursor.row_factory

            def observed_factory(cursor):
                make_row = factory(cursor)

                def observe(values):
                    row = make_row(values)
                    if not row[held_field]:
                        second_contended.set()
                    return row

                return observe

            cursor.row_factory = observed_factory
        return cursor

    monkeypatch.setattr(psycopg.Connection, "execute", observe_lock)
    return second_contended


@pytest.mark.parametrize("outcome", ["redirect", "restored", "lost_response", "reissued", "no_pay_info", "paid_during_launch"])
def test_bound_tarot_two_workers_share_durable_attempt(bound_tarot_checkout, monkeypatch, outcome):
    http, payments, form, state, calls = bound_tarot_checkout
    entered, release = Event(), Event()
    request_hash = payments.store.hash(form["request_key"])
    reissue = outcome in {"reissued", "no_pay_info"}
    if outcome == "no_pay_info":
        state["change_query"] = lambda row: row["orderDetails"][0].pop("payInfo")

    second_contended = observe_checkout_contention(monkeypatch, ("tarot-checkout:" + request_hash,), "acquired")

    async def observe_marker():
        # An independent connection sees the committed marker while paySingle is in flight.
        row = await asyncio.to_thread(payments.order_for, None, tarot_receipt_hash=request_hash)
        assert payments.sunlands_wallet_status(row)["wallet_state"] == "check_only"
        entered.set()
        assert await asyncio.to_thread(release.wait, 5)
        if outcome == "lost_response" or (reissue and len(state["pay_forms"]) == 1):
            raise httpx.ReadTimeout("synthetic lost response")
        if outcome == "paid_during_launch":
            state["paid"] = True
            assert await payments.confirm_sunlands(row, source="checkout_recovery")

    state["at_pay"] = observe_marker
    checkout = {**form, "expected_amount": 3200}
    path = "/api/tarot/payment"
    other_checkout = checkout
    if outcome == "restored":
        recovered = http.post(path + "/status", json={"draw_reference": form["draw_reference"]}).json()
        other_checkout = {**checkout, "request_key": recovered["recovery_key"]}
    # Each ASGI worker has its own in-memory quote cache and loop, and shares only PostgreSQL.
    with TestClient(create_app(payments.settings), base_url="http://127.0.0.1:8000") as other:
        with ThreadPoolExecutor(2) as workers:
            first = workers.submit(http.post, path, json=checkout)
            try:
                assert entered.wait(5)
                second = workers.submit(other.post, path, json=other_checkout)
                assert second_contended.wait(5)
            finally:
                release.set()
            for future in (first, second):
                result = future.result(timeout=10)
                assert result.status_code == 200
                if outcome == "paid_during_launch":
                    assert result.json()["state"] == "paid" and not result.json().get("redirect_url")
                else:
                    assert result.json()["wallet_state"] == ("check_only" if outcome == "lost_response" else "resume")
                    assert bool(result.json().get("redirect_url")) == (outcome in {"redirect", "restored"} or reissue)
    expected = 2 if outcome == "lost_response" or reissue else 1
    assert calls.count(SUNLANDS_PAY_SINGLE) == expected and SUNLANDS_CREATE_ORDER not in calls
    if expected == 2:
        assert [p for p in calls if p in (SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER)][:3] == [
            SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER, SUNLANDS_PAY_SINGLE,
        ]
        assert state["pay_forms"][0]["orderNumber"] == state["pay_forms"][1]["orderNumber"]


@pytest.mark.parametrize("canonical", [False, True], ids=["wrong-provider", "unverified-status"])
def test_tampered_tarot_provider_order_cannot_unlock(bound_tarot_checkout, monkeypatch, canonical):
    http, payments, form, _, calls = bound_tarot_checkout
    request_hash = payments.store.hash(form["request_key"])
    with payments.store.connect() as db:
        db.execute("""
            UPDATE life_card_payments
            SET provider_order=CASE WHEN %s THEN sunlands_gateway || '/' || sunlands_order_number ELSE 'other/order' END,
                sunlands_order=(sunlands_order::jsonb || jsonb_build_object('paymentStatus', %s::text))::text
            WHERE tarot_receipt_hash=%s
        """, (canonical, "NOT_CHECKED" if canonical else "PAID", request_hash))
    generated = []
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *args, **kwargs: generated.append(args))
    path = "/api/tarot/payment"
    for endpoint, body in ((path, {**form, "expected_amount": 3200}),
                           (path + "/status", {"request_key": form["request_key"], "report_id": form["report_id"]})):
        response = http.post(endpoint, json=body)
        assert response.status_code == 200
        assert response.json()["state"] in {"prepared", "pending", "review"}
        assert not {"claim_code", "reading", "purchase_event", "redirect_url"}.intersection(response.json())
    with payments.store.connect() as db:
        assert db.execute("SELECT paid_reading FROM tarot_receipts WHERE request_hash=%s",
                          (request_hash,)).fetchone()["paid_reading"] is None
    assert not generated and not calls


@pytest.mark.parametrize("isolation", ["read committed", "repeatable read", "serializable"])
def test_bound_tarot_reports_settlement_committed_as_link_save_finishes(bound_tarot_checkout, monkeypatch, isolation):
    from psycopg import sql

    http, payments, form, state, calls = bound_tarot_checkout
    save = payments._save_sunlands_wallet_link
    request_hash = payments.store.hash(form["request_key"])

    # Simulate a role with a stricter default without changing any global or database setting.
    connect = payments.store.tarot_lock_connection

    @contextmanager
    def isolated_connection():
        with connect() as db:
            db.execute(sql.SQL("SET TRANSACTION ISOLATION LEVEL {}").format(sql.SQL(isolation)))
            yield db

    monkeypatch.setattr(payments.store, "tarot_lock_connection", isolated_connection)

    def settle_after_save(*args, **kwargs):
        saved = save(*args, **kwargs)
        current = payments.order_for(None, tarot_receipt_hash=request_hash)
        assert payments.sunlands_wallet_status(current)["wallet_state"] == "resume"
        state["paid"] = True
        assert asyncio.run(payments.confirm_sunlands(current, source="checkout_recovery"))
        return saved

    monkeypatch.setattr(payments, "_save_sunlands_wallet_link", settle_after_save)
    response = http.post("/api/tarot/payment", json={**form, "expected_amount": 3200})
    assert calls == [SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER]
    assert response.status_code == 200 and response.json()["state"] == "paid" and "redirect_url" not in response.json()


def test_bound_tarot_cancelled_marker_write_releases_both_locks(bound_tarot_checkout, monkeypatch):
    http, payments, form, _, calls = bound_tarot_checkout
    entered, release = Event(), Event()
    reserve = payments._reserve_sunlands_wallet
    request_hash = payments.store.hash(form["request_key"])

    def slow_reserve(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return reserve(*args, **kwargs)

    def can_lock():
        with payments.store.connect() as db:
            return tuple(db.execute("""
                SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':' || %s, 0)) AS outer,
                       pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS wallet
            """, ("tarot-checkout:" + request_hash, "sunlands-pay:" + request_hash)).fetchone().values())

    monkeypatch.setattr(payments, "_reserve_sunlands_wallet", slow_reserve)

    async def exercise():
        async with payments.tarot_checkout_lock(request_hash) as db:
            await payments.start_sunlands_payment(None, "FM_ANTOM_TRUEMONEY", "zh-CN", tarot_receipt_hash=request_hash,
                                                  checkout_db=db)

    async def cancel():
        task = asyncio.create_task(exercise())
        try:
            assert await asyncio.to_thread(entered.wait, 3)
            task.cancel()
            await asyncio.sleep(.02)
            assert not task.done()
            assert await asyncio.to_thread(can_lock) == (False, False)
        finally:
            release.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(cancel())
    assert can_lock() == (True, True)
    row = payments.order_for(None, tarot_receipt_hash=request_hash)
    assert payments.sunlands_wallet_status(row)["wallet_state"] == "check_only"
    retry = http.post("/api/tarot/payment", json={**form, "expected_amount": 3200})
    assert retry.json()["wallet_state"] == "check_only" and SUNLANDS_PAY_SINGLE not in calls


@pytest.mark.parametrize(("field", "value", "reason"), [
    ("orderNumber", "WRONG_ORDER", "order_mismatch"), ("currency", "USD", "currency_mismatch"),
    ("totalAmount", "1.00", "total_mismatch"), ("waitPaidAmount", "1.00", "due_mismatch"),
    ("payBankList", [], "method_unavailable"), ("paymentStatus", "CANCELLED", "cancelled"),
])
def test_tarot_quote_rejections_keep_the_order_and_redact_diagnostics(tarot_quote_checkout, caplog, field, value, reason):
    http, payments, form, state, calls = tarot_quote_checkout
    caplog.set_level("INFO", logger="uvicorn.error.sunlands_payment")
    state["quote"][field] = value
    response = http.post("/api/tarot/payment", json={**form, "expected_amount": 3200})
    assert response.status_code == 409
    assert SUNLANDS_PAY_SINGLE not in calls
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1
    row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(form["request_key"]))
    assert row["sunlands_order_number"] == "OFFLINE_PHONE_ORDER_001" and row["provider_order"] is None
    assert "reason=" + reason in caplog.text
    assert "stage=" in caplog.text and "order_last4=" in caplog.text
    assert "synthetic-secret" not in caplog.text and "synthetic-signature" not in caplog.text
    assert "13000000000" not in caplog.text


@pytest.mark.parametrize("prepare", [False, True], ids=["direct", "prepare"])
@pytest.mark.parametrize("paid", [False, True], ids=["not_verified", "verified"])
def test_tarot_zero_quote_only_unblocks_after_server_verification(tarot_quote_checkout, prepare, paid):
    http, payments, form, state, calls = tarot_quote_checkout
    state["quote"].update(waitPaidAmount="0.00", paymentStatus="PAID")
    state["paid"] = paid
    response = http.post("/api/tarot/payment" + ("/prepare" if prepare else ""),
                         json=form if prepare else {**form, "expected_amount": 3200})
    assert SUNLANDS_QUERY_ORDER in calls
    assert SUNLANDS_PAY_SINGLE not in calls
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1
    if paid:
        assert response.status_code == 200 and response.json()["state"] == "paid"
    else:
        assert response.status_code == 409
    row = payments.order_for(None, tarot_receipt_hash=payments.store.hash(form["request_key"]))
    assert payments.verified_sunlands_order(row) == paid


def test_passive_status_keeps_separate_order_and_gateway_budgets(tarot_quote_checkout):
    http, _, form, _, _ = tarot_quote_checkout
    path = "/api/tarot/payment/status"
    key = {name: form[name] for name in ("request_key", "report_id")}
    for _ in range(30):
        assert http.post(path, json=key).status_code == 200
    assert http.post(path, json=key).status_code == 429
    assert http.post(path, json={**key, "request_key": "ab" * 16}).status_code == 200
    assert http.post(path + "?check=true", json=key).status_code == 200


def test_tarot_status_loads_linked_order_and_receipt_once(tarot_quote_checkout, monkeypatch):
    import psycopg

    http, _, form, state, calls = tarot_quote_checkout
    path = "/api/tarot/payment"
    key = {name: form[name] for name in ("request_key", "report_id")}
    launch = http.post(path, json=form).json()
    returning = {"report_id": form["report_id"], "return_token": state["return_token"]}
    state["paid"] = True
    paid = http.post(path + "/status?check=true", json=returning).json()
    assert paid["state"] == "paid" and paid["order_reference"] == launch["order_reference"]
    assert paid.pop("report")["cards"] == form["cards"]
    calls.clear()
    queries = []
    execute = psycopg.Connection.execute

    def record_sql(db, query, *args, **kwargs):
        sql = " ".join(str(query).lower().split())
        if sql.startswith("select ") and ("tarot_receipts" in sql or "life_card_payments" in sql):
            queries.append(sql)
        return execute(db, query, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record_sql)
    for body in (key, returning):
        queries.clear()
        result = http.post(path + "/status?check=true", json=body).json()
        if body is returning:
            assert result.pop("report")["question"] == form["question"]
        assert result == paid
        assert len(queries) == 1 and "tarot_receipts" in queries[0] and "life_card_payments" in queries[0]
    for other in ({**key, "report_id": "MIRA-OTHER"}, {**key, "request_key": "b" * 32},
                  {**returning, "report_id": "MIRA-OTHER"}, {**returning, "return_token": "f" * 64}):
        assert http.post(path + "/status?check=true", json=other).json() == {"state": "none"}
    assert not calls


def _ready_status_pids(store):
    pool = store._tarot_status_pool
    assert (pool.min_size, pool.max_size) == (2, 8)
    assert store._tarot_checkout_pool.min_size == store._tarot_lock_pool.min_size == 0
    pool.wait(timeout=5)
    assert pool.get_stats()["pool_available"] == 2
    with store.tarot_status_connection() as first, store.tarot_status_connection() as second:
        pids = {first.info.backend_pid, second.info.backend_pid}
    assert len(pids) == 2
    return pids


def test_tarot_first_verification_reuses_connection_off_loop(tarot_quote_checkout, monkeypatch):
    from threading import get_ident

    import psycopg

    http, payments, form, state, calls = tarot_quote_checkout
    ready = _ready_status_pids(payments.store)
    path = "/api/tarot/payment"
    launch = http.post(path, json=form).json()
    returning = {"report_id": form["report_id"], "return_token": state["return_token"]}
    event_loop = http.portal.call(get_ident)
    statements = []
    execute = psycopg.Connection.execute

    def record_sql(db, query, *args, **kwargs):
        sql = " ".join(str(query).lower().split())
        if "life_card_payments" in sql:
            statements.append((get_ident(), db.info.backend_pid, sql))
        return execute(db, query, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record_sql)
    state["paid"] = True
    result = http.post(path + "/status?check=true", json=returning).json()
    assert result["state"] == "paid" and result["order_reference"] == launch["order_reference"]
    assert calls.count(SUNLANDS_QUERY_ORDER) == 1
    assert all(thread != event_loop for thread, _, _ in statements)
    assert {pid for _, pid, _ in statements} == ready
    sql = [statement for _, _, statement in statements]
    assert not any(s.startswith("lock table life_card_payments") for s in sql)
    assert sql.count("select * from life_card_payments where reference=%s for update") == 1
    assert sum(s.startswith("update life_card_payments set provider_order=") for s in sql) == 1
    assert sql.count("update life_card_payments set sunlands_order=%s where reference=%s returning *") == 1
    assert not any(s.startswith("select * from life_card_payments where report_id=") for s in sql)


def test_tarot_recheck_returns_committed_order_and_preserves_concurrent_payment(tarot_quote_checkout):
    http, payments, form, state, calls = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["state"] == "pending"
    order = payments.from_sunlands_number(state["quote"]["orderNumber"])
    receipt = order["tarot_receipt_hash"]
    pending = http.portal.call(payments.recheck_tarot_order, order)
    assert pending == payments.order_for(None, tarot_receipt_hash=receipt)
    assert not payments.verified_sunlands_order(pending)

    state["paid"] = True
    paid = http.portal.call(payments.recheck_tarot_order, pending)
    assert payments.verified_sunlands_order(paid)
    assert paid == payments.order_for(None, tarot_receipt_hash=receipt)
    assert not payments.verified_sunlands_order(pending)
    assert calls.count(SUNLANDS_QUERY_ORDER) == 2

    # A stale in-flight poll must still see the payment another request committed.
    state["paid"] = False
    assert http.portal.call(payments.recheck_tarot_order, pending) == paid
    assert http.portal.call(payments.confirm_sunlands, paid) is True


def test_tarot_recheck_never_returns_a_payment_when_commit_fails(tarot_quote_checkout):
    import psycopg

    http, payments, form, state, _ = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["state"] == "pending"
    order = payments.from_sunlands_number(state["quote"]["orderNumber"])
    state["paid"] = True
    with payments.store.connect() as db:
        db.execute("""
            CREATE FUNCTION reject_paid_commit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic commit failure'; END;
            $$
        """)
        db.execute("""
            CREATE CONSTRAINT TRIGGER reject_paid_commit AFTER UPDATE ON life_card_payments
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.provider_order IS NOT NULL)
            EXECUTE FUNCTION reject_paid_commit()
        """)
    with pytest.raises(psycopg.errors.RaiseException, match="synthetic commit failure"):
        http.portal.call(payments.recheck_tarot_order, order)
    assert payments.from_sunlands_number(state["quote"]["orderNumber"]) == order


def test_tarot_other_order_can_be_created_and_paid_during_settlement(postgres_url, monkeypatch):
    from backend.tests.postgres_fixture import mira_settings

    settings = mira_settings(postgres_url, wallet_port=8000, tarot_preview=True)
    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *_args, **_kwargs: None)
    app = create_app(settings)
    payments = app.state.life_reports.card_payments
    origin = "http://127.0.0.1:8000"
    entered, release = Event(), Event()
    assign = payments._assign_receipt

    def paid_wallet(http, letter):
        form = {"report_id": "MIRA-LOCK-" + letter.upper(), "request_key": letter * 32, "language": "zh",
                "topic": "general", "question": "Synthetic local test", "spread_id": "single",
                "cards": [{"id": 0, "reversed": False}]}
        save_tarot_preview(app, settings, form)
        launch = http.post("/api/tarot/payment", json=form)
        assert launch.status_code == 200, launch.text
        url = launch.json()["redirect_url"]
        assert url.startswith(origin + "/api/tarot/payment/test-wallet/")
        assert http.post(url, headers={"Origin": origin}, follow_redirects=False).status_code == 303
        return payments.order_for(None, tarot_receipt_hash=payments.store.hash(form["request_key"]))

    def hold_first(db, order, provider_order):
        result = assign(db, order, provider_order)
        if order["reference"] == first["reference"]:
            entered.set()
            assert release.wait(12)
        return result

    with TestClient(app, base_url=origin) as http:
        first = paid_wallet(http, "a")
        monkeypatch.setattr(payments, "_assign_receipt", hold_first)
        pending = http.portal.start_task_soon(payments.confirm_sunlands, first)
        try:
            assert entered.wait(3)
            second = paid_wallet(http, "b")
            assert second["reference"] != first["reference"]
            assert http.portal.call(payments.confirm_sunlands, second)
            assert payments.verified_sunlands_order(payments.from_sunlands_number(second["sunlands_order_number"]))
            assert not pending.done()
        finally:
            release.set()
        assert pending.result(timeout=3)
        assert payments.verified_sunlands_order(payments.from_sunlands_number(first["sunlands_order_number"]))


def test_concurrent_first_pick_reserves_once_and_rejects_stale_result(tarot_quote_checkout):
    http, payments, form, _, calls = tarot_quote_checkout
    request_hash = payments.store.hash(form["request_key"])
    merchant = "sunlands:" + payments.settings.sunlands_app_key
    details = {"state": "CREATING", "attemptStartedAt": time(), "gateway": payments.settings.sunlands_base_url}

    def reserve():
        return payments._reserve_sunlands_creation(
            None, request_hash, "test-network", merchant, 3200, details.copy(), True,
            payments.settings.tarot_sunlands_return_url, None, defer_visit_attribution=False,
            pending_draw=(form["report_id"], "c" * 64, form["language"]),
        )

    async def concurrent():
        return await asyncio.gather(asyncio.to_thread(reserve), asyncio.to_thread(reserve), return_exceptions=True)

    results = http.portal.call(concurrent)
    assert sum(isinstance(r, HTTPException) and r.detail == "life_checkout_start_busy" for r in results) == 1
    (reference, amount, existing), = [r for r in results if isinstance(r, tuple)]
    assert amount == 3200 and existing is None
    stale = {**details, "state": "NOT_SENT", "attemptStartedAt": details["attemptStartedAt"] - 1}
    with pytest.raises(HTTPException) as rejected:
        payments._finish_sunlands_creation(reference, merchant, stale, None, request_hash)
    assert rejected.value.detail == "life_order_needs_review"
    current = payments.order_for(None, tarot_receipt_hash=request_hash)
    assert current["reference"] == reference and json.loads(current["sunlands_order"]) == details
    assert not calls


def test_tarot_cancelled_return_and_concurrent_callback_settle_once(tarot_quote_checkout, monkeypatch):
    http, payments, form, state, calls = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["state"] == "pending"
    number = state["quote"]["orderNumber"]
    order = payments.from_sunlands_number(number)
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number, "userId": "12345",
              "itemNo": "123456789", "orderType": "NORMAL", "subOrderNumber": number + "_1"}
    state["paid"] = True
    entered, release = Event(), Event()
    assign = payments._assign_receipt
    assignments = []

    def hold_assignment(db, row, provider_order):
        assignments.append(provider_order)
        result = assign(db, row, provider_order)
        entered.set()
        assert release.wait(5)
        return result

    monkeypatch.setattr(payments, "_assign_receipt", hold_assignment)

    async def exercise():
        returning = asyncio.create_task(payments.confirm_sunlands(order))
        try:
            assert await asyncio.to_thread(entered.wait, 3)
            returning.cancel()
            callback = asyncio.create_task(payments.confirm_sunlands(order, notice))
            async with asyncio.timeout(3):
                while calls.count(SUNLANDS_QUERY_ORDER) < 2:
                    await asyncio.sleep(.01)
            assert not returning.done() and not callback.done()
        finally:
            release.set()
        with pytest.raises(asyncio.CancelledError):
            await returning
        assert await callback

    http.portal.call(exercise)
    saved = payments.from_sunlands_number(number)
    assert payments.verified_sunlands_order(saved)
    assert assignments == [saved["provider_order"]]
    assert len(json.loads(saved["sunlands_order"])["paymentChecks"]) == 1


def test_tarot_failed_verification_write_rolls_back_before_retry(tarot_quote_checkout, monkeypatch):
    http, payments, form, state, _ = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["state"] == "pending"
    number = state["quote"]["orderNumber"]
    order = payments.from_sunlands_number(number)
    state["paid"] = True
    assign = payments._assign_receipt

    def fail_after_assignment(db, row, provider_order):
        assert assign(db, row, provider_order)
        raise RuntimeError("synthetic write failure")

    with monkeypatch.context() as patch:
        patch.setattr(payments, "_assign_receipt", fail_after_assignment)
        with pytest.raises(RuntimeError, match="synthetic write failure"):
            http.portal.call(payments.confirm_sunlands, order)
    unchanged = payments.from_sunlands_number(number)
    assert unchanged["provider_order"] is None and unchanged["sunlands_order"] == order["sunlands_order"]
    assert http.portal.call(payments.confirm_sunlands, unchanged)
    assert payments.verified_sunlands_order(payments.from_sunlands_number(number))


def test_tarot_paid_progress_reuses_connections_off_loop(tarot_quote_checkout, monkeypatch):
    from threading import get_ident

    import psycopg

    http, payments, form, state, calls = tarot_quote_checkout
    ready = _ready_status_pids(payments.store)
    path = "/api/tarot/payment"
    key = {name: form[name] for name in ("request_key", "report_id")}
    assert http.post(path, json=form).json()["state"] == "pending"
    with payments.store.connect() as db:
        db.execute("UPDATE tarot_report_previews SET reading=NULL WHERE report_id=%s", (form["report_id"],))
    state["paid"] = True
    first = http.post(path + "/status?check=true", json=key).json()
    assert first["state"] == "paid_generating"
    calls.clear()
    event_loop = http.portal.call(get_ident)
    queries = []
    execute = psycopg.Connection.execute

    def record_sql(db, query, *args, **kwargs):
        sql = " ".join(str(query).lower().split())
        if sql.startswith("select ") and any(t in sql for t in ("tarot_receipts", "tarot_report_previews", "bazi_reports")):
            queries.append((get_ident(), db.info.backend_pid, sql))
        return execute(db, query, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record_sql)
    for _ in range(3):
        assert http.post(path + "/status", json=key, headers={"Prefer": "wait=2"}).json() == first
    assert not calls
    assert queries and all(thread != event_loop for thread, _, _ in queries)
    assert {pid for _, pid, _ in queries} == ready
    assert sum("select retry_after from bazi_reports" in sql for _, _, sql in queries) == 3
    assert http.post(path + "/status", json={**key, "request_key": "b" * 32}).json() == {"state": "none"}


@pytest.mark.parametrize("received", ["31.00", "33.00", None])
def test_tarot_paid_order_unlocks_without_matching_received_amount(tarot_quote_checkout, received):
    http, payments, form, state, calls = tarot_quote_checkout
    key = {name: form[name] for name in ("request_key", "report_id")}
    path = "/api/tarot/payment"
    assert http.post(path, json=form).json()["amount"] == 3200

    def change_query(result):
        result.update(paidAmount=received, unpaidAmount="1.00" if received == "31.00" else "0.00")
        line = result["orderDetails"][0]
        line["payInfo"]["paidAmount"] = received
        if received == "33.00":
            result["totalAmount"] = line["totalAmount"] = line["payInfo"]["totalAmount"] = received

    state.update(paid=True, change_query=change_query)
    response = http.post(path + "/status?check=true", json=key)
    assert response.status_code == 200
    result = response.json()
    assert result["state"] == "paid" and result["reading"] and result["amount"] == 3200
    assert http.post(path + "/status?check=true", json=key).json() == result
    assert calls.count(SUNLANDS_QUERY_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    order = payments.order_for(None, tarot_receipt_hash=payments.store.hash(key["request_key"]))
    assert json.loads(order["sunlands_order"])["paymentChecks"][-1]["responseSummary"]["paidAmount"] == str(received)


def revoked_unpaid(result):
    result.update(orderStatus="REVOKED", revokedReason="AUTO")
    result["orderDetails"][0]["subOrderStatus"] = "REVOKED"


@pytest.fixture
def tarot_revoked_order(tarot_quote_checkout):
    from backend.tests.test_tarot_readings import staged_draw

    http, payments, form, state, calls = tarot_quote_checkout
    mira = payments.settings.tarot_static_library_enabled
    path = "/api/tarot/payment"
    if mira:
        draft, body = staged_draw()
        form = {**body, "report_id": draft["report_id"], "request_key": "b" * 32, "method": "FM_ANTOM_TRUEMONEY"}
        assert http.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        save_tarot_preview(http.app, payments.settings, form)
        path += "?entry=mira"
    proof = {key: form[key] for key in ("report_id", "request_key")}
    started = http.post(path, json=form)
    assert started.status_code == 200 and started.json()["redirect_url"]
    assert started.json()["amount"] == (5900 if payments.settings.tarot_web_copy else 3200)
    number = state["quote"]["orderNumber"]
    order = payments.from_sunlands_number(number)
    details = json.loads(order["sunlands_order"])
    if mira:
        assert "miraChatLimit" in details and "tarotProduct" not in details
    else:
        assert details["tarotProduct"] == ("t59" if payments.settings.tarot_web_copy else "t32")
    state["change_query"] = revoked_unpaid
    calls.clear()
    return http, payments, proof, state, calls, order


def make_reconciliation_due(payments, order):
    with payments.store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                      '{tarotReconcileAfter}', '0')::text WHERE reference=%s""", (order["reference"],))


@pytest.mark.parametrize("tarot_quote_checkout", ["t32", "t59", "mira"], indirect=True)
def test_tarot_revoked_unpaid_stops_checks_but_accepts_late_payment(tarot_revoked_order):
    http, payments, proof, state, calls, order = tarot_revoked_order
    number = order["sunlands_order_number"]
    make_reconciliation_due(payments, order)
    asyncio.run(payments.reconcile_sunlands_orders())
    saved = payments.from_sunlands_number(number)
    details = json.loads(saved["sunlands_order"])
    assert saved["provider_order"] is None and details["paymentStatus"] == "EXPIRED"
    assert details["paymentChecks"][-1]["status"] == "EXPIRED"
    assert "redirectUrl" not in details["tarotWallet"]
    make_reconciliation_due(payments, saved)
    assert not payments._claim_sunlands_reconciliation()
    status = "/api/tarot/payment/status?check=true"
    assert http.post(status, json=proof).json()["state"] == "review"
    assert calls == [SUNLANDS_QUERY_ORDER]

    notify = "/api/life-reports/payment/sunlands/notify"
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number, "userId": "12345",
              "itemNo": details["itemNo"], "orderType": "NORMAL", "subOrderNumber": number + "_1"}
    assert http.post(notify, data={**notice, "itemNo": "OTHER"}).status_code == 409
    assert calls == [SUNLANDS_QUERY_ORDER]
    assert http.post(notify, data=notice).status_code == 409
    state["query_failures"] = [httpx.ReadTimeout]
    assert http.post(notify, data=notice).status_code == 503
    saved = payments.from_sunlands_number(number)
    assert not payments.verified_sunlands_order(saved)
    assert json.loads(saved["sunlands_order"])["paymentStatus"] == "EXPIRED"
    assert not payments._claim_sunlands_reconciliation()
    state.pop("change_query")
    state["paid"] = True
    assert http.post(notify, data=notice).json() == {"code": 1, "msg": "success"}
    assert http.post(notify, data=notice).status_code == 200
    assert payments.verified_sunlands_order(payments.from_sunlands_number(number))
    assert http.post(status, json=proof).json()["state"] == "paid"
    assert calls == [SUNLANDS_QUERY_ORDER] * 4


@pytest.mark.parametrize("tarot_quote_checkout", ["t32", "t59", "mira"], indirect=True)
@pytest.mark.parametrize("case", [
    "unpaid", "timeout", "missing_reason", "identity", "item", "partial", "missing_amount", "currency",
    "suborder_paid", "no_pay_info", "pay_amount", "trade_success", "pay_success",
])
def test_tarot_uncertain_or_unpaid_keeps_reconciliation(tarot_revoked_order, case):
    _, payments, _, state, calls, order = tarot_revoked_order

    def response(row):
        if case == "unpaid":
            return
        revoked_unpaid(row)
        line = row["orderDetails"][0]
        pay = line["payInfo"]
        if case == "missing_reason":
            row.pop("revokedReason")
        elif case == "identity":
            row["orderSerialNo"] = "OTHER"
        elif case == "item":
            line["itemNo"] = "OTHER"
        elif case == "partial":
            row.update(paidAmount="1", unpaidAmount=str(order["amount"] // 100 - 1))
        elif case == "missing_amount":
            row.pop("paidAmount")
        elif case == "currency":
            row["currency"] = "USD"
        elif case == "suborder_paid":
            line["subOrderStatus"] = "PAID"
        elif case == "no_pay_info":
            line.pop("payInfo")
        elif case == "pay_amount":
            pay["paidAmount"] = "1"
        elif case == "trade_success":
            pay["payDetails"] = [{"tradeStatus": "success"}]
        elif case == "pay_success":
            pay["payDetails"] = [{"payStatus": "PAYMENT_SUCCESS"}]

    if case == "timeout":
        state["query_failures"] = [httpx.ReadTimeout]
    state["change_query"] = response
    make_reconciliation_due(payments, order)
    asyncio.run(payments.reconcile_sunlands_orders())
    saved = payments.from_sunlands_number(order["sunlands_order_number"])
    assert saved["provider_order"] is None
    assert json.loads(saved["sunlands_order"])["paymentStatus"] == ("PENDING" if case == "unpaid" else "CHECK_FAILED")
    make_reconciliation_due(payments, saved)
    assert [row["reference"] for row in payments._claim_sunlands_reconciliation()] == [order["reference"]]
    assert calls == [SUNLANDS_QUERY_ORDER]


@pytest.mark.parametrize("tarot_quote_checkout", ["t32", "t59", "mira"], indirect=True)
def test_tarot_old_failure_expires_on_next_check_and_stale_checks_cannot_reopen(tarot_revoked_order):
    _, payments, _, state, calls, order = tarot_revoked_order
    number = order["sunlands_order_number"]
    details = json.loads(order["sunlands_order"])
    # Older T32 orders did not record a product marker.
    if details.get("tarotProduct") == "t32":
        details.pop("tarotProduct")
    details.update(paymentStatus="CHECK_FAILED", paymentChecks=[{
        "status": "CHECK_FAILED", "validationErrors": ["orderStatus"], "responseSummary": {"orderStatus": "REVOKED"},
    }])
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE reference=%s",
                   (json.dumps(details), order["reference"]))
    make_reconciliation_due(payments, order)
    asyncio.run(payments.reconcile_sunlands_orders())
    state.pop("change_query")
    # This stale snapshot represents a pending request already in flight during the expiry.
    assert not asyncio.run(payments.confirm_sunlands(order))
    saved = payments.from_sunlands_number(number)
    assert json.loads(saved["sunlands_order"])["paymentStatus"] == "EXPIRED"
    assert not asyncio.run(payments.confirm_sunlands(saved, source="reconciliation"))
    assert calls == [SUNLANDS_QUERY_ORDER] * 2
    state["paid"] = True
    assert asyncio.run(payments.confirm_sunlands(saved, source="admin"))
    state.update(paid=False, change_query=revoked_unpaid)
    assert asyncio.run(payments.confirm_sunlands(order))
    assert payments.verified_sunlands_order(payments.from_sunlands_number(number))


def test_tarot_callback_uses_verified_order_status_even_when_amount_or_currency_differs(tarot_quote_checkout):
    http, payments, form, state, calls = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["amount"] == 3200
    number = state["quote"]["orderNumber"]
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number, "userId": "12345",
              "itemNo": "123456789", "currency": "USD", "amount": "31.00", "orderType": "NORMAL",
              "subOrderNumber": number + "_1"}
    notify = "/api/life-reports/payment/sunlands/notify"
    assert http.post(notify, data=notice).status_code == 409
    assert calls.count(SUNLANDS_QUERY_ORDER) == 1
    assert not payments.verified_sunlands_order(payments.from_sunlands_number(number))
    state["paid"] = True
    assert http.post(notify, data={**notice, "subOrderNumber": "OTHER"}).status_code == 409
    assert not payments.verified_sunlands_order(payments.from_sunlands_number(number))
    state["change_query"] = lambda row: row.update(paidAmount="31.00")
    assert http.post(notify, data=notice).json() == {"code": 1, "msg": "success"}
    notice.pop("currency")
    assert http.post(notify, data=notice).json() == {"code": 1, "msg": "success"}
    assert payments.verified_sunlands_order(payments.from_sunlands_number(number))
    assert calls.count(SUNLANDS_QUERY_ORDER) == 3


@pytest.mark.parametrize("change", [
    pytest.param(lambda row: row.update(currency="USD"), id="order-currency"),
    pytest.param(lambda row: row["orderDetails"][0]["payInfo"].update(currency="USD"), id="pay-currency"),
    pytest.param(lambda row: (row.pop("currency"), row["orderDetails"][0]["payInfo"].pop("currency")), id="missing"),
])
def test_tarot_paid_order_unlocks_without_matching_currency(tarot_quote_checkout, change):
    http, _, form, state, calls = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["amount"] == 3200
    state.update(paid=True, change_query=change)
    key = {name: form[name] for name in ("request_key", "report_id")}
    response = http.post("/api/tarot/payment/status?check=true", json=key)
    assert response.status_code == 200
    assert response.json()["state"] == "paid" and response.json()["reading"]
    assert calls.count(SUNLANDS_QUERY_ORDER) == 1


@pytest.mark.parametrize("change", [
    pytest.param(lambda row: row.update(orderSerialNo="OTHER"), id="wrong-order"),
    pytest.param(lambda row: row["orderDetails"][0].update(subOrderStatus="UNPAID"), id="unpaid-item"),
    pytest.param(lambda row: row["orderDetails"][0]["payInfo"].update(payDetails=[
        {"bankOrderNumber": number, "methodCode": "FM_ANTOM_TRUEMONEY", "amount": "31.00",
         "payStatus": "PAYMENT_SUCCESS", "tradeStatus": "success"} for number in ("FIRST", "SECOND")
    ]), id="two-successful-transactions"),
])
def test_tarot_paid_status_still_requires_matching_order(tarot_quote_checkout, change):
    http, payments, form, state, _ = tarot_quote_checkout
    assert http.post("/api/tarot/payment", json=form).json()["amount"] == 3200
    state.update(paid=True, change_query=change)
    key = {name: form[name] for name in ("request_key", "report_id")}
    assert http.post("/api/tarot/payment/status?check=true", json=key).status_code == 409
    assert not payments.verified_sunlands_order(payments.from_sunlands_number(state["quote"]["orderNumber"]))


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
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) FBAN/FBIOS",
                 "iOS", "FM_ANTOM_TRUEMONEY", False, "overlap", False, id="early-click-joins-preparation"),
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
                 "iOS", "FM_ANTOM_TRUEMONEY", False, "expired", False, id="expired-quote-reuses-order"),
    pytest.param("https://tarot.example.test", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
                 "iOS", "FM_ANTOM_TRUEMONEY", False, "missing", False, id="missing-quote-reuses-order"),
])
@pytest.mark.parametrize("quote_status", [None, "WAIT_FOR_PAYMENT", "UNPAID", "WAIT_PAY", "PROVIDER_PENDING"])
def test_tarot_checkout_delivers_saved_reading_only_after_verification(
    postgres_url, monkeypatch, sunlands_phone_response, origin, wallet_user_agent, wallet_device, first_wallet, lost_response, prepare_first, late,
    quote_status,
):
    lan_preview = origin.startswith("http:")
    primary_origin = "http://127.0.0.1:8000" if lan_preview else origin
    item = "123456789"
    number = "OFFLINE_PHONE_ORDER_001"
    form_data = {"question": "这件事应该怎么处理？", "spread_id": "single", "language": "zh", "topic": "general",
                 "cards": [{"id": 0, "reversed": True}], "request_key": "a" * 32, "report_id": "MIRA-CHECKOUT-1"}
    checkout_key = {name: form_data[name] for name in ("request_key", "report_id")}
    story = {"source": "word", "language": "zh", "summary": "测试用合成塔罗解读。", "next_step": "写下能确认的事实。",
             "cards": [{"id": 0, "reversed": True, "meaning": "测试牌意内容。", "interpretation": "测试付费解读内容。"}]}
    amount, amount_thb = 3200, "32.00"
    settings = Settings(database_url=postgres_url, app_env="development" if lan_preview else "production",
                        sunlands_order_only=True, sunlands_app_secret="synthetic-secret",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4", tarot_checkout_enabled=True,
                        tarot_line_pay_enabled=True, tarot_prepare_enabled=True,
                        tarot_sunlands_return_url=primary_origin + "/tarot/", sunlands_item_no=item,
                        tarot_sunlands_item_no=item, tarot_sunlands_product_no="123456",
                        tarot_sunlands_dev_return_url="http://192.168.50.37:61885/tarot/",
                        sunlands_product_no="123456", sunlands_item_title="Shared fixture product",
                        sunlands_merchant_notify_uri="/api/life-reports/payment/sunlands/notify",
                        tarot_unlock_meta_capi_access_token="synthetic-meta-token")
    calls = []
    return_keys = []
    wallet_launches = []
    checkout_devices = []
    signed_requests = []
    cashier_clients = []
    purchase_calls = []
    create_started = Event()
    payment_waiting = Event()
    finish_create = asyncio.Event()
    line_pay = "FM_ANTOM_LINEPAY"
    true_money = "FM_ANTOM_TRUEMONEY"
    state = {"amount": amount_thb, "status": "UNPAID", "generation_attempts": 0,
             "truemoney_limit": "1.00", "deny_create": lost_response,
             "connect_timeout": not prepare_first, "checkout_payment_status": quote_status}

    def send_purchase(pixel, token, event):
        assert pixel == "1021036334378854" and token == "synthetic-meta-token"
        purchase_calls.append(event)
        return not lost_response or len(purchase_calls) > 1

    monkeypatch.setattr("backend.app.life_card_payments.send_meta_event", send_purchase)

    async def read(self, *args, **kwargs):
        state["generation_attempts"] += 1
        pytest.fail("A completed report must never call the model at checkout")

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
            assert "proxy-authorization" not in request.headers and "cookie" not in request.headers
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
            "orderDetails": [{"itemNo": item, "subOrderSerialNo": number + "_1",
                              "subOrderStatus": state.get("sub_status", state["status"]),
                              "totalAmount": amount, "payInfo": {"currency": "THB", "totalAmount": amount,
                                  "paidAmount": received, "payDetails": state.get("pay_details", [])}}],
        }]})

    monkeypatch.setattr(TarotReadings, "read", read)
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, gateway)
    original_gateway = payments.sunlands_gateway
    if prepare_first == "overlap":
        original_lock = payments.tarot_checkout_lock

        @asynccontextmanager
        async def observe_lock(request_hash):
            if create_started.is_set():
                payment_waiting.set()
            async with original_lock(request_hash):
                yield

        monkeypatch.setattr(payments, "tarot_checkout_lock", observe_lock)

    def tracked_gateway():
        client = original_gateway()

        async def record_request(request):
            if request.method == "HEAD":
                cashier_clients.append(client)
            else:
                signed_requests.append((request.url.path, client))
            if prepare_first == "overlap" and request.url.path == SUNLANDS_CREATE_ORDER:
                create_started.set()
                await asyncio.wait_for(finish_create.wait(), 10)

        client.event_hooks["request"].append(record_request)
        return client

    monkeypatch.setattr(payments, "sunlands_gateway", tracked_gateway)
    with TestClient(app, base_url=origin) as http:
        path = "/api/tarot/payment"
        checkout = {**form_data, "method": line_pay}
        methods = [true_money, line_pay]
        assert http.get(path).json() == {"enabled": True, "amount": amount, "methods": methods}
        params = {"report_id": form_data["report_id"]}
        assert http.get(path, params=params).json()["prepare_enabled"] is True
        if prepare_first == "overlap":
            settings.tarot_prepare_percent = 0
            assert "prepare_enabled" not in http.get(path, params=params).json()
            assert http.post(path + "/prepare", json=form_data).status_code == 404
            assert calls == []
            settings.tarot_prepare_percent = 100
        unknown_origin = "http://192.168.50.38:61885" if lan_preview else "https://preview.example.test"
        if lan_preview:
            assert http.get(primary_origin + path).json() == {"enabled": True, "amount": amount, "methods": methods}
            assert http.get("http://localhost:8000" + path).json() == {"enabled": True, "amount": amount, "methods": methods}
        else:
            assert http.get("http://192.168.50.37:61885" + path).status_code == 403
        assert http.get(unknown_origin + path).json() == {
            "enabled": False, "amount": amount, "reason": "return_origin_mismatch",
        }
        assert http.post(unknown_origin + path, json=checkout).status_code == 409
        assert http.post(unknown_origin + path + "/prepare", json=form_data).status_code == 409
        assert http.post("/api/tarot/receipts", json=form_data).status_code == 403
        assert http.post(path, json={**checkout, "method": "FM_PAYPAL"}).status_code == 422
        assert http.post(path, json=form_data).json()["code"] == "tarot_payment_method_required"
        for target, body in ((path, checkout), (path + "/prepare", form_data)):
            denied = http.post(target, json=body)
            assert denied.status_code == 409 and denied.json()["code"] == "tarot_preview_pending"
        assert calls == []
        public = save_tarot_preview(app, settings, form_data, story)
        other_draw = {**checkout, "cards": [{"id": 0, "reversed": False}]}
        assert http.post(path, json=other_draw).json()["code"] == "tarot_preview_pending"
        assert calls == []
        state.update(truemoney_limit=amount_thb)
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
            retryable = http.post(path + "/prepare", json=form_data, headers=wallet_headers).json()
            assert retryable["state"] == "retryable" and signed_requests == []
            started = http.post(path, json=first_checkout, headers=wallet_headers)
        elif prepare_first == "overlap":
            with ThreadPoolExecutor(max_workers=2) as tabs:
                preparing = tabs.submit(http.post, path + "/prepare", json=form_data, headers=wallet_headers)
                try:
                    assert create_started.wait(5)
                    creating = http.post(status, json=checkout_key).json()
                    assert creating["state"] == "creating" and creating["preparation_only"] is True
                    assert wallet_launches == []
                    paying = tabs.submit(http.post, path, json=first_checkout, headers=wallet_headers)
                    assert payment_waiting.wait(5)
                    assert not paying.done()
                finally:
                    http.portal.call(finish_create.set)
                preparation = preparing.result(timeout=10)
                started = paying.result(timeout=10)
            assert preparation.status_code == 200
            prepared_reference = preparation.json()["order_reference"]
        elif prepare_first:
            preparation = http.post(path + "/prepare", json=form_data, headers=wallet_headers)
            assert preparation.status_code == 200
            prepared_reference = preparation.json()["order_reference"]
            prepared = {"state": "prepared", "amount": amount, "order_reference": prepared_reference}
            lifetime = preparation.json()["quote_expires_in"]
            assert 295 < lifetime <= 300
            assert {k: v for k, v in preparation.json().items() if k != "quote_expires_in"} == prepared
            assert http.post(status, json=checkout_key).json() == prepared
            repeated = http.post(path + "/prepare", json=form_data, headers=wallet_headers).json()
            assert 0 < repeated.pop("quote_expires_in", 0) <= lifetime
            assert repeated == prepared
            first_client = signed_requests[0][1]
            assert signed_requests == [(SUNLANDS_CREATE_ORDER, first_client), (SUNLANDS_LOAD_CHECKOUT, first_client)]
            assert state["generation_attempts"] == 0 and wallet_launches == []
            monkeypatch.setattr(payments, "tarot_amount", 3500)
            assert http.get(path).json() == {"enabled": True, "amount": 3500, "methods": methods}
            if prepare_first in {"expired", "missing"}:
                request_count = len(signed_requests)
                if prepare_first == "expired":
                    payments._checkout_quotes = {key: (0, quote) for key, (_, quote) in payments._checkout_quotes.items()}
                    state["checkout_payment_status"] = "CANCELLED"
                    refused = http.post(path + "/prepare", json=form_data, headers=wallet_headers)
                    assert refused.status_code == 409 and refused.json()["code"] == "life_checkout_unavailable"
                    refused = http.post(path, json=first_checkout, headers=wallet_headers)
                    assert refused.status_code == 409 and wallet_launches == []
                    assert payments.order_for(None, tarot_receipt_hash=payments.store.hash(form_data["request_key"]))["sunlands_order_number"] == number
                    state.pop("checkout_payment_status")
                else:
                    payments._checkout_quotes.clear()
                refreshed = http.post(path + "/prepare", json=form_data, headers=wallet_headers).json()
                assert 295 < refreshed.pop("quote_expires_in", 0) <= 300
                assert refreshed == prepared
                assert len(signed_requests) == request_count + (3 if prepare_first == "expired" else 1)
                assert wallet_launches == []
            before_payment = len(signed_requests)
            started = http.post(path, json={**first_checkout, "expected_amount": 3500}, headers=wallet_headers)
            assert started.json()["amount"] == amount
            assert [endpoint for endpoint, _ in signed_requests[before_payment:]] == [SUNLANDS_PAY_SINGLE]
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
        if prepare_first and not lost_response:
            assert reference == prepared_reference
        if lost_response:
            assert reference == rejected["reference"]
        order_info = {"amount": amount, "order_reference": reference}
        pending = {**order_info, "state": "pending", "wallet_method": first_wallet,
                   "wallet_state": "check_only" if lost_response else "resume"}
        redirect_url = None if lost_response else f"https://wallet.example.test/{first_wallet}"
        assert started.json() == {**pending, "redirect_url": redirect_url}
        first_client = signed_requests[0][1]
        quote_requests = 4 if prepare_first == "expired" else 2 if prepare_first == "missing" else 1
        assert signed_requests == [(SUNLANDS_CREATE_ORDER, first_client)] * (1 if prepare_first else 2) + [
            (SUNLANDS_LOAD_CHECKOUT, first_client),
        ] * quote_requests + [(SUNLANDS_PAY_SINGLE, first_client)]
        assert cashier_clients == [first_client] * quote_requests
        assert not first_client.is_closed and not first_client.cookies
        assert http.post(path + "/prepare", json=form_data, headers=wallet_headers).json() == pending
        assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {**pending, "redirect_url": redirect_url}
        if first_wallet == line_pay:
            settings.tarot_line_pay_enabled = False
            assert http.get(path).json()["methods"] == [true_money]
            assert http.post(path, json={**form_data, "expected_amount": amount}, headers=wallet_headers).json() == {
                **pending, "redirect_url": redirect_url,
            }
            settings.tarot_line_pay_enabled = True
        assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {
            **pending, "redirect_url": None, "switch_block_reason": "tarot_switch_old_trade_open",
        }
        order = payments.from_sunlands_number(number)
        other_worker = LifeCardPayments(payments.store, settings)
        assert asyncio.run(other_worker.start_sunlands_payment(
            None, first_wallet, "zh-CN", tarot_receipt_hash=order["tarot_receipt_hash"], device_type=wallet_device,
        )) == {"redirect_url": redirect_url}
        if not lost_response and first_wallet == true_money:
            state["query_error"] = "timeout"
            review = {**pending, "state": "review"}
            assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {
                **review, "redirect_url": None, "switch_block_reason": "tarot_switch_status_unknown",
            }
            assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {
                **review, "redirect_url": redirect_url,
            }
            state.pop("query_error")
        assert wallet_launches == [first_wallet]
        assert checkout_devices == ([(SUNLANDS_LOAD_CHECKOUT, wallet_device)] * quote_requests
                                    + [(SUNLANDS_PAY_SINGLE, wallet_device)])
        other_key = {**checkout_key, "request_key": "b" * 32}
        assert http.post(path, json={**checkout, **other_key}).status_code == 409
        assert http.post(path + "/prepare", json={**form_data, **other_key}).status_code == 409
        passive_status = http.post(status + "?payment_return=1&paid=true", json=checkout_key).json()
        assert passive_status == (review if not lost_response and first_wallet == true_money else pending)
        asyncio.run(payments.report_tarot_purchases())
        assert purchase_calls == []
        assert http.post(status + "?check=true", json=other_key).json() == {"state": "none"}
        assert http.post(status + "?check=true", json=checkout_key).json() == pending
        assert http.post(status + "?check=true", json=return_keys[-1]).json() == {"state": "pending"}
        automatic_timeout = int(not lost_response and first_wallet == true_money)
        assert [client for endpoint, client in signed_requests if endpoint == SUNLANDS_QUERY_ORDER] == [first_client] * (3 + automatic_timeout + int(lost_response))
        assert http.post(status, json={**return_keys[-1], "return_token": "0" * 64}).json() == {"state": "none"}
        if lost_response:
            for error in ("timeout", "unavailable"):
                state["query_error"] = error
                assert http.post(status + "?check=true", json=checkout_key).status_code == 503
                review = http.post(status, json=checkout_key).json()
                assert review == {**pending, "state": "review"}
                assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {
                    **review, "redirect_url": None, "switch_block_reason": "tarot_switch_status_unknown",
                }
                assert wallet_launches == [first_wallet]
            state.pop("query_error")
            state["pay_details"] = [{"bankOrderNumber": "FIXTURE-CLOSED-WALLET", "methodCode": first_wallet,
                                     "amount": amount_thb, "payStatus": "CANCELLED", "tradeStatus": "fail"}]
            # The bank flow has closed, but the cashier still allows the old payment to continue.
            assert http.post(path, json=other_checkout, headers=wallet_headers).json() == {
                **pending, "redirect_url": None, "switch_block_reason": "tarot_switch_old_trade_open",
            }
            state["checkout_payment_status"] = "CANCELLED"
            retry = {**order_info, "state": "pending", "wallet_state": "retry"}
            assert http.post(status + "?check=true", json=checkout_key).json() == retry
            assert http.post(path + "/prepare", json=form_data, headers=wallet_headers).json() == retry
            state["checkout_payment_status"] = "WAIT_FOR_PAYMENT"
            assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {
                **pending, "redirect_url": None, "switch_block_reason": "tarot_switch_old_trade_open",
            }
            assert wallet_launches == [first_wallet]
            state["checkout_payment_status"] = "CANCELLED"
            if late:
                state["settle_on_quote"] = True
                result = http.post(path, json=other_checkout, headers=wallet_headers).json()
                assert result["state"] == "paid" and "redirect_url" not in result
                assert result["reading"] == story and state["generation_attempts"] == 0
                assert result["order_reference"] == reference and wallet_launches == [first_wallet]
                return
            state["query_error"] = "unavailable"
            result = http.post(path, json=other_checkout, headers=wallet_headers).json()
            assert result["state"] == "review" and result["redirect_url"] is None
            assert result["switch_block_reason"] == "tarot_switch_status_unknown"
            assert wallet_launches == [first_wallet]
            state.pop("query_error")
            resumed = {**pending, "wallet_state": "resume", "wallet_method": other_checkout["method"]}
            resumed_url = f"https://wallet.example.test/{other_checkout['method']}"
            with ThreadPoolExecutor(max_workers=2) as tabs:
                responses = list(tabs.map(lambda _: http.post(path, json=other_checkout, headers=wallet_headers), range(2)))
            assert all(response.status_code in (200, 409) for response in responses)
            assert {**resumed, "redirect_url": resumed_url} in [response.json() for response in responses]
            # A late copy of the first closed flow cannot release the new reservation.
            assert http.post(status + "?check=true", json=checkout_key).json() == resumed
            assert http.post(path, json=first_checkout, headers=wallet_headers).json() == {
                **resumed, "redirect_url": None, "switch_block_reason": "tarot_switch_old_trade_open",
            }
            assert wallet_launches == [first_wallet, other_checkout["method"]]
            wallet_history = json.loads(payments.from_sunlands_number(number)["sunlands_order"])["tarotWalletHistory"]
            assert [(wallet["method"], wallet["closedBankOrders"]) for wallet in wallet_history] == [
                (first_wallet, ["FIXTURE-CLOSED-WALLET"]),
            ]
        order = payments.from_sunlands_number(number)
        assert order["reference"] == reference
        assert return_keys[-1]["return_token"] not in order["sunlands_order"]
        reconciliation = {"reference": reference, "sunlands_order_number": number, "amount": amount, "state": "pending"}
        assert app.state.h5_admin.lookup_tarot_receipt(reference, "fixture") == {"payment": reconciliation}
        with payments.store.connect() as db:
            code = db.execute("SELECT claim_code FROM tarot_receipts WHERE request_hash=%s",
                              (order["tarot_receipt_hash"],)).fetchone()["claim_code"]
        assert app.state.h5_admin.lookup_tarot_receipt(code, "fixture") is None
        state.update(status="PAID", sub_status="UNPAID")
        assert http.post(status + "?check=true", json=checkout_key).status_code == 409
        review = http.post(status, json=checkout_key).json()
        assert review["state"] == "review" and review["order_reference"] == reference
        result = http.post(path, json=first_checkout, headers=wallet_headers).json()
        if lost_response:
            assert result == {**review, "redirect_url": None, "switch_block_reason": "tarot_switch_status_unknown"}
        else:
            assert result == {**review, "redirect_url": None}
        asyncio.run(payments.report_tarot_purchases())
        assert purchase_calls == []
        state.pop("sub_status")
        notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number, "userId": "12345",
                  "itemNo": item, "currency": "THB", "amount": amount_thb, "orderType": "NORMAL", "subOrderNumber": number + "_1"}
        if lost_response:
            state["pay_details"][0].update(payStatus="PAYMENT_SUCCESS", tradeStatus="success")
            with payments.store.connect() as db:
                db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,"
                           "'{createdAt}', to_jsonb(%s::double precision))::text WHERE reference=%s", (time()-60, reference))
            asyncio.run(payments.reconcile_sunlands_orders())
            asyncio.run(payments.reconcile_sunlands_orders())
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
        paid = {**order_info, "state": "paid", "claim_code": code, "purchase_event": purchase, "reading": story}
        assert http.post(status, json=checkout_key).json() == paid
        assert http.post(path, json=checkout).json() == paid
        assert app.state.h5_admin.lookup_tarot_receipt(code, "fixture")["paid_reading"] == story
        assert story["cards"][0]["interpretation"].startswith(public["card_previews"][0])
        assert state["generation_attempts"] == 0

    assert first_client.is_closed
    restarted = create_app(settings)
    with TestClient(restarted, base_url=origin) as http:
        assert http.post(status + "?retry_report=true", json=checkout_key).json() == paid
        restored = http.post(status, json=return_keys[-1]).json()
        report_snapshot = restored.pop("report")
        assert restored == paid and report_snapshot.pop("created_at") > 0
        assert report_snapshot == {field: form_data[field] for field in ("question", "topic", "spread_id", "language", "cards")}
        assert http.post(path, json=checkout).json() == paid
        assert restarted.state.h5_admin.lookup_tarot_receipt(code, "fixture")["paid_reading"] == story
        assert restarted.state.h5_admin.lookup_tarot_receipt(reference, "fixture")["payment"] == {**reconciliation, "state": "paid"}
        assert state["generation_attempts"] == 0
        assert calls.count(SUNLANDS_CREATE_ORDER) == (2 if lost_response or not prepare_first else 1)
        if not lost_response:
            assert calls.count(SUNLANDS_QUERY_ORDER) == 6 + automatic_timeout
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
            assert state["generation_attempts"] == 0
            asyncio.run(other_worker.report_tarot_purchases())
            assert len(purchase_calls) == 2


@pytest.mark.parametrize("outcome", ["reply-lost", "group-number-known", "before-send"])
def test_tarot_uncertain_creation_reuses_the_original_order(postgres_url, monkeypatch, sunlands_phone_response, outcome):
    origin = "http://127.0.0.1:8000"
    item = "123456789"
    number = "OFFLINE_PHONE_ORDER_001"
    settings = Settings(database_url=postgres_url, app_env="development", sunlands_order_only=True,
                        sunlands_app_secret="fixture-secret", sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_item_no=item, tarot_sunlands_product_no="123456", tarot_checkout_enabled=True,
                        tarot_sunlands_return_url=origin + "/tarot/")
    key = {"report_id": "MIRA-REVIEW", "request_key": "a" * 32}
    checkout = {**key, "question": "测试订单", "spread_id": "single", "language": "zh", "topic": "general",
                "cards": [{"id": 0, "reversed": False}], "method": "FM_ANTOM_TRUEMONEY", "expected_amount": 3200}
    seen = []
    settled = False
    has_group_number = outcome == "group-number-known"

    def upstream(request):
        seen.append(request.url.path)
        if request.url.path == SUNLANDS_CREATE_ORDER:
            assert request.extensions["timeout"]["read"] == 50
            if outcome == "before-send" and len(seen) <= 2:
                raise httpx.PoolTimeout("fixture never acquired a connection", request=request)
            if not has_group_number:
                raise httpx.ReadTimeout("fixture response lost after sending", request=request)
            payload = json.loads(sunlands_phone_response)
            payload["data"].update(totalAmount=None, payDirectUrl=None)
            payload["data"]["orderDetails"][0].update(itemNo=item, itemPrice=32)
            return httpx.Response(200, json=payload)
        assert request.url.path == SUNLANDS_QUERY_ORDER
        assert request.extensions["timeout"]["read"] == 20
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
    save_tarot_preview(app, settings, checkout)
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


def test_tarot_prepare_recovers_an_uncertain_order_without_creating_or_launching_another(postgres_url, monkeypatch, sunlands_phone_response):
    origin = "http://127.0.0.1:8000"
    item = "123456789"
    number = "OFFLINE_PHONE_ORDER_001"
    settings = Settings(database_url=postgres_url, app_env="development", sunlands_order_only=True,
                        sunlands_app_secret="fixture-secret", sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_item_no=item, tarot_sunlands_product_no="123456", tarot_checkout_enabled=True, tarot_prepare_enabled=True,
                        tarot_sunlands_return_url=origin + "/tarot/")
    checkout = {"report_id": "MIRA-RECOVER-PREPARE", "request_key": "a" * 32,
                "question": "测试订单", "spread_id": "single", "language": "zh", "topic": "general",
                "cards": [{"id": 0, "reversed": False}]}
    calls = []

    def upstream(request):
        calls.append(request.url.path)
        if request.url.path == SUNLANDS_CREATE_ORDER:
            payload = json.loads(sunlands_phone_response)
            # The gateway created an order but omitted the amount in its first reply.
            payload["data"]["totalAmount"] = None
            payload["data"]["orderDetails"][0].update(itemNo=item, itemPrice=32)
            return httpx.Response(200, json=payload)
        if request.method == "HEAD":
            assert request.url.params["orderNumber"] == number
            return httpx.Response(302, headers={"Location": f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test"})
        if request.url.path == SUNLANDS_QUERY_ORDER:
            return httpx.Response(200, json={"retCode": "0", "data": [{
                "orderSerialNo": number, "stuId": 12345, "channelCode": settings.sunlands_app_key,
                "currency": "THB", "orderType": "NORMAL", "orderStatus": "UNPAID",
                "totalAmount": "32.00", "paidAmount": "0.00", "unpaidAmount": "32.00",
                "orderDetails": [{"itemNo": item, "subOrderSerialNo": number + "_1", "subOrderStatus": "UNPAID",
                                  "totalAmount": "32.00", "payInfo": {"currency": "THB", "paidAmount": "0.00", "totalAmount": "32.00"}}],
            }]})
        assert request.url.path == SUNLANDS_LOAD_CHECKOUT
        form = parse_qs(request.content.decode())
        assert form["orderNumber"] == [number] and form["sign"] == ["test"]
        return httpx.Response(200, json={"code": "1", "data": {
            "orderNumber": number, "currency": "THB", "totalAmount": "32.00", "waitPaidAmount": "32.00",
            "payBankList": [{"payMethodCode": "FM_ANTOM_TRUEMONEY", "payMaxLimitAmount": "32.00"}],
        }})

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    monkeypatch.setattr(TarotReadings, "queue_checkout", lambda *_: None)
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, upstream)
    save_tarot_preview(app, settings, checkout)
    with TestClient(app, base_url=origin) as http:
        result = http.post("/api/tarot/payment/prepare", json=checkout)
        assert result.status_code == 200, result.text
        prepared = result.json()
        lifetime = prepared.pop("quote_expires_in")
        assert 295 < lifetime <= 300
        assert prepared == {"state": "prepared", "amount": 3200, "order_reference": prepared["order_reference"]}
        repeated = http.post("/api/tarot/payment/prepare", json=checkout).json()
        assert 0 < repeated.pop("quote_expires_in") <= lifetime
        assert repeated == prepared
        assert calls == [SUNLANDS_CREATE_ORDER, SUNLANDS_QUERY_ORDER,
                         "/trade/web/trade/payDirect.action", SUNLANDS_LOAD_CHECKOUT]
        order = payments.from_sunlands_number(number)
        assert not payments.verified_sunlands_order(order)
        assert json.loads(order["sunlands_order"])["tarotWallet"] is None


@pytest.mark.parametrize("prepared", [0, 72])
def test_tarot_default_gateway_quota_reserves_capacity_for_checkout(tarot_quote_checkout, prepared):
    _, payments, _, _, calls = tarot_quote_checkout
    assert payments.settings.tarot_gateway_orders_per_minute == 120

    def reserve(index, *, prepare):
        with payments.store.tarot_checkout_connection() as db:
            payments._reserve_tarot_order(db, f"network:{index}", prepare)

    if prepared:
        for index in range(prepared):
            reserve(index, prepare=True)
        with pytest.raises(HTTPException) as limited:
            reserve(prepared, prepare=True)
        assert (limited.value.status_code, limited.value.detail) == (429, "tarot_prepare_limited")

    for index in range(prepared, 120):
        reserve(index, prepare=False)
    with pytest.raises(HTTPException) as limited:
        reserve(120, prepare=False)
    assert (limited.value.status_code, limited.value.detail) == (429, "too_many_requests")
    with payments.store.tarot_checkout_connection() as db:
        scopes = db.execute("SELECT scope, COUNT(*) AS uses FROM roxy_usage GROUP BY scope").fetchall()
    counts = {row["scope"]: row["uses"] for row in scopes}
    assert counts["tarot:gateway:total"] == 120
    assert counts.get("tarot:gateway:prepare", 0) == prepared
    assert not calls


def test_tarot_preparation_leaves_shared_gateway_capacity_for_payment(postgres_url, monkeypatch, sunlands_phone_response):
    origin = "http://127.0.0.1:8000"
    item, method = "123456789", "FM_ANTOM_TRUEMONEY"
    settings = Settings(database_url=postgres_url, sunlands_order_only=True, sunlands_app_secret="synthetic-secret",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_item_no=item, tarot_sunlands_product_no="123456", tarot_checkout_enabled=True,
                        tarot_sunlands_return_url=origin + "/tarot/", tarot_prepare_enabled=True,
                        life_requests_per_minute=6, tarot_gateway_orders_per_minute=4)
    orders, launched = [], []

    def gateway(request):
        if request.url.path == SUNLANDS_CREATE_ORDER:
            number = f"OFFLINE_TEST_ORDER_{len(orders) + 1:03d}"
            orders.append(number)
            payload = json.loads(sunlands_phone_response.replace(b"OFFLINE_PHONE_ORDER_001", number.encode()))
            payload["data"]["orderDetails"][0]["itemNo"] = item
            return httpx.Response(200, json=payload)
        if request.method == "HEAD":
            number = request.url.params["orderNumber"]
            return httpx.Response(302, headers={"Location": f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=test"})
        form = parse_qs(request.content.decode())
        number, = form["orderNumber"]
        assert number in orders
        if request.url.path == SUNLANDS_LOAD_CHECKOUT:
            data = {"orderNumber": number, "currency": "THB", "totalAmount": "32.00", "waitPaidAmount": "32.00",
                    "payBankList": [{"payMethodCode": method, "payMaxLimitAmount": "32.00"}]}
        else:
            assert request.url.path == SUNLANDS_PAY_SINGLE
            launched.append(number)
            data = {"orderNumber": number, "actionType": "REDIRECT", "payUrl": "https://wallet.example.test/truemoney"}
        return httpx.Response(200, json={"code": "1", "data": data})

    monkeypatch.setattr(TarotReadings, "enabled", property(lambda _: True))
    app = create_app(settings)
    payments = sunlands_order_only(app, monkeypatch, gateway)
    forms = [{"report_id": f"MIRA-LIMIT-{index}", "request_key": f"{index:032x}", "topic": "general",
              "question": "测试限额", "spread_id": "single", "language": "zh",
              "cards": [{"id": 0, "reversed": False}]} for index in range(5)]
    for form in forms:
        save_tarot_preview(app, settings, form)
    path = "/api/tarot/payment"
    with TestClient(app, base_url=origin) as http, ThreadPoolExecutor(max_workers=4) as tabs:
        responses = list(tabs.map(lambda form: http.post(path + "/prepare", json=form), forms[:4]))
        assert sorted(response.status_code for response in responses) == [200, 200, 429, 429]
        assert len(orders) == 2 and launched == []
        for form, response in zip(forms, responses):
            if response.status_code == 200:
                original = response.json()
                repeated = http.post(path + "/prepare", json=form).json()
                assert 0 < repeated.pop("quote_expires_in") <= original.pop("quote_expires_in") <= 300
                assert repeated == original
            else:
                assert response.json()["code"] == "tarot_prepare_limited"
                result = http.post(path, json={**form, "expected_amount": 3200})
                assert result.json()["redirect_url"] == "https://wallet.example.test/truemoney"
        assert len(orders) == 4 and len(launched) == 2
        assert http.post(path, json={**forms[-1], "expected_amount": 3200}).status_code == 429
        with payments.store.connect() as db:
            counts = db.execute("SELECT scope, count(*) AS uses FROM roxy_usage GROUP BY scope").fetchall()
        assert [row["uses"] for row in counts if row["scope"].startswith("tarot:checkout:network:")] == [2]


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
        if request.method == "POST":
            assert request.url.host == "apigw.hillstg.com"
        sleep(state.get("stage_delays", {}).get("signature" if request.method == "HEAD" else request.url.path, 0))
        if request.url.path == SUNLANDS_CREATE_ORDER:
            assert request.extensions["timeout"] == {"connect": 4, "read": 20, "write": 20, "pool": 2}
            form = parse_qs(request.content.decode())
            assert form["merchantNotifyUrl"] == ["/api/life-reports/payment/sunlands/notify"]
            assert form["itemPrice"] == form["totalAmount"] == [amount]
            state["order_return_url"] = form["returnUrl"][0]
            target = urlsplit(state["order_return_url"])
            assert target._replace(query="").geturl() == return_page
            assert parse_qs(target.query) == {"id": [report["id"]], "lang": [language], "payment_return": ["1"]}
            return httpx.Response(200, json=phone_response)
        if request.url.path == state.get("denied_path"):
            return httpx.Response(403)
        if request.method == "HEAD":
            assert request.url.scheme == "https" and request.url.params["orderNumber"] == number
            assert "proxy-authorization" not in request.headers and "cookie" not in request.headers
            return httpx.Response(302, headers={
                "Location": state.get("signature_redirect", f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={number}&sign=fixture_signature#/"),
            })
        if request.url.path in (SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE):
            assert request.headers["Accept-Language"] == ("th-TH" if language == "th" else "zh-CN")
            form = parse_qs(request.content.decode())
            assert form["orderNumber"] == [number] and "payNumber" not in form
            assert form["termType"] == ["mobile"] and form["sign"] == ["fixture_signature"]
            if "device_type" in state:
                assert form["deviceType"] == [state["device_type"]]
            if request.url.path == SUNLANDS_LOAD_CHECKOUT:
                if failures := state.get("checkout_transport_failures"):
                    raise failures.pop(0)("Synthetic quote timeout", request=request)
                banks = [
                    {"payMethodCode": "FM_PAYPAL", "payMaxLimitAmount": amount},
                    {"payMethodCode": "FM_ANTOM_LINEPAY", "payMaxLimitAmount": amount},
                    {"payMethodCode": "FM_ANTOM_PIX", "payMaxLimitAmount": state["pix_limit"]},
                ]
                if state["true_money_limit"] is not None:
                    banks.append({"payMethodCode": "FM_ANTOM_TRUEMONEY", "payMaxLimitAmount": state["true_money_limit"]})
                response = httpx.Response(200, json={"flag": "1", "data": {"code": "1", "data": {
                    "orderNumber": number, "currency": "THB", "totalAmount": state["checkout_total"],
                    "waitPaidAmount": state["response"]["data"][0]["unpaidAmount"],
                    "paymentStatus": state.get("checkout_payment_status"),
                    "payBankList": banks,
                }}})
                if settled := state.pop("settled_response_on_quote", None):
                    state["response"] = settled
                return response
            assert form["payMethodCode"] == [state["start_method"]] and form["payAmountInput"] == [amount]
            if state["start_method"] in {"FM_PAYPAL", "FM_ANTOM_PIX"}:
                content = json.loads(form["payBizContent"][0])
                assert content["versionCode"] == "NEW"
                assert content["successRedirectUrl"] == state["order_return_url"]
            else:
                assert "payBizContent" not in form
            if failures := state.get("wallet_transport_failures"):
                raise failures.pop(0)("Synthetic wallet failure", request=request)
            if state.get("lost_wallet_response"):
                raise httpx.ReadTimeout("Synthetic lost wallet response", request=request)
            return httpx.Response(200, json={"code": "1", "data": {
                "actionType": "REDIRECT", "redirectMethod": "get", "payUrl": state["pay_url"],
                "cashierUrl": state["cashier_url"], "payMethodCode": state["start_method"],
            }})
        assert request.url.path == SUNLANDS_QUERY_ORDER
        assert parse_qs(request.content.decode()) == {"orderSerialNos": [json.dumps([number])], "orderContent": ['["PAY","ITEM"]']}
        assert request.headers["proxy-authorization"].startswith('hmac username="sunlands_fb_fate",')
        if failures := state.get("query_transport_failures"):
            raise failures.pop(0)("Synthetic query failure", request=request)
        if state["error"] == "timeout":
            raise httpx.ReadTimeout("offline timeout", request=request)
        return httpx.Response(state["status"], json=state["response"])
    payments = sunlands_order_only(app, monkeypatch, upstream)
    monkeypatch.setattr(payments, "settings", replace(payments.settings,
        sunlands_merchant_notify_uri="/api/life-reports/payment/sunlands/notify",
        sunlands_h5_return_url=return_page))
    service = app.state.life_reports
    monkeypatch.setattr(service.settings, "h5_payment_prepare_enabled", True)
    report = preview(http, language=language)
    assert report["payment_prepare_enabled"] is True
    assert report["checkout_enabled"] is True
    path = f"/api/life-reports/{report['id']}"
    with monkeypatch.context() as previous_pricing:
        if price != default_price:
            previous_pricing.setattr(life_card_payments, "SUNLANDS_AMOUNT", price * 100)
        created = http.post(path + "/payment", headers={**HEADERS, "Origin": "https://ipplay.top"},
                            json={})
    assert created.status_code == 200 and created.json()["amount"] == price * 100
    assert "checkout_url" not in created.json() and created.json()["resume_url"] is None
    notice = {"callBackType": "pay", "subOrderStatusCode": "PAID", "subOrderNumber": number + "_1",
              "orderNumber": number, "userId": "12345", "itemNo": "193261112000101", "amount": amount,
              "orderType": "OVERSEAS_NORMAL", "currency": "THB", "eventTime": "2026-11-13 12:00:00"}
    return http, app, payments, report, path, state, calls, notice


@pytest.mark.parametrize("quote_errors,expected_status", [
    ([], 200), ([httpx.ConnectError], 200), ([httpx.ReadTimeout], 200),
    ([httpx.ConnectTimeout, httpx.ReadTimeout], 503),
])
def test_astrology_checkout_creates_and_starts_once_with_a_bounded_quote_retry(sunlands_settlement,
                                                                          quote_errors, expected_status):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"],
                 checkout_transport_failures=list(quote_errors))
    calls.clear()
    endpoint = path + "/payment/start"
    body = {"method": "FM_ANTOM_TRUEMONEY", "checkout": "pay"}
    assert http.post(endpoint, headers={"X-Report-Key": "z" * 48}, json=body).status_code == 404
    assert http.post(endpoint, headers={**HEADERS, "Origin": "https://other.example.test"}, json=body).status_code == 503
    assert calls == []
    response = http.post(endpoint, headers=HEADERS, json=body)
    assert response.status_code == expected_status, response.text
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1
    assert calls.count(SUNLANDS_LOAD_CHECKOUT) == (2 if quote_errors else 1)
    assert SUNLANDS_QUERY_ORDER not in calls
    if expected_status == 200:
        assert response.json()["redirect_url"] == state["pay_url"]
        assert calls.count(SUNLANDS_PAY_SINGLE) == 1
    else:
        assert SUNLANDS_PAY_SINGLE not in calls
        assert http.get(path + "/payment", headers=HEADERS).json()["resume_url"] is None
    assert http.get(path, headers=HEADERS).json()["line_delivery"] == "payment_required"


@pytest.mark.parametrize(("prepared", "owned"), [(True, True), (False, True), (True, False)])
def test_astrology_syncs_the_original_visit_after_the_wallet_response(sunlands_settlement, monkeypatch, prepared, owned):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    visit = {"id": str(uuid4()), "source": "facebook", "campaign": "checkout-test", "region": "TH"}
    visit_headers = HEADERS if owned else {**HEADERS, "X-Report-Key": "z" * 48}
    assert http.post("/api/landing/visits", headers=visit_headers, json=visit).status_code == 200
    headers = {**HEADERS, "X-Visit-Id": visit["id"]}
    post = payments._sunlands_post

    async def before_gateway_response(endpoint, *args, **kwargs):
        if endpoint in {SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE}:
            saved = payments.order_for(report["id"])
            assert saved["landing_visit_id"] is None
            assert json.loads(saved["sunlands_order"])["pendingLandingVisitId"] == visit["id"]
        return await post(endpoint, *args, **kwargs)

    monkeypatch.setattr(payments, "_sunlands_post", before_gateway_response)
    calls.clear()
    if prepared:
        assert http.post(path + "/payment?prepare=true", headers=headers, json={}).status_code == 200
        assert calls[0] == SUNLANDS_CREATE_ORDER and calls[-1] == SUNLANDS_LOAD_CHECKOUT
        assert SUNLANDS_PAY_SINGLE not in calls
        assert payments.order_for(report["id"])["landing_visit_id"] is None
        # The original visit still applies if the confirmation request carries no visit header.
        headers = HEADERS
    result = http.post(path + "/payment/start", headers=headers,
                       json={"method": "FM_ANTOM_TRUEMONEY", "checkout": "pay"})
    assert result.status_code == 200 and result.json()["redirect_url"] == state["pay_url"]
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    saved = payments.order_for(report["id"])
    assert saved["provider_order"] is None
    if owned:
        assert (saved["landing_visit_id"], saved["landing_source"], saved["landing_campaign"], saved["landing_region"]) == (
            visit["id"], "facebook", "checkout-test", "TH")
        assert "pendingLandingVisitId" not in json.loads(saved["sunlands_order"])
    else:
        assert saved["landing_visit_id"] is None


def test_astrology_checkout_quote_timeout_does_not_restart_signature_lookup(sunlands_settlement):
    _, _, payments, report, _, state, calls, _ = sunlands_settlement
    order = payments.existing_sunlands(report["id"], for_checkout=True)
    state["checkout_transport_failures"] = [httpx.ConnectTimeout, httpx.ReadTimeout]
    calls.clear()
    with pytest.raises(HTTPException) as failure:
        asyncio.run(payments._sunlands_checkout(order, "zh-CN", prepared_sign="fixture_signature"))
    assert failure.value.detail == "life_checkout_unavailable"
    assert calls == [SUNLANDS_LOAD_CHECKOUT, SUNLANDS_LOAD_CHECKOUT]


@pytest.mark.parametrize("prepared", [False, True, "cache_miss"], ids=["cold", "hit", "miss"])
def test_astrology_backend_checkout_stage_profile(sunlands_settlement, caplog, record_property, prepared):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"], stage_delays={
        SUNLANDS_CREATE_ORDER: .08, "signature": .06, SUNLANDS_LOAD_CHECKOUT: .07, SUNLANDS_PAY_SINGLE: .05,
    })
    calls.clear()
    with caplog.at_level("INFO", logger="uvicorn.error.sunlands_payment"):
        if prepared:
            assert http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).status_code == 200
        if prepared == "cache_miss":
            payments._checkout_quotes.clear()
        before = len(calls)
        started = monotonic()
        response = http.post(path + "/payment/start", headers=HEADERS,
                             json={"method": "FM_ANTOM_TRUEMONEY", "checkout": "pay"})
        elapsed_ms = round((monotonic() - started) * 1000)
    assert response.status_code == 200 and response.json()["redirect_url"] == state["pay_url"]
    if prepared == "cache_miss":
        assert calls[before:] == ["/trade/web/trade/payDirect.action", SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE]
    elif prepared:
        assert calls[before:] == [SUNLANDS_PAY_SINGLE]
    else:
        assert SUNLANDS_QUERY_ORDER not in calls
        assert len(calls) == 4 and calls[0] == SUNLANDS_CREATE_ORDER
        assert calls[-2:] == [SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE]
    for endpoint in (SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE):
        assert "endpoint=" + endpoint.rsplit("/", 1)[-1] in caplog.text
    upstream_logs = [record.getMessage() for record in caplog.records if "Sunlands upstream timing" in record.getMessage()]
    assert upstream_logs and all("report=" + report["id"] in message for message in upstream_logs)
    assert "source=redirect requests=1" in caplog.text
    assert "fixture_signature" not in caplog.text and "integration-test-secret" not in caplog.text
    record_property("backend_payment_profile", json.dumps({
        "prepared": prepared, "start_elapsed_ms": elapsed_ms, "requests_after_click": calls[before:],
        "stage_logs": [record.getMessage() for record in caplog.records if " timing " in record.getMessage()],
        "gateway": "synthetic", "delays_ms": {key: round(value * 1000) for key, value in state["stage_delays"].items()},
    }))


def test_sunlands_embedded_signature_needs_no_new_client(sunlands_settlement, monkeypatch, caplog):
    _, _, payments, report, _, _, _, _ = sunlands_settlement
    order = payments.existing_sunlands(report["id"], for_checkout=True)
    order["checkout_url"] = f"https://epay.sunlands.com/epay-h5/index.html?orderNumber={order['order_number']}&sign=already_signed"
    def unnecessary_client():
        pytest.fail("A validated signed URL must not construct a new HTTP client")
    monkeypatch.setattr(payments, "sunlands_gateway", unnecessary_client)
    with caplog.at_level("INFO", logger="uvicorn.error.sunlands_payment"):
        assert asyncio.run(payments._sunlands_checkout_sign(order, "zh-CN")) == "already_signed"
    assert "source=embedded requests=0" in caplog.text and "already_signed" not in caplog.text


def test_sunlands_pooled_signature_lookup_still_rejects_external_redirects(sunlands_settlement):
    _, _, payments, report, _, state, calls, _ = sunlands_settlement
    order = payments.existing_sunlands(report["id"], for_checkout=True)
    state["signature_redirect"] = "https://untrusted.example/checkout?sign=private"
    calls.clear()
    async def run():
        async with payments.sunlands_gateway() as gateway:
            with pytest.raises(HTTPException) as error:
                await payments._sunlands_checkout_sign(order, "zh-CN", gateway=gateway)
            assert error.value.detail == "life_checkout_unavailable"
            assert not gateway.is_closed
        assert calls == [urlsplit(order["checkout_url"]).path]
    asyncio.run(run())


@pytest.mark.parametrize("sunlands_settlement", [(32, "zh")], indirect=True)
@pytest.mark.parametrize("method,lost_response", [("FM_ANTOM_LINEPAY", False), ("FM_ANTOM_TRUEMONEY", True)])
def test_astrology_payment_reuses_wallet_and_unlocks_line_claim_after_verification(
        sunlands_settlement, monkeypatch, method, lost_response):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method=method, true_money_limit=notice["amount"], lost_wallet_response=lost_response)
    assert report["line_delivery"] == "payment_required" and "claim_code" not in report
    assert http.post(path + "/unlock", headers=HEADERS).status_code == 402
    start = path + "/payment/start"
    first = http.post(start, headers=HEADERS, json={"method": method})
    assert first.status_code == (503 if lost_response else 200)
    expected_link = None if lost_response else state["pay_url"]
    if not lost_response:
        assert first.json() == {"redirect_url": expected_link}
    # A new worker must use the same saved wallet attempt, even after a lost response.
    restarted = LifeCardPayments(payments.store, payments.settings)
    monkeypatch.setattr(app.state.life_reports, "card_payments", restarted)
    assert http.post(start, headers=HEADERS, json={"method": method}).json() == {"redirect_url": expected_link}
    other_method = "FM_ANTOM_LINEPAY" if method == "FM_ANTOM_TRUEMONEY" else "FM_ANTOM_TRUEMONEY"
    assert http.post(start, headers=HEADERS, json={"method": other_method}).json() == {"redirect_url": None}
    saved = http.get(path + "/payment", headers=HEADERS).json()
    assert saved["wallet_state"] == ("check_only" if lost_response else "resume")
    assert saved["wallet_method"] == method
    assert "checkout_url" not in saved and saved["resume_url"] == expected_link
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert http.get(path, headers=HEADERS).json()["checkout_wallet_state"] == saved["wallet_state"]
    before = len(calls)
    resumed = http.post(start, headers=HEADERS, json={"method": "FM_ANTOM_TRUEMONEY", "checkout": "resume"})
    assert resumed.status_code == 200 and resumed.json()["redirect_url"] == expected_link
    assert calls[before:] == [SUNLANDS_QUERY_ORDER]
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
    assert http.post(path + "/payment/check?include_order=true", headers=HEADERS).json() == {
        "paid": False, "order": saved,
    }
    assert http.post("/api/life-reports/payment/sunlands/notify", data=notice).status_code == 409
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"
    wrong_amount = deepcopy(settled)
    wrong_amount["data"][0]["paidAmount"] = "1.00"
    state["response"] = wrong_amount
    assert http.post(path + "/payment/check", headers=HEADERS).status_code == 409
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"
    state["response"] = settled
    if lost_response:
        # Reconcile an abandoned wallet flow without needing a successful browser return.
        with payments.store.connect() as db:
            db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb, "
                       "'{createdAt}',to_jsonb(%s::double precision))::text WHERE report_id=%s", (time() - 60, report["id"]))
        asyncio.run(restarted.reconcile_sunlands_orders())
    else:
        assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": True}
    confirmed = http.get(path, headers=HEADERS).json()
    assert confirmed["access"] == "preview" and confirmed["full_state"] == "not_started"
    assert confirmed["line_delivery"] == "paid" and len(confirmed["claim_code"]) == 5
    finish(http, app)
    complete = http.get(path, headers=HEADERS).json()
    assert complete["access"] == "preview" and not complete["chapters"]
    with payments.store.connect() as db:
        stored = db.execute("SELECT * FROM life_reports WHERE id=%s", (report["id"],)).fetchone()
    assert stored["unlocked"] == 1 and stored["full_state"] == "ready"
    delivered = app.state.life_reports.public(stored, line_delivery=True)
    assert delivered["access"] == "full" and delivered["chapters"]
    assert http.get(path, headers={"X-Report-Key": "z" * 48}).status_code == 404
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": True}
    before = len(calls)
    confirmed_checkout = http.post(start, headers=HEADERS,
                                  json={"method": "FM_ANTOM_TRUEMONEY", "checkout": "resume"})
    assert confirmed_checkout.json() == {"redirect_url": None, "paid": True}
    assert calls[before:] == []
    history, = http.get("/api/life-reports", headers=HEADERS).json()["items"]
    assert history["access"] == "preview"
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


def unpaid_astrology(state):
    amount = state["checkout_total"]
    method = "FM_ANTOM_TRUEMONEY"
    state.update(start_method=method, true_money_limit=amount)
    row = state["response"]["data"][0]
    row.update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=amount)
    line = row["orderDetails"][0]
    line.update(subOrderStatus="UNPAID")
    line["payInfo"].update(paidAmount="0.00")
    return row, line, {"method": method, "checkout": "pay"}


@pytest.mark.parametrize("invalid", [None, "amount", "reason", "identity", "suborder", "trade"])
def test_astrology_auto_expiry_requires_verified_zero_and_stops_reconciliation(sunlands_settlement, invalid):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    row, line, start = unpaid_astrology(state)
    assert http.post(path + "/payment/start", headers=HEADERS, json=start).json()["redirect_url"]
    row.update(orderStatus="REVOKED", revokedReason="AUTO")
    line.update(subOrderStatus="REVOKED")
    if invalid == "amount":
        row.update(paidAmount="1.00", unpaidAmount="31.00")
    elif invalid == "reason":
        row.pop("revokedReason")
    elif invalid == "identity":
        row["orderSerialNo"] = "OTHER"
    elif invalid == "suborder":
        line["subOrderStatus"] = "PAID"
    elif invalid == "trade":
        line["payInfo"]["payDetails"] = [{"tradeStatus": "success", "payStatus": "PAYMENT_SUCCESS"}]
    checked = http.post(path + "/payment/check?include_order=true", headers=HEADERS)
    saved = payments.order_for(report["id"])
    assert saved["provider_order"] is None
    if invalid:
        assert checked.status_code == 409
        assert json.loads(saved["sunlands_order"])["paymentStatus"] == "CHECK_FAILED"
        return
    assert checked.status_code == 200 and not checked.json()["paid"]
    assert checked.json()["order"]["wallet_state"] == "expired"
    assert checked.json()["order"]["resume_url"] is None
    assert json.loads(saved["sunlands_order"])["paymentStatus"] == "EXPIRED"
    assert http.get(path, headers=HEADERS).json()["checkout_wallet_state"] == "expired"
    before = len(calls)
    assert http.post(path + "/payment/start", headers=HEADERS, json=start).json()["code"] == "life_order_expired"
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb, "
                   "'{tarotReconcileAfter}', '0')::text WHERE report_id=%s", (report["id"],))
    assert not payments._claim_sunlands_reconciliation()
    assert len(calls) == before
    state["response"] = settled
    assert http.post("/api/life-reports/payment/sunlands/notify", data=notice).status_code == 200
    assert payments.verified_sunlands_order(payments.order_for(report["id"]))


def test_astrology_query_retries_only_in_worker_and_keeps_last_result(sunlands_settlement, monkeypatch):
    from backend.app import life_card_payments
    http, _, payments, report, path, state, calls, _ = sunlands_settlement
    settled = deepcopy(state["response"])
    unpaid_astrology(state)
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
    state["query_transport_failures"] = [httpx.ReadTimeout, httpx.ConnectTimeout, httpx.ConnectError]
    assert http.post(path + "/payment/check", headers=HEADERS).status_code == 503
    assert calls.count(SUNLANDS_QUERY_ORDER) == 2
    before = json.loads(payments.order_for(report["id"])["sunlands_order"])
    assert before["paymentStatus"] == "PENDING" and before["checkRetry"]
    assert life_card_payments.SUNLANDS_QUERY_DELAYS == (1, 3)
    monkeypatch.setattr(life_card_payments, "SUNLANDS_QUERY_DELAYS", (0, 0))
    state["response"] = settled
    asyncio.run(payments.reconcile_sunlands_orders())
    saved = payments.order_for(report["id"])
    assert payments.verified_sunlands_order(saved)
    details = json.loads(saved["sunlands_order"])
    assert "checkRetry" not in details
    assert details["paymentChecks"][-1]["queryErrors"] == ["ConnectTimeout", "ConnectError"]
    assert calls.count(SUNLANDS_QUERY_ORDER) == 5 and calls.count(SUNLANDS_CREATE_ORDER) == 1
    assert SUNLANDS_PAY_SINGLE not in calls


@pytest.mark.parametrize("mode", ["not_sent", "twice", "empty", "failed", "no_proof", "processing", "active", "changed",
                                  "empty_then_processing"])
def test_astrology_missing_wallet_requires_safe_evidence(sunlands_settlement, mode):
    http, _, payments, report, path, state, calls, _ = sunlands_settlement
    _, line, start = unpaid_astrology(state)
    state["wallet_transport_failures"] = [httpx.ConnectTimeout if mode == "not_sent" else httpx.ReadTimeout]
    if mode == "twice":
        state["wallet_transport_failures"] = [httpx.ConnectError, httpx.ConnectTimeout]
    result = http.post(path + "/payment/start", headers=HEADERS, json=start)
    if mode == "twice":
        assert result.json()["code"] == "life_order_not_sent"
        assert json.loads(payments.order_for(report["id"])["sunlands_order"])["tarotWallet"] is None
        assert http.post(path + "/payment/start", headers=HEADERS, json=start).json()["redirect_url"] == state["pay_url"]
        assert calls.count(SUNLANDS_PAY_SINGLE) == 3 and calls.count(SUNLANDS_CREATE_ORDER) == 1
        return
    if mode == "not_sent":
        assert result.json()["redirect_url"] == state["pay_url"]
        assert calls.count(SUNLANDS_PAY_SINGLE) == 2 and calls.count(SUNLANDS_CREATE_ORDER) == 1
        return
    assert result.status_code == 503 and calls.count(SUNLANDS_PAY_SINGLE) == 1
    state["checkout_payment_status"] = "CANCELLED" if mode != "active" else "WAIT_FOR_PAYMENT"
    payment = line["payInfo"]
    if mode != "no_proof":
        payment["payDetails"] = [] if mode in {"empty", "empty_then_processing"} else [{
            "bankOrderNumber": "OFFLINE_BANK_001", "methodCode": start["method"], "amount": state["checkout_total"],
            "payStatus": "WAIT_FOR_CALLBACK", "tradeStatus": "pending" if mode == "processing" else "fail",
        }]
    checked = http.post(path + "/payment/check?include_order=true", headers=HEADERS).json()
    retry = mode in {"empty", "failed", "changed", "empty_then_processing"}
    assert checked["order"]["wallet_state"] == ("retry" if retry else "check_only")
    if mode == "changed":
        payment["payDetails"][0]["tradeStatus"] = "pending"
    if mode == "empty_then_processing":
        after_quote = deepcopy(state["response"])
        after_quote["data"][0]["orderDetails"][0]["payInfo"]["payDetails"] = [{
            "bankOrderNumber": "OFFLINE_LATE_TRADE", "methodCode": start["method"], "amount": state["checkout_total"],
            "payStatus": "WAIT_FOR_CALLBACK", "tradeStatus": "pending",
        }]
        state["settled_response_on_quote"] = after_quote
    second = http.post(path + "/payment/start", headers=HEADERS, json=start)
    eligible = mode in {"empty", "failed"}
    assert second.json()["redirect_url"] == (state["pay_url"] if eligible else None)
    if mode == "empty_then_processing":
        assert http.get(path + "/payment", headers=HEADERS).json()["wallet_state"] == "check_only"
    assert calls.count(SUNLANDS_PAY_SINGLE) == 1 + int(eligible) and calls.count(SUNLANDS_CREATE_ORDER) == 1
    assert not payments.verified_sunlands_order(payments.order_for(report["id"]))


def test_astrology_wallet_retry_returns_late_settlement_without_launching_again(sunlands_settlement, monkeypatch):
    http, app, payments, report, path, state, calls, _ = sunlands_settlement
    settled = deepcopy(state["response"])
    unpaid = state["response"]["data"][0]
    unpaid.update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=state["checkout_total"])
    unpaid["orderDetails"][0]["subOrderStatus"] = "UNPAID"
    unpaid["orderDetails"][0]["payInfo"]["paidAmount"] = "0.00"
    method = "FM_ANTOM_TRUEMONEY"
    state.update(start_method=method, true_money_limit=state["checkout_total"])
    first = http.post(path + "/payment/start", headers=HEADERS, json={"method": method, "checkout": "pay"})
    assert first.status_code == 200 and first.json()["redirect_url"] == state["pay_url"]
    state["response"]["data"][0]["orderDetails"][0]["payInfo"]["payDetails"] = [{
        "bankOrderNumber": "OFFLINE_CANCELLED_BANK_001", "methodCode": method, "amount": state["checkout_total"],
        "payStatus": "CANCELLED", "tradeStatus": "fail",
    }]
    state["checkout_payment_status"] = "CANCELLED"
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
    assert http.get(path + "/payment", headers=HEADERS).json()["wallet_state"] == "retry"
    # The original wallet settles after the cashier quote and before a replacement wallet can start.
    state["settled_response_on_quote"] = settled
    wakeups = []
    monkeypatch.setattr(app.state.life_reports, "wake_dispatcher", lambda: wakeups.append(True))
    retried = http.post(path + "/payment/start", headers=HEADERS, json={"method": method, "checkout": "pay"})
    assert retried.status_code == 200 and retried.json() == {"redirect_url": None, "paid": True}
    assert wakeups == [True]
    confirmed = http.get(path, headers=HEADERS).json()
    assert confirmed["access"] == "preview" and confirmed["line_delivery"] == "paid"
    assert len(confirmed["claim_code"]) == 5
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert payments.verified_sunlands_order(payments.order_for(report["id"]))


@pytest.mark.parametrize("checkout", [None, "pay"])
@pytest.mark.parametrize("scenario", ["prepared", "expired", "refreshed", "different_device", "restarted", "paid", "lost_response"])
def test_astrology_prepares_order_and_quote_without_launching_or_unlocking(sunlands_settlement, monkeypatch, scenario, checkout):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    # Reuse the synthetic report, but begin without its fixture's payment order.
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    calls.clear()
    prepare = path + "/payment?prepare=true"
    headers = {**HEADERS, "Origin": "https://ipplay.top", "User-Agent": "Android"}
    assert http.post(prepare, headers={"X-Report-Key": "z" * 48}, json={}).status_code == 404
    created = http.post(prepare, headers=headers, json={})
    assert created.status_code == 200, created.text
    order = created.json()
    assert "checkout_url" not in order and "wallet_state" not in order and order["resume_url"] is None
    assert order["paid"] is False
    assert order["payment_state"] == "unpaid"
    ttl = order.pop("quote_expires_in")
    assert 0 < ttl <= 60
    repeated = http.post(prepare, headers=headers, json={}).json()
    assert 0 < repeated.pop("quote_expires_in") <= ttl
    assert repeated == order
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_LOAD_CHECKOUT) == 1
    assert SUNLANDS_PAY_SINGLE not in calls and SUNLANDS_QUERY_ORDER not in calls
    assert http.get(path, headers=HEADERS).json()["line_delivery"] == "payment_required"
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"
    with payments.store.connect() as db:
        saved = db.execute("SELECT sunlands_order,provider_order FROM life_card_payments WHERE report_id=%s", (report["id"],)).fetchone()
    assert saved["provider_order"] is None
    assert json.loads(saved["sunlands_order"])["tarotPreparationOnly"] is True
    assert json.loads(saved["sunlands_order"])["tarotWallet"] is None
    if scenario in {"expired", "refreshed"}:
        for key, (_, quote) in list(payments._checkout_quotes.items()):
            payments._checkout_quotes[key] = (0, quote)
        if scenario == "refreshed":
            refreshed = http.post(prepare, headers=headers, json={}).json()
            assert 0 < refreshed.pop("quote_expires_in") <= 60
            assert refreshed == order
            assert calls.count(SUNLANDS_LOAD_CHECKOUT) == 2
            assert SUNLANDS_PAY_SINGLE not in calls
    elif scenario == "different_device":
        headers = {**headers, "User-Agent": "iPhone"}
    elif scenario == "restarted":
        monkeypatch.setattr(app.state.life_reports, "card_payments", LifeCardPayments(payments.store, payments.settings))
    elif scenario == "paid":
        state["response"] = settled
        assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": True}
    elif scenario == "lost_response":
        state["lost_wallet_response"] = True
    before = len(calls)
    payload = {"method": "FM_ANTOM_TRUEMONEY", **({"checkout": checkout} if checkout else {})}
    result = http.post(path + "/payment/start", headers=headers, json=payload)
    assert result.status_code == (503 if scenario == "lost_response" else 200), result.text
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1
    if scenario == "paid":
        assert result.json() == {"redirect_url": None, **({"paid": True} if checkout else {})}
        assert SUNLANDS_PAY_SINGLE not in calls
        assert http.get(path + "/payment", headers=HEADERS).json()["payment_state"] == "paid"
        return
    if scenario in {"prepared", "refreshed", "lost_response"}:
        assert calls[before:] == [SUNLANDS_PAY_SINGLE]
    else:
        assert calls.count(SUNLANDS_LOAD_CHECKOUT) == 2
        assert SUNLANDS_QUERY_ORDER not in calls[before:]
    repeated = http.post(path + "/payment/start", headers=headers, json=payload)
    assert repeated.json()["redirect_url"] == (None if scenario == "lost_response" else state["pay_url"])
    assert calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert http.get(path + "/payment", headers=HEADERS).json()["payment_state"] == "pending"
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"
    before = len(calls)
    assert http.post(prepare, headers=headers, json={}).status_code == 200
    assert calls[before:] == []  # Existing attempts are never prepared or launched again.


def test_astrology_pending_preparation_can_be_reloaded_after_the_other_tab_finishes(sunlands_settlement):
    http, _, payments, report, path, _, calls, _ = sunlands_settlement
    with payments.store.connect() as db:
        saved = db.execute("SELECT sunlands_order FROM life_card_payments WHERE report_id=%s", (report["id"],)).fetchone()["sunlands_order"]
        db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE report_id=%s",
                   (json.dumps({"state": "CREATING", "gateway": payments.settings.sunlands_base_url}), report["id"]))
    response = http.get(path + "/payment", headers=HEADERS)
    assert response.status_code == 409 and response.json()["code"] == "life_checkout_start_busy"
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE report_id=%s", (saved, report["id"]))
    assert http.get(path + "/payment", headers=HEADERS).status_code == 200
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1


def test_astrology_quote_preload_failure_keeps_the_saved_order_usable(sunlands_settlement, monkeypatch):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    async def unavailable(*args, **kwargs):
        raise HTTPException(503, "life_checkout_unavailable")
    with monkeypatch.context() as failure:
        failure.setattr(payments, "prepare_sunlands_checkout", unavailable)
        prepared = http.post(path + "/payment?prepare=true", headers=HEADERS, json={})
    assert prepared.status_code == 200
    assert prepared.json()["quote_expires_in"] == 0
    result = http.post(path + "/payment/start", headers=HEADERS, json={"method": "FM_ANTOM_TRUEMONEY"})
    assert result.json() == {"redirect_url": state["pay_url"]}
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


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


@pytest.mark.parametrize("sunlands_settlement", [(32, "zh")], indirect=True)
def test_legacy_astrology_order_checks_payment_without_relaunching_and_preserves_line_delivery(sunlands_settlement):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    # A newly created order that has not launched a wallet must not be polled.
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb, "
                   "'{createdAt}',to_jsonb(%s::double precision))::text WHERE report_id=%s", (time() - 60, report["id"]))
    assert payments._claim_sunlands_reconciliation() == []
    # Saturday orders have no durable wallet state or LINE delivery marker.
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb "
                   "- 'tarotWallet' - 'delivery')::text WHERE report_id=%s", (report["id"],))
    saved = http.get(path + "/payment", headers=HEADERS).json()
    assert saved["wallet_state"] == "check_only"
    assert saved["paid"] is False
    assert "checkout_url" not in saved and saved["resume_url"] is None
    for method in ("FM_ANTOM_LINEPAY", "FM_ANTOM_TRUEMONEY"):
        response = http.post(path + "/payment/start", headers=HEADERS, json={"method": method})
        assert response.status_code == 200 and response.json() == {"redirect_url": None}
    assert SUNLANDS_PAY_SINGLE not in calls
    assert http.post(path + "/payment/check", headers=HEADERS).json() == {"paid": False}
    assert "claim_code" not in http.get(path, headers=HEADERS).json()
    wrong_amount = deepcopy(settled)
    wrong_amount["data"][0]["paidAmount"] = "1.00"
    state["response"] = wrong_amount
    assert http.post(path + "/payment/check", headers=HEADERS).status_code == 409
    state["response"] = settled
    asyncio.run(payments.reconcile_sunlands_orders())
    confirmed = http.get(path, headers=HEADERS).json()
    assert confirmed["line_delivery"] == "paid" and len(confirmed["claim_code"]) == 5
    finish(http, app)
    result = http.get(path, headers=HEADERS).json()
    assert result["access"] == "preview" and not result["chapters"]
    assert result["line_delivery"] == "paid"
    paid_order = http.get(path + "/payment", headers=HEADERS).json()
    assert paid_order["paid"] is True and "checkout_url" not in paid_order and paid_order["resume_url"] is None
    assert json.loads(payments.order_for(report["id"])["sunlands_order"])["delivery"] == "line"
    assert calls.count(SUNLANDS_CREATE_ORDER) == 1 and SUNLANDS_PAY_SINGLE not in calls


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


@pytest.mark.parametrize("original", ["https://apigw.hillstg.com", "https://api-prod.sunlands.com"])
def test_truemoney_uses_the_sunlands_quote_and_verified_callback(sunlands_settlement, original):
    from backend.app.life_card_payments import SUNLANDS_CREATE_ORDER, SUNLANDS_PAY_SINGLE

    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    set_saved_gateway(payments, notice["orderNumber"], original)
    assert http.post(path + "/payment", headers=HEADERS, json={}).json()["order_number"] == notice["orderNumber"]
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
    saved = payments.order_for(report["id"])
    assert saved["provider_order"] == original + "/" + notice["orderNumber"]
    assert saved["sunlands_gateway"] == json.loads(saved["sunlands_order"])["gateway"] == original
    assert http.post(callback, data=notice).json()["code"] == 1
    assert calls.count(SUNLANDS_QUERY_ORDER) == 2


def test_duplicate_order_across_live_hosts_blocks_callback_and_poll(sunlands_settlement):
    http, _, payments, report, path, _, calls, notice = sunlands_settlement
    legacy = "https://api-prod.sunlands.com"
    order = payments.order_for(report["id"])
    with payments.store.connect() as db:
        db.execute("""INSERT INTO tarot_receipts(request_hash,claim_code,report_id,question,spread_id,language,cards)
                      VALUES ('legacy-hash','T48200','MIRA-LEGACY','fixture','single','zh','[]')""")
        db.execute("""INSERT INTO life_card_payments(reference,tarot_receipt_hash,network,merchant,amount,
                      sunlands_order,sunlands_gateway,sunlands_order_number)
                      VALUES ('000000987654','legacy-hash','test',%s,3200,%s,%s,%s)""",
                   (order["merchant"], json.dumps({"gateway": legacy}), legacy, notice["orderNumber"]))
    callback = http.post("/api/life-reports/payment/sunlands/notify", data=notice)
    assert callback.status_code == 409 and callback.json()["msg"] == "life_order_needs_review"
    assert calls == [SUNLANDS_CREATE_ORDER]
    assert http.post(path + "/payment/check", headers=HEADERS).status_code == 409
    assert payments.order_for(report["id"])["provider_order"] is None
    assert http.get(path, headers=HEADERS).json()["access"] == "preview"


@pytest.mark.parametrize("foreign", ["https://api-test.sunlands.com", "https://other.invalid"])
def test_live_checkout_does_not_adopt_unrelated_orders(sunlands_settlement, foreign):
    http, _, payments, report, path, _, calls, notice = sunlands_settlement
    set_saved_gateway(payments, notice["orderNumber"], foreign)
    assert payments.from_sunlands_number(notice["orderNumber"]) is None
    assert http.post(path + "/payment", headers=HEADERS, json={}).status_code == 409
    assert http.post(path + "/payment/check", headers=HEADERS).status_code == 503
    assert http.post("/api/life-reports/payment/sunlands/notify", data=notice).status_code == 404
    assert not payments.verified_sunlands_order(payments.order_for(report["id"]))
    assert calls == [SUNLANDS_CREATE_ORDER]


@pytest.mark.parametrize("sunlands_settlement", [(10, "zh"), (10, "th")], indirect=True, ids=["zh", "th"])
@pytest.mark.parametrize("method", ["FM_ANTOM_LINEPAY", "FM_PAYPAL", "FM_ANTOM_PIX"])
def test_sunlands_start_distinguishes_the_general_cashier_from_channel_links(sunlands_settlement, method):
    http, _, payments, report, path, state, _, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method=method, pix_limit=notice["amount"])
    if method == "FM_ANTOM_LINEPAY":
        language = report["input"]["profile"]["language"]
        directory = "/epay-h5" if language == "zh" else "/epay-pc/"
        host = "epay.sunlands.com" if language == "zh" else "apigw.hillstg.com"
        state["pay_url"] = f"https://{host}{directory}?orderNumber={notice['orderNumber']}&sign=fixture#/"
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


def test_sunlands_keeps_the_epay_entry_private_for_the_original_order(client, monkeypatch, sunlands_phone_response):
    http, app, _, _ = client
    response = json.loads(sunlands_phone_response)
    number = response["data"]["orderNumber"]
    entry = f"https://epay.sunlands.com/epay-war/ep_pay/epayPay/payDirect.action?orderNumber={number}&termType=mobile"
    response["data"]["payDirectUrl"] = entry
    calls = []
    def upstream(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=response)
    payments = sunlands_order_only(app, monkeypatch, upstream)
    report_id = preview(http)["id"]
    path = f"/api/life-reports/{report_id}/payment"
    created = http.post(path, headers=HEADERS)
    assert created.status_code == 200
    assert "checkout_url" not in created.json() and created.json()["resume_url"] is None
    assert http.get(path, headers=HEADERS).json() == created.json()
    assert payments.existing_sunlands(report_id, for_checkout=True)["checkout_url"] == entry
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
        assert request.url.host == "apigw.hillstg.com"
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
        assert "checkout_url" not in order and order["resume_url"] is None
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

def test_astrology_prepare_switch_defaults_off(sunlands_settlement, monkeypatch):
    from dataclasses import replace
    http, app, _, _, path, _, calls, _ = sunlands_settlement
    assert Settings().h5_payment_prepare_enabled is False
    service = app.state.life_reports
    monkeypatch.setattr(service, "settings", replace(service.settings, h5_payment_prepare_enabled=False))
    assert http.get(path, headers=HEADERS).json().get("payment_prepare_enabled", False) is False
    before = list(calls)
    assert http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).status_code == 404
    assert calls == before


@pytest.mark.parametrize(("used", "age"), [(15, 0), (60, 120)])
def test_astrology_prepare_quota_exempts_cached_quotes_and_explicit_start(sunlands_settlement, used, age):
    http, _, payments, _, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    url = path + "/payment?prepare=true"
    first = http.post(url, headers=HEADERS, json={})
    assert first.status_code == 200 and first.json()["quote_expires_in"] > 0
    with payments.store.connect() as db:
        scope = db.execute("SELECT scope FROM roxy_usage WHERE scope LIKE 'life:checkout:prepare:%'").fetchone()["scope"]
        db.execute("DELETE FROM roxy_usage WHERE scope=%s", (scope,))
        db.cursor().executemany("INSERT INTO roxy_usage VALUES (%s,%s)", [(scope, time() - age)] * used)
    before = len(calls)
    assert http.post(url, headers=HEADERS, json={}).json()["quote_expires_in"] > 0
    payments._checkout_quotes.clear()
    limited = http.post(url, headers=HEADERS, json={})
    assert limited.status_code == 429 and limited.json()["code"] == "life_checkout_prepare_limited"
    assert calls[before:] == []
    result = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert result.json() == {"redirect_url": state["pay_url"]}
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


def test_astrology_early_click_waits_for_personal_forecast_and_preparation(sunlands_settlement, monkeypatch):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    service = app.state.life_reports
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
        chart = {"provider": "roxy", "domain": "astrology", "presentation": "western-personal", "time_known": True}
        db.execute("UPDATE life_reports SET chart=%s WHERE id=%s", (json.dumps(chart), report["id"]))
    calls.clear()
    entered, release = Event(), Event()
    adapter = service.adapters["astrology"]

    async def forecast(*args):
        assert not calls
        entered.set()
        assert await asyncio.to_thread(release.wait, 5)
        return {"state": "ready", "events": [1, 2, 3]}

    monkeypatch.setattr(adapter, "forecast", forecast)
    monkeypatch.setattr(adapter, "personal_events", lambda chart: chart["forecast"]["events"])
    with ThreadPoolExecutor(2) as tabs:
        preparation = tabs.submit(http.post, path + "/payment?prepare=true", headers=HEADERS, json={})
        assert entered.wait(5)
        click = tabs.submit(http.post, path + "/payment/start", headers=HEADERS,
                            json={"method": state["start_method"], "checkout": "pay"})
        try:
            sleep(0.1)
            assert not click.done() and not calls
        finally:
            release.set()
        prepared = preparation.result(timeout=8)
        launch = click.result(timeout=8)
    if launch.json() == {"redirect_url": None, "wallet_state": "check_only"}:
        assert prepared.status_code == 200 and prepared.json()["quote_expires_in"] > 0
        launch = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert launch.json() == {"redirect_url": state["pay_url"]}
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1
    assert SUNLANDS_LOAD_CHECKOUT in calls
    assert SUNLANDS_QUERY_ORDER not in calls


@pytest.mark.parametrize("provider_status", ["unpaid", "paid", "mismatch", "no_number"])
def test_astrology_click_reconciles_uncertain_order_before_launch(sunlands_settlement, provider_status):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    if provider_status != "paid":
        state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    if provider_status == "mismatch":
        state["response"]["data"][0]["totalAmount"] = "0.01"
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    row = payments.order_for(report["id"])
    saved = json.loads(row["sunlands_order"])
    saved.update(state="UNKNOWN", failureStage="validation", validationErrors=["totalAmount"])
    number = row["sunlands_order_number"]
    if provider_status == "no_number":
        number = None
        saved.pop("orderNumber", None)
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=%s,sunlands_order_number=%s WHERE report_id=%s",
                   (json.dumps(saved), number, report["id"]))
    calls.clear()
    response = http.post(path + "/payment/start", headers=HEADERS,
                         json={"method": state["start_method"], "checkout": "pay"})
    if provider_status == "no_number":
        assert response.status_code == 409 and not calls
    elif provider_status == "mismatch":
        assert response.status_code == 409 and calls == [SUNLANDS_QUERY_ORDER]
    elif provider_status == "paid":
        assert response.json() == {"redirect_url": None, "paid": True} and calls == [SUNLANDS_QUERY_ORDER]
    else:
        assert response.json() == {"redirect_url": state["pay_url"]}
        assert calls == [SUNLANDS_QUERY_ORDER, "/trade/web/trade/payDirect.action", SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE]
    assert payments.verified_sunlands_order(payments.order_for(report["id"])) == (provider_status == "paid")


@pytest.mark.parametrize("preparing", [False, True])
def test_astrology_concurrent_cold_start_creates_one_order(sunlands_settlement, monkeypatch, preparing):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    calls.clear()
    entering, release = Event(), Event()
    post = payments._sunlands_post

    async def pause_creation(endpoint, *args, **kwargs):
        if endpoint == SUNLANDS_CREATE_ORDER:
            entering.set()
            assert await asyncio.to_thread(release.wait, 8)
        return await post(endpoint, *args, **kwargs)

    monkeypatch.setattr(payments, "_sunlands_post", pause_creation)
    payload = {"method": state["start_method"], "checkout": "pay"}
    start = path + "/payment/start"
    first_path = path + "/payment?prepare=true" if preparing else start
    with ThreadPoolExecutor(2) as tabs:
        first = tabs.submit(http.post, first_path, headers=HEADERS, json={} if preparing else payload)
        try:
            assert entering.wait(4)
            reserved = payments.order_for(report["id"])
            second = tabs.submit(http.post, start, headers=HEADERS, json=payload)
            assert second.result(timeout=4).json() == {"redirect_url": None, "wallet_state": "check_only"}
            if preparing:
                assert "checkoutStartedAt" in json.loads(payments.order_for(report["id"])["sunlands_order"])
            check = http.post(path + "/payment/check?include_order=true", headers=HEADERS, json={})
            assert check.json() == {"paid": False, "creating": True}
            assert not calls
        finally:
            release.set()
        result = first.result(timeout=8).json()
    if preparing:
        assert result["payment_state"] == "pending"
        result = http.post(start, headers=HEADERS, json=payload).json()
    assert result == {"redirect_url": state["pay_url"]}
    saved = payments.order_for(report["id"])
    assert saved["reference"] == reserved["reference"]
    assert saved["sunlands_order_number"] == notice["orderNumber"]
    assert calls.count(SUNLANDS_CREATE_ORDER) == calls.count(SUNLANDS_PAY_SINGLE) == 1


def test_astrology_prepared_order_records_click_before_quote_timeout(sunlands_settlement):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    with payments.store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    prepare = path + "/payment?prepare=true"
    before = http.post(prepare, headers=HEADERS, json={}).json()
    assert before["payment_state"] == "unpaid"
    payments._checkout_quotes.clear()
    state["checkout_transport_failures"] = [httpx.ReadTimeout] * 2
    calls.clear()

    result = http.post(path + "/payment/start", headers=HEADERS,
                       json={"method": state["start_method"], "checkout": "pay"})
    assert result.status_code == 503 and result.json()["code"] == "life_checkout_unavailable"
    assert SUNLANDS_CREATE_ORDER not in calls and SUNLANDS_PAY_SINGLE not in calls
    after = http.get(path + "/payment", headers=HEADERS).json()
    assert after["payment_state"] == "pending" and after["paid"] is False
    assert after["reference"] == before["reference"]


@pytest.mark.parametrize("creation", ["ordinary_then_prepared", "prepared_at_creation"])
def test_astrology_prepared_start_work(sunlands_settlement, monkeypatch, caplog, record_property, creation):
    import psycopg

    http, service_app, payments, report, path, state, calls, notice = sunlands_settlement
    if creation == "prepared_at_creation":
        with payments.store.connect() as db:
            db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (report["id"],))
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"], stage_delays={
        SUNLANDS_CREATE_ORDER: .08, "signature": .06, SUNLANDS_QUERY_ORDER: .04,
        SUNLANDS_LOAD_CHECKOUT: .07, SUNLANDS_PAY_SINGLE: .05,
    })
    assert http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).json()["quote_expires_in"] > 0
    row = payments.order_for(report["id"])
    details = json.loads(row["sunlands_order"])
    assert details["tarotWallet"] is None
    assert ("tarotPreparationOnly" in details) == (creation == "prepared_at_creation")

    active = ContextVar("measure_astrology_checkout", default=False)
    sql, connections = [], []
    connect, execute = payments.store.connect, psycopg.Connection.execute

    @contextmanager
    def count_connections():
        with connect() as db:
            if active.get():
                connections.append(db)
            yield db

    def record_sql(db, query, *args, **kwargs):
        if active.get():
            sql.append(" ".join(str(query).lower().split()))
        return execute(db, query, *args, **kwargs)

    async def unexpected_forecast(*args):
        pytest.fail("Prepared payment repeated the forecast")

    monkeypatch.setattr(service_app.state.life_reports, "prepare_personal_full", unexpected_forecast)
    # Attribution runs after the HTTP response and has its own integration coverage.
    monkeypatch.setattr(payments, "sync_sunlands_visit_attribution", lambda *args: None)
    monkeypatch.setattr(payments.store, "connect", count_connections)
    monkeypatch.setattr(psycopg.Connection, "execute", record_sql)
    calls.clear()
    with caplog.at_level("INFO", logger="uvicorn.error.sunlands_payment"):
        token = active.set(True)
        try:
            started = monotonic()
            response = http.post(path + "/payment/start", headers=HEADERS,
                                 json={"method": state["start_method"], "checkout": "pay"})
            duration = round((monotonic() - started) * 1000, 2)
        finally:
            active.reset(token)
    assert response.status_code == 200 and response.json() == {"redirect_url": state["pay_url"]}
    profile = next(json.loads(record.getMessage().split(" ", 2)[2]) for record in caplog.records
                   if record.getMessage().startswith("H5 wallet_start_profile "))
    assert profile["cache_valid"] and profile["cache_present"]
    assert profile["reason"] == "first_attempt" and profile["quote_source"] == "prepared"
    assert profile["report"] == report["id"]
    for key in ("report_state_ms", "quote_ms", "marker_ms", "before_pay_ms", "pay_ms", "save_link_ms", "final_read_ms"):
        assert 0 <= profile[key] <= profile["duration_ms"]
    assert profile["before_pay_ms"] >= profile["marker_ms"] - .02
    assert "https://" not in str(profile) and "fixture_signature" not in str(profile)
    measurement = {**profile, "creation": creation, "connections": len(connections), "elapsed_ms": duration,
                   "requests": [endpoint.rsplit("/", 1)[-1] for endpoint in calls]}
    record_property("astrology_checkout_profile", json.dumps(measurement))
    assert calls == [SUNLANDS_PAY_SINGLE] and len(connections) <= (5 if creation == "prepared_at_creation" else 4), measurement
    assert not any(query.startswith(("insert ", "lock table", "select * from life_reports")) for query in sql)
    assert not any("pg_try_advisory" in query or "set transaction isolation" in query for query in sql)
    assert sum("left join life_card_payments" in query for query in sql) == 1
    assert sum(query.startswith("update life_card_payments") for query in sql) == (
        3 if creation == "prepared_at_creation" else 2
    )


@pytest.mark.parametrize("change", ["legacy_missing_wallet", "missing_wallet_with_marker", "archived_attempt",
                                    "unconfirmed_launch", "original_amount", "checkout_cancelled", "check_failed"])
def test_astrology_prepared_quote_requires_positive_first_attempt_evidence(sunlands_settlement, change):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    if change == "checkout_cancelled":
        state["checkout_payment_status"] = "CANCELLED"
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    row = payments.order_for(report["id"])
    details = json.loads(row["sunlands_order"])
    if change in {"legacy_missing_wallet", "missing_wallet_with_marker"}:
        del details["tarotWallet"]
        if change == "missing_wallet_with_marker":
            details["tarotPreparationOnly"] = True
    elif change == "archived_attempt":
        details["tarotWalletHistory"] = [{"method": state["start_method"]}]
    elif change == "unconfirmed_launch":
        details["tarotWallet"] = {"method": state["start_method"]}
    elif change == "original_amount":
        details["requestSummary"]["totalAmount"] = "0.01"
    elif change == "check_failed":
        details["paymentStatus"] = "CHECK_FAILED"
        state["error"] = "timeout"
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE reference=%s",
                   (json.dumps(details), row["reference"]))
    calls.clear()
    result = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert calls and calls[0] == SUNLANDS_QUERY_ORDER and SUNLANDS_CREATE_ORDER not in calls
    if change == "original_amount":
        # Only an independent verification and fresh authoritative quote can permit a launch.
        assert SUNLANDS_LOAD_CHECKOUT in calls or SUNLANDS_PAY_SINGLE not in calls
    else:
        assert SUNLANDS_PAY_SINGLE not in calls
        assert not result.json().get("redirect_url") and not result.json().get("paid")


@pytest.mark.parametrize("isolation", ["read committed", "repeatable read", "serializable"])
def test_astrology_reports_settlement_after_wallet_link_commit(sunlands_settlement, monkeypatch, isolation):
    from psycopg import sql

    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    save, connect = payments._save_sunlands_wallet_link, payments.store.connect

    @contextmanager
    def isolated_connection():
        with connect() as db:
            db.execute(sql.SQL("SET TRANSACTION ISOLATION LEVEL {}").format(sql.SQL(isolation)))
            yield db

    def settle_after_save(*args, tarot=False):
        assert not tarot
        saved = save(*args, tarot=tarot)
        current = payments.order_for(report["id"])
        assert saved and payments.sunlands_wallet_status(current)["wallet_state"] == "resume"
        state["response"] = settled
        assert asyncio.run(payments.confirm_sunlands(current, source="checkout_recovery", line_delivery=True))
        return saved

    monkeypatch.setattr(payments.store, "connect", isolated_connection)
    monkeypatch.setattr(payments, "_save_sunlands_wallet_link", settle_after_save)
    calls.clear()
    response = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert response.status_code == 200 and response.json() == {"redirect_url": None, "paid": True}
    assert calls == [SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER]


@pytest.mark.parametrize("outcome", ["redirect", "lost_response", "paid_before_link"])
def test_astrology_two_workers_share_first_attempt(sunlands_settlement, monkeypatch, outcome):
    http, app, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    calls.clear()
    entered, release = Event(), Event()
    checkout_post = payments._sunlands_checkout_post

    async def pause_pay(endpoint, *args, **kwargs):
        if endpoint == SUNLANDS_PAY_SINGLE:
            row = await asyncio.to_thread(payments.order_for, report["id"])
            assert payments.sunlands_wallet_status(row)["wallet_state"] == "check_only"
            entered.set()
            assert await asyncio.to_thread(release.wait, 5)
            state["lost_wallet_response"] = outcome == "lost_response"
            if outcome == "paid_before_link":
                state["response"] = settled
                assert await payments.confirm_sunlands(row, line_delivery=True, source="checkout_recovery")
        return await checkout_post(endpoint, *args, **kwargs)

    other_app = create_app(app.state.life_reports.settings)
    other_app.state.life_reports.card_payments = LifeCardPayments(other_app.state.store, payments.settings)
    monkeypatch.setattr(payments, "_sunlands_checkout_post", pause_pay)
    payload = {"method": state["start_method"], "checkout": "pay"}
    with TestClient(other_app) as other, ThreadPoolExecutor(2) as tabs:
        first = tabs.submit(http.post, path + "/payment/start", headers=HEADERS, json=payload)
        try:
            assert entered.wait(5)
            unauthorized = other.post(path + "/payment/start", headers={"X-Report-Key": "z" * 48}, json=payload)
            assert unauthorized.status_code == 404
            second = tabs.submit(other.post, path + "/payment/start", headers=HEADERS, json=payload)
            pending = second.result(timeout=4)
            assert pending.status_code == 200
            assert pending.json() == {"redirect_url": None, "wallet_state": "check_only", "wallet_method": state["start_method"]}
        finally:
            release.set()
        result = first.result(timeout=10)
        retry = other.post(path + "/payment/start", headers=HEADERS, json=payload)
    assert retry.status_code == 200 and calls.count(SUNLANDS_PAY_SINGLE) == 1 and SUNLANDS_CREATE_ORDER not in calls
    if outcome == "redirect":
        assert result.json() == retry.json() == {"redirect_url": state["pay_url"]}
    elif outcome == "lost_response":
        assert result.status_code == 503 and retry.json()["wallet_state"] == "check_only"
        assert retry.json()["redirect_url"] is None
    else:
        assert result.json() == retry.json() == {"redirect_url": None, "paid": True}


@pytest.mark.parametrize("checkout", [None, "pay"])
def test_astrology_ordinary_prepared_order_keeps_legacy_launch_contract(sunlands_settlement, checkout):
    http, _, _, _, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"],
                 checkout_payment_status="PAYMENT_AVAILABLE")
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    calls.clear()
    payload = {"method": state["start_method"], **({"checkout": checkout} if checkout else {})}
    response = http.post(path + "/payment/start", headers=HEADERS, json=payload)
    assert response.status_code == 200 and response.json() == {"redirect_url": state["pay_url"]}
    assert calls == ([SUNLANDS_PAY_SINGLE] if checkout else [SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE])


@pytest.mark.parametrize("tamper", ["amount", "merchant", "gateway", "platform_number", "provider_order"])
def test_astrology_saved_quote_cannot_override_changed_order(sunlands_settlement, tamper):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    changes = {"amount": "amount=amount+1", "platform_number": "sunlands_order_number='OTHER'",
               "gateway": "sunlands_gateway='other'", "merchant": "merchant='other'",
               "provider_order": "provider_order='unverified'"}
    with payments.store.connect() as db:
        db.execute("UPDATE life_card_payments SET " + changes[tamper] + " WHERE report_id=%s", (report["id"],))
    calls.clear()
    result = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert result.status_code in (200, 409, 503)
    assert not result.json().get("paid") and not result.json().get("redirect_url")
    assert SUNLANDS_PAY_SINGLE not in calls and SUNLANDS_CREATE_ORDER not in calls
    assert not payments.verified_sunlands_order(payments.order_for(report["id"]))


def test_astrology_cancelled_start_finishes_the_durable_wallet_attempt(sunlands_settlement, monkeypatch):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).raise_for_status()
    entered, release = Event(), Event()
    reserve = payments._reserve_sunlands_wallet

    def delayed_marker(*args, **kwargs):
        entered.set()
        assert release.wait(4)
        return reserve(*args, **kwargs)

    def try_locks():
        with payments.store.connect() as db:
            return tuple(db.execute("""
                SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':life-checkout:' || %s, 0)),
                       pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS wallet
            """, (report["id"], "sunlands-pay:" + report["id"])).fetchone().values())

    monkeypatch.setattr(payments, "_reserve_sunlands_wallet", delayed_marker)

    async def cancel():
        task = asyncio.create_task(payments.start_sunlands_payment(
            report["id"], state["start_method"], "zh-CN", device_type="other", checkout="pay",
        ))
        try:
            assert await asyncio.to_thread(entered.wait, 3)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and await asyncio.to_thread(try_locks) == (True, True)
        finally:
            release.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(cancel())
    assert try_locks() == (True, True)
    retry = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert retry.json()["wallet_state"] == "check_only" and SUNLANDS_PAY_SINGLE not in calls


def test_astrology_profile_redacts_unowned_report_path(sunlands_settlement, caplog):
    http, _, _, _, _, state, calls, _ = sunlands_settlement
    calls.clear()
    unowned = "secret-untrusted-url-fragment"
    with caplog.at_level("INFO", logger="uvicorn.error.sunlands_payment"):
        result = http.post(f"/api/life-reports/{unowned}/payment/start", headers=HEADERS,
                           json={"method": state["start_method"], "checkout": "pay"})
    assert result.status_code == 404 and not calls
    messages = [record.getMessage() for record in caplog.records if record.name == "uvicorn.error.sunlands_payment"]
    assert messages and all(unowned not in message for message in messages)


@pytest.mark.parametrize("outcome", ["verified", "unverified_marker", "verified_but_mismatched_quote",
                                     "upstream_denied", "signature_denied"])
def test_astrology_cold_quote_error_after_concurrent_settlement(sunlands_settlement, monkeypatch, outcome):
    http, _, payments, report, path, state, calls, notice = sunlands_settlement
    settled = deepcopy(state["response"])
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    state.update(start_method="FM_ANTOM_TRUEMONEY", true_money_limit=notice["amount"])
    quote = payments._sunlands_checkout
    if outcome == "upstream_denied":
        state["denied_path"] = SUNLANDS_LOAD_CHECKOUT
    elif outcome == "signature_denied":
        state["denied_path"] = "/trade/web/trade/payDirect.action"

    async def settle_during_quote(*args, **kwargs):
        if outcome == "unverified_marker":
            with payments.store.connect() as db:
                db.execute("UPDATE life_card_payments SET provider_order=sunlands_gateway || '/' || sunlands_order_number "
                           "WHERE report_id=%s", (report["id"],))
        else:
            state["response"] = settled
            row = payments.order_for(report["id"])
            assert await payments.confirm_sunlands(row, line_delivery=True, source="checkout_recovery")
        if outcome == "verified_but_mismatched_quote":
            state["checkout_total"] = "0.01"
        elif outcome in {"verified", "unverified_marker"}:
            state["checkout_transport_failures"] = [httpx.ReadTimeout] * 2
        return await quote(*args, **kwargs)

    monkeypatch.setattr(payments, "_sunlands_checkout", settle_during_quote)
    calls.clear()
    response = http.post(path + "/payment/start", headers=HEADERS, json={"method": state["start_method"], "checkout": "pay"})
    assert (SUNLANDS_QUERY_ORDER in calls) == (outcome != "unverified_marker")
    assert SUNLANDS_PAY_SINGLE not in calls
    assert (SUNLANDS_LOAD_CHECKOUT in calls) == (outcome != "signature_denied")
    if outcome == "verified":
        assert (response.status_code, response.json()) == (200, {"redirect_url": None, "paid": True})
    else:
        assert response.status_code == (409 if outcome == "verified_but_mismatched_quote" else 503)
        assert response.json()["code"] == "life_checkout_unavailable"


@pytest.mark.parametrize("prepared", [False, True])
def test_astrology_failed_quote_profiles_the_attempted_source(sunlands_settlement, caplog, prepared):
    http, _, _, _, path, state, calls, notice = sunlands_settlement
    state["response"]["data"][0].update(orderStatus="UNPAID", paidAmount="0.00", unpaidAmount=notice["amount"])
    # Keep TrueMoney out of the prepared quote to exercise sign-only reuse.
    if prepared:
        assert http.post(path + "/payment?prepare=true", headers=HEADERS, json={}).json()["quote_expires_in"] > 0
    calls.clear()
    state["checkout_transport_failures"] = [httpx.ReadTimeout] * 2
    with caplog.at_level("INFO", logger="uvicorn.error.sunlands_payment"):
        response = http.post(path + "/payment/start", headers=HEADERS,
                             json={"method": "FM_ANTOM_TRUEMONEY", "checkout": "pay"})
    assert response.status_code == 503 and SUNLANDS_PAY_SINGLE not in calls
    profile = next(json.loads(record.getMessage().split(" ", 2)[2]) for record in caplog.records
                   if record.getMessage().startswith("H5 wallet_start_profile "))
    assert profile["quote_source"] == ("saved_sign" if prepared else "fresh")
    assert profile["reason"] == ("method_unavailable" if prepared else "cache_miss")
    assert 0 < profile["quote_ms"] <= profile["duration_ms"]
