"""Use the FATE workspace session for the paid ZX project."""
import hmac
import re

import httpx
from fastapi import HTTPException, Request


class SharedAdminSession:
    def __init__(self, host, same_origin, cookie):
        self.host = host
        self.same_origin = same_origin
        self.cookie = cookie

    def session(self, request: Request):
        if request.url.hostname != self.host:
            raise HTTPException(404, "admin_project_unavailable")
        token = request.cookies.get(self.cookie, "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
            raise HTTPException(401, "admin_login_required")
        # The central app changes names on rollout. Use its stable internal gateway,
        # verifying the TLS certificate against the configured workspace hostname.
        try:
            with httpx.Client(trust_env=False, timeout=4, follow_redirects=False,
                              cookies={self.cookie: token}) as client:
                response = client.get("https://astro-life-gateway/api/admin/session",
                                      headers={"Host": self.host}, extensions={"sni_hostname": self.host})
            if response.status_code in (401, 403):
                raise HTTPException(response.status_code, "admin_login_required")
            response.raise_for_status()
            current = response.json()
        except (httpx.HTTPError, ValueError):
            raise HTTPException(503, "admin_session_service_unavailable") from None
        if not isinstance(current, dict) or current.get("zxpay_project") is not True:
            raise HTTPException(403, "admin_permission_denied")
        if (current.get("role") not in ("admin", "report_support") or not current.get("username")
                or not isinstance(current.get("csrf"), str) or not current["csrf"]):
            raise HTTPException(403, "admin_permission_denied")
        return current

    def write_session(self, request: Request):
        self.same_origin(request)
        current = self.session(request)
        if not hmac.compare_digest(request.headers.get("x-csrf-token", ""), current["csrf"]):
            raise HTTPException(403, "admin_csrf_required")
        return current
