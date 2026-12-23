import asyncio
import base64
import hmac
import json
import logging
import mimetypes
import re
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager, nullcontext
from dataclasses import replace
from pathlib import Path
from datetime import datetime, timedelta
from ipaddress import ip_address, ip_network
from math import ceil
from zoneinfo import ZoneInfo

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from starlette.exceptions import HTTPException as StarletteHTTPException

from .bazi import calculate
from .config import Settings, TAROT_NOTIFY_PATH
from .i18n import LOCALES, MESSAGES, message, request_language
from .modules import MODULES
from .providers import ProviderError, ProviderRegistry, route_tools
from .schemas import AccountInput, BaziTestInput, ChatInput, CompanionInput, FortuneInput, FortuneNarrativeInput, H5AppLoginInput, LanguageInput, MemoryInput, ProfileInput, ThaiReadingInput
from .storage import Storage
from .companion_memory import CompanionMemory
from .companion_models import CompanionModels
from .fortune_reports import FortuneReports
from .fortune_calculations import FortuneCalculations
from .companion_context import compact_fortune, evidence, recalled_context, requested_periods, situation, preferences
from . import thai as thai_engine
from .roxy import RoxyBazi, RoxyError
from .bazi_testing import generate_bazi_test
from .bazi_reports import BaziReports
from .thai_readings import ThaiReports, generate_reading
from .life_card_payments import LifeCardPayments
from .life_reports import LifeReports, life_report_router, sunlands_notification
from .landing_features import LandingFeatures, landing_router, owner_for
from .tarot_analytics import ACTIVITY_PATH, PAYMENT_ACTIVITY, VISITOR_HEADER, VISITOR_PATTERN, tarot_activity_router
from .tarot_readings import TarotReadings, tarot_router
from .tarot_receipts import PAYMENT_PATH, tarot_receipt_router
from .western_app import NOTICE as WESTERN_NOTICE, WesternApp, WesternProfileInput, western_router
from .static_assets import LandingStaticFiles
from h5_admin.service import H5Admin, admin_page_router, admin_router

logger = logging.getLogger(__name__)
H5_LOGIN_CODE_CLEANUP_INTERVAL = 60
TAROT_ACTIVITY_NETWORK_LIMIT = 240
TAROT_POLL_NETWORK_LIMIT = 240


def tarot_activity_quota(body: bytearray) -> str:
    """Reserve independent visitor budgets for clicks and audit batches, never mixed traffic."""
    try:
        payload = json.loads(body)
    except (ValueError, RecursionError):
        return ACTIVITY_PATH
    items = payload.get("observations") if isinstance(payload, dict) else None
    if isinstance(items, list) and 1 <= len(items) <= 40 and isinstance(items[0], dict):
        event = items[0].get("event")
        if event in PAYMENT_ACTIVITY and all(isinstance(item, dict) and item.get("event") == event for item in items):
            return event
    return ACTIVITY_PATH


async def prune_h5_login_codes(store: Storage, stop: asyncio.Event):
    while not stop.is_set():
        try:
            await asyncio.to_thread(store.prune_h5_login_codes)
        except psycopg.Error:
            logger.exception("H5 login code cleanup failed")
        try:
            await asyncio.wait_for(stop.wait(), H5_LOGIN_CODE_CLEANUP_INTERVAL)
        except TimeoutError:
            pass


