"""Life-report checkout, Sunlands order creation, and payment verification."""
import asyncio
import base64
from contextlib import AsyncExitStack, ExitStack, asynccontextmanager, nullcontext
from contextvars import ContextVar
from decimal import Decimal, InvalidOperation
from email.utils import formatdate
import hashlib
import hmac
from http.cookiejar import CookieJar, DefaultCookiePolicy
from ipaddress import IPv4Address
import json
import logging
from posixpath import normpath
import re
import secrets
import time
from urllib.parse import parse_qs, unquote, urlencode, urljoin, urlsplit
from uuid import UUID

import httpx
import psycopg
from fastapi import HTTPException

from .config import PRIVATE_PREVIEW_NETWORKS, SUNLANDS_LIVE_GATEWAYS, SUNLANDS_LIVE_URL
from .landing_features import VISIT_RETENTION_SECONDS
from .meta_conversions import TAROT_PURCHASE_PIXEL_ID, send_meta_event
from .sunlands_audit import SunlandsCall

CARD_AMOUNT = 5000
SIMULATED_AMOUNT = 3000
CHECKOUT_URL = "https://www.thaiepay.com/epaylink/payment.aspx"
INQUIRY_URL = "https://apis.paysolutions.asia/order/orderdetailpost"
SIMULATED_MERCHANT = "local_demo"
SUNLANDS_AMOUNT = 3200
TAROT_SUNLANDS_DEFAULT_AMOUNT = 3200  # Satang
LOOPBACK_HOSTS = {"127.0.0.1", "localhost"}
SUNLANDS_CREATE_ORDER = "/tradeApi/trade/externalCreateOrder"
SUNLANDS_QUERY_ORDER = "/tradeApi/trade/queryOrderDetailInfo"

SUNLANDS_LOAD_CHECKOUT = "/tradeApi/trade/loadCheckout"
SUNLANDS_PAY_SINGLE = "/tradeApi/trade/paySingle"
SUNLANDS_LOAD_CHECKOUT_TIMEOUT = httpx.Timeout(8, connect=4, pool=2)
TAROT_CREATE_ORDER_TIMEOUT = httpx.Timeout(20, read=50)
ASTROLOGY_WRITE_TIMEOUT = httpx.Timeout(20, connect=4, pool=2)
SUNLANDS_QUOTE_TTL = 60
SUNLANDS_QUOTE_LIMIT = 512
TAROT_TRUEMONEY_TTL = 14 * 60
TAROT_UNPAID_ORDER_TTL = 24 * 3600
TAROT_TRUEMONEY = "FM_ANTOM_TRUEMONEY"
TAROT_IDLE_RECHECK_INTERVAL = 6 * 3600
TAROT_WALLET_SWITCH_TIMEOUT = 15
TAROT_RECONCILIATION_WINDOW = 3 * 86400
TAROT_RECONCILIATION_INTERVAL = 15
TAROT_RECONCILIATION_BATCH = 6
TAROT_PURCHASE_MAX_AGE = 48 * 3600
TAROT_CREATE_GRACE = 90
SUNLANDS_BEFORE_SEND = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)
SUNLANDS_QUERY_DELAYS = (1, 3)
SUNLANDS_QUERY_TRANSIENT = (*SUNLANDS_BEFORE_SEND, httpx.ReadTimeout, httpx.ReadError, httpx.RemoteProtocolError)
SUNLANDS_METHODS = (
    "FM_ANTOM_LINEPAY", "FM_PAYPAL", "FM_ANTOM_TRUEMONEY",
    "FM_ANTOM_PIX", "FM_ANTOM_PAGALEVE", "FM_ANTOM_MERCADOPAGO_BR",
)
FATE_CHECKOUT_WALLETS = (TAROT_TRUEMONEY, "FM_ANTOM_LINEPAY")
SUNLANDS_CASHIER_ENTRIES = {
    ("trade.sunlands.com", "/trade/web/trade/payDirect.action"),
    ("epay.sunlands.com", "/epay-war/ep_pay/epayPay/payDirect.action"),
}
SUNLANDS_CHECKOUT_REDIRECTS = SUNLANDS_CASHIER_ENTRIES | {
    ("epay.sunlands.com", "/paymentApi/base/redirectCashier"),
    ("pay.sunlands.com", "/paymentApi/base/redirectCashier"),
}
SUNLANDS_SIGNED_CHECKOUT = {
    ("epay.sunlands.com", "/epay-h5/index.html"),
    ("epay.sunlands.com", "/epay-pc/index.html"),
    ("epay.sunlands.com", "/paymentApi/base/redirectCashier"),
    ("pay.sunlands.com", "/paymentApi/base/redirectCashier"),
}
SUNLANDS_CASHIER_PATHS = {path.lower() for _, path in SUNLANDS_CHECKOUT_REDIRECTS | SUNLANDS_SIGNED_CHECKOUT} | {
    "/epay-h5", "/epay-pc",
}
PAYMENT_REPORT = ContextVar("payment_report", default="-")
PAYMENT_LOG = logging.getLogger("uvicorn.error").getChild("sunlands_payment")


async def payment_db_call(function, *args, **kwargs):
    """Finish a short synchronous operation before its request can release the connection."""
    pending = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(pending)
    except asyncio.CancelledError:
        while not pending.done():
            try:
                await asyncio.shield(pending)
            except asyncio.CancelledError:
                continue
        pending.result()
        raise


def elapsed_ms(start):
    return round((time.monotonic() - start) * 1000, 2)


def sunlands_device_type(headers):
    platform = headers.get("sec-ch-ua-platform", "").strip(' "').lower()
    agent = headers.get("user-agent", "").lower()
    if platform in {"ios", "ipados"} or any(device in agent for device in ("iphone", "ipad", "ipod")):
        return "iOS"
    if platform == "android" or "android" in agent:
        return "Android"
    return "other"


def _platform_number(value):
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value) else None


def _sunlands_checkout_url(details):
    value = details.get("payDirectUrl")
    if not isinstance(value, str) or "\\" in value or any(char.isspace() or ord(char) < 32 for char in value):
        return None
    try:
        url = urlsplit(value)
        # Open the group's original order and query over HTTPS, including for older HTTP links.
        if (url.scheme in {"http", "https"} and (url.netloc, url.path) in SUNLANDS_CASHIER_ENTRIES
                and not url.fragment
                and parse_qs(url.query, keep_blank_values=True).get("orderNumber") == [details.get("orderNumber")]):
            return url._replace(scheme="https").geturl()
    except ValueError:
        pass
    return None


def _sunlands_money(value):
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        return None
    return amount if amount.is_finite() and amount >= 0 else None


def _sunlands_payment_redirect(value):
    if not isinstance(value, str) or not value or "\\" in value or any(char.isspace() or ord(char) < 32 for char in value):
        return None
    try:
        target = urlsplit(value)
        if target.scheme == "https" and re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}", target.netloc, re.I):
            if (target.hostname == "sunlands.com" or target.hostname.endswith(".sunlands.com")
                    or target.hostname == urlsplit(SUNLANDS_LIVE_URL).hostname):
                # The group serves the same cashier at the directory URL and at index.html.
                path = normpath("/" + unquote(target.path).lstrip("/")).lower()
                if path in SUNLANDS_CASHIER_PATHS:
                    return None
            return value
    except ValueError:
        pass
    return None

def _valid_sunlands_return_page(value, app_env, *, tarot=False, private_preview=False):
    if any(char.isspace() or ord(char) < 32 or char in "\\?#" for char in value):
        return False
    try:
        url = urlsplit(value)
        if private_preview:
            address = IPv4Address(url.hostname or "")
            scheme_valid = (app_env == "development" and url.scheme == "http"
                            and any(address in network for network in PRIVATE_PREVIEW_NETWORKS))
        else:
            scheme_valid = url.scheme == "https" or (
                app_env == "development" and url.scheme == "http" and url.hostname in LOOPBACK_HOSTS
            )
        path_valid = url.path == "/tarot/" if tarot else re.fullmatch(r"/(?:[A-Za-z0-9_-]+/)*report\.html", url.path)
        return bool(url.hostname) and scheme_valid and url.username is None and url.port != 0 and bool(path_valid)
    except ValueError:
        return False


def _tarot_return_pages(settings):
    page = settings.tarot_sunlands_return_url or (
        "https://fatehoro.top/tarot/" if settings.app_env == "production" and not settings.tarot_web_copy else ""
    )
    if not _valid_sunlands_return_page(page, settings.app_env, tarot=True):
        raise RuntimeError("TAROT_SUNLANDS_RETURN_URL must point to the Tarot /tarot/ page")
    primary = httpx.URL(page)
    pages = [primary]
    if settings.app_env == "development" and not settings.tarot_local_payment_isolated:
        if primary.scheme == "http" and primary.host in LOOPBACK_HOSTS:
            pages.extend(primary.copy_with(host=host) for host in LOOPBACK_HOSTS if host != primary.host)
        preview = settings.tarot_sunlands_dev_return_url
        if preview:
            if not _valid_sunlands_return_page(preview, settings.app_env, tarot=True, private_preview=True):
                raise RuntimeError("TAROT_SUNLANDS_DEV_RETURN_URL must be a private IPv4 Tarot /tarot/ page")
            pages.append(httpx.URL(preview))
    return {str(url.copy_with(path="")): str(url) for url in pages}


