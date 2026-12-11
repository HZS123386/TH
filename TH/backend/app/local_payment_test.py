"""Offline Sunlands transport and wallet, available only in guarded local test mode."""
from collections import Counter
from html import escape
import json
import re
import secrets
from urllib.parse import parse_qs

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
import httpx

from .life_card_payments import (
    FATE_CHECKOUT_WALLETS, SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT,
    SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER,
)

WALLET_PATH = "/api/tarot/payment/test-wallet/"


class LocalPaymentTestGateway:
    def __init__(self, settings):
        self.settings = settings
        self.origin = str(httpx.URL(settings.tarot_sunlands_return_url).copy_with(path=""))
        self.orders = {}
        self.attempts = {}
        self.calls = Counter()

    def owns(self, number):
        return number in self.orders

    def wallet_redirect(self, value):
        if not isinstance(value, str) or not value.startswith(self.origin + WALLET_PATH):
            return None
        token = value[len(self.origin + WALLET_PATH):]
        return value if re.fullmatch(r"[a-f0-9]{32}", token) and token in self.attempts else None

    def __call__(self, request):
        path = request.url.path
        self.calls[path] += 1
        if request.url.host not in {"api-prod.sunlands.com", "api-test.sunlands.com", "trade.sunlands.com", "epay.sunlands.com"}:
            return httpx.Response(503, json={"code": "local_test_request_unknown"})
        form = parse_qs(request.content.decode()) if request.content else {}
        if path == SUNLANDS_CREATE_ORDER and request.method == "POST":
            number = "LOCAL_" + secrets.token_hex(12)
            order = {"number": number, "amount": form["totalAmount"][0], "item": form["itemNo"][0],
                     "channel": form.get("channelCode", [self.settings.sunlands_app_key])[0],
                     "return_url": form["returnUrl"][0], "paid": False, "token": None}
            self.orders[number] = order
            return httpx.Response(200, json={"flag": "1", "data": {
                "isSuccess": True, "currency": "THB", "orderNumber": number, "stuId": 12345,
                "totalAmount": order["amount"], "orderStatus": "UNPAID", "orderType": "NORMAL",
                "payDirectUrl": "https://trade.sunlands.com/trade/web/trade/payDirect.action?orderNumber=" + number,
                "orderDetails": [{"itemNo": order["item"], "itemPrice": order["amount"], "subSerialNo": number + "_1"}],
            }})
        if request.method == "HEAD":
            number = request.url.params.get("orderNumber")
            if number in self.orders and path == "/trade/web/trade/payDirect.action":
                return httpx.Response(302, headers={"Location":
                    "https://epay.sunlands.com/epay-h5/index.html?orderNumber=" + number + "&sign=local-test-signature"})
        if path in {SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE} and request.method == "POST":
            number = form.get("orderNumber", [None])[0]
            order = self.orders.get(number)
            if not order or form.get("sign") != ["local-test-signature"]:
                return httpx.Response(503, json={"code": "local_test_order_unknown"})
            amount = order["amount"]
            if path == SUNLANDS_LOAD_CHECKOUT:
                return httpx.Response(200, json={"code": "1", "data": {
                    "orderNumber": number, "currency": "THB", "totalAmount": amount,
                    "waitPaidAmount": "0.00" if order["paid"] else amount,
                    "paymentStatus": "PAID" if order["paid"] else "UNPAID",
                    "payBankList": [{"payMethodCode": method, "payMaxLimitAmount": amount} for method in FATE_CHECKOUT_WALLETS],
                }})
            method = form.get("payMethodCode", [None])[0]
            if method not in FATE_CHECKOUT_WALLETS or form.get("payAmountInput") != [amount]:
                return httpx.Response(409, json={"code": "local_test_amount_mismatch"})
            token = order["token"]
            if token is None:
                token = order["token"] = secrets.token_hex(16)
                order["method"] = method
                self.attempts[token] = order
            return httpx.Response(200, json={"code": "1", "data": {
                "orderNumber": number, "payMethodCode": method, "actionType": "REDIRECT", "redirectMethod": "GET",
                "payUrl": self.origin + WALLET_PATH + token,
            }})
        if path == SUNLANDS_QUERY_ORDER and request.method == "POST":
            try:
                numbers = json.loads(form.get("orderSerialNos", ["[]"])[0])
                order = self.orders.get(numbers[0]) if len(numbers) == 1 else None
            except (ValueError, TypeError, IndexError):
                order = None
            if order:
                number, amount = order["number"], order["amount"]
                paid, status = order["paid"], "PAID" if order["paid"] else "UNPAID"
                details = [{"bankOrderNumber": "LOCAL_BANK_" + order["token"], "methodCode": order["method"],
                            "amount": amount, "payStatus": "PAYMENT_SUCCESS", "tradeStatus": "success"}] if paid else []
                return httpx.Response(200, json={"retCode": "0", "data": [{
                    "orderSerialNo": number, "stuId": 12345, "channelCode": order["channel"],
                    "currency": "THB", "orderType": "NORMAL", "orderStatus": status, "totalAmount": amount,
                    "paidAmount": amount if paid else "0.00", "unpaidAmount": "0.00" if paid else amount,
                    "orderDetails": [{"itemNo": order["item"], "subOrderSerialNo": number + "_1", "subOrderStatus": status,
                                      "totalAmount": amount, "payInfo": {"currency": "THB", "totalAmount": amount,
                                          "paidAmount": amount if paid else "0.00", "payDetails": details}}],
                }]})
        # No unknown request is ever sent to a real platform, including imported order IDs.
        return httpx.Response(503, json={"code": "local_test_order_unknown"})


def local_wallet_router(gateway):
    router = APIRouter(include_in_schema=False)

    def order_for(request, token, *, submit=False):
        if (str(request.base_url).rstrip("/") != gateway.origin
                or (submit and request.headers.get("origin") != gateway.origin)):
            raise HTTPException(403, "local_test_origin_required")
        if not re.fullmatch(r"[a-f0-9]{32}", token) or token not in gateway.attempts:
            raise HTTPException(404, "local_test_order_unknown")
        return gateway.attempts[token]

    headers = {"Cache-Control": "no-store", "Referrer-Policy": "strict-origin",
               "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'"}

    @router.get(WALLET_PATH + "{token}", response_class=HTMLResponse)
    def wallet(request: Request, token: str):
        order = order_for(request, token)
        return HTMLResponse("""<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>本地模拟钱包</title>
<style>body{font:18px system-ui;background:#171222;color:#f2ddaf;max-width:500px;margin:12vh auto;padding:24px}
button,a{display:block;padding:16px;margin:20px 0;background:#f2ddaf;color:#171222;border:0;border-radius:8px;font:inherit}</style>
<h1>本地模拟钱包</h1><p>测试环境，不会扣款。</p><p>金额：""" + escape(order["amount"]) + " 泰铢</p>"
            + '<form method="post"><button>模拟支付成功</button></form><a href="'
            + escape(order["return_url"], quote=True) + '">返回报告（未付款）</a></html>', headers=headers)

    @router.post(WALLET_PATH + "{token}")
    def settle(request: Request, token: str):
        order = order_for(request, token, submit=True)
        order["paid"] = True
        # Only the later normal server inquiry can write the payment ledger and unlock a report.
        return RedirectResponse(order["return_url"], status_code=303, headers=headers)

    return router
