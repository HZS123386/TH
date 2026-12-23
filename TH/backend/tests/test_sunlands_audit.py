"""Only mock transports and local loopback listeners receive test requests."""
import asyncio
import base64
from hashlib import sha256
import json
import os
from threading import Event
from urllib.parse import urlencode

from fastapi import HTTPException
import httpx
import pytest
from cryptography.fernet import InvalidToken

from backend.app import sunlands_audit as audit
from backend.app.config import Settings
from backend.app.life_card_payments import (
    LifeCardPayments, SUNLANDS_CREATE_ORDER, SUNLANDS_LOAD_CHECKOUT, SUNLANDS_PAY_SINGLE, SUNLANDS_QUERY_ORDER,
)


@pytest.fixture
def payments():
    return LifeCardPayments(None, Settings(sunlands_order_only=True, sunlands_app_secret="fixture-key",
                                           app_env="production", sunlands_province_id="1"))


def events(directory):
    audit._WRITER.submit(lambda: None).result(timeout=5)
    return [json.loads(line) for p in sorted(directory.glob("*.jsonl"))
            for line in p.read_text(encoding="utf-8").splitlines()]


def wallet_form():
    return {"orderNumber": "OFFLINE_ORDER_7788", "termType": "mobile", "deviceType": "Android",
            "payMethodCode": "FM_ANTOM_LINEPAY", "payAmountInput": "32.00", "sign": "secret-signature"}


@pytest.mark.parametrize("status,reply", [
    (200, {"flag": "1", "data": {"code": "1", "data": {"actionType": "REDIRECT",
                                                      "payUrl": "https://wallet.invalid/secret-link"}}}),
    (200, {"flag": "1", "data": {"code": "E_403", "errorMsg": "签名过期"}}),
    (502, {"code": 502, "message": "secret-signature 13000000000", "newField": "private-token"}),
])
def test_wallet_records_actual_form_and_response_before_business_validation(
        payments, payment_audit_dir, status, reply):
    sent = []
    form = wallet_form()
    form["payBizContent"] = json.dumps({"versionCode": "NEW", "successRedirectUrl": "https://secret.invalid"})

    def handle(request):
        sent.append(request)
        assert request.content == urlencode(form).encode()
        assert request.headers["proxy-authorization"].startswith("hmac ")
        return httpx.Response(status, json=reply, headers={"x-request-id": "trace-a4f9", "set-cookie": "hidden=secret"})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as gateway:
            return await payments._sunlands_checkout_post(SUNLANDS_PAY_SINGLE, form, "th-TH", "launch_failed",
                                                          gateway=gateway)

    if "actionType" in reply.get("data", {}).get("data", {}):
        assert asyncio.run(run()) == reply["data"]["data"]
    else:
        with pytest.raises(HTTPException) as caught:
            asyncio.run(run())
        assert (caught.value.status_code, caught.value.detail) == (503, "launch_failed")
    assert len(sent) == 1
    start, end = events(payment_audit_dir)
    assert start["event"] == "request" and end["event"] == "response"
    assert start["call_id"] == end["call_id"] and start["attempt"] == end["attempt"] == 1
    assert start["path"] == SUNLANDS_PAY_SINGLE and end["elapsed_ms"] >= 0
    assert start["request"]["url"] == str(sent[0].url)
    original = audit.read_original(start)
    assert original["url"] == str(sent[0].url)
    assert base64.b64decode(original["body_base64"]) == sent[0].content
    assert original["headers"]["digest"] == sent[0].headers["digest"]
    assert "proxy-authorization" not in original["headers"]
    assert end["response_received"] is True
    assert start["request"]["body"] == {
        **form, "sign": "[redacted]", "orderNumber": "***7788",
        "payBizContent": {"versionCode": "NEW", "successRedirectUrl": "[redacted]"}}
    assert start["request"]["headers"]["accept-language"] == "th-TH"
    response = end["response"]
    assert response["http_status"] == status and response["headers"]["x-request-id"] == "trace-a4f9"
    assert response["sha256"] == sha256(httpx.Response(status, json=reply).content).hexdigest()
    if status == 502:
        assert response["body"]["code"] == 502
    else:
        assert response["body"]["data"]["code"] == reply["data"]["code"]
        if "errorMsg" in reply["data"]:
            assert response["body"]["data"]["errorMsg"] == "签名过期"
    logged = json.dumps([start, end])
    for secret in ("secret", "13000000000", "private-token", "OFFLINE_ORDER", "fixture-key",
                   sent[0].headers["digest"], "sunlands_fb_fate"):
        assert secret not in logged