def event(name: str, data: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def create_app(settings: Settings | None = None):
    # Minimal Linux images may lack the MIME entries needed by web fonts and image decoders.
    for extension, kind in (('.otf', 'font/otf'), ('.ttf', 'font/ttf'), ('.woff2', 'font/woff2'), ('.webp', 'image/webp')):
        mimetypes.add_type(kind, extension)
    settings = settings or Settings.from_env()
    if settings.app_env not in ("development", "production"):
        raise RuntimeError("APP_ENV must be development or production")
    if settings.bazi_provider not in ("github", "roxy"):
        raise RuntimeError("BAZI_PROVIDER must be github or roxy")
    store, registry = Storage(settings.database_url), ProviderRegistry(settings)
    store.verify_schema()
    # A shared API can keep Tarot writes and background jobs on the original site database.
    tarot_store, tarot_settings = store, settings
    if settings.tarot_database_url:
        tarot_store = Storage(settings.tarot_database_url)
        tarot_store.verify_schema(tarot_only=True)
        tarot_settings = replace(settings, database_url=settings.tarot_database_url, tarot_database_url="")

    @asynccontextmanager
    async def lifespan(_app):
        extra_worker = tarot_payments.sunlands_worker() if tarot_store is not store else nullcontext()
        async with tarot_store.tarot_pools(), life_reports.card_payments.sunlands_worker(), extra_worker, tarot_readings.model_clients():
            stop = asyncio.Event()
            cleanup = asyncio.create_task(prune_h5_login_codes(store, stop))
            tarot_recovery = asyncio.create_task(tarot_readings.recover_checkout_jobs(stop)) if tarot_readings.enabled and not settings.tarot_local_payment_isolated else None
            formal_recovery = asyncio.create_task(tarot_readings.recover_formal_jobs(stop)) if tarot_readings.enabled and not settings.tarot_local_payment_isolated else None
            workers = []
            if settings.sunlands_order_only and settings.app_env == "production":
                if settings.h5_checkout_enabled or settings.sunlands_payment_required:
                    workers.append(life_reports.card_payments)
                if settings.tarot_checkout_enabled and tarot_payments not in workers:
                    workers.append(tarot_payments)
            reconciliations = [asyncio.create_task(payments.recover_sunlands_payments(stop)) for payments in workers]
            try:
                yield
            finally:
                stop.set()
                await cleanup
                await asyncio.gather(*reconciliations)
                if tarot_recovery is not None:
                    await tarot_recovery
                    await formal_recovery
                await tarot_readings.stop_checkout_jobs()

    app = FastAPI(title="Sabai API", version="0.1.0", lifespan=lifespan)
    models = CompanionModels(registry)
    roxy = RoxyBazi(settings, store)
    app.state.roxy = roxy
    def module_catalog():
        return [{**module, **({"method": "RoxyAPI / split-zi / li-chun / civil time", "calculation_version": "roxy-bazi-1"}
                             if module["id"] == "bazi" and settings.bazi_provider == "roxy" else
                             {"status": "ready" if roxy.enabled else "planned", "method": "Western tropical / Placidus / true node",
                              "calculation_version": "fate-western-tropical-placidus-1"} if module["id"] == "western_astrology" else {})} for module in MODULES]
    memory = CompanionMemory(store, settings.embeddings)
    app.state.memory = memory
    app.state.store, app.state.registry = store, registry
    app.state.companion_models = models
    busy: set[str] = set()
    account_slots = asyncio.Semaphore(2)
    thai_slots = asyncio.Semaphore(2)
    fortune_calculations = FortuneCalculations(thai_slots)
    model_slots = asyncio.Semaphore(settings.life_generation_concurrency)
    reports = FortuneReports(store, settings, model_slots)
    bazi_reports = BaziReports(store, settings, model_slots)
    thai_reports = ThaiReports(store, settings, model_slots)
    app.state.thai_reports = thai_reports
    app.state.bazi_reports = bazi_reports
    app.state.fortune_reports = reports
    life_reports = LifeReports(store, settings, model_slots, thai_slots, dispatch_jobs=not settings.tarot_local_payment_isolated)
    app.state.life_reports = life_reports
    app.include_router(life_report_router(life_reports))
    app.include_router(landing_router(LandingFeatures(store, settings, life_reports)))
    tarot_payments = (life_reports.card_payments if tarot_store is store else
                      LifeCardPayments(tarot_store, tarot_settings, tarot_only=True))
    app.state.tarot_payments = tarot_payments
    tarot_readings = TarotReadings(tarot_store, tarot_settings, model_slots)
    tarot_mode = tarot_payments.tarot_conversion_mode
    app.include_router(tarot_router(tarot_readings, mode_for_origin=tarot_mode))
    app.include_router(tarot_receipt_router(tarot_readings, tarot_payments))
    if settings.tarot_payment_test_mode:
        from .local_payment_test import local_wallet_router
        app.include_router(local_wallet_router(tarot_payments.local_test))
    app.include_router(tarot_activity_router(
        tarot_store, require_https=settings.app_env == "production",
        pixel_id=settings.tarot_meta_pixel_id, meta_access_token=settings.tarot_meta_capi_access_token,
        paid_product=tarot_payments.tarot_product,
        mode_for_origin=tarot_mode,
        internal_visitors=frozenset(settings.tarot_internal_visitor_hashes),
    ))
    app.state.h5_admin = H5Admin(store, settings, life_reports, tarot_readings=tarot_readings,
                                 tarot_payments=tarot_payments)

    @app.post(TAROT_NOTIFY_PATH)
    async def tarot_notify(request: Request):
        return await sunlands_notification(request, tarot_payments)

    natal_admin = None
    if settings.admin_natal_database_url:
        natal_store = Storage(settings.admin_natal_database_url)
        if not settings.admin_natal_host or natal_store.database_name == store.database_name:
            raise RuntimeError("The shared natal admin requires a separate database and an admin host")
        natal_settings = replace(
            settings, database_url=settings.admin_natal_database_url,
            tarot_database_url="", tarot_site="", admin_tarot_support_urls={},
            admin_tarot_line_database_url="", admin_tarot_t59_database_url="", admin_tarot_mira_database_url="",
            h5_checkout_enabled=False, sunlands_payment_required=False,
            sunlands_order_only=False, sunlands_app_secret="", tarot_checkout_enabled=False,
        )
        # The natal app's existing worker processes jobs queued by the shared admin.
        natal_reports = LifeReports(natal_store, natal_settings, model_slots, thai_slots, dispatch_jobs=False)
        natal_admin = H5Admin(natal_store, natal_settings, natal_reports)
    app.include_router(admin_router(app.state.h5_admin, natal_admin, natal_host=settings.admin_natal_host))
    app.include_router(admin_page_router())

    async def load_thai(user_id: str, current: dict):
        profile = current["profile"]
        key = thai_engine.fingerprint(profile)
        cached = store.thai_chart(user_id, key)
        if cached is not None:
            return {**cached, "profile_revision": current["revision"]}
        async with thai_slots:
            cached = store.thai_chart(user_id, key)
            if cached is not None:
                return {**cached, "profile_revision": current["revision"]}
            result = await asyncio.to_thread(thai_engine.natal, profile)
            result["profile_revision"] = current["revision"]
            return store.save_thai_chart(user_id, key, result)

    rates: dict[tuple[str, str], deque] = defaultdict(deque)
    tarot_rates: dict[tuple[str, str], deque] = defaultdict(deque)
    tarot_network_rates: dict[tuple[str, str], deque] = defaultdict(deque)
    poll_rates: dict[tuple[str, str], deque] = defaultdict(deque)

    def error_response(code: str, status: int, request: Request):
        request.state.failure_code = code
        language = request_language(request)
        return JSONResponse({"detail": message(code, language), "code": code}, status_code=status, headers={"Content-Language": LOCALES[language]})

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, error: StarletteHTTPException):
        return error_response(str(error.detail), error.status_code, request)

    @app.exception_handler(RoxyError)
    async def roxy_error(request: Request, error: RoxyError):
        status = (429 if error.code in ("roxy_quota", "roxy_local_limit") else
                  422 if error.code == "roxy_input_rejected" else 503)
        return error_response(error.code, status, request)

    @app.exception_handler(psycopg.OperationalError)
    async def database_error(request: Request, _error: psycopg.OperationalError):
        return error_response("database_unavailable", 503, request)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError):
        first = error.errors()[0]
        reason = str(first.get("ctx", {}).get("error", ""))
        field = str(first.get("loc", [""])[-1])
        code = (
            reason
            if reason in MESSAGES
            else {
                "username": "username_invalid",
                "password": "password_invalid",
                "birth_date": "birthdate_invalid",
                "birth_time": "birth_time_invalid",
                "timezone": "timezone_invalid",
                "message": "message_invalid",
                "content": "content_invalid",
                "language": "language_invalid",
            }.get(field, "validation_failed")
        )
        return error_response(code, 422, request)

    @app.middleware("http")
    async def boundaries(request: Request, call_next):
        started = time.monotonic()
        if request.url.path == "/api/tarot/readings":
            request.state.tarot_request_started = (started, time.time())
        h5_request = request.url.path in ("/api/life-reports", "/api/thai-locations") or request.url.path.startswith(("/api/life-reports/", "/api/landing/"))
        if request.url.path.startswith("/api/"):
            client_host = request.client.host if request.client else "unknown"
            tarot_telemetry = request.method == "POST" and request.url.path == ACTIVITY_PATH
            # Only passive status reads share a network allowance. Gateway checks retain their own limit.
            passive_poll = (request.method == "POST" and request.url.path == "/api/tarot/payment/status"
                            and not request.url.query)
            if tarot_telemetry or passive_poll:
                network = client_host
                try:
                    address = ip_address(client_host)
                    if address.version == 6:
                        network = str(ip_network((address, 64), strict=False))
                except ValueError:
                    pass
                for stale in [key for key, times in tarot_network_rates.items() if not times or times[-1] < started - 60]:
                    del tarot_network_rates[stale]
                network_key = (network, request.url.path)
                if len(tarot_network_rates) >= 2000 and network_key not in tarot_network_rates:
                    response = error_response("busy", 429, request)
                    response.headers["Retry-After"] = "60"
                    return response
                network_bucket = tarot_network_rates[network_key]
                while network_bucket and network_bucket[0] < started - 60:
                    network_bucket.popleft()
                if len(network_bucket) >= (TAROT_POLL_NETWORK_LIMIT if passive_poll else TAROT_ACTIVITY_NETWORK_LIMIT):
                    response = error_response("too_many_requests", 429, request)
                    response.headers["Retry-After"] = str(max(1, int(network_bucket[0] + 60 - started) + 1))
                    return response
                network_bucket.append(started)
            # Read a bounded body before validation, including chunked requests.
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > 65536:
                    response = error_response("request_too_large", 413, request)
                    if h5_request:
                        await asyncio.to_thread(app.state.h5_admin.record_failure, request, 413, round((time.monotonic() - started) * 1000))
                    return response
            request._body = bytes(body)
            key = (client_host, request.url.path)
            payment_options = request.method == "GET" and request.url.path == PAYMENT_PATH
            if payment_options:
                # Opening and returning from a wallet both read options. Neither consumes a checkout.
                key = (client_host, "GET " + PAYMENT_PATH)
            telemetry = request.method == "POST" and request.url.path == "/api/landing/visits"
            report_key = request.headers.get("X-Report-Key", "")
            if telemetry and re.fullmatch(r"[A-Za-z0-9_-]{32,128}", report_key):
                # Visits batch many observations; shared networks must not share one visitor's quota.
                key = (owner_for(report_key), request.url.path)
            if tarot_telemetry:
                visitor = request.headers.get(VISITOR_HEADER, "")
                if re.fullmatch(VISITOR_PATTERN, visitor):
                    key = (store.hash(visitor), tarot_activity_quota(body))
            if passive_poll:
                try:
                    lookup = json.loads(body)
                except (ValueError, RecursionError):
                    lookup = None
                if isinstance(lookup, dict):
                    proof = lookup.get("request_key") or lookup.get("return_token")
                    if isinstance(proof, str) and re.fullmatch(r"[a-f0-9]{32}|(?:restore-)?[a-f0-9]{64}", proof):
                        key = (client_host, store.hash(proof))
            rate_buckets = poll_rates if passive_poll else tarot_rates if tarot_telemetry else rates
            now = time.monotonic()
            # Keep the prototype limiter bounded, including arbitrary requested paths.
            for stale in [key for key, times in rate_buckets.items() if not times or times[-1] < now - 60]:
                del rate_buckets[stale]
            if len(rate_buckets) >= 2000 and key not in rate_buckets:
                response = error_response("busy", 429, request)
                response.headers["Retry-After"] = "60"
                if h5_request:
                    await asyncio.to_thread(app.state.h5_admin.record_failure, request, 429, round((time.monotonic() - started) * 1000))
                return response
            bucket = rate_buckets[key]
            while bucket and bucket[0] < now - 60:
                bucket.popleft()
            # Report creation/listing has its own allowance; payment and other routes keep their limit.
            limit = 120 if telemetry else settings.life_requests_per_minute if request.url.path == "/api/life-reports" else 30
            if payment_options:
                limit = 60
            if request.method == "POST" and request.url.path == "/api/tarot/draw-drafts":
                # A report now confirms each of its three picks on the same endpoint.
                limit *= 3
            # Each ZX admin request verifies its existing central session over the private network.
            if settings.admin_zx_host and request.method == "GET" and request.url.path == "/api/admin/session":
                limit = 240
            if len(bucket) >= limit:
                response = error_response("too_many_requests", 429, request)
                response.headers["Retry-After"] = str(max(1, int(bucket[0] + 60 - now) + 1))
                if h5_request:
                    await asyncio.to_thread(app.state.h5_admin.record_failure, request, 429, round((time.monotonic() - started) * 1000))
                return response
            bucket.append(now)
        try:
            response = await call_next(request)
        except Exception as error:
            if h5_request:
                # Keep the exception class for diagnosis without persisting its message or request data.
                request.state.failure_code = "server_" + type(error).__name__
                await asyncio.to_thread(app.state.h5_admin.record_failure, request, 500, round((time.monotonic() - started) * 1000))
            raise
        if h5_request and response.status_code >= 400 and getattr(request.state, "failure_code", None) != "database_unavailable":
            await asyncio.to_thread(app.state.h5_admin.record_failure, request, response.status_code, round((time.monotonic() - started) * 1000))
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = (
            "strict-origin" if settings.tarot_payment_test_mode
            and request.url.path.startswith("/api/tarot/payment/test-wallet/") else "same-origin"
        )
        response.headers["Content-Language"] = LOCALES[request_language(request)]
        if (request.url.path == "/api/auth/h5-code"
                or request.url.path.startswith(("/api/app/h5-reports", "/api/tarot/"))
                or request.url.path.endswith("/app-login-code")):
            response.headers["Cache-Control"] = "no-store"
        if request.url.path == "/admin" or request.url.path.startswith(("/admin/", "/api/admin/")):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Content-Language"] = "zh-CN"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["X-Frame-Options"] = "DENY"
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
            )
        return response

    # Register last so untrusted clients are rejected before body parsing or analytics.
    if settings.tarot_local_payment_isolated:
        lan = settings.tarot_live_lan_interface
        if lan:
            network = ip_network(lan, strict=False)
            origin = settings.tarot_sunlands_return_url.removesuffix("/tarot/")
            credential = b"Basic " + base64.b64encode(("tarot:" + settings.tarot_live_lan_password).encode())
            expires = time.monotonic() + 7200

        @app.middleware("http")
        async def local_payment_test_only(request: Request, call_next):
            if not lan:
                if request.url.hostname not in {"127.0.0.1", "localhost"}:
                    return JSONResponse({"code": "local_test_origin_required"}, status_code=403)
                return await call_next(request)

            try:
                local = request.client is not None and ip_address(request.client.host) in network
            except ValueError:
                local = False
            if (not local or time.monotonic() >= expires
                    or f"{request.url.scheme}://{request.url.netloc}" != origin
                    or (request.method not in ("GET", "HEAD") and request.headers.get("origin") != origin)):
                return JSONResponse({"code": "local_test_origin_required"}, status_code=403)
            if not request.url.path.startswith(("/tarot/", "/api/tarot/")):
                return JSONResponse({"code": "not_found"}, status_code=404)
            if not hmac.compare_digest(request.headers.get("authorization", "").encode(), credential):
                return JSONResponse({"code": "login_required"}, status_code=401,
                                    headers={"WWW-Authenticate": 'Basic realm="Tarot LAN"', "Cache-Control": "no-store"})
            return await call_next(request)

    def token_value(authorization: str | None):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "login_required")
        return authorization[7:]

    def visitor(authorization: str | None = Header(default=None)):
        user_id = store.authenticate(token_value(authorization))
        if not user_id:
            raise HTTPException(401, "session_expired")
        return user_id

    def user(authorization: str | None = Header(default=None)):
        if settings.app_env == "production":
            raise HTTPException(403, "production_disabled")
        return visitor(authorization)

    western_app = WesternApp(store, settings, model_slots, life_reports.adapters["astrology"])
    app.state.western_app = western_app
    app.include_router(western_router(western_app, visitor))

    def require_idle(user_id: str):
        if user_id in busy:
            raise HTTPException(409, "chat_in_progress")

    def fortune_scopes(request: Request, authorization: str | None):
        # Do not trust forwarding headers in the standalone development server.
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        owner = "account:" + store.hash(user(authorization)) if authorization else "guest:" + network
        return owner, network

    async def calculate_fortune(body: FortuneInput, owner: str):
        try:
            return await fortune_calculations.get(body.profile.model_dump(mode="json"), body.period, owner)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @app.get("/health")
    async def health():
        return {"status": "ok", "version": "0.1.0"}

    def check_databases():
        store.database_ready()
        if tarot_store is not store:
            tarot_store.database_ready()

    readiness_probe = None

    @app.get("/ready")
    async def ready():
        nonlocal readiness_probe
        if readiness_probe is None or readiness_probe.done():
            readiness_probe = asyncio.create_task(asyncio.to_thread(check_databases))
        try:
            await asyncio.shield(readiness_probe)
        except psycopg.Error:
            return JSONResponse({"status": "not_ready"}, 503)
        return {"status": "ok"}

    @app.get("/api/config")
    async def config():
        return {
            "providers": [models.public(), *registry.public()],
            "default_provider": settings.default_provider,
            "demo_login": settings.app_env == "development",
            "account_login": settings.app_env == "development",
            "guest_reading": True,
            "liff_id": None,
            "modules": module_catalog(),
            "roxy": roxy.public(),
            "app_capabilities": {"western_reports": roxy.enabled and western_app.enabled,
                                 "apple_login": False, "apple_iap": False,
                                 "ai_notice_version": WESTERN_NOTICE,
                                 "development_full_reports": settings.app_env == "development"},
            "companion": {
                "source": "RoxyAPI/ai-spiritual-companion",
                "commit": "3b313e6972b92aecf94dad2aecbe822e1599fa4a",
                "recall": "semantic" if settings.embeddings.enabled else "recent",
                "real_model_ready": any(item["enabled"] for item in registry.public() if item["id"] != "mock"),
            },
        }

    @app.get("/api/modules")
    async def modules():
        return module_catalog()

    @app.post("/api/bazi/test")
    async def bazi_test(body: BaziTestInput, request: Request, authorization: str | None = Header(default=None)):
        owner, network = fortune_scopes(request, authorization)
        try:
            return await generate_bazi_test(body, roxy, owner, network, reports=bazi_reports)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None

    @app.post("/api/thai-reading")
    async def thai_reading(body: ThaiReadingInput, request: Request, authorization: str | None = Header(default=None)):
        owner, network = fortune_scopes(request, authorization)
        try:
            return await generate_reading(body, thai_reports, thai_slots, owner, network)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @app.post("/api/auth/demo")
    async def demo():
        if settings.app_env != "development":
            raise HTTPException(403, "production_disabled")
        return store.login(settings.session_hours)

    @app.post("/api/auth/guest", status_code=201)
    async def guest():
        # A private anonymous session uses the same owner checks as an account.
        return store.login(settings.session_hours)

    @app.post("/api/auth/h5-code")
    def h5_login(body: H5AppLoginInput, request: Request):
        network = "network:" + store.hash(request.client.host if request.client else "unknown")
        error, session = store.redeem_h5_login_code(body.code.upper(), network, settings.session_hours)
        if error:
            if error == "too_many_requests":
                logger.warning("H5 App code redemption rate limited")
            raise HTTPException(429 if error == "too_many_requests" else 401, error)
        return session

    @app.get("/api/app/h5-reports")
    def app_h5_reports(
        user_id: str = Depends(visitor),
        before_created: float | None = Query(default=None, gt=0, le=1000000000000),
        before_id: str | None = Query(default=None, min_length=1, max_length=128),
    ):
        if (before_created is None) != (before_id is None):
            raise HTTPException(422, "validation_failed")
        owner = store.h5_report_owner(user_id)
        if owner is None:
            return {"items": [], "next_cursor": None}
        return life_reports.history_page(owner, (before_created, before_id) if before_id is not None else None)

    @app.get("/api/app/h5-reports/{report_id}")
    def app_h5_report(report_id: str, user_id: str = Depends(visitor)):
        owner = store.h5_report_owner(user_id)
        if owner is None:
            raise HTTPException(404, "life_report_not_found")
        return life_reports.get(report_id, owner)

    @app.post("/api/auth/logout", status_code=204)
    async def logout(authorization: str | None = Header(default=None), user_id: str = Depends(visitor)):
        require_idle(user_id)
        store.logout(token_value(authorization))

    @app.get("/api/auth/me")
    async def me(user_id: str = Depends(visitor)):
        return store.account(user_id)

    @app.post("/api/auth/register", status_code=201)
    async def register(body: AccountInput, authorization: str | None = Header(default=None)):
        if settings.app_env != "development":
            raise HTTPException(403, "production_disabled")
        existing_user = store.authenticate(token_value(authorization)) if authorization else None
        try:
            async with account_slots:
                return await asyncio.to_thread(store.register, body.username, body.password, settings.session_hours, existing_user)
        except ValueError as error:
            raise HTTPException(409, str(error)) from None

    @app.post("/api/auth/login")
    async def account_login(body: AccountInput):
        if settings.app_env != "development":
            raise HTTPException(403, "production_disabled")
        async with account_slots:
            result = await asyncio.to_thread(store.account_login, body.username, body.password, settings.session_hours)
        if not result:
            raise HTTPException(401, "credentials_invalid")
        return result

    @app.get("/api/profile")
    async def profile(user_id: str = Depends(visitor)):
        return store.profile(user_id)

    @app.get("/api/thai-locations")
    async def thai_locations(
        country: str = Query(default="TH", pattern=r"^([A-Z]{2})?$"), query: str = Query(default="", max_length=80), offset: int = Query(default=0, ge=0, le=2000000),
        level: str = Query(default="city", pattern=r"^(city|province|auto|locality|detail)$"),
        province: str = Query(default="", pattern=r"^(geonames:[1-9][0-9]{0,10})?$"),
    ):
        try:
            async with thai_slots:
                return await asyncio.to_thread(thai_engine.locations, country, query, offset, level, province)
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    async def bangkok_daily_response(calculate_day):
        bangkok = ZoneInfo("Asia/Bangkok")
        try:
            async with thai_slots:
                today = datetime.now(bangkok).date()
                day = await asyncio.to_thread(calculate_day, today.isoformat())
                now = datetime.now(bangkok)
                if now.date() != today:
                    day = await asyncio.to_thread(calculate_day, now.date().isoformat())
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None
        midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        seconds = max(1, min(86400, ceil((midnight - datetime.now(bangkok)).total_seconds())))
        return JSONResponse(
            {**day, "refresh_after_seconds": seconds},
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/api/thai-calendar/today")
    async def thai_calendar_today():
        return await bangkok_daily_response(thai_engine.daily_calendar)

    @app.get("/api/daily-horoscope/today")
    async def daily_horoscope_today():
        return await bangkok_daily_response(thai_engine.daily_horoscope)

    @app.get("/api/thai-chart")
    async def thai_chart(user_id: str = Depends(user)):
        current = store.profile(user_id)
        if not current:
            raise HTTPException(422, "profile_required")
        try:
            return await load_thai(user_id, current)
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @app.post("/api/thai-chart/preview")
    async def preview_thai(body: ProfileInput):
        try:
            async with thai_slots:
                result = await asyncio.to_thread(thai_engine.natal, body.model_dump(mode="json"))
            return {**result, "profile_revision": 0}
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @app.post("/api/thai-transits/preview")
    async def preview_transits(body: ProfileInput):
        async with thai_slots:
            try:
                return await asyncio.to_thread(thai_engine.transits, body.model_dump(mode="json"))
            except ValueError as error:
                raise HTTPException(422, str(error)) from None
            except RuntimeError as error:
                raise HTTPException(503, str(error)) from None

    @app.post("/api/fortune")
    async def fortune(body: FortuneInput, request: Request, authorization: str | None = Header(default=None)):
        owner, _ = fortune_scopes(request, authorization)
        value = await calculate_fortune(body, owner)
        return reports.preview(value, body.profile.model_dump(mode="json"), owner)

    @app.post("/api/fortune/narrative")
    async def fortune_report(body: FortuneNarrativeInput, request: Request, authorization: str | None = Header(default=None)):
        owner, network = fortune_scopes(request, authorization)
        # Reject stale page requests before a paid call, including past/future dates.
        if body.for_date != datetime.now(ZoneInfo("Asia/Bangkok")).date():
            raise HTTPException(409, "validation_failed")
        value = await calculate_fortune(body, owner)
        if value["calendar"]["date"] != body.for_date.isoformat():
            raise HTTPException(409, "validation_failed")
        result = await reports.generate(value, body.profile.model_dump(mode="json"), owner, network)
        return {**result, "period": value["period"], "period_start": value["period_start"], "period_end": value["period_end"], "for_date": body.for_date.isoformat(), "analysis_signature": value["analysis"]["signature"]}

    @app.get("/api/thai-transits")
    async def thai_transits(user_id: str = Depends(user)):
        current = store.profile(user_id)
        if not current:
            raise HTTPException(422, "profile_required")
        try:
            async with thai_slots:
                return await asyncio.to_thread(thai_engine.transits, current["profile"])
        except RuntimeError as error:
            raise HTTPException(503, str(error)) from None

    @app.put("/api/preferences/language")
    async def set_language(body: LanguageInput, user_id: str = Depends(user)):
        return store.set_language(user_id, body.language)

    @app.get("/api/companion")
    async def companion(user_id: str = Depends(user)):
        return store.companion(user_id)

    @app.put("/api/companion")
    async def save_companion(body: CompanionInput, user_id: str = Depends(user)):
        return store.save_companion(user_id, body.model_dump(mode="json"))

    @app.put("/api/profile")
    async def save_profile(body: ProfileInput | WesternProfileInput, request: Request, user_id: str = Depends(visitor)):
        if settings.app_env == "production" and not isinstance(body, WesternProfileInput):
            raise HTTPException(403, "production_disabled")
        require_idle(user_id)
        busy.add(user_id)
        try:
            if isinstance(body, WesternProfileInput):
                place = await western_app.adapter.resolve_place(body)
                payload = body.model_dump(mode="json", exclude={"system", "expected_revision"})
                payload.update(latitude=place["latitude"], longitude=place["longitude"])
                return store.save_profile(user_id, payload, {"system": "western_natal", "status": "not_calculated"},
                                          expected_revision=body.expected_revision)
            chart = (await roxy.profile_chart(body, "account:" + store.hash(user_id), "network:" + store.hash(request.client.host if request.client else "unknown"))
                     if settings.bazi_provider == "roxy" else calculate(body))
            payload = body.model_dump(mode="json")
            for field in ("country_code", "location_id", "latitude", "longitude"):
                if payload[field] is None:
                    payload.pop(field)
            return store.save_profile(user_id, payload, chart)
        except ValueError as error:
            raise HTTPException(409 if str(error) == "profile_changed" else 422, str(error)) from None
        finally:
            busy.discard(user_id)

    @app.get("/api/history")
    async def history(user_id: str = Depends(user)):
        return store.history(user_id)

    @app.delete("/api/history", status_code=204)
    async def clear_history(user_id: str = Depends(user)):
        require_idle(user_id)
        store.clear_history(user_id)

    @app.get("/api/memories")
    async def memories(user_id: str = Depends(user)):
        return store.memories(user_id)

    @app.post("/api/memories", status_code=201)
    async def remember(body: MemoryInput, user_id: str = Depends(user)):
        require_idle(user_id)
        try:
            return store.add_memory(user_id, body.content)
        except ValueError as error:
            raise HTTPException(409, str(error)) from None

    @app.put("/api/memories/{memory_id}")
    async def edit_memory(memory_id: str, body: MemoryInput, user_id: str = Depends(user)):
        require_idle(user_id)
        result = store.update_memory(user_id, memory_id, body.content)
        if result is None:
            raise HTTPException(404, "memory_not_found")
        return result

    @app.delete("/api/memories/{memory_id}", status_code=204)
    async def forget(memory_id: str, user_id: str = Depends(user)):
        require_idle(user_id)
        if not store.delete_memory(user_id, memory_id):
            raise HTTPException(404, "memory_not_found")

    @app.post("/api/chat")
    async def chat(body: ChatInput, request: Request, user_id: str = Depends(user)):
        require_idle(user_id)
        current = store.profile(user_id)
        if not current:
            raise HTTPException(422, "profile_required")
        language = request_language(request) if request.headers.get("accept-language") else current["profile"]["language"]
        current["profile"]["language"] = language
        if body.context:
            current["current_situation"] = body.context
        try:
            model = models.model() if body.provider == "companion" else registry.model(body.provider)
        except ProviderError as error:
            raise HTTPException(503, str(error)) from None
        limit = store.reserve_chat(user_id, settings.chat_per_minute, settings.chat_per_day)
        if limit:
            raise HTTPException(429, limit)
        # Reserve this account before awaiting a calculation: profile changes and
        # another chat must not race the tool's input snapshot.
        busy.add(user_id)
        try:
            route = route_tools(body.message)
            current["astrology_system"] = "bazi" if route == "bazi" else "thai-suriyayatra"
            if route == "bazi" and settings.bazi_provider == "roxy":
                current["chart"] = await roxy.profile_chart(ProfileInput(**current["profile"]), "account:" + store.hash(user_id), "network:" + store.hash(request.client.host if request.client else "unknown"))
            if route != "bazi":
                try:
                    current["thai_calculation"] = thai_engine.compact(await load_thai(user_id, current))
                    if route == "thai-transits":
                        async with thai_slots:
                            transit = await asyncio.to_thread(thai_engine.transits, current["profile"])
                        current["thai_transits"] = {key: transit[key] for key in ("status", "calculated_at", "comparison") if key in transit}
                except RuntimeError:
                    current.setdefault("thai_calculation", {"status": "unavailable"})
                    if route == "thai-transits":
                        current["thai_transits"] = {"status": "unavailable"}
                current["thai_fortunes"] = []
                for period in requested_periods(body.message, body.period):
                    try:
                        async with thai_slots:
                            result = await asyncio.to_thread(thai_engine.fortune, current["profile"], period)
                        report = reports.preview(result, {**current["profile"], "language": language}, "account:" + store.hash(user_id))
                        current["thai_fortunes"].append(compact_fortune(result, language, report["narrative"]))
                    except (RuntimeError, ValueError):
                        current["thai_fortunes"].append({"period": period, "status": "unavailable"})
            companion_state = store.companion(user_id)
            current["selected_situation"] = situation(companion_state, language)
            current["current_preferences"] = preferences(companion_state, language)
            recent, confirmed = store.history(user_id, 12), store.memories(user_id)
            recalled = await memory.recall(user_id, body.message)
            current["recalled_history"] = recalled_context(recalled)
            grounding = evidence(current, recalled, confirmed)
            if body.provider == "companion":
                grounding["generation"] = {"mode": "companion", "reviewed": False, "response_provider": None, "steps": []}
        except BaseException:
            busy.discard(user_id)
            raise

        saved_message_id = None

        async def stream():
            nonlocal saved_message_id
            try:
                yield event("metadata", {"provider": body.provider, "model": model, "profile_revision": current["revision"], "evidence": grounding})
                answer = ""
                async with asyncio.timeout(50), model_slots:
                    output = (
                        models.stream(current, confirmed, recent, body.message, grounding["generation"])
                        if body.provider == "companion"
                        else registry.stream(body.provider, current, confirmed, recent, body.message)
                    )
                    async for fragment in output:
                        if await request.is_disconnected():
                            return
                        if not answer and body.provider == "companion":
                            yield event("metadata", {"provider": body.provider, "model": model, "profile_revision": current["revision"], "evidence": grounding})
                        answer += fragment
                        if len(answer) > 24000:
                            raise ProviderError("reply_too_long")
                        yield event("token", {"text": fragment})
                if not answer.strip():
                    raise ProviderError("empty_reply")
                if await request.is_disconnected():
                    return
                message_id = memory.remember(user_id, body.message, answer, body.provider, grounding)
                saved_message_id = message_id
                yield event("done", {"message_id": message_id, "provider": body.provider})
            except (ProviderError, TimeoutError) as error:
                code = (
                    str(error)
                    if isinstance(error, ProviderError) and str(error) in MESSAGES
                    else "reply_timeout"
                    if isinstance(error, TimeoutError)
                    else "request_failed"
                )
                yield event("error", {"message": message(code, language), "code": code, "saved": False})
            except Exception:
                logger.exception("Chat failed")
                yield event("error", {"message": message("request_failed", language), "saved": False})
            finally:
                busy.discard(user_id)

        async def finish():
            busy.discard(user_id)
            # The response is closed before optional indexing. Only successful saved turns exist.
            if saved_message_id is not None:
                await memory.index(user_id, saved_message_id)

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            background=BackgroundTask(finish),
        )

    # Serve the landing build alongside its existing calculation API, on one origin.
    if settings.thai_landing_dir and Path(settings.thai_landing_dir).is_dir():
        app.mount("/thai-landing", LandingStaticFiles(directory=settings.thai_landing_dir, html=True), name="thai-landing")

    mira_build = Path(__file__).resolve().parents[1] / "mira_web" / "dist"
    if (settings.tarot_site in ("", "mira") and not settings.tarot_web_copy
            and tarot_readings.library_enabled and (mira_build / "index.html").is_file()):
        app.mount("/tarot/mira", LandingStaticFiles(directory=mira_build, html=True), name="mira")

    if settings.tarot_site == "line":
        line_build = Path(__file__).resolve().parents[1] / "tarot_web_line" / "dist"
        if not (line_build / "index.html").is_file():
            raise RuntimeError("Missing LINE build")

        @app.get("/tarot/")
        async def line_home(request: Request):
            return RedirectResponse("/" + ("?" + request.url.query if request.url.query else ""))

        app.mount("/", LandingStaticFiles(directory=line_build, html=True), name="line")
        return app

    tarot_build = settings.tarot_web_dir / "dist"
    if (tarot_build / "index.html").is_file():
        app.mount("/tarot", LandingStaticFiles(directory=tarot_build, html=True, cache_tarot_bundles=True), name="tarot")

    dist = Path(__file__).resolve().parents[2] / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    return app
