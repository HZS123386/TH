"""Redacted HTTP events with encrypted copies of the outbound Sunlands requests."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import tempfile
from threading import BoundedSemaphore
import time
from urllib.parse import parse_qsl, urlsplit
from uuid import uuid4

from cryptography.fernet import Fernet

LOG_DIR = Path(__file__).resolve().parents[2] / "data" / "sunlands-http"
_LOG = logging.getLogger("uvicorn.error.sunlands_audit")
_WRITER = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sunlands-audit")
_SLOTS = BoundedSemaphore(512)
_BJT = timezone(timedelta(hours=8))
_MASK = "[redacted]"
_MAX_BODY = 256 * 1024
_MAX_EVENT = 32 * 1024

# Only known payment fields may retain values, including inside nested gateway envelopes.
_CONTAINERS = {"data", "orderDetails", "payBankList", "payInfo", "payDetails", "payBizContent"}
_NUMBERS = {"itemPrice", "totalAmount", "paidAmount", "paidupAmount", "unpaidAmount", "waitPaidAmount",
            "deposit", "depositAmount", "payAmountInput", "payMinLimitAmount", "payMaxLimitAmount", "amount"}
_IDS = {"orderNumber", "orderSerialNo", "subOrderNumber", "subSerialNo", "subOrderSerialNo", "payNumber"}
_CODES = {"code", "retCode", "flag", "errorCode", "orderStatus", "subOrderStatus", "paymentStatus",
          "payStatus", "tradeStatus", "payMethodCode", "payMthodCode", "methodCode", "actionType",
          "redirectMethod", "currency", "termType", "deviceType", "orderType", "versionCode", "tradeType"}
_PRIVATE = {"sign", "channelCode", "mobile", "stuId", "token", "userId", "itemTitle", "payUrl", "cashierUrl",
            "payDirectUrl", "returnUrl", "successRedirectUrl", "merchantNotifyUrl", "signature", "password"}
_MESSAGES = {"message", "msg", "errorMsg", "retMsg"}


def _tail(value):
    return "***" + value[-4:] if isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{5,80}", value) else _MASK


def _field(key, value, depth):
    if value is None:
        return None
    if key in _IDS:
        return _tail(value)
    if key == "orderSerialNos" and isinstance(value, str):
        numbers = json.loads(value)
        return [_tail(n) for n in numbers[:20]] if isinstance(numbers, list) else _MASK
    if key == "orderContent" and value == '["PAY","ITEM"]':
        return value
    if key == "payBizContent" and isinstance(value, str):
        value = json.loads(value)
    if key in _CONTAINERS:
        return _structure(value, depth + 1)
    if key == "isSuccess" and isinstance(value, bool):
        return value
    if key in _NUMBERS and re.fullmatch(r"-?\d{1,9}(?:\.\d{1,6})?", str(value)):
        return value
    if key in {"itemNo", "nationCode", "provinceId"} and re.fullmatch(r"\d{1,20}", str(value)):
        return value
    if key in _CODES and re.fullmatch(r"[A-Za-z0-9_.-]{1,48}", str(value)):
        return value
    # Free text can echo a phone, a signed URL or credentials. Keep only fixed diagnostic phrases.
    if key in _MESSAGES and isinstance(value, str) and re.fullmatch(
            r"(?i:ok|success|failed|invalid (?:signature|sign|amount|order)|signature (?:expired|invalid)|"
            r"order (?:not found|expired|closed)|request timeout|internal server error|"
            r"签名(?:错误|失效|过期|无效)|验签失败|订单(?:不存在|已关闭|已过期)|系统异常|请求超时|成功|失败)", value):
        return value
    return _MASK


def _structure(value, depth=0):
    if depth > 8:
        return "[depth limit]"
    if isinstance(value, list):
        items = [_structure(item, depth + 1) for item in value[:32]]
        return items + (["[truncated]"] if len(value) > 32 else [])
    if not isinstance(value, dict):
        return _MASK
    result = {}
    for key, item in value.items():
        if key in _FIELDS:
            result[key] = _field(key, item, depth)
        else:
            result["_omitted"] = result.get("_omitted", 0) + 1
    return result


_FIELDS = _CONTAINERS | _NUMBERS | _IDS | _CODES | _PRIVATE | _MESSAGES | {
    "isSuccess", "orderSerialNos", "orderContent", "itemNo", "nationCode", "provinceId",
}


def _body(raw, *, form=False):
    if not raw:
        return None
    if len(raw) > _MAX_BODY:
        return "[size limit]"
    try:
        if form:
            return _structure(dict(parse_qsl(raw.decode(), keep_blank_values=True, max_num_fields=128)))
        return _structure(json.loads(raw))
    except (ValueError, RecursionError, TypeError):
        return "[unparseable]"


def _headers(headers):
    result = {}
    for name, value in headers.items():
        key = name.lower()
        if key == "content-type":
            value = value.split(";", 1)[0]
            if re.fullmatch(r"[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+", value):
                result[key] = value
        elif key in {"x-request-id", "x-kong-request-id", "x-correlation-id"}:
            if re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", value):
                result[key] = value
        elif key == "accept-language" and re.fullmatch(r"[a-zA-Z-]{2,12}", value):
            result[key] = value
        elif key == "x-date" and re.fullmatch(r"[a-zA-Z0-9 ,:]{20,40}", value):
            result[key] = value
        elif key in {"location", "set-cookie", "proxy-authorization", "digest", "authorization", "cookie"}:
            result[key] = _MASK
    return result


def _fallback(reason, line):
    try:
        _LOG.warning("Sunlands audit fallback reason=%s %s", reason, line)
    except Exception:
        pass  # Even a broken secondary logger must not change the payment result.


def _append(path, line):
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        flags = os.O_APPEND | os.O_CREAT | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)
        with os.fdopen(os.open(path, flags, 0o600), "ab") as output:
            output.write(line + b"\n")
    except Exception as exc:
        _fallback(type(exc).__name__, "audit_file_write_failed")
    finally:
        _SLOTS.release()


def _request_cipher(directory, *, create=False):
    # Keep an independent key outside the log directory and publish it atomically across workers.
    key_dir = directory.parent / ".sunlands-keys"
    path = key_dir / "requests.key"
    if create:
        key_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if key_dir.is_symlink() or (os.name == "posix" and key_dir.stat().st_mode & 0o077):
        raise PermissionError("Unsafe audit key directory")
    if create and not path.exists():
        with tempfile.NamedTemporaryFile(dir=key_dir, delete=False) as tmp:
            tmp.write(Fernet.generate_key())
            tmp.flush()
            os.fsync(tmp.fileno())
        try:
            os.link(tmp.name, path)
        except FileExistsError:
            pass  # Another writer published a complete key first.
        finally:
            os.unlink(tmp.name)
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)), "rb") as key:
        if os.name == "posix" and os.fstat(key.fileno()).st_mode & 0o077:
            raise PermissionError("Unsafe audit key permissions")
        return Fernet(key.read())


def _identity(event):
    return {name: event[name] for name in ("call_id", "attempt", "started_at", "method", "host", "path")}


def read_original(event, directory=None):
    """Read a single recorded request locally. No payment or network operation is performed."""
    cipher = _request_cipher(directory or LOG_DIR)
    original = json.loads(cipher.decrypt(event["request"]["encrypted"].encode("ascii")))
    if _identity(original) != _identity(event):
        raise ValueError("Request identity mismatch")
    if "raw_headers" in original:
        original["headers"] = {key.lower(): value for key, value in original["raw_headers"]}
    return original


def export_request(day, call_id, attempt, output):
    """Export one local request, preserving the exact form encoding, without printing secrets."""
    path = LOG_DIR / (datetime.strptime(day, "%Y-%m-%d").date().isoformat() + ".jsonl")
    saved = result = None
    with path.open(encoding="utf-8") as lines:
        for line in lines:
            if call_id not in line:
                continue
            event = json.loads(line)
            if event.get("call_id") != call_id or event.get("attempt") != attempt:
                continue
            if event["event"] == "request":
                saved = event
            else:
                result = {key: event[key] for key in ("event", "headers_write_complete", "body_write_complete", "response_received",
                                                       "error_type", "ended_at", "elapsed_ms") if key in event}
                if event.get("response"):
                    result["http_status"] = event["response"]["http_status"]
    if not saved or not saved["request"].get("encrypted"):
        raise ValueError("No original request available for this attempt")
    original = read_original(saved)
    raw = base64.b64decode(original["body_base64"], validate=True)
    if len(raw) != saved["request"]["bytes"]:
        raise ValueError("Request length mismatch")
    if saved["request"]["headers"].get("content-type") == "application/x-www-form-urlencoded":
        original["encoded_form"] = raw.decode("ascii")
        original["parameters"] = parse_qsl(original["encoded_form"], keep_blank_values=True)
    original["outcome"] = result
    with os.fdopen(os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
        json.dump(original, file, ensure_ascii=False, indent=2)


def _write_request(path, line, original):
    try:
        cipher = _request_cipher(path.parent, create=True)
        event = json.loads(line)
        raw = json.dumps(original, separators=(",", ":")).encode()
        event["request"]["encrypted"] = cipher.encrypt(raw).decode("ascii")
        line = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode()
    except Exception as exc:
        _fallback(type(exc).__name__, "original_request_unavailable")
    _append(path, line)


def _emit(event, original=None):
    line = json.dumps(event, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    if len(line) > _MAX_EVENT:
        event[event["event"]]["body"] = "[event size limit]"
        line = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode()
    path = LOG_DIR / (event["started_at"][:10] + ".jsonl")
    if not _SLOTS.acquire(blocking=False):
        _fallback("queue_full", line.decode())
        return
    try:
        if original is None:
            _WRITER.submit(_append, path, line)
        else:
            _WRITER.submit(_write_request, path, line, original)
    except Exception as exc:
        _SLOTS.release()
        _fallback(type(exc).__name__, line.decode())


class SunlandsCall:
    """One logical call may make several HTTP attempts, each with its own request and outcome."""

    def __init__(self, reference=None, source=None):
        self.reference = reference
        self.source = source
        self.call_id = None
        self.attempts = 0
        self.phases = {}

    async def trace(self, name, info):
        # HTTPS proxy CONNECT shares the trace callback but is not the gateway request.
        if name == "http11.send_request_headers.started":
            transport = info.get("request")
            self._tunnel = getattr(transport, "method", None) == b"CONNECT"
            if not self._tunnel and transport is not None and self._outgoing is not None:
                self._record_request(transport)
        if self._tunnel and name.startswith("http11."):
            return
        self.phases[name] = time.monotonic()

    def _record_request(self, transport=None):
        outgoing, base = self._outgoing, self._base
        try:
            # All Sunlands requests use an in-memory bytes body (empty for HEAD).
            body = outgoing.content
            if transport is None:
                url = str(outgoing.url)
                headers = outgoing.headers
                base["capture_stage"] = "prepared"
            else:
                if transport.stream is not self._stream or transport.method != outgoing.method.encode("ascii"):
                    raise ValueError("Unexpected gateway request stream")
                url = bytes(transport.url).decode("ascii")
                # Latin-1 maps every header byte 1:1. A dict alone loses duplicates and casing.
                pairs = [(k.decode("ascii"), v.decode("latin-1")) for k, v in transport.headers]
                headers = {k.lower(): v for k, v in pairs}
                base["capture_stage"] = "http11.send_request_headers.started"
            target = urlsplit(url)
            base.update(method=outgoing.method, host=target.hostname, path=target.path)
            request = {"headers": _headers(headers), "bytes": len(body), "body": _body(body, form=True)}
            if target.query:
                request["query"] = _body(target.query.encode(), form=True)
            elif not target.fragment and not target.username and not target.password:
                request["url"] = url
            original = dict(_identity(base), reference=self.reference, url=url, capture_stage=base["capture_stage"],
                            body_base64=base64.b64encode(body).decode("ascii"))
            if transport is not None:
                original.update(raw_headers=pairs, target=transport.url.target.decode("ascii"))
            else:
                original["headers"] = {k: headers[k] for k in ("content-type", "accept-language", "x-date", "digest") if k in headers}
            _emit(dict(base, event="request", request=request), original)
            self._outgoing = None
        except Exception as exc:
            _fallback(type(exc).__name__, "request_metadata_unavailable")

    @contextmanager
    def attempt(self, outgoing):
        self.attempts += 1
        self.phases = {}
        self.response = None
        self._tunnel = False
        self._outgoing, self._stream = outgoing, outgoing.stream
        self._base = base = {}
        try:
            self.call_id = self.call_id or uuid4().hex
            base.update(call_id=self.call_id, attempt=self.attempts, reference=_tail(self.reference),
                        started_at=datetime.now(_BJT).isoformat(timespec="milliseconds"))
            if self.source:
                base["source"] = self.source
        except Exception as exc:
            _fallback(type(exc).__name__, "request_identity_unavailable")
        started = time.monotonic()
        failure = None
        try:
            yield self
        except BaseException as exc:
            failure = type(exc).__name__
            raise
        finally:
            try:
                if self._outgoing is not None:
                    self._record_request()
                base.update(elapsed_ms=round((time.monotonic() - started) * 1000, 2),
                            ended_at=datetime.now(_BJT).isoformat(timespec="milliseconds"))
                if "http11.send_request_headers.complete" in self.phases:
                    base["headers_write_complete"] = True
                if "http11.send_request_body.complete" in self.phases:
                    base["body_write_complete"] = True
                base["response_received"] = self.response is not None
                if failure:
                    _emit(dict(base, event="error", error_type=failure, response=None))
                else:
                    raw = self.response.content
                    result = {"http_status": self.response.status_code, "headers": _headers(self.response.headers),
                              "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "body": _body(raw)}
                    _emit(dict(base, event="response", response=result))
            except Exception as exc:
                _fallback(type(exc).__name__, "response_metadata_unavailable")
            finally:
                self.response = None
                self._outgoing = self._stream = None


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Export one sensitive Sunlands request to a new private file")
    parser.add_argument("day", help="Beijing date YYYY-MM-DD")
    parser.add_argument("call_id")
    parser.add_argument("attempt", type=int)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    export_request(args.day, args.call_id, args.attempt, args.output)