@pytest.mark.parametrize("steps,success", [
    (["redirect", "timeout", "signed"], True),
    (["timeout", "redirect", "timeout"], False),
    (["timeout", "wrong_order"], False),
    (["timeout", "external"], False),
    (["refused"], False),
    (["cancel"], False),
])
def test_cashier_head_retry_is_bounded_and_audited(payments, payment_audit_dir, steps, success):
    first = "https://trade.sunlands.com/trade/web/trade/payDirect.action?orderNumber=ORDER_7788"
    second = "https://epay.sunlands.com/epay-war/ep_pay/epayPay/payDirect.action?orderNumber=ORDER_7788"
    signed = "https://epay.sunlands.com/epay-h5/index.html?orderNumber=ORDER_7788&sign=fresh_secret"
    order = {"reference": "000000023457", "order_number": "ORDER_7788", "checkout_url": first}
    sent = []

    def handle(request):
        assert request.method == "HEAD" and not request.content
        assert str(request.url) == (second if "redirect" in steps[:len(sent)] else first)
        action = steps[len(sent)]
        sent.append(action)
        if action == "timeout":
            raise httpx.ReadTimeout("fixture", request=request)
        if action == "cancel":
            raise asyncio.CancelledError()
        if action == "refused":
            return httpx.Response(403)
        location = {"redirect": second, "signed": signed, "external": "https://external.invalid/",
                    "wrong_order": signed.replace("ORDER_7788", "OTHER")}[action]
        return httpx.Response(302, headers={"Location": location})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            lookup = payments._sunlands_checkout_sign(order, "th-TH", gateway=client)
            if success:
                assert await lookup == "fresh_secret"
            elif "cancel" in steps:
                with pytest.raises(asyncio.CancelledError):
                    await lookup
            else:
                with pytest.raises(HTTPException) as error:
                    await lookup
                assert error.value.status_code == 503

    asyncio.run(run())
    assert sent == steps
    rows = events(payment_audit_dir)
    assert len({row["call_id"] for row in rows}) == 1
    assert [row["attempt"] for row in rows[::2]] == list(range(1, len(steps) + 1))
    assert sum(row.get("error_type") == "ReadTimeout" for row in rows) == steps.count("timeout")


def test_each_quote_retry_and_signature_redirect_has_an_independent_record(payments, payment_audit_dir):
    order = {"reference": "000000023457", "order_number": "ORDER_7788", "currency": "THB", "amount": 3200,
             "checkout_url": "https://trade.sunlands.com/trade/web/trade/payDirect.action?orderNumber=ORDER_7788"}
    calls = []

    def handle(request):
        calls.append(request.method)
        if len(calls) == 1:
            return httpx.Response(200, json={"code": 0, "errorMsg": "invalid sign"})
        if request.method == "HEAD":
            return httpx.Response(302, headers={"Location": "https://epay.sunlands.com/epay-h5/index.html?"
                                                 "orderNumber=ORDER_7788&sign=fresh_secret"})
        if len(calls) == 3:
            raise httpx.ConnectTimeout("must_not_log", request=request)
        return httpx.Response(200, json={"code": 1, "data": {
            "orderNumber": "ORDER_7788", "currency": "THB", "totalAmount": "32.00", "waitPaidAmount": "32.00",
            "payBankList": [{"payMethodCode": "FM_ANTOM_TRUEMONEY"}]}})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await payments._sunlands_checkout(order, "zh-CN", gateway=client, prepared_sign="expired_secret")

    assert asyncio.run(run())[1] == ["FM_ANTOM_TRUEMONEY"]
    assert calls == ["POST", "HEAD", "POST", "POST"]
    rows = events(payment_audit_dir)
    assert len(rows) == 8
    assert {r["reference"] for r in rows} == {"***3457"}
    headers = [r for r in rows if r["method"] == "HEAD"]
    assert headers[0]["request"]["query"] == {"orderNumber": "***7788"}
    assert audit.read_original(headers[0])["url"] == order["checkout_url"]
    assert headers[1]["response"]["http_status"] == 302
    quotes = [r for r in rows if r["path"] == SUNLANDS_LOAD_CHECKOUT]
    assert len({r["call_id"] for r in quotes}) == 1
    assert [(r["attempt"], r["event"]) for r in quotes] == [
        (1, "request"), (1, "response"), (2, "request"), (2, "error"), (3, "request"), (3, "response")]
    assert quotes[3]["error_type"] == "ConnectTimeout" and quotes[3]["response"] is None
    assert quotes[3]["response_received"] is False and "body_write_complete" not in quotes[3]
    originals = [audit.read_original(row) for row in quotes[::2]]
    assert originals[0]["reference"] == order["reference"]
    assert b"expired_secret" in base64.b64decode(originals[0]["body_base64"])
    assert b"fresh_secret" in base64.b64decode(originals[1]["body_base64"])
    assert originals[1]["body_base64"] == originals[2]["body_base64"]
    with pytest.raises(ValueError, match="identity mismatch"):
        audit.read_original({**quotes[0], "request": quotes[2]["request"]})
    assert all(secret not in json.dumps(rows) for secret in ("_secret", "ORDER_7788", "must_not_log"))


