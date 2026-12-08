"""Send first-party conversion events and check Meta's receipt."""

import json
import re
from ipaddress import ip_address

import httpx

TAROT_PURCHASE_PIXEL_ID = "1021036334378854"


def meta_opted_out(request):
    return request.headers.get("sec-gpc") == "1" or request.headers.get("dnt") == "1"


def meta_user_data(request):
    data = {"client_user_agent": request.headers.get("user-agent", "")[:1024]}
    if request.client:
        try:
            data["client_ip_address"] = str(ip_address(request.client.host))
        except ValueError:
            pass
    for cookie, pattern in (("fbp", r"[0-9]{1,20}"), ("fbc", r"[A-Za-z0-9_.-]{1,256}")):
        value = request.cookies.get("_" + cookie, "")
        if re.fullmatch(r"fb\.[0-9]{1,3}\.[0-9]{13}\." + pattern, value):
            data[cookie] = value
    return data


def send_meta_event(pixel_id: str, access_token: str, event: dict) -> bool:
    try:
        with httpx.Client(timeout=httpx.Timeout(5, connect=2), follow_redirects=False) as client:
            response = client.post(
                f"https://graph.facebook.com/v25.0/{pixel_id}/events",
                data={"data": json.dumps([event]), "access_token": access_token},
            )
            response.raise_for_status()
            receipt = response.json()
    except (httpx.HTTPError, ValueError):
        return False
    return isinstance(receipt, dict) and receipt.get("events_received") == 1 and "error" not in receipt