class LifeCardPayments:
    def __init__(self, store, settings, *, tarot_only=False):
        self.tarot_only = tarot_only
        self.astrology_only = bool(settings.tarot_database_url) and not tarot_only
        self.store = store
        self.settings = settings
        self.tarot_product = "t59" if settings.tarot_web_copy else "t32"
        self.order_only = settings.sunlands_order_only
        # Mira retains its existing merchant product independently of the two Tarot H5 sites.
        item_no = settings.tarot_sunlands_item_no or settings.sunlands_item_no
        self.merchant_tarot_product = (
            item_no, settings.tarot_sunlands_product_no or settings.sunlands_product_no,
            settings.sunlands_item_title if item_no == settings.sunlands_item_no else "FATE Tarot Reading",
            settings.tarot_sunlands_amount or TAROT_SUNLANDS_DEFAULT_AMOUNT,
        )
        if not settings.tarot_web_copy and (settings.tarot_sunlands_item_no or settings.tarot_sunlands_product_no):
            self.tarot_item_no, self.tarot_product_no, self.tarot_item_title, self.tarot_amount = self.merchant_tarot_product
        else:
            offer = json.loads((settings.tarot_web_dir / "checkout.json").read_text(encoding="utf-8"))
            self.tarot_item_no = offer["itemNo"]
            self.tarot_product_no = offer["productNo"]
            self.tarot_item_title = offer["itemTitle"]
            self.tarot_amount = offer["amountSatang"]
            if not settings.tarot_web_copy and settings.tarot_sunlands_amount:
                self.tarot_amount = settings.tarot_sunlands_amount
        self.tarot_return_pages = {}
        self.local_test = None
        if settings.tarot_payment_test_mode:
            from .local_payment_test import LocalPaymentTestGateway
            self.local_test = LocalPaymentTestGateway(settings)
        self._checkout_quotes = {}
        self._sunlands_worker_client = None
        if settings.sunlands_payment_required:
            if settings.app_env != "production":
                raise RuntimeError("Paid H5 requires APP_ENV=production")
            if not self.order_only:
                raise RuntimeError("Paid H5 requires SUNLANDS_ORDER_ONLY=true")
        if settings.sunlands_merchant_notify_uri and not re.fullmatch(r"/[A-Za-z0-9/_-]{1,255}", settings.sunlands_merchant_notify_uri):
            raise RuntimeError("SUNLANDS_MERCHANT_NOTIFY_URI must be the registered API gateway URI")
        if settings.tarot_sunlands_notify_uri and not re.fullmatch(r"/[A-Za-z0-9/_-]{1,255}", settings.tarot_sunlands_notify_uri):
            raise RuntimeError("TAROT_SUNLANDS_NOTIFY_URI must be the registered Tarot URI")
        sunlands_gateways = {SUNLANDS_LIVE_URL}
        if settings.app_env == "development":
            sunlands_gateways.add("https://api-test.sunlands.com")
        # Production can use the live gateway, while test payments stay in development.
        if self.order_only and settings.sunlands_base_url not in sunlands_gateways:
            raise RuntimeError("SUNLANDS_BASE_URL requires an approved gateway; production requires the live gateway")
        if self.order_only:
            if settings.sunlands_payment_required and (not self.sunlands_ready or not self._shared_contact_ready()):
                raise RuntimeError("Incomplete Sunlands payment configuration for production")
            if (settings.sunlands_payment_required or settings.sunlands_h5_return_url) and not _valid_sunlands_return_page(
                    settings.sunlands_h5_return_url, settings.app_env):
                raise RuntimeError("SUNLANDS_H5_RETURN_URL must point to the H5 report.html page")
        if settings.tarot_checkout_enabled:
            if (not self.order_only or not self.sunlands_ready or not self._shared_contact_ready()
                    or not re.fullmatch(r"[0-9]{1,32}", self.tarot_item_no)
                    or not re.fullmatch(r"[0-9]{1,32}", self.tarot_product_no)
                    or not 100 <= self.tarot_amount <= 99_999_900):
                raise RuntimeError("Incomplete Sunlands payment configuration for Tarot")
            self.tarot_return_pages = _tarot_return_pages(settings)
        self.merchant = settings.payso_test_merchant_id
        self.api_key = settings.payso_test_api_key
        self.secret_key = settings.payso_test_secret_key
        self.enabled = bool(self.merchant or self.api_key or self.secret_key)
        if self.enabled and (settings.app_env != "development" or
                             not re.fullmatch(r"[0-9]{8}", self.merchant) or
                             not self.api_key or not self.secret_key):
            raise RuntimeError("Payso Demo requires development mode and all PAYSO_TEST credentials")
        self._sunlands_verify = True
        if self.order_only:
            try:
                # Load trusted certificates once for the gateway and cashier clients.
                self._sunlands_verify = httpx.create_ssl_context()
            except (OSError, ValueError):
                PAYMENT_LOG.warning("Could not preload Sunlands TLS configuration; using default verification")

    def tarot_conversion_mode(self, origin):
        host = urlsplit(origin).hostname
        if host in {"fatespread.top", "www.fatespread.top"}:
            return "line_friend"
        if host in {"fatehoro.top", "www.fatehoro.top", "fatecard.top", "www.fatecard.top"} or origin in self.tarot_return_pages:
            return "h5_payment"
        return None if self.settings.tarot_checkout_enabled else "line_friend"

    @property
    def sunlands_ready(self):
        s = self.settings
        return bool(s.sunlands_app_secret and re.fullmatch(r"[A-Za-z0-9_]+", s.sunlands_app_key)
                    and re.fullmatch(r"[0-9]+", s.sunlands_item_no)
                    and re.fullmatch(r"[0-9]+", s.sunlands_province_id)
                    and (s.sunlands_channel_code in (None, "")
                         or re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", s.sunlands_channel_code)))

    @property
    def _order_gateways(self):
        # Keep the original gateway in each receipt and provider_order, separate from HTTP routing.
        url = self.settings.sunlands_base_url
        return list(SUNLANDS_LIVE_GATEWAYS) if url == SUNLANDS_LIVE_URL else [url]

    def _shared_contact_ready(self):
        mobile = self.settings.sunlands_order_mobile.strip()
        nation = self.settings.sunlands_order_nation_code.strip().removeprefix("+")
        return bool(re.fullmatch(r"[0-9]{6,14}", mobile) and re.fullmatch(r"[1-9][0-9]{0,2}", nation)
                    and len(nation + mobile) <= 15)

    def sunlands_gateway(self):
        # Discard gateway cookies before they can become shared client state.
        cookies = CookieJar(policy=DefaultCookiePolicy(allowed_domains=()))
        return httpx.AsyncClient(
            timeout=20, follow_redirects=False, verify=self._sunlands_verify, cookies=cookies,
            **({"transport": httpx.MockTransport(self.local_test), "trust_env": False} if self.local_test else {}),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=16, keepalive_expiry=30),
        )

    def _wallet_redirect(self, value):
        return self.local_test.wallet_redirect(value) if self.local_test else _sunlands_payment_redirect(value)

    @asynccontextmanager
    async def sunlands_worker(self):
        if not self.order_only:
            yield
            return
        async with self.sunlands_gateway() as client:
            self._sunlands_worker_client = client
            try:
                yield
            finally:
                self._sunlands_worker_client = None

    async def _sunlands_post(self, path, body, content_type, *, language=None, gateway=None, audit=None, timeout=None):
        if not self.order_only or path not in {
            SUNLANDS_CREATE_ORDER, SUNLANDS_QUERY_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE,
            "/product/api/item/by/page",
        }:
            raise HTTPException(409, "life_payment_unavailable")
        date = formatdate(usegmt=True)
        digest = "SHA-256=" + base64.b64encode(hashlib.sha256(body).digest()).decode()
        signature = base64.b64encode(hmac.new(
            self.settings.sunlands_app_secret.encode(), f"x-date: {date}\ndigest: {digest}".encode(), hashlib.sha256,
        ).digest()).decode()
        headers = {"Content-Type": content_type, "x-date": date, "digest": digest,
                   "proxy-authorization": f'hmac username="{self.settings.sunlands_app_key}", '
                   f'algorithm="hmac-sha256", headers="x-date digest", signature="{signature}"'}
        if language:
            headers["Accept-Language"] = language
        url = self.settings.sunlands_base_url + path
        started, outcome = time.monotonic(), "error"
        gateway = gateway if gateway is not None else self._sunlands_worker_client
        audit = audit or SunlandsCall()
        try:
            async with (nullcontext(gateway) if gateway is not None else self.sunlands_gateway()) as client:
                if path == SUNLANDS_LOAD_CHECKOUT:
                    response = await self._load_sunlands_quote(client, url, body, headers, audit)
                else:
                    request = client.build_request("POST", url, content=body, headers=headers,
                                                   extensions={"trace": audit.trace}, timeout=timeout or client.timeout)
                    with audit.attempt(request) as attempt:
                        response = await client.send(request)
                        attempt.response = response
                outcome = str(response.status_code)
                return response
        except httpx.HTTPError as error:
            outcome = type(error).__name__
            raise
        finally:
            PAYMENT_LOG.info("Sunlands upstream timing endpoint=%s outcome=%s elapsed_ms=%s report=%s",
                             path.rsplit("/", 1)[-1], outcome, round((time.monotonic() - started) * 1000), PAYMENT_REPORT.get())
            if path != SUNLANDS_LOAD_CHECKOUT:
                self._log_gateway_phases(path, outcome, started, audit.phases)

    @staticmethod
    def _log_gateway_phases(path, outcome, started, phases):
        def timing(stage):
            begin = phases.get(stage + ".started")
            end = phases.get(stage + ".complete", phases.get(stage + ".failed"))
            return round((end - begin) * 1000, 2) if begin is not None and end is not None else None

        connection = ("cold" if "connection.connect_tcp.started" in phases else
                      "reused" if "http11.send_request_headers.started" in phases else "unknown")
        PAYMENT_LOG.info(
            "Sunlands transport endpoint=%s outcome=%s connection=%s before_transport_ms=%s dns_tcp_ms=%s tls_ms=%s "
            "send_headers_ms=%s send_body_ms=%s response_headers_ms=%s response_body_ms=%s",
            path.rsplit("/", 1)[-1], outcome, connection,
            round((min(phases.values()) - started) * 1000, 2) if phases else None,
            timing("connection.connect_tcp"), timing("connection.start_tls"), timing("http11.send_request_headers"),
            timing("http11.send_request_body"), timing("http11.receive_response_headers"), timing("http11.receive_response_body"),
        )

    @staticmethod
    async def _load_sunlands_quote(client, url, body, headers, audit):
        # Only the read-only quote can be retried after a transport failure.
        for attempt in (1, 2):
            started = time.monotonic()
            outcome = "error"
            try:
                request = client.build_request("POST", url, content=body, headers=headers,
                                               extensions={"trace": audit.trace}, timeout=SUNLANDS_LOAD_CHECKOUT_TIMEOUT)
                with audit.attempt(request) as exchange:
                    response = await client.send(request)
                    exchange.response = response
                outcome = str(response.status_code)
                return response
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout) as error:
                outcome = type(error).__name__
                if attempt == 2:
                    raise
            finally:
                PAYMENT_LOG.info("Sunlands loadCheckout attempt=%s outcome=%s elapsed_ms=%s",
                                 attempt, outcome, round((time.monotonic() - started) * 1000))

    def _sunlands_diagnostic(self, value, response=None, *, mobile=""):
        if not isinstance(value, (str, int, float, bool, Decimal, type(None))):
            return f"<{type(value).__name__}>"
        value = str(value)
        sensitive = [mobile or self.settings.sunlands_order_mobile, self.settings.sunlands_app_secret]
        if response is not None:
            authorization = response.request.headers.get("proxy-authorization", "")
            sensitive.append(authorization)
            signature = re.search(r'signature="([^"]+)"', authorization)
            if signature:
                sensitive.append(signature[1])
        for secret in sensitive:
            if secret:
                value = value.replace(secret, "[redacted]")
        value = re.sub(r"(payment-return(?:=|%3D))[a-f0-9]{64}", r"\1[redacted]", value, flags=re.IGNORECASE)
        if re.search(r'(?i)\b(?:password|passwd|secret|access_token|authorization)\b', value):
            return "[redacted]"
        return value[:1000]

    def _sunlands_checkout_error_message(self, message, response, form):
        if not isinstance(message, str) or not message.strip():
            return "-"
        message = self._sunlands_diagnostic(message, response)
        for value in (form.get("sign"), form.get("orderNumber")):
            if value:
                message = message.replace(value, "[redacted]")
        message = re.sub(
            r"https?://[^\s<>]+|[\w.+-]+@[\w.-]+\.[\w-]+|(?:\+?\d[\d -]{6,}\d)|[A-Za-z0-9_+/=-]{24,}",
            "[redacted]", message, flags=re.IGNORECASE,
        )
        message = "".join(char if char.isprintable() else " " for char in message)
        return " ".join(message.split())[:240] or "-"

    @staticmethod
    def _sunlands_attempt(details):
        keys = ("attemptStartedAt", "updatedAt", "gateway", "endpoint", "requestSummary",
                "state", "httpStatus", "contentType", "responseBytes",
                "responseHash", "gatewayRequestId", "requestDate", "elapsedMs", "responseType", "responseDataType", "responseSummary",
                "failureStage", "errorType", "beforeSendRetry", "parseErrorType", "validationErrors", "associationConflict",
                "orderNumber", "payNumber", "stuId")
        return {key: details[key] for key in keys if key in details}

    @staticmethod
    def _lock_sunlands_key(db, kind, *parts):
        # An unassigned reference or platform number has no payment row to lock yet.
        db.execute("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':sunlands:' || %s, 0))",
                   (json.dumps([kind, *parts]),))

    def _save_sunlands(self, db, reference, merchant, details, *, record_attempt=False):
        gateway = details["gateway"]
        order_number, pay_number = (_platform_number(details.get(key)) for key in ("orderNumber", "payNumber"))
        # Reserve in a fixed order, including when two gateway URLs represent the same merchant.
        if order_number:
            self._lock_sunlands_key(db, "order", merchant, order_number)
        if pay_number:
            self._lock_sunlands_key(db, "pay", merchant, pay_number)
        conflicts = db.execute("SELECT reference FROM life_card_payments WHERE reference<>%s AND merchant=%s "
                               "AND sunlands_gateway=ANY(%s) AND (sunlands_order_number=%s OR sunlands_pay_number=%s)",
                               (reference, merchant, self._order_gateways, order_number, pay_number)).fetchall()
        if conflicts:
            details.update(state="UNKNOWN", failureStage="association",
                           associationConflict={"references": [row["reference"] for row in conflicts]})
            gateway = order_number = pay_number = None
        if record_attempt:
            details["attempts"] = [*details.get("attempts", [])[-9:], self._sunlands_attempt(details)]
        receipt = json.dumps(details, ensure_ascii=False)
        # A click may have been recorded while the gateway was creating the order.
        return db.execute("""
            UPDATE life_card_payments SET sunlands_order=CASE
                WHEN report_id IS NOT NULL AND sunlands_order::jsonb ? 'checkoutStartedAt'
                THEN jsonb_set(%s::jsonb, '{checkoutStartedAt}', sunlands_order::jsonb->'checkoutStartedAt')::text
                ELSE %s END,
                sunlands_gateway=%s, sunlands_order_number=%s, sunlands_pay_number=%s
            WHERE reference=%s RETURNING *
        """, (receipt, receipt, gateway, order_number, pay_number, reference)).fetchone()

    def _sunlands_view(self, order, *, for_checkout=False):
        details = json.loads(order["sunlands_order"])
        if details.get("state") == "CREATING":
            raise HTTPException(409, "life_checkout_start_busy")
        if details.get("state") == "NOT_SENT":
            raise HTTPException(503, "life_order_not_sent" if order["report_id"] else "tarot_order_not_sent")
        if details.get("state") == "ACCESS_DENIED":
            if (details.get("orderNumber") or details.get("payNumber")
                    or order["sunlands_order_number"] or order["sunlands_pay_number"]):
                raise HTTPException(409, "life_order_needs_review")
            raise HTTPException(503, "life_order_access_denied")
        summary = details.get("responseSummary")
        message = summary.get("message") if isinstance(summary, dict) else None
        if order["report_id"] and details.get("failureStage") == "product":
            raise HTTPException(409, "life_order_product_changed")
        if (details.get("state") in {"UNKNOWN", "REJECTED"} and isinstance(message, str)
                and message.startswith("channelCode不正确:") and not details.get("orderNumber") and not details.get("payNumber")):
            # Explain the saved channel failure without allowing a new order or rewriting old receipts.
            raise HTTPException(409, "life_order_channel_invalid")
        if details.get("state") == "REJECTED":
            raise HTTPException(409, "life_order_rejected")
        if (details.get("state") != "CREATED" or order["sunlands_gateway"] != details.get("gateway")
                or order["sunlands_order_number"] != details.get("orderNumber")
                or order["sunlands_pay_number"] != details.get("payNumber")):
            # An uncertain upstream result must be checked manually, never retried as a new order.
            raise HTTPException(409, "life_order_needs_review")
        wallet = self._sunlands_wallet(order, details) or {}
        paid = self.verified_sunlands_order(order)
        wallet_status = self.sunlands_wallet_status(order, details)
        if for_checkout and not paid and details.get("paymentStatus") == "EXPIRED":
            raise HTTPException(409, "life_order_expired")
        resume_url = None if paid or wallet.get("closedBankOrders") else self._wallet_redirect(wallet.get("redirectUrl"))
        if wallet_status.get("wallet_state") != "resume":
            resume_url = None
        view = {"reference": order["reference"], "amount": order["amount"], "currency": "THB",
                "order_only": True, "state": details["state"], "order_number": details["orderNumber"],
                "pay_number": details.get("payNumber"), "stu_id": details.get("stuId"), "item_no": details["itemNo"],
                "product_no": details["productNo"], "resume_url": resume_url, "paid": paid,
                **wallet_status}
        if order["report_id"] is not None:
            view["payment_state"] = "paid" if paid else (
                "unpaid" if self._unstarted_prepared_payment(details) else "pending"
            )
        if for_checkout:
            # The group cashier entry is only needed to obtain the upstream checkout signature.
            view["checkout_url"] = None if paid else _sunlands_checkout_url(details)
        return view

    def existing_sunlands(self, report_id, *, tarot_receipt_hash=None, for_checkout=False):
        if not self.order_only:
            raise HTTPException(409, "life_payment_unavailable")
        order = self.order_for(report_id, tarot_receipt_hash=tarot_receipt_hash)
        return self._existing_sunlands_view(order, for_checkout=for_checkout)

    def _existing_sunlands_view(self, order, *, for_checkout=False):
        if not order:
            return None
        details = json.loads(order["sunlands_order"])
        if (order["merchant"] != "sunlands:" + self.settings.sunlands_app_key
                or details.get("gateway") not in self._order_gateways):
            raise HTTPException(409, "life_payment_unavailable")
        if order["report_id"] is not None and details.get("state") == "NOT_SENT" and self.can_retry_sunlands_creation(order):
            return None
        return self._sunlands_view(order, for_checkout=for_checkout)

    def prepared_tarot_order(self, row):
        if not row or row["report_id"] is not None or not row["tarot_receipt_hash"] or row["provider_order"] is not None:
            return None
        details = json.loads(row["sunlands_order"])
        if (details.get("state") != "CREATED" or details.get("tarotPreparationOnly") is not True
                or details.get("paymentStatus") not in {"NOT_CHECKED", "PENDING"}
                or details.get("tarotWallet") is not None or details.get("associationConflict")
                or not row["sunlands_order_number"]):
            return None
        try:
            return self._existing_sunlands_view(row, for_checkout=True)
        except HTTPException as error:
            if error.detail != "life_order_needs_review":
                raise
            return None  # Leave uncertain associations to the ordinary recovery flow.

    @staticmethod
    def can_retry_sunlands_creation(order):
        details = json.loads(order["sunlands_order"])
        return details.get("state") in {"ACCESS_DENIED", "NOT_SENT"} and not (
            details.get("orderNumber") or details.get("payNumber")
            or order["sunlands_order_number"] or order["sunlands_pay_number"]
        )

    @staticmethod
    def _log_checkout_issue(stage, order, reason, *, status=None, method=None, level=logging.WARNING):
        number = _platform_number(order.get("order_number") or order.get("orderNumber")) or "-"
        reference = _platform_number(order.get("reference")) or "-"
        status = status if isinstance(status, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", status) else "unspecified"
        PAYMENT_LOG.log(level, "Sunlands checkout issue stage=%s reason=%s reference_last4=%s order_last4=%s status=%s method=%s",
                        stage, reason, reference[-4:], number[-4:], status, method if method in SUNLANDS_METHODS else "-")

    async def _sunlands_checkout_sign(self, order, language, *, gateway=None):
        location = order["checkout_url"]
        if not location:
            self._log_checkout_issue("signature", order, "signature_unavailable")
            raise HTTPException(503, "life_checkout_unavailable")
        # Follow only official redirects for the saved order to obtain its issued signature.
        started, retried, source = time.monotonic(), False, "unavailable"
        audit = SunlandsCall(order.get("reference"), "signature")
        try:
            async with asyncio.timeout(12), AsyncExitStack() as stack:
                client = gateway if gateway is not None else self._sunlands_worker_client
                for _ in range(4):
                    url = urlsplit(location)
                    endpoint = (url.netloc, url.path)
                    query = parse_qs(url.query, keep_blank_values=True)
                    if (url.scheme not in {"http", "https"} or "\\" in location
                            or any(char.isspace() or ord(char) < 32 for char in location)
                            or query.get("orderNumber") != [order["order_number"]]):
                        break
                    signs = query.get("sign", [])
                    if (endpoint in SUNLANDS_SIGNED_CHECKOUT and len(signs) == 1
                            and re.fullmatch(r"[A-Za-z0-9_+/=-]{1,256}", signs[0])):
                        source = "redirect" if audit.attempts else "embedded"
                        return signs[0]
                    if endpoint not in SUNLANDS_CHECKOUT_REDIRECTS:
                        break
                    if client is None:
                        client = await stack.enter_async_context(self.sunlands_gateway())
                    target = url._replace(scheme="https").geturl()
                    headers = {"Accept-Language": language}
                    # One retry across the whole redirect chain, within the original 12-second deadline.
                    while True:
                        request = client.build_request("HEAD", target, headers=headers, timeout=8,
                                                       extensions={"trace": audit.trace})
                        sent = time.monotonic()
                        try:
                            with audit.attempt(request) as attempt:
                                response = await client.send(request, follow_redirects=False)
                                attempt.response = response
                            break
                        except httpx.ReadTimeout:
                            self._log_gateway_phases(url.path, "ReadTimeout", sent, audit.phases)
                            if retried:
                                raise
                            retried = True
                    if not response.is_redirect or not response.headers.get("location"):
                        break
                    location = urljoin(location, response.headers["location"])
        except (httpx.HTTPError, TimeoutError, ValueError):
            pass
        finally:
            PAYMENT_LOG.info("Sunlands signature timing order_last4=%s source=%s requests=%s elapsed_ms=%s report=%s",
                             order["order_number"][-4:], source, audit.attempts, round((time.monotonic() - started) * 1000),
                             PAYMENT_REPORT.get())
        self._log_checkout_issue("signature", order, "signature_unavailable")
        raise HTTPException(503, "life_checkout_unavailable")

    async def _sunlands_checkout_post(self, path, form, language, error_code, *, gateway=None, audit=None, timeout=None):
        http_status = gateway_flag = business_code = error_type = None
        cause = None
        request_id = error_message = "-"
        payment_launch = path == SUNLANDS_PAY_SINGLE
        try:
            response = await self._sunlands_post(path, urlencode(form).encode(), "application/x-www-form-urlencoded",
                                                 language=language, gateway=gateway, audit=audit, timeout=timeout)
            http_status = response.status_code
            if payment_launch:
                for header in ("x-request-id", "x-kong-request-id", "x-correlation-id"):
                    value = response.headers.get(header, "")
                    if re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value):
                        request_id = value
                        break
            response.raise_for_status()
            envelope = response.json(parse_float=Decimal)
            raw_message = envelope.get("errorMsg") if isinstance(envelope, dict) else None
            if isinstance(envelope, dict) and "flag" in envelope:
                gateway_flag = envelope["flag"]
                envelope = envelope.get("data") if envelope["flag"] in (1, "1") else None
            if isinstance(envelope, dict):
                business_code = envelope.get("code")
                if business_code in (1, "1") and isinstance(envelope.get("data"), dict):
                    return envelope["data"]
                raw_message = envelope.get("errorMsg") or raw_message
            # Keep upstream text in local diagnostics and leave the browser response generic.
            if payment_launch and self.settings.app_env == "development":
                error_message = self._sunlands_checkout_error_message(raw_message, response, form)
        except (httpx.HTTPError, ValueError) as error:
            error_type = type(error).__name__
            cause = error
        flag, code = (str(v) if isinstance(v, (int, str)) and re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", str(v)) else "-"
                      for v in (gateway_flag, business_code))
        PAYMENT_LOG.warning("Sunlands checkout failed stage=%s reason=upstream_error endpoint=%s order_last4=%s method=%s http=%s flag=%s code=%s error=%s "
                            "request_id=%s error_msg=%s",
                            "wallet" if payment_launch else "quote", path.rsplit("/", 1)[-1],
                            form["orderNumber"][-4:], form.get("payMethodCode", "-"),
                            http_status, flag, code, error_type or "upstream_result", request_id, error_message)
        raise HTTPException(503, error_code) from cause

    async def _sunlands_checkout(self, order, language, *, device_type=None, gateway=None, prepared_sign=None):
        sign = prepared_sign or await self._sunlands_checkout_sign(order, language, gateway=gateway)
        form = {"orderNumber": order["order_number"], "termType": "mobile", "sign": sign}
        if device_type is not None:
            form["deviceType"] = device_type
        audit = SunlandsCall(order.get("reference"), "quote")
        try:
            data = await self._sunlands_checkout_post(SUNLANDS_LOAD_CHECKOUT, form, language, "life_checkout_unavailable",
                                                      gateway=gateway, audit=audit)
        except HTTPException as error:
            if prepared_sign is None or isinstance(error.__cause__, httpx.TransportError):
                raise
            # Refresh a rejected signature before retrying the read-only quote request.
            form["sign"] = await self._sunlands_checkout_sign(order, language, gateway=gateway)
            data = await self._sunlands_checkout_post(SUNLANDS_LOAD_CHECKOUT, form, language, "life_checkout_unavailable",
                                                      gateway=gateway, audit=audit)
        amount = Decimal(order["amount"]) / 100
        due = _sunlands_money(data.get("waitPaidAmount"))
        payment_status = data.get("paymentStatus")
        reason = next((reason for valid, reason in (
            (data.get("orderNumber") == order["order_number"], "order_mismatch"),
            (data.get("currency") == order["currency"], "currency_mismatch"),
            (_sunlands_money(data.get("totalAmount")) == amount, "total_mismatch"),
            (due in (0, amount), "due_mismatch"),
        ) if not valid), None)
        if reason:
            self._log_checkout_issue("quote", order, reason, status=payment_status)
            raise HTTPException(409, "life_checkout_unavailable")
        if due == 0:
            return form, [], True, payment_status
        banks = data.get("payBankList")
        if not isinstance(banks, list):
            self._log_checkout_issue("quote", order, "channels_missing", status=payment_status)
            raise HTTPException(503, "life_checkout_unavailable")
        # A method must be offered for the full outstanding balance on this order.
        accepted = set()
        for bank in banks:
            if not isinstance(bank, dict) or bank.get("payMethodCode") not in SUNLANDS_METHODS:
                continue
            minimum = _sunlands_money(bank.get("payMinLimitAmount", 0))
            maximum = _sunlands_money(bank.get("payMaxLimitAmount", amount))
            if minimum is not None and maximum is not None and minimum <= amount <= maximum:
                accepted.add(bank["payMethodCode"])
        return form, [method for method in SUNLANDS_METHODS if method in accepted], False, payment_status

    @staticmethod
    def _checkout_quote_key(order, language, device_type):
        return (order["reference"], order["order_number"], order["amount"], language, device_type)

    def sunlands_quote_expires_in(self, order, language, device_type):
        cached = self._checkout_quotes.get(self._checkout_quote_key(order, language, device_type))
        return max(0, cached[0] - time.monotonic()) if cached else 0

    async def prepare_sunlands_checkout(self, order, language, device_type, *, gateway=None, require_payable=False,
                                        quote_ttl=SUNLANDS_QUOTE_TTL) -> bool | None:
        """Return None when a Tarot quote requires authoritative settlement verification."""
        key = self._checkout_quote_key(order, language, device_type)
        cached = self._checkout_quotes.get(key)
        if cached and cached[0] > time.monotonic():
            return True
        quote = await self._sunlands_checkout(order, language, device_type=device_type, gateway=gateway)
        if require_payable and quote[2]:
            self._checkout_quotes.pop(key, None)
            self._log_checkout_issue("quote", order, "settlement_required", status=quote[3], level=logging.INFO)
            return None
        if require_payable and quote[3] == "CANCELLED":
            self._checkout_quotes.pop(key, None)
            self._log_checkout_issue("quote", order, "cancelled", status=quote[3])
            raise HTTPException(409, "life_checkout_unavailable")
        if quote[2] or not quote[1]:
            self._checkout_quotes.pop(key, None)
            if not quote[1]:
                self._log_checkout_issue("quote", order, "method_unavailable", status=quote[3])
            return False
        self._checkout_quotes.pop(key, None)
        if len(self._checkout_quotes) >= SUNLANDS_QUOTE_LIMIT:
            self._checkout_quotes.pop(next(iter(self._checkout_quotes)))
        self._checkout_quotes[key] = (time.monotonic() + quote_ttl, quote)
        return True

    @asynccontextmanager
    async def _checkout_connection(self, *, tarot=False):
        resources = ExitStack()
        slots = self.store.tarot_lock_slots if tarot else None

        def open_connection():
            db = resources.enter_context(self.store.tarot_lock_connection() if tarot else self.store.connect())
            # The transaction-scoped lock outlives separate commits for the attempt, link and settlement.
            db.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            return db

        # Queue before taking a worker thread so active checkouts can always return their connections.
        async with slots if slots is not None else nullcontext():
            try:
                db = await payment_db_call(open_connection)
                yield db
            finally:
                await payment_db_call(resources.close)

    @asynccontextmanager
    async def tarot_checkout_lock(self, request_hash):
        # An early payment click joins preparation before trying to launch the wallet.
        async with self._checkout_connection(tarot=True) as db:
            def try_lock():
                return db.execute(
                    "SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':' || %s, 0)) AS acquired",
                    ("tarot-checkout:" + request_hash,),
                ).fetchone()["acquired"]

            deadline = time.monotonic() + 75
            while not await payment_db_call(try_lock):
                if time.monotonic() >= deadline:
                    raise HTTPException(503, "life_checkout_start_busy")
                await asyncio.sleep(.2)
            yield db

    @staticmethod
    def _sunlands_wallet(order, details=None):
        if not order:
            return None
        if details is None:
            details = json.loads(order["sunlands_order"])
        if details.get("state") != "CREATED":
            return None
        if order["report_id"] is not None:
            wallet = details.get("tarotWallet")
            if isinstance(wallet, dict):
                return wallet
            # Only the creator writes an explicit null; reservations replace it before sending.
            if "tarotWallet" in details and wallet is None and details.get("tarotWalletHistory", []) == []:
                return None
            return {}  # Legacy, malformed or contradictory attempt history is check-only.
        # Keep the persisted field shared with existing Tarot orders.
        if "tarotWallet" in details:
            return details["tarotWallet"]
        # A legacy order without the prepare-only marker may already have a live wallet link.
        return None if details.get("tarotPreparationOnly") is True else {}

    @staticmethod
    def _unstarted_prepared_payment(details):
        return (details.get("tarotPreparationOnly") is True
                and "tarotWallet" in details and details["tarotWallet"] is None
                and "checkoutStartedAt" not in details)

    def mark_astrology_checkout_started(self, report_id):
        with self.store.connect() as db:
            db.execute("""
                UPDATE life_card_payments SET sunlands_order=jsonb_set(
                    sunlands_order::jsonb, '{checkoutStartedAt}', to_jsonb(%s::double precision)
                )::text
                WHERE report_id=%s AND merchant=%s AND provider_order IS NULL
                  AND sunlands_order::jsonb->>'gateway'=%s
                  AND sunlands_order::jsonb @> '{"tarotPreparationOnly":true,"tarotWallet":null}'::jsonb
                  AND NOT (sunlands_order::jsonb ? 'checkoutStartedAt')
            """, (time.time(), report_id, "sunlands:" + self.settings.sunlands_app_key,
                  self.settings.sunlands_base_url))

    @staticmethod
    def tarot_link_remaining(order):
        details = json.loads(order["sunlands_order"])
        wallet = details.get("tarotWallet") or {}
        # Older attempts have no start time. The order creation time is a conservative lower bound.
        started = wallet.get("startedAt", details.get("createdAt"))
        if not isinstance(started, (int, float)) or wallet.get("linkFailed"):
            return 0
        age = time.time() - started
        return TAROT_TRUEMONEY_TTL - age if 0 <= age < TAROT_TRUEMONEY_TTL else 0

    def sunlands_wallet_status(self, order, details=None):
        if not order:
            return {}
        if details is None:
            details = json.loads(order["sunlands_order"])
        if details.get("paymentStatus") == "EXPIRED":
            return {"wallet_state": "expired"} if order["report_id"] else {}
        wallet = self._sunlands_wallet(order, details)
        if wallet is None:
            return {}
        if wallet.get("closedBankOrders") is not None:
            return {"wallet_state": "retry"}
        method = wallet.get("method")
        can_resume = method in FATE_CHECKOUT_WALLETS and self._wallet_redirect(wallet.get("redirectUrl"))
        if can_resume:
            if order["tarot_receipt_hash"] and method == TAROT_TRUEMONEY and self.tarot_link_remaining(order) <= 2:
                can_resume = False
            if wallet.get("linkFailed"):
                can_resume = False
            checks = details.get("paymentChecks") or []
            if details.get("paymentStatus") == "CHECK_FAILED" and checks:
                can_resume = can_resume and checks[-1].get("errorCode") != "life_payment_verification_failed"
        state = {"wallet_state": "resume" if can_resume else "check_only"}
        if method in FATE_CHECKOUT_WALLETS:
            state["wallet_method"] = method
        return state

    @staticmethod
    def tarot_order_state(order):
        details = json.loads(order["sunlands_order"])
        state = details.get("state")
        if state == "CREATED":
            if details.get("paymentStatus") in {"CHECK_FAILED", "EXPIRED"}:
                return "review"
            return "prepared" if details.get("tarotPreparationOnly") else "pending"
        if state == "CREATING" and time.time() - details.get("attemptStartedAt", 0) < TAROT_CREATE_GRACE:
            return "creating"
        if state in {"ACCESS_DENIED", "NOT_SENT"} and not any((details.get("orderNumber"), details.get("payNumber"),
                                                                order["sunlands_order_number"], order["sunlands_pay_number"])):
            return "retryable"
        return "review"

    @staticmethod
    def _recoverable_sunlands_order(order, details, *, source=None):
        eligible = order["tarot_receipt_hash"] is not None or (order["report_id"] is not None and source == "checkout_recovery")
        return (eligible and details.get("state") == "UNKNOWN"
                and not details.get("associationConflict") and bool(order["sunlands_order_number"])
                and details.get("orderNumber") == order["sunlands_order_number"]
                and details.get("payNumber") == order["sunlands_pay_number"]
                and details.get("gateway") == order["sunlands_gateway"])

    async def recheck_tarot_order(self, order, *, source="poll"):
        details = json.loads(order["sunlands_order"])
        if ((order["provider_order"] is None or source == "admin") and order["sunlands_order_number"]
                and (details.get("state") == "CREATED" or self._recoverable_sunlands_order(order, details))):
            confirmed = await self.confirm_sunlands(order, source=source, return_paid_order=source == "poll")
            if isinstance(confirmed, dict):
                return confirmed
            return await payment_db_call(self.order_for, None, tarot_receipt_hash=order["tarot_receipt_hash"])
        return order

    def _reserve_sunlands_wallet(self, reference, method, previous_bank_orders, *, meta_purchase=None, archive_wallet=False,
                                 order_number=None, reading_language=None, tarot_truemoney=False, prefetch=False,
                                 bank_order_field="closedBankOrders", tarot=False):
        # Consume the checked bank records and commit the attempt before contacting the wallet.
        wallet = {"method": method}
        if tarot_truemoney:
            wallet["startedAt"] = time.time()
            if prefetch:
                wallet["prefetched"] = True
        if previous_bank_orders is not None:
            wallet["previousBankOrders"] = previous_bank_orders
        if meta_purchase is not None:
            wallet["metaPurchase"] = meta_purchase
        if reading_language is not None:
            wallet["readingLanguage"] = reading_language
        with self.store.tarot_checkout_connection() if tarot else self.store.connect() as db:
            return db.execute("""
                UPDATE life_card_payments SET sunlands_order=(jsonb_set(
                    sunlands_order::jsonb - 'tarotPreparationOnly', '{tarotWallet}', %s::jsonb
                ) || CASE WHEN %s THEN jsonb_build_object('tarotWalletHistory',
                    COALESCE(sunlands_order::jsonb->'tarotWalletHistory', '[]'::jsonb)
                    || jsonb_build_array(sunlands_order::jsonb->'tarotWallet')) ELSE '{}'::jsonb END)::text
                WHERE reference=%s AND provider_order IS NULL
                  AND (%s::text IS NULL OR sunlands_order_number=%s)
                  AND COALESCE(sunlands_order::jsonb->>'paymentStatus','') NOT IN ('CHECK_FAILED','EXPIRED','PAID')
                  AND (sunlands_order::jsonb->'tarotWallet'='null'::jsonb OR (
                      sunlands_order::jsonb->'tarotWallet' IS NULL
                      AND sunlands_order::jsonb->>'tarotPreparationOnly'='true'
                  ) OR sunlands_order::jsonb->'tarotWallet'->(%s::text)=%s::jsonb)
                RETURNING reference
            """, (json.dumps(wallet), archive_wallet, reference, order_number, order_number, bank_order_field,
                  json.dumps(previous_bank_orders))).fetchone() is not None

    def _save_sunlands_wallet_link(self, reference, method, target, *, tarot=False):
        with self.store.tarot_checkout_connection() if tarot else self.store.connect() as db:
            return db.execute("""
                UPDATE life_card_payments SET sunlands_order=jsonb_set(
                    sunlands_order::jsonb, '{tarotWallet,redirectUrl}', to_jsonb(%s::text)
                )::text
                WHERE reference=%s AND provider_order IS NULL
                  AND sunlands_order::jsonb->>'paymentStatus' IS DISTINCT FROM 'EXPIRED'
                  AND sunlands_order::jsonb->'tarotWallet'->>'method'=%s
                  AND sunlands_order::jsonb->'tarotWallet'->'closedBankOrders' IS NULL
                RETURNING reference
            """, (target, reference, method)).fetchone() is not None

    def _restore_unsent_wallet(self, reference, method, previous):
        # Only replace our untouched reservation, never a concurrently saved link or settlement.
        expected = {"method": method}
        if previous is not None:
            expected["previousBankOrders"] = previous["closedBankOrders"]
        with self.store.connect() as db:
            return db.execute("""
                UPDATE life_card_payments SET sunlands_order=jsonb_set(
                    sunlands_order::jsonb, '{tarotWallet}', %s::jsonb)::text
                WHERE reference=%s AND provider_order IS NULL AND report_id IS NOT NULL
                  AND sunlands_order::jsonb->>'paymentStatus' IS DISTINCT FROM 'EXPIRED'
                  AND sunlands_order::jsonb->'tarotWallet'=%s::jsonb
                RETURNING reference
            """, (json.dumps(previous), reference, json.dumps(expected))).fetchone() is not None

    def _clear_sunlands_wallet_retry(self, reference, closed_bank_orders, *, tarot=False):
        with self.store.tarot_checkout_connection() if tarot else self.store.connect() as db:
            db.execute("""
                UPDATE life_card_payments SET sunlands_order=(sunlands_order::jsonb #- '{tarotWallet,closedBankOrders}')::text
                WHERE reference=%s AND provider_order IS NULL
                  AND sunlands_order::jsonb->'tarotWallet'->'closedBankOrders'=%s::jsonb
            """, (reference, json.dumps(closed_bank_orders)))

    async def sunlands_methods(self, order_row, language, *, device_type=None):
        order = self._existing_sunlands_view(order_row, for_checkout=True)
        if order is None:
            raise HTTPException(409, "life_payment_required")
        _, methods, check_payment, _ = await self._sunlands_checkout(order, language, device_type=device_type)
        return {"methods": methods, "check_payment": check_payment}

    @property
    def h5_return_origin(self):
        page = self.settings.sunlands_h5_return_url
        return str(httpx.URL(page).copy_with(path="")) if page else None

    def report_return_url(self, report_id, language, origin):
        page = self.settings.sunlands_h5_return_url
        # The browser can reopen its report only on the origin that holds its report key.
        if not page or (origin is not None and origin != self.h5_return_origin):
            return None
        query = urlencode({"id": report_id, "lang": language.split("-", 1)[0], "payment_return": "1"})
        return f"{page}?{query}"

    async def _verify_tarot_wallet_switch(self, db, row, order, method, language, device_type, gateway):
        try:
            async with asyncio.timeout(TAROT_WALLET_SWITCH_TIMEOUT):
                if await self.confirm_sunlands(row, source="wallet_switch", gateway=gateway):
                    return None
                row = await payment_db_call(self._select_order, db, None, row["tarot_receipt_hash"])
                if self.verified_sunlands_order(row):
                    return None
                closed = (self._sunlands_wallet(row) or {}).get("closedBankOrders")
                if not closed:
                    raise HTTPException(409, "tarot_switch_old_trade_open")
                form, methods, settled, status = await self._sunlands_checkout(
                    order, language, device_type=device_type, gateway=gateway,
                )
                if settled or status != "CANCELLED":
                    await payment_db_call(self._clear_sunlands_wallet_retry, order["reference"], closed, tarot=True)
                # Recheck settlement against the same order before reserving the new wallet.
                if await self.confirm_sunlands(row, source="wallet_retry", gateway=gateway):
                    return None
                if settled:
                    raise HTTPException(503, "tarot_switch_status_unknown")
                if status != "CANCELLED":
                    raise HTTPException(409, "tarot_switch_old_trade_open")
                if method not in methods:
                    raise HTTPException(409, "tarot_switch_method_unavailable")
                return form, closed
        except TimeoutError as error:
            raise HTTPException(503, "tarot_switch_status_unknown") from error
        except HTTPException as error:
            if error.detail in {"tarot_switch_old_trade_open", "tarot_switch_method_unavailable", "tarot_switch_status_unknown"}:
                raise
            raise HTTPException(503, "tarot_switch_status_unknown") from error

    @staticmethod
    def _astrology_quote_reason(row, details, order, report_id, wallet, prepared, method):
        if wallet is not None:
            return "wallet_history"
        if (row["report_id"] != report_id or row["tarot_receipt_hash"] is not None
                or not _platform_number(order["order_number"]) or not order["checkout_url"]
                or details.get("associationConflict") or details.get("failureStage") or details.get("validationErrors")):
            return "order_unconfirmed"
        if (details.get("paymentStatus") != "NOT_CHECKED" or details.get("paymentChecks")
                or details.get("paidAt") or details.get("verifiedSubOrderNumber")):
            return "payment_checked"
        request = details.get("requestSummary") or {}
        receipt = details.get("responseSummary") or {}
        amount = Decimal(order["amount"]) / 100
        if (not isinstance(request, dict) or not isinstance(receipt, dict) or amount <= 0
                or _sunlands_money(request.get("totalAmount")) != amount
                or _sunlands_money(receipt.get("totalAmount")) != amount
                or receipt.get("currency") != "THB" or details.get("currency") != "THB"
                or receipt.get("orderStatus") != "UNPAID" or _sunlands_money(receipt.get("paidupAmount")) != 0):
            return "creation_receipt_mismatch"
        if prepared is None:
            return "no_valid_quote"
        if prepared[2] or prepared[3] in ("CANCELLED", "PAID", "UNKNOWN", "CHECK_FAILED"):
            return "quote_status"
        return "first_attempt" if method in prepared[1] else "method_unavailable"

    async def start_sunlands_payment(self, report_id, method, language, *, origin=None, tarot_receipt_hash=None,
                                     device_type=None, gateway=None, checkout=None, order_row=None, meta_purchase=None,
                                     resume_only=False, profile=None, request_started=None, reading_language=None, prefetch=False,
                                     checkout_db=None):
        if not self.order_only:
            raise HTTPException(409, "life_payment_unavailable")
        if method not in SUNLANDS_METHODS:
            raise HTTPException(409, "life_checkout_method_unavailable")
        tarot = tarot_receipt_hash is not None
        lock = nullcontext(checkout_db) if checkout_db is not None else (
            self._checkout_connection(tarot=True) if tarot else nullcontext()
        )
        lock_started = time.monotonic()
        async with lock as db:
            if db is not None:
                def try_lock():
                    return db.execute("SELECT pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS acquired",
                                      ("sunlands-pay:" + tarot_receipt_hash,)).fetchone()["acquired"]

                if not await payment_db_call(try_lock):
                    raise HTTPException(409, "life_checkout_start_busy")
                if profile is not None:
                    profile["wallet_lock_ms"] = elapsed_ms(lock_started)
            row = order_row
            if row is None:
                reading = time.monotonic()
                row = await payment_db_call(self.order_for, report_id, tarot_receipt_hash=tarot_receipt_hash, db=db)
                if profile is not None:
                    profile["order_read_ms"] = elapsed_ms(reading)
            if report_id is not None and row and row["report_id"] != report_id:
                raise HTTPException(409, "life_payment_unavailable")
            if self.local_test and row and not self.local_test.owns(row["sunlands_order_number"]):
                raise HTTPException(409, "local_test_order_unknown")
            if report_id is not None and checkout != "resume" and row and row["provider_order"] is None:
                if self._unstarted_prepared_payment(json.loads(row["sunlands_order"])):
                    await payment_db_call(self.mark_astrology_checkout_started, report_id)
            recovered = bool(report_id and checkout and row and self._recoverable_sunlands_order(
                row, json.loads(row["sunlands_order"]), source="checkout_recovery"))
            if recovered:
                if await self.confirm_sunlands(row, line_delivery=True, source="checkout_recovery", gateway=gateway):
                    return {"redirect_url": None, "paid": True}
                row = await payment_db_call(self.order_for, report_id, tarot_receipt_hash=tarot_receipt_hash, db=db)
            order = self._existing_sunlands_view(row, for_checkout=True)
            if order is None:
                raise HTTPException(409, "life_payment_required")
            if row["provider_order"] is not None:
                return {"redirect_url": None, "paid": order["paid"]} if checkout else {"redirect_url": None}
            wallet = self._sunlands_wallet(row)
            details = json.loads(row["sunlands_order"])
            recovering_preparation = checkout == "tarot_prepared"
            if recovering_preparation:
                if (not tarot_receipt_hash or method != TAROT_TRUEMONEY or not self.prepared_tarot_order(row)
                        or details.get("tarotWalletHistory")
                        or not 0 <= time.time() - details.get("createdAt", 0) < TAROT_UNPAID_ORDER_TTL):
                    raise HTTPException(409, "tarot_prepare_unavailable")
            missing_link = checkout == "tarot_missing_link"
            resuming = checkout == "tarot_resume" or missing_link
            if resuming and (not tarot_receipt_hash or method != TAROT_TRUEMONEY or not wallet
                             or wallet.get("method") != method):
                return {"redirect_url": None}
            first_prepared_attempt = details.get("tarotPreparationOnly")
            if prefetch and (not tarot_receipt_hash or method != TAROT_TRUEMONEY or not first_prepared_attempt or wallet is not None):
                return {"redirect_url": None}
            quote_key = self._checkout_quote_key(order, language, device_type)
            cached = self._checkout_quotes.get(quote_key)
            prepared = cached[1] if cached and cached[0] > time.monotonic() else None
            first_payment = False
            if report_id is not None:
                reason = self._astrology_quote_reason(row, details, order, report_id, wallet, prepared, method)
                first_payment = reason in {"first_attempt", "no_valid_quote", "method_unavailable"}
                if reason == "first_attempt" and checkout != "pay" and not details.get("tarotPreparationOnly"):
                    reason = "legacy_start"
                if reason == "no_valid_quote":
                    reason = "expired" if cached else "cache_miss"
                use_full_quote = reason == "first_attempt"
                if profile is not None:
                    profile.update(cache_present=cached is not None, cache_valid=prepared is not None, reason=reason)
            else:
                use_full_quote = bool(prepared and details.get("tarotPreparationOnly") and method in prepared[1])
            # Recovered payments have already been checked. A Tarot recovery keeps its original source.
            if checkout and not recovered and (checkout != "pay" or not first_payment):
                if await self.confirm_sunlands(row, line_delivery=not resuming, gateway=gateway,
                                               source=checkout if resuming or recovering_preparation else "poll"):
                    return {"redirect_url": None, "paid": True}
                row = await payment_db_call(self.order_for, report_id, tarot_receipt_hash=tarot_receipt_hash, db=db)
                order = self._existing_sunlands_view(row, for_checkout=True)
                if order is None:
                    raise HTTPException(409, "life_payment_required")
                if order["paid"]:
                    return {"redirect_url": None, "paid": True}
                wallet = self._sunlands_wallet(row)
                if recovering_preparation and not self.prepared_tarot_order(row):
                    raise HTTPException(409, "tarot_prepare_unavailable")
            bank_order_field = "closedBankOrders"
            if resuming:
                details = json.loads(row["sunlands_order"])
                checks = details.get("paymentChecks") or []
                if (not checks or not checks[-1].get("resumeUnpaid") or not wallet
                        or not 0 <= time.time() - details.get("createdAt", 0) < TAROT_UNPAID_ORDER_TTL):
                    return {"redirect_url": None}
                if missing_link:
                    if (wallet.get("redirectUrl") or not wallet.get("startedAt") or details.get("tarotWalletHistory")
                            or "unlinkedBankOrders" not in wallet):
                        return {"redirect_url": None}
                    bank_order_field = "unlinkedBankOrders"
                elif not self._wallet_redirect(wallet.get("redirectUrl")):
                    return {"redirect_url": None}
                elif wallet.get("failedBankOrders"):
                    bank_order_field = "failedBankOrders"
            renewing = bank_order_field != "closedBankOrders"
            closed_bank_orders = wallet.get(bank_order_field) if wallet else None
            if resuming and not renewing and (not wallet or closed_bank_orders or self.tarot_order_state(row) != "pending"):
                return {"redirect_url": None}
            switching_tarot = (tarot_receipt_hash is not None and wallet is not None
                               and (wallet.get("method") != method or bool(closed_bank_orders) or renewing))
            if wallet is not None and closed_bank_orders is None and not switching_tarot:
                wallet_method = wallet.get("method")
                can_resume = wallet_method == method or (checkout == "resume" and wallet_method in FATE_CHECKOUT_WALLETS)
                target = self._wallet_redirect(wallet.get("redirectUrl")) if can_resume else None
                if target and self.sunlands_wallet_status(row).get("wallet_state") != "resume":
                    target = None
                if checkout and not target:
                    return {"redirect_url": None, **self.sunlands_wallet_status(row)}
                if tarot_receipt_hash and target and self.tarot_order_state(row) == "review":
                    return {"redirect_url": target, "resumed_wallet": True}
                return {"redirect_url": target}
            if checkout == "resume" or resume_only:
                return {"redirect_url": None, "wallet_state": "retry"}
            started = time.monotonic()
            if renewing:
                form, methods, settled, status = await self._sunlands_checkout(
                    order, language, device_type=device_type, gateway=gateway,
                )
                payable = {"WAIT_FOR_PAYMENT"}
                if missing_link:
                    payable.update(("CREATED", "UNPAID"))
                if wallet.get("failedBankOrders"):
                    payable.add("CANCELLED")
                if settled or status not in payable or method not in methods:
                    return {"redirect_url": None}
                meta_purchase = None if self.settings.tarot_web_copy else wallet.get("metaPurchase")
                prefetch = bool(wallet.get("prefetched"))
                quote_source = checkout
            elif switching_tarot:
                verified = await self._verify_tarot_wallet_switch(db, row, order, method, language, device_type, gateway)
                if verified is None:
                    return {"redirect_url": None, "paid": True}
                form, closed_bank_orders = verified
                quote_source = "wallet_switch"
            elif use_full_quote:
                saved_form, methods, check_payment, payment_status = prepared
                form = saved_form.copy()
                quote_source = "prepared"
            else:
                prepared_sign = prepared[0]["sign"] if prepared else None
                quote_source = "saved_sign" if prepared_sign else "fresh"
                try:
                    form, methods, check_payment, payment_status = await self._sunlands_checkout(
                        order, language, device_type=device_type, gateway=gateway, prepared_sign=prepared_sign,
                    )
                finally:
                    if report_id is not None and profile is not None:
                        profile.update(quote_source=quote_source, quote_ms=elapsed_ms(started))
            if profile is not None:
                profile.update(quote_source=quote_source, quote_ms=elapsed_ms(started))
            if not switching_tarot:
                if wallet is None and not check_payment and (
                    payment_status == "CANCELLED" or (report_id is not None and payment_status in ("PAID", "UNKNOWN", "CHECK_FAILED"))
                ):
                    self._log_checkout_issue("quote", order, "cancelled" if payment_status == "CANCELLED" else "status_unconfirmed",
                                             method=method)
                    raise HTTPException(409, "life_checkout_unavailable")
                if closed_bank_orders is not None and (check_payment or payment_status != "CANCELLED"):
                    await payment_db_call(self._clear_sunlands_wallet_retry, order["reference"], closed_bank_orders, tarot=tarot)
                    return {"redirect_url": None}
                if check_payment:
                    if tarot_receipt_hash:
                        self._log_checkout_issue("quote", order, "settlement_required", status=payment_status, level=logging.INFO)
                        if not await self.confirm_sunlands(row, source="checkout_quote", gateway=gateway):
                            raise HTTPException(409, "life_payment_required")
                    return {"redirect_url": None}
                if method not in methods:
                    self._log_checkout_issue("quote", order, "method_unavailable", status=payment_status, method=method)
                    raise HTTPException(409, "life_checkout_method_unavailable")
                if closed_bank_orders is not None:
                    # Refresh the original bank transactions immediately before committing a new attempt.
                    try:
                        if await self.confirm_sunlands(row, source="wallet_retry", gateway=gateway,
                                                        line_delivery=bool(checkout and report_id)):
                            return {"redirect_url": None, "paid": True} if checkout else {"redirect_url": None}
                    except HTTPException:
                        return {"redirect_url": None}
            form.update(payMethodCode=method, payAmountInput=f"{Decimal(order['amount']) / 100:.2f}")
            if method in {"FM_PAYPAL", "FM_ANTOM_PIX"}:
                return_url = self.report_return_url(report_id, language, origin)
                if not return_url:
                    raise HTTPException(503, "life_checkout_return_unavailable")
                form["payBizContent"] = json.dumps({"versionCode": "NEW", "successRedirectUrl": return_url})
            reserving = time.monotonic()
            reserved = await payment_db_call(self._reserve_sunlands_wallet, order["reference"], method, closed_bank_orders,
                                             meta_purchase=meta_purchase, archive_wallet=switching_tarot, tarot=tarot,
                                             order_number=order["order_number"] if not tarot else None,
                                             tarot_truemoney=bool(tarot_receipt_hash and method == TAROT_TRUEMONEY),
                                             prefetch=prefetch, bank_order_field=bank_order_field,
                                             reading_language=wallet.get("readingLanguage") if wallet else reading_language)
            if profile is not None:
                profile["marker_ms"] = elapsed_ms(reserving)
            if not reserved:
                if switching_tarot:
                    raise HTTPException(409, "tarot_switch_status_unknown")
                return {"redirect_url": None}
            self._checkout_quotes.pop(quote_key, None)
            pay_started = time.monotonic()
            first_truemoney = bool(tarot_receipt_hash and method == TAROT_TRUEMONEY and wallet is None)
            if profile is not None:
                profile["before_pay_ms"] = elapsed_ms(request_started)
            try:
                audit = SunlandsCall(order["reference"], "wallet")
                for attempt in (1, 2):
                    try:
                        data = await self._sunlands_checkout_post(
                            SUNLANDS_PAY_SINGLE, form, language, "life_checkout_start_failed",
                            gateway=gateway, audit=audit, timeout=ASTROLOGY_WRITE_TIMEOUT if report_id else None,
                        )
                        break
                    except HTTPException as error:
                        if not report_id or not isinstance(error.__cause__, SUNLANDS_BEFORE_SEND):
                            raise
                        if attempt == 2:
                            restored = await payment_db_call(self._restore_unsent_wallet, order["reference"], method, wallet)
                            if restored:
                                raise HTTPException(503, "life_order_not_sent") from error
                            raise
            except HTTPException as error:
                cause = error.__cause__
                if first_truemoney and (isinstance(cause, (httpx.TransportError, ValueError))
                                        or isinstance(cause, httpx.HTTPStatusError) and cause.response.status_code >= 500):
                    return {"redirect_url": None, "missing_link": True}
                raise
            finally:
                if profile is not None:
                    profile["pay_ms"] = elapsed_ms(pay_started)
            if (data.get("orderNumber", order["order_number"]) != order["order_number"]
                    or data.get("payMethodCode", data.get("payMthodCode", method)) != method):
                self._log_checkout_issue("wallet", order, "response_mismatch", method=method)
                raise HTTPException(503, "life_checkout_start_failed")
            if data.get("actionType") == "RELOAD":
                self._log_checkout_issue("wallet", order, "reload_required", method=method, level=logging.INFO)
                return {"redirect_url": None}
            if data.get("actionType") == "REDIRECT":
                redirect_method = data.get("redirectMethod") or "get"
                target = self._wallet_redirect(data.get("payUrl"))
                if renewing and target and wallet.get("redirectUrl"):
                    old = wallet["redirectUrl"]
                    old_code = parse_qs(urlsplit(old).query).get("codeValue")
                    if target == old or (old_code and parse_qs(urlsplit(target).query).get("codeValue") == old_code):
                        return {"redirect_url": None}
                # Use only the selected channel's navigable link.
                if (target and target != data.get("cashierUrl")
                        and isinstance(redirect_method, str) and redirect_method.lower() == "get"):
                    saving = time.monotonic()
                    saved = await payment_db_call(self._save_sunlands_wallet_link, order["reference"], method, target,
                                                  tarot=tarot)
                    if profile is not None:
                        profile["save_link_ms"] = elapsed_ms(saving)
                    if not saved:
                        return {"redirect_url": None}
                    host = urlsplit(target).hostname
                    action = "-"
                    if method == "FM_PAYPAL" and (host == "paypal.com" or host.endswith(".paypal.com")):
                        value = parse_qs(urlsplit(target).query).get("useraction", [""])[0].upper()
                        action = value if value in {"CONTINUE", "COMMIT", "PAY_NOW"} else "unspecified"
                    PAYMENT_LOG.info("Sunlands paySingle method=%s redirect_host=%s order_last4=%s wallet_action=%s",
                                     method, host, order["order_number"][-4:], action)
                    PAYMENT_LOG.info("Sunlands wallet timing product=%s reference_last4=%s quote_source=%s before_pay_ms=%s pay_ms=%s",
                                     "tarot" if tarot_receipt_hash else "astrology", order["reference"][-4:], quote_source,
                                     round((pay_started - started) * 1000), round((time.monotonic() - pay_started) * 1000))
                    return {"redirect_url": target}
                PAYMENT_LOG.info("Sunlands paySingle method=%s has no direct channel link", method)
                self._log_checkout_issue("wallet", order, "link_missing", method=method)
                if first_truemoney and not data.get("payUrl"):
                    return {"redirect_url": None, "missing_link": True}
                raise HTTPException(503, "life_checkout_channel_link_missing")
            self._log_checkout_issue("wallet", order, "invalid_action", method=method)
            raise HTTPException(503, "life_checkout_start_failed")

    def _reserve_tarot_order(self, db, network, prepare_only):
        s = self.settings
        minute, day = s.life_requests_per_minute, s.fortune_network_per_day
        payment_scopes = [] if prepare_only else ["tarot:checkout:" + network]
        limits = {}
        if s.tarot_prepare_enabled:
            total = s.tarot_gateway_orders_per_minute
            limits = {"tarot:gateway:total": (total, total * 1440), "tarot:checkout-total:" + network: (minute, day)}
            if prepare_only:
                # Reserve at least 40% for explicit checkout. Per-network limits stay independent.
                prepare_limit = total * 60 // 100
                limits.update({"tarot:gateway:prepare": (prepare_limit, prepare_limit * 1440),
                               "tarot:prepare:" + network: (minute // 2, day // 2)})
        if not self.store.reserve_roxy(payment_scopes, minute, day, db=db, limits=limits):
            raise HTTPException(429, "tarot_prepare_limited" if prepare_only else "too_many_requests")

    async def create_sunlands(self, report_id, network, mobile=None, nation_code=None, *, visit_id=None, return_url=None,
                              tarot_receipt_hash=None, gateway=None, prepare_only=False, defer_visit_attribution=False,
                              pending_draw=None, mira_chat_limit=None, mira_visit=None):
        if not self.order_only or not self.sunlands_ready:
            raise HTTPException(503, "life_order_configuration_required")
        s = self.settings
        mobile = s.sunlands_order_mobile if mobile is None else mobile
        nation_code = s.sunlands_order_nation_code if nation_code is None else nation_code
        mobile = re.sub(r"[ \t()-]", "", mobile.strip())
        nation_code = nation_code.strip().removeprefix("+")
        if (not re.fullmatch(r"[0-9]{6,14}", mobile)
                or not re.fullmatch(r"[1-9][0-9]{0,2}", nation_code)
                or len(nation_code + mobile) > 15):
            raise HTTPException(422, "life_order_phone_invalid")
        merchant = "sunlands:" + s.sunlands_app_key
        if not tarot_receipt_hash:
            item_no, product_no = s.sunlands_item_no, s.sunlands_product_no
            item_title, new_amount = s.sunlands_item_title, SUNLANDS_AMOUNT
            if (not re.fullmatch(r"[0-9]{1,32}", item_no) or not re.fullmatch(r"[0-9]{1,32}", product_no)
                    or not item_title.strip() or new_amount <= 0):
                PAYMENT_LOG.error("Sunlands product configuration invalid site=astrology")
                raise HTTPException(503, "life_order_configuration_required")
        elif mira_chat_limit is not None and not s.tarot_web_copy:
            item_no, product_no, item_title, new_amount = self.merchant_tarot_product
        else:
            item_no, product_no = self.tarot_item_no, self.tarot_product_no
            item_title, new_amount = self.tarot_item_title, self.tarot_amount
        details = {"state": "CREATING", "createdAt": time.time(), "gateway": s.sunlands_base_url,
                   "endpoint": SUNLANDS_CREATE_ORDER,
                   "itemNo": item_no, "productNo": product_no,
                   "nationCode": nation_code, "mobileLast4": mobile[-4:],
                   "provinceId": s.sunlands_province_id,
                   "currency": "THB", "paymentStatus": "NOT_CHECKED",
                   "attemptCount": 1, "attemptStartedAt": time.time(), "attempts": []}
        if prepare_only:
            details["tarotPreparationOnly"] = True
        if report_id is not None:
            details["delivery"] = "line"
        if tarot_receipt_hash or report_id is not None:
            details["tarotWallet"] = None
        if mira_chat_limit is not None:
            details["miraChatLimit"] = mira_chat_limit
            if mira_visit:
                details["miraVisit"] = mira_visit
        elif tarot_receipt_hash:
            details["tarotProduct"] = self.tarot_product
        reservation = asyncio.create_task(asyncio.to_thread(
            self._reserve_sunlands_creation, report_id, tarot_receipt_hash, network, merchant,
            new_amount, details, prepare_only, return_url, visit_id, defer_visit_attribution=defer_visit_attribution,
            pending_draw=pending_draw))
        try:
            reference, order_amount, existing = await asyncio.shield(reservation)
        except asyncio.CancelledError:
            reference, _, existing = await reservation
            if existing is None:
                # The reservation completed before any gateway request was sent.
                details.update(state="NOT_SENT",
                               failureStage="transport", errorType="CancelledError", updatedAt=time.time())
                await asyncio.to_thread(self._finish_sunlands_creation, reference, merchant, details,
                                        report_id, tarot_receipt_hash)
            raise
        if existing is not None:
            return existing
        expected_amount = Decimal(order_amount) / 100
        amount_text = f"{expected_amount:.2f}"
        # Use the phone-order contract; overseas enum values were documented only for the old endpoint.
        form = {"orderType": "NORMAL", "termType": "mobile",
                "nationCode": nation_code, "mobile": mobile,
                "itemNo": item_no, "itemTitle": item_title,
                "itemPrice": amount_text, "totalAmount": amount_text, "provinceId": s.sunlands_province_id,
                "deposit": "0.00", "depositAmount": "0.00"}
        # Omit the optional channel unless configured so the gateway supplies its documented default.
        if s.sunlands_channel_code:
            form["channelCode"] = s.sunlands_channel_code
        notify_uri = (s.tarot_sunlands_notify_uri if tarot_receipt_hash else "") or s.sunlands_merchant_notify_uri
        if notify_uri:
            form["merchantNotifyUrl"] = notify_uri
        if return_url:
            form["returnUrl"] = return_url
        details["requestSummary"] = {**form, "mobile": "***" + mobile[-4:]}
        if tarot_receipt_hash and return_url:
            details["requestSummary"]["returnUrl"] = urlsplit(return_url)._replace(fragment="").geturl()
        # Zero-deposit validation prevents the documented automatic use of an existing deposit.
        started = time.monotonic()
        cancelled = None
        try:
            body = urlencode(form).encode()
            audit = SunlandsCall(reference, "create")
            timeout = ASTROLOGY_WRITE_TIMEOUT if report_id else None
            if tarot_receipt_hash:
                timeout = TAROT_CREATE_ORDER_TIMEOUT
            try:
                response = await self._sunlands_post(SUNLANDS_CREATE_ORDER, body, "application/x-www-form-urlencoded",
                                                     gateway=gateway, audit=audit, timeout=timeout)
            except SUNLANDS_BEFORE_SEND as error:
                # No HTTP request was sent. Never replay a write or read timeout.
                details["beforeSendRetry"] = type(error).__name__
                response = await self._sunlands_post(SUNLANDS_CREATE_ORDER, body, "application/x-www-form-urlencoded",
                                                     gateway=gateway, audit=audit, timeout=timeout)
            details.update(httpStatus=response.status_code, responseBytes=len(response.content),
                           contentType=self._sunlands_diagnostic(response.headers.get("content-type", ""), response, mobile=mobile),
                           responseHash=hashlib.sha256(response.content).hexdigest(),
                           requestDate=response.request.headers.get("x-date", ""))
            for header in ("x-request-id", "x-kong-request-id", "x-correlation-id"):
                if response.headers.get(header):
                    details["gatewayRequestId"] = self._sunlands_diagnostic(response.headers[header], response, mobile=mobile)
                    break
            envelope = None
            try:
                envelope = response.json(parse_float=Decimal)
                details["responseType"] = type(envelope).__name__
            except ValueError as error:
                details["parseErrorType"] = type(error).__name__
            # The gateway wraps phone-order details in data and reports its own result in flag.
            wrapped = isinstance(envelope, dict) and "data" in envelope
            result = envelope["data"] if wrapped else envelope
            if wrapped:
                details["responseDataType"] = type(result).__name__
            if isinstance(envelope, dict):
                # Keep a bounded, redacted receipt for reconciliation without exposing it to H5.
                summary = {**(result if isinstance(result, dict) else {}), **envelope}
                details["responseSummary"] = {
                    key: self._sunlands_diagnostic(summary[key], response, mobile=mobile)
                    for key in ("isSuccess", "flag", "code", "msg", "message", "errorMsg", "totalAmount", "currency",
                                "orderStatus", "paidupAmount")
                    if key in summary
                }
            if isinstance(result, dict):
                for key in ("orderNumber", "payNumber"):
                    if _platform_number(result.get(key)):
                        details[key] = result[key]
                if isinstance(result.get("payDirectUrl"), str):
                    details["payDirectUrl"] = result["payDirectUrl"]
                if re.fullmatch(r"[1-9][0-9]*", str(result.get("stuId", ""))):
                    details["stuId"] = str(result["stuId"])
            if not response.is_success:
                reason = envelope.get("message") if isinstance(envelope, dict) else None
                denied = (response.status_code in (401, 403) and isinstance(reason, str)
                          and reason in {"You cannot consume this service", "HMAC signature does not match",
                                         "HMAC signature cannot be verified"})
                details.update(state="ACCESS_DENIED" if denied else "UNKNOWN", failureStage="http")
            elif "parseErrorType" in details:
                details.update(state="UNKNOWN", failureStage="parse", errorType=details["parseErrorType"])
            elif isinstance(envelope, dict) and envelope.get("flag", None if wrapped else "1") != "1":
                details.update(state="UNKNOWN", failureStage="business")
            elif isinstance(result, dict) and result.get("isSuccess") is False:
                details.update(state="REJECTED", failureStage="business")
                details["errorMsg"] = details["responseSummary"].get("errorMsg", "")
            elif not isinstance(result, dict) or result.get("isSuccess") is not True:
                # A failed response must not be reported as a successful order missing stuId or order numbers.
                details.update(state="UNKNOWN", failureStage="business")
            else:
                lines = result.get("orderDetails")
                line = lines[0] if isinstance(lines, list) and len(lines) == 1 and isinstance(lines[0], dict) else {}
                checks = {"orderNumber": bool(details.get("orderNumber")),
                          # A created, unpaid phone order may not have a payment number yet.
                          "payNumber": result.get("payNumber") in (None, "") or bool(details.get("payNumber")),
                          "stuId": bool(details.get("stuId")),
                          "currency": result.get("currency", None if wrapped else "THB") == "THB", "orderDetails": bool(line),
                          "orderDetails.itemNo": line.get("itemNo") == item_no}
                for key, amount in (("totalAmount", result.get("totalAmount")), ("orderDetails.itemPrice", line.get("itemPrice"))):
                    try:
                        checks[key] = Decimal(str(amount)) == expected_amount
                    except InvalidOperation:
                        checks[key] = False
                errors = [key for key, valid in checks.items() if not valid]
                details["state"] = "UNKNOWN" if errors else "CREATED"
                if errors:
                    details.update(failureStage="validation", validationErrors=errors)
                if isinstance(lines, list):
                    details["subOrderNumbers"] = [line["subSerialNo"] for line in lines if isinstance(line, dict)
                                                  and _platform_number(line.get("subSerialNo"))]
        except httpx.HTTPError as error:
            not_sent = isinstance(error, SUNLANDS_BEFORE_SEND)
            details.update(state="NOT_SENT" if not_sent else "UNKNOWN", failureStage="transport", errorType=type(error).__name__)
        except asyncio.CancelledError as error:
            details.update(state="UNKNOWN", failureStage="transport", errorType="CancelledError")
            cancelled = error
        finally:
            details["elapsedMs"] = round((time.monotonic() - started) * 1000)
        if report_id and details.get("state") != "CREATED":
            summary = details.get("responseSummary", {})
            changed = any("商品信息变更" in str(summary.get(key, "")) for key in ("message", "msg", "errorMsg"))
            if changed and details.get("failureStage") == "business":
                details["failureStage"] = "product"
            if details.get("failureStage") == "product" or set(details.get("validationErrors", ())) & {
                "currency", "totalAmount", "orderDetails.itemNo", "orderDetails.itemPrice",
            }:
                PAYMENT_LOG.error("Sunlands product mismatch site=astrology order_last4=%s stage=%s",
                                  reference[-4:], details["failureStage"])
            if details.get("failureStage") == "transport":
                PAYMENT_LOG.warning("Sunlands creation site=astrology order_last4=%s state=%s error=%s retried=%s",
                                    reference[-4:], details["state"], details["errorType"], "beforeSendRetry" in details)
        details["updatedAt"] = time.time()
        saved_order = await asyncio.to_thread(self._finish_sunlands_creation, reference, merchant, details,
                                              report_id, tarot_receipt_hash)
        if cancelled is not None:
            raise cancelled
        return self._sunlands_view(saved_order, for_checkout=prepare_only)

    def _reserve_sunlands_creation(self, report_id, tarot_receipt_hash, network, merchant, new_amount, details,
                                   prepare_only, return_url, visit_id, *, defer_visit_attribution, pending_draw=None):
        s = self.settings
        connection = self.store.tarot_checkout_connection if tarot_receipt_hash is not None else self.store.connect
        with connection() as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            self._lock_sunlands_key(db, "create", report_id, tarot_receipt_hash)
            order = self._select_order(db, report_id, tarot_receipt_hash, for_update=True)
            order_amount = order["amount"] if order else new_amount
            if order:
                saved = json.loads(order["sunlands_order"])
                if order["merchant"] != merchant or saved.get("gateway") not in self._order_gateways:
                    raise HTTPException(409, "life_payment_unavailable")
                if tarot_receipt_hash and self.tarot_order_state(order) == "creating":
                    raise HTTPException(409, "life_checkout_start_busy")
                if not self.can_retry_sunlands_creation(order):
                    return order["reference"], order_amount, self._sunlands_view(order, for_checkout=prepare_only)
            if (tarot_receipt_hash or s.sunlands_payment_required or s.sunlands_h5_return_url) and not return_url:
                raise HTTPException(503, "life_checkout_return_unavailable")
            if tarot_receipt_hash and (order is None or s.tarot_prepare_enabled):
                self._reserve_tarot_order(db, network, prepare_only)
            if pending_draw and order is None:
                # Reserve the draw and its order together, only after admission to the gateway.
                if not (tarot_receipt_hash and prepare_only and db.execute("""
                    INSERT INTO tarot_receipts(request_hash, report_id, pending_draw_hash, question, spread_id, language, cards)
                    VALUES (%s, %s, %s, '', '', %s, '[]') ON CONFLICT DO NOTHING RETURNING request_hash
                """, (tarot_receipt_hash, *pending_draw)).fetchone()):
                    raise HTTPException(409, "tarot_receipt_conflict")
            if order:
                reference = order["reference"]
                details["createdAt"] = saved.get("createdAt", details["createdAt"])
                details["attemptCount"] = saved.get("attemptCount", 1) + 1
                details["attempts"] = saved.get("attempts") or [self._sunlands_attempt(saved)]
                if "miraVisit" in saved:
                    details["miraVisit"] = saved["miraVisit"]
                if saved.get("pendingLandingVisitId"):
                    details["pendingLandingVisitId"] = saved["pendingLandingVisitId"]
                if report_id is not None and "checkoutStartedAt" in saved:
                    details["checkoutStartedAt"] = saved["checkoutStartedAt"]
                claimed = db.execute("""
                    UPDATE life_card_payments SET sunlands_order=%s
                    WHERE reference=%s AND provider_order IS NULL AND sunlands_order=%s
                    RETURNING reference
                """, (json.dumps(details), reference, order["sunlands_order"])).fetchone()
                if claimed:
                    return reference, order_amount, None
            else:
                if defer_visit_attribution and visit_id:
                    try:
                        details["pendingLandingVisitId"] = str(UUID(visit_id))
                    except ValueError:
                        pass
                try:
                    reference = self._insert_order(
                        db, None, report_id, network, merchant, order_amount,
                        details=details, visit_id=None if defer_visit_attribution else visit_id,
                        tarot_receipt_hash=tarot_receipt_hash,
                    )
                except psycopg.errors.ForeignKeyViolation as error:
                    if report_id is not None and error.diag.constraint_name == "life_card_payments_report_id_fkey":
                        raise HTTPException(404, "life_report_not_found") from error
                    raise
                if reference is not None:
                    return reference, order_amount, None
            # Only the request that inserted or claimed this order calls the gateway to create it.
            order = self._select_order(db, report_id, tarot_receipt_hash)
            existing = self._existing_sunlands_view(order, for_checkout=prepare_only)
            if existing is None:
                raise HTTPException(409, "life_checkout_start_busy")
            return order["reference"], order["amount"], existing

    def _finish_sunlands_creation(self, reference, merchant, details, report_id, tarot_receipt_hash):
        connection = self.store.tarot_checkout_connection if tarot_receipt_hash is not None else self.store.connect
        with connection() as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            current = self._select_order(db, report_id, tarot_receipt_hash, for_update=True)
            if (not current or current["reference"] != reference or current["merchant"] != merchant
                    or current["provider_order"] is not None):
                raise HTTPException(409, "life_order_needs_review")
            reserved = json.loads(current["sunlands_order"])
            if reserved.get("state") != "CREATING" or reserved.get("attemptStartedAt") != details["attemptStartedAt"]:
                raise HTTPException(409, "life_order_needs_review")
            return self._save_sunlands(db, reference, merchant, details, record_attempt=True)

    def from_sunlands_number(self, number, *, tarot_only=False):
        if tarot_only or self.tarot_only:
            query = ("SELECT p.* FROM life_card_payments p "
                     "WHERE p.tarot_receipt_hash IS NOT NULL AND p.report_id IS NULL AND ")
        else:
            query = ("SELECT p.*,r.owner FROM life_card_payments p "
                     "LEFT JOIN life_reports r ON r.id=p.report_id WHERE ")
            if self.astrology_only:
                query += "p.report_id IS NOT NULL AND p.tarot_receipt_hash IS NULL AND "
        with self.store.connect() as db:
            matches = db.execute(query + "p.sunlands_order_number=%s AND p.sunlands_gateway=ANY(%s) AND p.merchant=%s",
                                 (number, self._order_gateways, "sunlands:" + self.settings.sunlands_app_key)).fetchall()
            if len(matches) > 1:
                raise HTTPException(409, "life_order_needs_review")
            return matches[0] if matches else None

    def _claim_sunlands_reconciliation(self):
        now = time.time()
        with self.store.connect() as db:
            # Persist the next check before calling the gateway so workers share the same schedule.
            return db.execute("""
                WITH claimed AS (
                    SELECT reference, (sunlands_order::jsonb->>'createdAt')::double precision AS created,
                           COALESCE((sunlands_order::jsonb->>'tarotReconcileAfter')::double precision,
                                    (sunlands_order::jsonb->>'createdAt')::double precision + 45) AS next_check
                    FROM life_card_payments
                    WHERE ((%s AND tarot_receipt_hash IS NOT NULL AND report_id IS NULL)
                        OR (%s AND report_id IS NOT NULL AND tarot_receipt_hash IS NULL)) AND provider_order IS NULL
                      AND sunlands_gateway=ANY(%s) AND merchant=%s AND sunlands_order_number IS NOT NULL
                      AND sunlands_order::jsonb->>'paymentStatus' IS DISTINCT FROM 'EXPIRED'
                      AND ((tarot_receipt_hash IS NOT NULL AND sunlands_order::jsonb->>'state'='UNKNOWN') OR (
                          sunlands_order::jsonb->>'state'='CREATED'
                          AND ((sunlands_order::jsonb->>'tarotPreparationOnly' IS DISTINCT FROM 'true'
                                AND sunlands_order::jsonb->'tarotWallet' IS DISTINCT FROM 'null'::jsonb)
                               OR (report_id IS NOT NULL AND sunlands_order::jsonb->'checkRetry' IS NOT NULL))
                      ))
                      AND (sunlands_order::jsonb->>'createdAt')::double precision >= %s
                      AND COALESCE((sunlands_order::jsonb->>'tarotReconcileAfter')::double precision,
                                   (sunlands_order::jsonb->>'createdAt')::double precision + 45) <= %s
                      -- A preview is not a click. Keep a fallback after expiry even if browser events were lost.
                      AND (sunlands_order::jsonb #>> '{tarotWallet,prefetched}' IS DISTINCT FROM 'true'
                          OR sunlands_order::jsonb->>'tarotHandoffAt' IS NOT NULL
                          OR sunlands_order::jsonb->>'paymentStatus'='CHECK_FAILED'
                          OR EXISTS (
                              SELECT 1 FROM tarot_receipts t JOIN tarot_activity a ON a.report_id=t.report_id
                              WHERE t.request_hash=life_card_payments.tarot_receipt_hash
                                AND a.event IN ('button:payment_open','wallet_navigation','wallet_returned',
                                                'mira:payment_submit','mira:wallet_navigation','mira:wallet_return')
                          )
                          OR ((sunlands_order::jsonb #>> '{tarotWallet,startedAt}')::double precision <= %s
                              AND COALESCE((sunlands_order::jsonb->>'tarotReconcileAfter')::double precision,0) <= %s))
                    ORDER BY next_check, reference LIMIT %s FOR UPDATE SKIP LOCKED
                )
                UPDATE life_card_payments p SET sunlands_order=jsonb_set(
                    p.sunlands_order::jsonb, '{tarotReconcileAfter}',
                    to_jsonb(%s::double precision + CASE WHEN claimed.created >= %s THEN 120 ELSE 1800 END)
                )::text FROM claimed WHERE p.reference=claimed.reference AND p.provider_order IS NULL
                RETURNING p.*
            """, (not self.astrology_only, not self.tarot_only, self._order_gateways, "sunlands:" + self.settings.sunlands_app_key,
                  now - TAROT_RECONCILIATION_WINDOW, now, now - TAROT_TRUEMONEY_TTL,
                  now - TAROT_IDLE_RECHECK_INTERVAL, TAROT_RECONCILIATION_BATCH, now, now - 3600)).fetchall()

    async def reconcile_sunlands_orders(self):
        orders = await asyncio.to_thread(self._claim_sunlands_reconciliation)
        results = await asyncio.gather(*(self.confirm_sunlands(
            order, source="reconciliation", line_delivery=order["report_id"] is not None,
        ) for order in orders),
                                       return_exceptions=True)
        for result in results:
            if isinstance(result, Exception):
                PAYMENT_LOG.warning("Sunlands payment reconciliation deferred: %s",
                                    result.detail if isinstance(result, HTTPException) else type(result).__name__)

    async def recover_sunlands_payments(self, stop):
        while not stop.is_set():
            try:
                await self.reconcile_sunlands_orders()
            except psycopg.Error:
                PAYMENT_LOG.exception("Sunlands payment reconciliation scan failed")
            try:
                await self.report_tarot_purchases()
            except psycopg.Error:
                PAYMENT_LOG.exception("Tarot purchase reporting scan failed")
            try:
                await asyncio.wait_for(stop.wait(), TAROT_RECONCILIATION_INTERVAL)
            except TimeoutError:
                pass

    def _claim_tarot_purchases(self):
        now = time.time()
        with self.store.connect() as db:
            # The order keeps the claim across workers while the Meta request runs outside the transaction.
            return db.execute("""
                WITH due AS (
                    SELECT reference FROM life_card_payments
                    WHERE tarot_receipt_hash IS NOT NULL AND sunlands_gateway=ANY(%s) AND merchant=%s
                      AND COALESCE(sunlands_order::jsonb->>'tarotProduct',
                            CASE WHEN amount=5900 AND sunlands_order::jsonb->>'miraChatLimit' IS NULL
                                 THEN 't59' END, 't32') <> 't59'
                      AND sunlands_order::jsonb #> '{tarotWallet,metaPurchase,userData}' IS NOT NULL
                      AND COALESCE((sunlands_order::jsonb #>> '{tarotWallet,metaPurchase,nextAttemptAt}')::double precision,0) <= %s
                      AND ((provider_order=sunlands_gateway || '/' || sunlands_order_number
                            AND sunlands_order::jsonb->>'paymentStatus'='PAID')
                           OR COALESCE((sunlands_order::jsonb->>'paidAt')::double precision,
                                       (sunlands_order::jsonb->>'createdAt')::double precision + %s) < %s)
                    ORDER BY reference LIMIT %s FOR UPDATE SKIP LOCKED
                )
                UPDATE life_card_payments p SET sunlands_order=jsonb_set(p.sunlands_order::jsonb,
                    '{tarotWallet,metaPurchase,nextAttemptAt}', to_jsonb(%s::double precision))::text
                FROM due WHERE p.reference=due.reference RETURNING p.*
            """, (self._order_gateways, "sunlands:" + self.settings.sunlands_app_key,
                  now, TAROT_RECONCILIATION_WINDOW, now - TAROT_PURCHASE_MAX_AGE,
                  TAROT_RECONCILIATION_BATCH, now + 60)).fetchall()

    def _deliver_tarot_purchase(self, order, token):
        details = json.loads(order["sunlands_order"])
        tracking = details["tarotWallet"]["metaPurchase"]
        purchase = self.tarot_purchase_event(order)
        if purchase and not send_meta_event(TAROT_PURCHASE_PIXEL_ID, token, {
            "event_name": "Purchase", "event_id": purchase["event_id"], "event_time": int(details["paidAt"]),
            "action_source": "website", "event_source_url": tracking["sourceUrl"], "user_data": tracking["userData"],
            "custom_data": {"currency": purchase["currency"], "value": purchase["value"]},
        }):
            return
        # Keep the browser's eligibility marker and discard delivery data on receipt or expiry.
        with self.store.connect() as db:
            db.execute("""
                UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb,
                    '{tarotWallet,metaPurchase}', '{}'::jsonb)::text
                WHERE reference=%s AND sunlands_order::jsonb #> '{tarotWallet,metaPurchase}'=%s::jsonb
                  AND (sunlands_order::jsonb->>'paidAt')::double precision IS NOT DISTINCT FROM %s::double precision
            """, (order["reference"], json.dumps(tracking), details.get("paidAt")))

    async def report_tarot_purchases(self):
        if self.astrology_only or self.settings.tarot_web_copy:
            return
        token = self.settings.tarot_unlock_meta_capi_access_token
        if token:
            orders = await asyncio.to_thread(self._claim_tarot_purchases)
            await asyncio.gather(*(asyncio.to_thread(self._deliver_tarot_purchase, order, token) for order in orders))

    def _failed_sunlands_bank_orders(self, order, line, pay, *, resume_truemoney=False):
        wallet = self._sunlands_wallet(order)
        method = wallet.get("method") if wallet else None
        amount = Decimal(order["amount"]) / 100
        attempts = pay.get("payDetails")
        if (method not in FATE_CHECKOUT_WALLETS
                or line.get("subOrderStatus") != "UNPAID" or pay.get("currency") != "THB"
                or _sunlands_money(pay.get("paidAmount")) != 0 or _sunlands_money(pay.get("totalAmount")) != amount
                or not isinstance(attempts, list)):
            return None
        if not attempts:
            # An explicit empty list still requires a cancelled cashier and a second identical check.
            if (order["report_id"] and method == TAROT_TRUEMONEY and not wallet.get("redirectUrl")
                    and "previousBankOrders" not in wallet):
                return []
            return None
        previous = set(wallet.get("previousBankOrders", ()))
        closed = set()
        current_count = 0
        for attempt in attempts:
            number = _platform_number(attempt.get("bankOrderNumber")) if isinstance(attempt, dict) else None
            if not number or number in closed or attempt.get("tradeStatus") != "fail":
                return None
            same_method = attempt.get("methodCode") == method and _sunlands_money(attempt.get("amount")) == amount
            if attempt.get("payStatus") != "CANCELLED" and not (
                resume_truemoney and method == TAROT_TRUEMONEY and same_method and attempt.get("payStatus") == "WAIT_FOR_CALLBACK"
            ):
                return None
            closed.add(number)
            if number not in previous:
                if resume_truemoney and not same_method:
                    return None
                if same_method:
                    current_count += 1
        if not current_count or (resume_truemoney and current_count != 1):
            return None
        return sorted(previous | closed)

    @staticmethod
    def _unlinked_truemoney_orders(pay, amount):
        # An unanswered first launch can already have a bank record. Keep it separate from the new link.
        attempts = pay.get("payDetails", [])
        if (pay.get("currency") != "THB" or _sunlands_money(pay.get("totalAmount")) != amount
                or not isinstance(attempts, list) or len(attempts) > 1):
            return None
        if not attempts:
            return []
        attempt = attempts[0]
        if (not isinstance(attempt, dict) or attempt.get("methodCode") != TAROT_TRUEMONEY
                or _sunlands_money(attempt.get("amount")) != amount
                or attempt.get("payStatus") != "WAIT_FOR_CALLBACK"
                or attempt.get("tradeStatus") not in (None, "", "pending")):
            return None
        number = _platform_number(attempt.get("bankOrderNumber"))
        return [number] if number else None

    @staticmethod
    def _settled_tarot_bank_orders(pay):
        attempts = pay.get("payDetails")
        if not isinstance(attempts, list):
            return set()
        return {number for attempt in attempts if isinstance(attempt, dict)
                and (number := _platform_number(attempt.get("bankOrderNumber")))
                and attempt.get("methodCode") in FATE_CHECKOUT_WALLETS
                and attempt.get("payStatus") == "PAYMENT_SUCCESS" and attempt.get("tradeStatus") == "success"}

    async def _query_sunlands_order(self, order, check, gateway):
        body = urlencode(check["requestSummary"]).encode()
        audit = SunlandsCall(order["reference"], check["source"])
        # Only the existing reconciliation worker backs off. Interactive checkout never sleeps.
        delays = SUNLANDS_QUERY_DELAYS if order["report_id"] and check["source"] == "reconciliation" else ()
        missing_link = order["tarot_receipt_hash"] is not None and check["source"] == "tarot_missing_link"
        if missing_link:
            delays = (0,)  # One additional read-only check before giving up on the original wallet.
        for attempt, delay in enumerate((0, *delays), 1):
            if delay:
                await asyncio.sleep(delay)
            try:
                # Bound the total wait for each read-only query, even on a stalled connection.
                async with asyncio.timeout(6 if order["report_id"] or (missing_link and attempt > 1) else None):
                    response = await self._sunlands_post(SUNLANDS_QUERY_ORDER, body,
                        "application/x-www-form-urlencoded", gateway=gateway, audit=audit)
                if response.status_code not in (502, 503, 504):
                    return response
                reason = f"HTTP_{response.status_code}"
            except (*SUNLANDS_QUERY_TRANSIENT, TimeoutError) as error:
                if not order["report_id"] and not missing_link:
                    raise
                reason = type(error).__name__
                if attempt > len(delays):
                    check.setdefault("queryErrors", []).append(reason)
                    raise
            check.setdefault("queryErrors", []).append(reason)
            if attempt > len(delays):
                return response

    async def confirm_sunlands(self, order, notification=None, *, line_delivery=False, source="poll", gateway=None,
                               return_paid_order=False):
        if not order:
            return False
        details = json.loads(order["sunlands_order"])
        if (not self.order_only or not self.settings.sunlands_app_secret
                or order["merchant"] != "sunlands:" + self.settings.sunlands_app_key
                or order["sunlands_gateway"] not in self._order_gateways):
            raise HTTPException(503, "life_payment_unavailable")
        if (notification is None and order["report_id"] is not None and details.get("state") == "NOT_SENT"
                and self.can_retry_sunlands_creation(order)):
            return False
        if not self._recoverable_sunlands_order(order, details, source=source):
            self._sunlands_view(order)
        number = order["sunlands_order_number"]
        is_tarot = order["tarot_receipt_hash"] is not None
        if details.get("paymentStatus") == "EXPIRED" and notification is None and source != "admin":
            return False
        amount = Decimal(order["amount"]) / 100
        provider_order = order["sunlands_gateway"] + "/" + number
        if notification is not None:
            expected = {"callBackType": "pay", "subOrderStatusCode": "PAID", "orderNumber": number,
                        "userId": details.get("stuId"), "itemNo": details["itemNo"]}
            if not is_tarot:
                expected["currency"] = "THB"
            try:
                valid = (all(notification.get(key) == value for key, value in expected.items())
                         and (is_tarot or Decimal(notification.get("amount", "")) == amount)
                         and notification.get("orderType") in {"NORMAL", "OVERSEAS_NORMAL"}
                         and bool(_platform_number(notification.get("subOrderNumber"))))
            except InvalidOperation:
                valid = False
            if not valid:
                raise HTTPException(409, "life_payment_verification_failed")
        wallet = self._sunlands_wallet(order)
        if details.get("paymentStatus") == "PAID" and order["provider_order"] == provider_order:
            if notification is not None and notification["subOrderNumber"] != details.get("verifiedSubOrderNumber"):
                raise HTTPException(409, "life_payment_verification_failed")
            if not (is_tarot and (
                source == "admin" or (notification is not None and (
                    (wallet or {}).get("previousBankOrders") or details.get("tarotWalletHistory")))
            )):
                return True

        form = {"orderSerialNos": json.dumps([number]), "orderContent": '["PAY","ITEM"]'}
        check = {"checkedAt": time.time(), "source": "callback" if notification is not None else source,
                 "endpoint": SUNLANDS_QUERY_ORDER, "requestSummary": form, "status": "CHECK_FAILED"}
        error_code = "life_payment_check_unavailable"
        paid = False
        closed_bank_orders = None
        failed_bank_orders = None
        unlinked_bank_orders = None
        failed_link = False
        expired = False
        settled_bank_orders = set()
        received = remaining = None
        try:
            response = await self._query_sunlands_order(order, check, gateway)
            check.update(httpStatus=response.status_code, responseHash=hashlib.sha256(response.content).hexdigest())
            if response.status_code in (401, 403):
                error_code = "life_payment_check_access_denied"
            response.raise_for_status()
            envelope = response.json(parse_float=Decimal)
            # Gateway envelopes and the documented retCode/data response are distinct levels.
            if isinstance(envelope, dict) and "flag" in envelope:
                if envelope["flag"] != "1":
                    raise ValueError("gateway_result")
                envelope = envelope.get("data")
            if not isinstance(envelope, dict) or envelope.get("retCode") != "0":
                raise ValueError("query_result")
            rows = envelope.get("data")
            if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
                raise ValueError("query_orders")
            result = rows[0]
            lines = result.get("orderDetails")
            line = lines[0] if isinstance(lines, list) and len(lines) == 1 and isinstance(lines[0], dict) else {}
            pay = line.get("payInfo") if isinstance(line.get("payInfo"), dict) else {}
            check["responseSummary"] = {key: self._sunlands_diagnostic(result[key], response)
                for key in ("orderSerialNo", "orderStatus", "stuId", "currency", "channelCode",
                            "totalAmount", "paidAmount", "unpaidAmount", "paymentDate", "revokedReason", "overdueDate") if key in result}
            check["subOrderNumber"] = _platform_number(line.get("subOrderSerialNo"))
            expected_channel = details.get("requestSummary", {}).get("channelCode") or self.settings.sunlands_app_key
            checks = {"orderSerialNo": result.get("orderSerialNo") == number,
                      "stuId": str(result.get("stuId")) == details.get("stuId"),
                      "channelCode": result.get("channelCode") == expected_channel,
                      "orderDetails": bool(line), "itemNo": line.get("itemNo") == details["itemNo"],
                      "subOrderNumber": bool(check["subOrderNumber"]),
                      "orderType": result.get("orderType") in {"NORMAL", "OVERSEAS_NORMAL"}}
            if details.get("subOrderNumbers"):
                checks["subOrderNumber"] = details["subOrderNumbers"] == [check["subOrderNumber"]]
            if notification is not None:
                checks["callback.subOrderNumber"] = notification["subOrderNumber"] == check["subOrderNumber"]
            order_status = result.get("orderStatus")
            expired = order_status == "REVOKED" and result.get("revokedReason") == "AUTO"
            if order_status == "PAID":
                checks["subOrderStatus"] = line.get("subOrderStatus") == "PAID"
            elif order_status != "UNPAID" and not expired:
                checks["orderStatus"] = False
            if is_tarot and order_status == "PAID":
                # For paid Tarot orders, amounts and currency are for the audit trail only.
                if all(checks.values()):
                    settled_bank_orders = self._settled_tarot_bank_orders(pay)
            else:
                checks["currency"] = result.get("currency") == details.get("currency") == "THB"
                received = _sunlands_money(result.get("paidAmount"))
                remaining = _sunlands_money(result.get("unpaidAmount"))
                checks["totalAmount"] = _sunlands_money(result.get("totalAmount")) == amount
                checks["item.totalAmount"] = _sunlands_money(line.get("totalAmount")) == amount
                checks["balance"] = received is not None and remaining is not None and received + remaining == amount
                if is_tarot and source == "tarot_prepared" and not expired:
                    # An unlaunched reservation may have no payInfo, but must have no bank attempt or partial payment.
                    checks["unpaidPreparation"] = (
                        order_status == line.get("subOrderStatus") == "UNPAID"
                        and received == 0 and remaining == amount
                        and (line.get("payInfo") in (None, {}) or (
                            _sunlands_money(pay.get("paidAmount")) == 0
                            and self._unlinked_truemoney_orders(pay, amount) == []
                        ))
                    )
                if expired:
                    trades = pay.get("payDetails", [])
                    checks["expiredUnpaid"] = (
                        received == 0 and remaining == amount and line.get("subOrderStatus") == "REVOKED"
                        and _sunlands_money(pay.get("paidAmount")) == 0 and pay.get("currency") == "THB"
                        and _sunlands_money(pay.get("totalAmount")) == amount
                        and isinstance(trades, list)
                        and all(isinstance(trade, dict) and trade.get("payStatus") != "PAYMENT_SUCCESS"
                                and trade.get("tradeStatus") != "success" for trade in trades)
                    )
                if order_status == "PAID":
                    checks["payCurrency"] = pay.get("currency") == "THB"
                    checks["paidAmount"] = received == amount and remaining == 0
                    for key in ("paidAmount", "totalAmount"):
                        checks["pay." + key] = _sunlands_money(pay.get(key)) == amount
            check["validationErrors"] = [key for key, valid in checks.items() if not valid]
            if check["validationErrors"]:
                error_code = "life_payment_verification_failed"
            else:
                paid = order_status == "PAID"
                check["status"] = "PAID" if paid else "EXPIRED" if expired else "PENDING"
                if not paid and not expired and received == 0 and remaining == amount and notification is None:
                    if wallet and wallet.get("method") == TAROT_TRUEMONEY:
                        # A failed channel link cannot be reused, even while the cashier awaits its callback.
                        attempts = pay.get("payDetails")
                        failed_link = isinstance(attempts, list) and any(
                            isinstance(attempt, dict) and attempt.get("methodCode") == TAROT_TRUEMONEY
                            and attempt.get("tradeStatus") == "fail"
                            and attempt.get("bankOrderNumber") not in wallet.get("previousBankOrders", ())
                            for attempt in attempts
                        )
                    if source in {"tarot_resume", "tarot_missing_link"} and is_tarot:
                        # A verified unpaid order can lack payInfo before the first link arrives.
                        no_pay_info = source == "tarot_missing_link" and line.get("payInfo") in (None, {})
                        check["resumeUnpaid"] = line.get("subOrderStatus") == "UNPAID" and (
                            no_pay_info or _sunlands_money(pay.get("paidAmount")) == 0
                        )
                        failed_bank_orders = self._failed_sunlands_bank_orders(order, line, pay, resume_truemoney=True)
                        if source == "tarot_missing_link" and check["resumeUnpaid"]:
                            unlinked_bank_orders = [] if no_pay_info else (
                                failed_bank_orders or self._unlinked_truemoney_orders(pay, amount)
                            )
                    else:
                        closed_bank_orders = self._failed_sunlands_bank_orders(
                            order, line, pay, resume_truemoney=not is_tarot and failed_link,
                        )
                    if closed_bank_orders is not None and closed_bank_orders != (wallet or {}).get("closedBankOrders"):
                        # A cancelled bank flow alone does not prove the cashier attempt has closed.
                        if source == "wallet_retry":
                            closed_bank_orders = None
                        else:
                            try:
                                checkout_order = self._sunlands_view(order, for_checkout=True)
                                _, methods, check_payment, status = await self._sunlands_checkout(
                                    checkout_order, "zh-CN", gateway=gateway,
                                )
                            except HTTPException:
                                closed_bank_orders = None
                            else:
                                if (status != "CANCELLED" or check_payment
                                        or not any(method in FATE_CHECKOUT_WALLETS for method in methods)):
                                    closed_bank_orders = None
        except (httpx.HTTPError, ValueError, TimeoutError) as error:
            check["errorType"] = type(error).__name__
            if not is_tarot and (isinstance(error, (*SUNLANDS_QUERY_TRANSIENT, TimeoutError))
                                 or check.get("httpStatus") in (502, 503, 504)):
                check["retryable"] = True
                PAYMENT_LOG.warning("Sunlands query deferred order_last4=%s source=%s attempts=%s",
                                    number[-4:], check["source"], check.get("queryErrors"))
        if check["status"] == "CHECK_FAILED":
            check["errorCode"] = error_code

        def save_check(paid, error_code):
            connection = self.store.tarot_status_connection if is_tarot else self.store.connect
            with connection() as db:
                current = db.execute("SELECT * FROM life_card_payments WHERE reference=%s FOR UPDATE",
                                     (order["reference"],)).fetchone()
                if not current or any(current[key] != order[key] for key in (
                        "report_id", "tarot_receipt_hash", "merchant", "amount", "sunlands_gateway", "sunlands_order_number",
                        "sunlands_pay_number")):
                    raise HTTPException(409, "life_payment_verification_failed")
                saved = json.loads(current["sunlands_order"])
                recovering = self._recoverable_sunlands_order(current, saved, source=source)
                if not recovering:
                    self._sunlands_view(current)
                already_paid = saved.get("paymentStatus") == "PAID" and current["provider_order"] == provider_order
                previously_settled = set(saved.get("tarotSettledBankOrders", ()))
                reported_settlement = bool(settled_bank_orders)
                settled_bank_orders.update(previously_settled)
                audit_changed = False
                duplicate_settlement = reported_settlement and len(settled_bank_orders) > 1
                if duplicate_settlement:
                    review = {"code": "duplicate_settlement", "bankOrderNumbers": sorted(settled_bank_orders)}
                    reported_amount = _sunlands_money(check["responseSummary"].get("paidAmount"))
                    if reported_amount is not None:
                        review["reportedPaidAmount"] = str(reported_amount)
                    previous = saved.get("tarotPaymentReview", {})
                    review = {**previous, **review}
                    if review != previous:
                        saved["tarotPaymentReview"] = {**review, "checkedAt": check["checkedAt"]}
                        audit_changed = True
                        PAYMENT_LOG.warning("Tarot possible duplicate settlement reference=%s", current["reference"])
                    paid = False
                    error_code = "life_payment_verification_failed"
                    check.update(status="CHECK_FAILED", errorCode=error_code, validationErrors=["duplicateSettlement"])
                if settled_bank_orders != previously_settled and (already_paid or paid):
                    saved["tarotSettledBankOrders"] = sorted(settled_bank_orders)
                    audit_changed = True
                if already_paid:
                    if audit_changed:
                        db.execute("UPDATE life_card_payments SET sunlands_order=%s WHERE reference=%s",
                                   (json.dumps(saved, ensure_ascii=False), order["reference"]))
                    if source == "admin" and check["status"] == "CHECK_FAILED" and not duplicate_settlement:
                        raise HTTPException(503 if error_code != "life_payment_verification_failed" else 409, error_code)
                    return True
                # An older pending check must not reopen a revoked order. A verified payment still wins.
                if not paid and saved.get("paymentStatus") == "EXPIRED":
                    if is_tarot and check["status"] == "CHECK_FAILED":
                        raise HTTPException(503 if error_code != "life_payment_verification_failed" else 409, error_code)
                    return False
                if not is_tarot and not paid:
                    prior = saved.get("paymentChecks") or []
                    if prior and prior[-1].get("checkedAt", 0) > check["checkedAt"] and check["status"] != "EXPIRED":
                        if saved.get("paymentStatus") == "PENDING" and not saved.get("checkRetry"):
                            return False
                        raise HTTPException(409, "life_payment_verification_failed")
                saved["paymentChecks"] = [*saved.get("paymentChecks", [])[-9:], check]
                if check.get("retryable"):
                    if source != "reconciliation" and not saved.get("checkRetry"):
                        saved["tarotReconcileAfter"] = time.time()
                    saved["checkRetry"] = True
                    if saved.get("paymentStatus") != "PENDING":
                        saved["paymentStatus"] = "CHECK_FAILED"
                else:
                    saved.pop("checkRetry", None)
                    saved["paymentStatus"] = check["status"]
                if check["status"] == "EXPIRED" and saved.get("tarotWallet"):
                    saved["tarotWallet"].pop("redirectUrl", None)
                    saved["tarotWallet"].pop("closedBankOrders", None)
                if check["status"] == "PENDING" and wallet and saved.get("tarotWallet") == wallet:
                    if unlinked_bank_orders is not None:
                        saved["tarotWallet"]["unlinkedBankOrders"] = unlinked_bank_orders
                    else:
                        saved["tarotWallet"].pop("unlinkedBankOrders", None)
                    if failed_link:
                        saved["tarotWallet"]["linkFailed"] = True
                    if failed_bank_orders:
                        saved["tarotWallet"]["failedBankOrders"] = failed_bank_orders
                    else:
                        saved["tarotWallet"].pop("failedBankOrders", None)
                    if closed_bank_orders is not None:
                        saved["tarotWallet"]["closedBankOrders"] = closed_bank_orders
                        if not is_tarot:
                            saved["tarotWallet"].pop("redirectUrl", None)
                    else:
                        saved["tarotWallet"].pop("closedBankOrders", None)
                if paid:
                    # A direct status check bypasses callback lookup, so reject ambiguous historical bindings here too.
                    conflict = db.execute(
                        "SELECT 1 FROM life_card_payments WHERE merchant=%s AND sunlands_gateway=ANY(%s) "
                        "AND sunlands_order_number=%s AND reference<>%s",
                        (order["merchant"], self._order_gateways, number, order["reference"]),
                    ).fetchone()
                    if conflict or not self._assign_receipt(db, order, provider_order):
                        paid = False
                        error_code = "life_payment_verification_failed"
                        check.update(status="CHECK_FAILED", errorCode=error_code, validationErrors=["providerOrderConflict"])
                        saved["paymentStatus"] = "CHECK_FAILED"
                    else:
                        saved["paidAt"] = time.time()
                        saved["verifiedSubOrderNumber"] = check["subOrderNumber"]
                        if order["report_id"] is not None:
                            if line_delivery:
                                saved["delivery"] = "line"
                            self._unlock_and_queue(db, order["report_id"])
                if recovering and (paid or (check["status"] == "PENDING" and received == 0 and _sunlands_checkout_url(saved))):
                    saved["state"] = "CREATED"
                # Only a newly verified Tarot payment can skip the poll's separate order lookup.
                return_row = return_paid_order and is_tarot and paid and check["status"] == "PAID"
                update = "UPDATE life_card_payments SET sunlands_order=%s WHERE reference=%s"
                cursor = db.execute(update + (" RETURNING *" if return_row else ""),
                                    (json.dumps(saved, ensure_ascii=False), order["reference"]))
                saved_order = cursor.fetchone() if return_row else None
            if check["status"] == "CHECK_FAILED":
                raise HTTPException(503 if error_code != "life_payment_verification_failed" else 409, error_code)
            return saved_order if saved_order is not None else paid

        if is_tarot:
            return await payment_db_call(save_check, paid, error_code)
        return save_check(paid, error_code)

    @staticmethod
    def _select_order(db, report_id, tarot_receipt_hash, *, for_update=False):
        query = "SELECT * FROM life_card_payments WHERE report_id=%s OR tarot_receipt_hash=%s"
        return db.execute(query + (" FOR UPDATE" if for_update else ""), (report_id, tarot_receipt_hash)).fetchone()

    def order_for(self, report_id, *, tarot_receipt_hash=None, db=None):
        if db is not None:
            return self._select_order(db, report_id, tarot_receipt_hash)
        connection = self.store.tarot_status_connection if tarot_receipt_hash is not None else self.store.connect
        with connection() as db:
            return self._select_order(db, report_id, tarot_receipt_hash)

    @staticmethod
    def verified_sunlands_order(order):
        return bool(order and order["sunlands_order_number"] and order["sunlands_gateway"]
                    and order["provider_order"] == f'{order["sunlands_gateway"]}/{order["sunlands_order_number"]}'
                    and json.loads(order["sunlands_order"]).get("paymentStatus") == "PAID")

    def tarot_purchase_event(self, order):
        if self.settings.tarot_web_copy or not order["tarot_receipt_hash"] or not self.verified_sunlands_order(order):
            return None
        details = json.loads(order["sunlands_order"])
        if details.get("tarotProduct") == "t59" or (
                "tarotProduct" not in details and order["amount"] == 5900 and "miraChatLimit" not in details):
            return None
        if ("metaPurchase" not in (details.get("tarotWallet") or {})
                or details.get("paidAt", 0) <= time.time() - TAROT_PURCHASE_MAX_AGE):
            return None
        event_key = f'tarot-purchase:{order["reference"]}:{order["tarot_receipt_hash"]}'
        return {"event_id": hashlib.sha256(event_key.encode()).hexdigest(),
                "currency": "THB", "value": order["amount"] / 100}

    def sync_sunlands_visit_attribution(self, report_id):
        # Attribute the original visit off the response path after the gateway issues a wallet link.
        try:
            with self.store.connect() as db:
                db.execute("""
                    UPDATE life_card_payments AS payment
                    SET landing_visit_id=visit.id, landing_source=visit.source, landing_campaign=visit.campaign,
                        landing_region=visit.region_code,
                        sunlands_order=(payment.sunlands_order::jsonb - 'pendingLandingVisitId')::text
                    FROM life_reports AS report, landing_visits AS visit
                    WHERE payment.report_id=%s AND report.id=payment.report_id AND payment.landing_visit_id IS NULL
                        AND visit.id=payment.sunlands_order::jsonb->>'pendingLandingVisitId' AND visit.owner=report.owner
                        AND visit.visited_at>=%s
                """, (report_id, time.time() - VISIT_RETENTION_SECONDS))
        except psycopg.Error:
            PAYMENT_LOG.info("Sunlands checkout visit attribution unavailable")

    def _insert_order(self, db, reference, report_id, network, merchant, amount, *, details=None, visit_id=None,
                      tarot_receipt_hash=None):
        visit = {}
        if visit_id:
            try:
                identifier = str(UUID(visit_id))
                with db.transaction():
                    visit = db.execute("""
                        SELECT v.id, v.source, v.campaign, v.region_code FROM landing_visits v
                        WHERE v.id=%s AND v.visited_at>=%s AND EXISTS (
                            SELECT 1 FROM life_reports r WHERE r.id=%s AND r.owner=v.owner
                        )
                    """, (identifier, time.time() - VISIT_RETENTION_SECONDS, report_id)).fetchone() or {}
            except (ValueError, psycopg.Error):
                # Optional attribution must not prevent building the order.
                pass
        inserted = db.execute("""
            WITH next_number AS (
                UPDATE life_simulated_payment_sequence SET number=number+1 WHERE %s::text IS NULL
                RETURNING lpad(number::text, greatest(12, length(number::text)), '0') AS reference
            )
            INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,sunlands_order,
                landing_visit_id,landing_source,landing_campaign,landing_region,tarot_receipt_hash)
            VALUES(COALESCE(%s, (SELECT reference FROM next_number)),%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT(report_id) DO NOTHING RETURNING reference
        """, (reference, reference, report_id, network, merchant, amount, json.dumps(details or {}),
              visit.get("id"), visit.get("source"), visit.get("campaign"), visit.get("region_code"),
              tarot_receipt_hash)).fetchone()
        return inserted["reference"] if inserted else None

    def _create_order(self, report_id, network, merchant, amount, *, visit_id=None):
        with self.store.connect() as db:
            reference = str(100000000000 + secrets.randbelow(900000000000))
            self._insert_order(db, reference, report_id, network, merchant, amount, visit_id=visit_id)
            order = db.execute("SELECT * FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
        if not order or order["merchant"] != merchant:
            raise HTTPException(409, "life_payment_unavailable")
        return order

    def create(self, report_id, network, language, *, visit_id=None):
        order = self._create_order(report_id, network, self.merchant, CARD_AMOUNT, visit_id=visit_id)
        return {"action": CHECKOUT_URL, "fields": {
            "merchantid": order["merchant"], "refno": order["reference"],
            "customeremail": "test@example.com", "productdetail": "FATE Online Reading Demo",
            "cc": "00", "lang": "TH" if language == "th" else "EN",
            "total": f"{Decimal(order['amount']) / 100:.2f}",
        }}

    def create_simulated(self, report_id, network, *, visit_id=None):
        with self.store.connect() as db:
            # Reserve the next number only when a report has no order yet.
            db.execute("LOCK TABLE life_card_payments IN SHARE ROW EXCLUSIVE MODE")
            order = db.execute("SELECT * FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
            if order is None:
                number = db.execute("UPDATE life_simulated_payment_sequence SET number=number+1 RETURNING number").fetchone()["number"]
                self._insert_order(db, f"{number:012d}", report_id, network, SIMULATED_MERCHANT,
                                   SIMULATED_AMOUNT, visit_id=visit_id)
                order = db.execute("SELECT * FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
        if order["merchant"] != SIMULATED_MERCHANT:
            raise HTTPException(409, "life_payment_unavailable")
        return {"reference": order["reference"], "amount": order["amount"], "currency": "THB"}

    def confirm_simulated(self, report_id, reference):
        order = self.order_for(report_id)
        if not order or order["merchant"] != SIMULATED_MERCHANT or order["reference"] != reference:
            raise HTTPException(409, "life_payment_required")
        return self._record_payment(order, reference)

    def from_reference(self, reference):
        with self.store.connect() as db:
            return db.execute("SELECT life_card_payments.*, life_reports.owner FROM life_card_payments "
                              "JOIN life_reports ON life_reports.id=life_card_payments.report_id "
                              "WHERE reference=%s AND merchant=%s", (reference, self.merchant)).fetchone()

    async def inquiry(self, reference):
        merchant_suffix = self.merchant[-5:]
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                response = await client.post(
                    INQUIRY_URL,
                    headers={"apikey": self.api_key, "merchantSecretKey": self.secret_key, "merchantID": merchant_suffix},
                    json={"merchantID": merchant_suffix, "orderNo": "X", "refno": reference, "productDetail": "QWERTY"},
                )
            response.raise_for_status()
            return response.json(parse_float=Decimal) if response.content.strip() else None
        except (httpx.HTTPError, ValueError) as error:
            raise HTTPException(503, "life_payment_unavailable") from error

    async def confirm(self, order):
        if not order or not self.enabled or order["merchant"] != self.merchant:
            return False
        if order["provider_order"]:
            return True
        result = await self.inquiry(order["reference"])
        if isinstance(result, list) and len(result) == 1:
            result = result[0]
        if not isinstance(result, dict) or result.get("Status") != "CP":
            return False
        provider_order = str(result.get("OrderNo") or "")
        try:
            amount = Decimal(str(result.get("Total")))
        except InvalidOperation:
            return False
        if (str(result.get("ReferenceNo")) != order["reference"] or
                str(result.get("MerchantID")) != order["merchant"] or
                str(result.get("CurrencyCode")).upper() not in {"00", "THB"} or
                str(result.get("CardType")).upper() not in {"V", "M", "A", "J", "C", "U"} or
                not amount.is_finite() or amount != Decimal(order["amount"]) / 100 or
                not re.fullmatch(r"[0-9]{1,32}", provider_order)):
            return False
        return self._record_payment(order, provider_order)

    def _record_payment(self, order, provider_order):
        # Share the same settlement boundary for verified card and demo orders.
        with self.store.connect() as db:
            db.execute("LOCK TABLE life_card_payments IN SHARE ROW EXCLUSIVE MODE")
            self._assign_receipt(db, order, provider_order)
            recorded = db.execute("SELECT provider_order FROM life_card_payments WHERE reference=%s",
                                  (order["reference"],)).fetchone()
            paid = recorded is not None and recorded["provider_order"] == provider_order
            if paid:
                self._unlock_and_queue(db, order["report_id"])
        return paid

    @staticmethod
    def _unlock_and_queue(db, report_id):
        db.execute(
            "UPDATE life_reports SET unlocked=1, "
            "full_state=CASE WHEN preview IS NOT NULL AND full_state='not_started' THEN 'queued' ELSE full_state END "
            "WHERE id=%s", (report_id,),
        )

    @staticmethod
    def _assign_receipt(db, order, provider_order):
        return db.execute(
            "UPDATE life_card_payments SET provider_order=%s WHERE reference=%s AND provider_order IS NULL "
            "AND NOT EXISTS (SELECT 1 FROM life_card_payments WHERE merchant=%s AND provider_order=%s)",
            (provider_order, order["reference"], order["merchant"], provider_order),
        ).rowcount == 1