def test_timeout_cancel_and_non_json_are_not_silently_retried(payments, payment_audit_dir):
    calls = []

    async def handle(request):
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ReadTimeout("private", request=request)
        if len(calls) == 2:
            raise asyncio.CancelledError()
        return httpx.Response(502, content=b"<html>private</html>")

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            async def send():
                return await payments._sunlands_post(SUNLANDS_QUERY_ORDER,
                    urlencode({"orderSerialNos": '["OFFLINE_ORDER_7788"]', "orderContent": '["PAY","ITEM"]'}).encode(),
                    "application/x-www-form-urlencoded", gateway=client)
            with pytest.raises(httpx.ReadTimeout):
                await send()
            with pytest.raises(asyncio.CancelledError):
                await send()
            assert (await send()).content == b"<html>private</html>"

    asyncio.run(run())
    rows = events(payment_audit_dir)
    assert len(calls) == 3 and len(rows) == 6
    assert [r.get("error_type") for r in rows[1::2]] == ["ReadTimeout", "CancelledError", None]
    assert len({r["call_id"] for r in rows}) == 3
    assert rows[0]["request"]["body"]["orderSerialNos"] == ["***7788"]
    for row, sent in zip(rows[::2], calls, strict=True):
        assert base64.b64decode(audit.read_original(row)["body_base64"]) == sent.content
    assert rows[-1]["response"]["body"] == "[unparseable]"
    assert "private" not in json.dumps(rows)


def test_stalled_disk_and_failed_write_do_not_block_or_change_result(
        payments, payment_audit_dir, monkeypatch, caplog):
    release = Event()
    io_started = Event()
    old_append = audit._append

    def slow_write(path, line):
        io_started.set()
        release.wait(5)
        old_append(path, line)

    payment_audit_dir.write_text("not a directory")
    monkeypatch.setattr(audit, "_append", slow_write)
    calls = []

    async def run():
        async def handle(request):
            calls.append(request)
            return httpx.Response(200, json={"code": 1, "data": {"actionType": "RELOAD"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await payments._sunlands_checkout_post(SUNLANDS_PAY_SINGLE, wallet_form(), "zh-CN",
                                                          "launch_failed", gateway=client)

    try:
        assert asyncio.run(asyncio.wait_for(run(), 1)) == {"actionType": "RELOAD"}
        assert len(calls) == 1 and io_started.wait(1)
    finally:
        release.set()
        audit._WRITER.submit(lambda: None).result(timeout=5)
    assert caplog.text.count("Sunlands audit fallback") == 2
    assert "secret-signature" not in caplog.text


def test_private_export_preserves_exact_url_form_and_duplicate_keys(payments, payment_audit_dir, tmp_path):
    body = b"mobile=13000000000&itemTitle=A%20B&extra=x+y&extra=%2b&empty=&returnUrl=%23payment-return%3Dsecret"
    sent = []

    async def run():
        def handle(request):
            sent.append(request)
            return httpx.Response(200, json={"flag": "1"})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle), params={"test": "hidden-value"}) as client:
            await payments._sunlands_post(SUNLANDS_CREATE_ORDER, body, "application/x-www-form-urlencoded",
                                          gateway=client, audit=audit.SunlandsCall("000000123456", "create"))

    asyncio.run(run())
    start, end = events(payment_audit_dir)
    original = tmp_path / "request.json"
    args = (start["started_at"][:10], start["call_id"], 1, original)
    audit.export_request(*args)
    out = json.loads(original.read_text(encoding="utf-8"))
    assert out["reference"] == "000000123456"
    assert out["url"] == str(sent[0].url) and "?test=hidden-value" in out["url"]
    assert out["encoded_form"].encode() == sent[0].content == body
    assert out["parameters"][2:5] == [["extra", "x y"], ["extra", "+"], ["empty", ""]]
    assert out["capture_stage"] == "prepared" and "raw_headers" not in out
    assert out["outcome"]["http_status"] == 200 and end["response_received"]
    assert not any(s in json.dumps(start) for s in ("13000000000", "hidden-value", "secret", "000000123456"))
    assert "fixture-key" not in json.dumps(out)
    assert "proxy-authorization" not in out["headers"]
    with pytest.raises(FileExistsError):
        audit.export_request(*args)
    key = tmp_path / ".sunlands-keys" / "requests.key"
    if os.name == "posix":
        assert all(not file.stat().st_mode & 0o077 for file in [key, original, *payment_audit_dir.iterdir()])
    key.unlink()
    with pytest.raises(FileNotFoundError):
        audit.read_original(start)
    assert not key.exists()
    audit._request_cipher(payment_audit_dir, create=True)
    with pytest.raises(InvalidToken):
        audit.read_original(start)


def test_encryption_failure_keeps_only_redacted_record(payments, payment_audit_dir, tmp_path, caplog):
    (tmp_path / ".sunlands-keys").write_text("unavailable")

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200))) as client:
            return await payments._sunlands_post(SUNLANDS_PAY_SINGLE, urlencode(wallet_form()).encode(),
                                                  "application/x-www-form-urlencoded", gateway=client)

    assert asyncio.run(run()).status_code == 200
    start, end = events(payment_audit_dir)
    assert end["response_received"] and "encrypted" not in start["request"]
    assert "original_request_unavailable" in caplog.text
    assert "secret-signature" not in json.dumps(start) + caplog.text
    with pytest.raises(ValueError, match="No original"):
        audit.export_request(start["started_at"][:10], start["call_id"], 1, tmp_path / "missing.json")


def test_real_loopback_transport_records_body_write_before_response_failure(payments, payment_audit_dir):
    received = []

    async def peer(reader, writer):
        headers = await reader.readuntil(b"\r\n\r\n")
        length = int(headers.lower().split(b"content-length: ")[1].split(b"\r\n")[0])
        received.append(await reader.readexactly(length))
        writer.close()
        await writer.wait_closed()

    async def run():
        async with await asyncio.start_server(peer, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            url = f"http://127.0.0.1:{port}/local-quote"
            async with httpx.AsyncClient(trust_env=False) as gateway:
                with pytest.raises(httpx.RemoteProtocolError):
                    await payments._load_sunlands_quote(gateway, url, b"sign=offline-only", {}, audit.SunlandsCall())

    asyncio.run(run())
    start, end = events(payment_audit_dir)
    assert received == [base64.b64decode(audit.read_original(start)["body_base64"])]
    assert end["body_write_complete"] and not end["response_received"]


@pytest.mark.parametrize("status", [200, 504, None])
def test_signed_gateway_capture_matches_bytes_read_by_peer(payments, payment_audit_dir, tmp_path, caplog, status):
    received = []
    body = b"mobile=13000000000&itemTitle=A%20B&extra=x+y&extra=%2b&empty=&returnUrl=%23payment-return%3Dsecret"

    async def peer(reader, writer):
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            length = int(head.lower().split(b"content-length: ")[1].split(b"\r\n")[0])
            received.append(head + await reader.readexactly(length))
            if status is None:
                await reader.read()
            else:
                writer.write(f"HTTP/1.1 {status} Reply\r\nContent-Length: 2\r\n\r\n{{}}".encode())
                await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    async def final_header(request):
        request.headers["X-Late-Header"] = "only-at-send"

    async def run():
        async with await asyncio.start_server(peer, "127.0.0.1", 0) as server:
            payments.settings.sunlands_base_url = "http://127.0.0.1:%d" % server.sockets[0].getsockname()[1]
            async with httpx.AsyncClient(trust_env=False, event_hooks={"request": [final_header]},
                                         params={"test": "hidden+query"},
                                         headers=[("X-Repeat", "one"), ("x-repeat", "two")]) as gateway:
                call = payments._sunlands_post(SUNLANDS_CREATE_ORDER, body, "application/x-www-form-urlencoded",
                                               audit=audit.SunlandsCall("000000123456", "create"),
                                               gateway=gateway, timeout=httpx.Timeout(3, read=0.3))
                if status is None:
                    with pytest.raises(httpx.ReadTimeout):
                        await call
                else:
                    assert (await call).status_code == status

    asyncio.run(run())
    start, end = events(payment_audit_dir)
    assert len(received) == 1 and start["capture_stage"] == "http11.send_request_headers.started"
    output = tmp_path / "actual.json"
    audit.export_request(start["started_at"][:10], start["call_id"], 1, output)
    saved = json.loads(output.read_text(encoding="utf-8"))
    assert saved["outcome"]["headers_write_complete"] and saved["outcome"]["body_write_complete"]
    assert saved["outcome"]["response_received"] == (status is not None)
    if status is None:
        assert saved["outcome"]["error_type"] == "ReadTimeout"
    else:
        assert saved["outcome"]["http_status"] == status
    assert saved["url"] == payments.settings.sunlands_base_url + SUNLANDS_CREATE_ORDER + "?test=hidden%2Bquery"
    assert saved["headers"]["x-late-header"] == "only-at-send"
    assert [v for k, v in saved["raw_headers"] if k.lower() == "x-repeat"] == ["one", "two"]
    assert saved["headers"]["proxy-authorization"].startswith("hmac ")
    assert saved["headers"]["digest"] == "SHA-256=" + base64.b64encode(sha256(body).digest()).decode()
    head = [f'{saved["method"]} {saved["target"]} HTTP/1.1', *(f"{k}: {v}" for k, v in saved["raw_headers"])]
    assert received[0] == ("\r\n".join(head) + "\r\n\r\n").encode("latin-1") + base64.b64decode(saved["body_base64"])
    assert saved["encoded_form"].encode() == body and "fixture-key" not in output.read_text(encoding="utf-8")
    public = json.dumps([start, end]) + caplog.text
    for private in ("only-at-send", "13000000000", "hidden%2Bquery", "fixture-key",
                    saved["headers"]["proxy-authorization"], saved["headers"]["digest"]):
        assert private not in public


def test_failed_connect_tunnel_does_not_count_as_gateway_write(payments, payment_audit_dir):
    async def proxy(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 502 Failed\r\nContent-Length: 0\r\n\r\n")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async def run():
        async with await asyncio.start_server(proxy, "127.0.0.1", 0) as server:
            address = "http://127.0.0.1:%d" % server.sockets[0].getsockname()[1]
            async with httpx.AsyncClient(proxy=address, trust_env=False) as gateway:
                with pytest.raises(httpx.ProxyError):
                    await payments._sunlands_post(SUNLANDS_QUERY_ORDER, b"orderSerialNos=[]",
                                                   "application/x-www-form-urlencoded", gateway=gateway)

    asyncio.run(run())
    start, end = events(payment_audit_dir)
    assert start["capture_stage"] == "prepared" and "raw_headers" not in audit.read_original(start)
    assert end["error_type"] == "ProxyError" and not end["response_received"]
    assert "headers_write_complete" not in end and "body_write_complete" not in end


def test_quote_retry_has_separate_originals_before_any_response(payments, payment_audit_dir, monkeypatch):
    from backend.app import life_card_payments

    monkeypatch.setattr(life_card_payments, "SUNLANDS_LOAD_CHECKOUT_TIMEOUT", httpx.Timeout(2, read=0.6))
    observed = []
    body = b"sign=offline%2Btest"

    async def peer(reader, writer):
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            await reader.readexactly(len(body))
            observed.append((head, await asyncio.to_thread(events, payment_audit_dir)))
            if len(observed) == 1:
                await reader.read()
            else:
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    async def tag_attempt(request):
        request.headers["X-Attempt"] = str(len(observed) + 1)

    async def run():
        async with await asyncio.start_server(peer, "127.0.0.1", 0) as server:
            payments.settings.sunlands_base_url = "http://127.0.0.1:%d" % server.sockets[0].getsockname()[1]
            async with httpx.AsyncClient(trust_env=False, event_hooks={"request": [tag_attempt]}) as gateway:
                response = await payments._sunlands_post(SUNLANDS_LOAD_CHECKOUT, body,
                                                          "application/x-www-form-urlencoded", gateway=gateway)
                assert response.status_code == 200

    asyncio.run(run())
    first, timeout, second, success = events(payment_audit_dir)
    assert first["call_id"] == second["call_id"] and [first["attempt"], second["attempt"]] == [1, 2]
    assert timeout["error_type"] == "ReadTimeout" and success["response_received"]
    assert len(observed) == 2
    for i, (head, saved) in enumerate(observed, 1):
        assert saved[-1] == (first if i == 1 else second)
        captured = audit.read_original(saved[-1])
        assert captured["headers"]["x-attempt"] == str(i) and f"X-Attempt: {i}\r\n".encode() in head
        assert base64.b64decode(captured["body_base64"]) == body
