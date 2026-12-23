"""Move one pending TrueMoney checkout to a second browser without sharing the owner key."""
import hashlib
import json
import secrets
import time
from urllib.parse import urlsplit

from fastapi import HTTPException
from pydantic import Field

from .schemas import Input


TICKET_SECONDS = 5 * 60
BROWSER_SECONDS = 24 * 3600


class CheckoutTicket(Input):
    ticket: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")


def _digest(ticket):
    return hashlib.sha256(ticket.encode("ascii")).hexdigest()


def issue_ticket(store, report_id, owner, target, visit_id):
    # Only after a real channel URL was saved. Publishing a new ticket invalidates
    # the previous unused one, without cancelling a browser that already redeemed.
    if urlsplit(target).hostname != "tmn.app.link":
        return None
    ticket = secrets.token_urlsafe(32)
    now = time.time()
    with store.connect() as db:
        row = db.execute("""
            UPDATE life_card_payments p SET sunlands_order=jsonb_set(p.sunlands_order::jsonb,
                '{lunamuTransfer}', jsonb_build_object('digest',%s::text,'until',%s::double precision,
                  'attempt',p.sunlands_order::jsonb#>'{lunamuWallet,startedAt}',
                  'visit',(SELECT v.id FROM landing_visits v WHERE v.owner=r.owner
                      AND v.id=coalesce(p.landing_visit_id,%s) AND (v.id=p.landing_visit_id OR EXISTS (
                        SELECT 1 FROM landing_visit_reports l WHERE l.visit_id=v.id AND l.report_id=p.report_id)))))::text
            FROM life_reports r WHERE r.id=p.report_id AND r.id=%s AND r.owner=%s
              AND p.provider_order IS NULL AND p.sunlands_order::jsonb#>>'{lunamuWallet,redirectUrl}'=%s
              AND p.sunlands_order::jsonb#>>'{lunamuWallet,method}'='FM_ANTOM_TRUEMONEY'
            RETURNING p.report_id
        """, (_digest(ticket), now + TICKET_SECONDS, visit_id, report_id, owner, target)).fetchone()
    return ticket if row else None


def redeem_ticket(payments, report_id, ticket, browser):
    # Lock the order so competing tabs cannot bind one ticket to two browsers.
    with payments.store.connect() as db:
        row = db.execute("""
            SELECT p.* FROM life_card_payments p JOIN life_reports r ON r.id=p.report_id
            WHERE p.report_id=%s AND jsonb_typeof(r.input::jsonb->'lunamu')='object'
              AND p.sunlands_order::jsonb#>>'{lunamuTransfer,digest}'=%s FOR UPDATE OF p
        """, (report_id, _digest(ticket))).fetchone()
        if not row:
            raise HTTPException(410, "checkout_transfer_expired")
        details = json.loads(row["sunlands_order"])
        pending = details["lunamuTransfer"]
        wallet = details.get("lunamuWallet") or {}
        now = time.time()
        paid = payments.verified_sunlands_order(row)
        if pending["until"] <= now or pending["attempt"] != wallet.get("startedAt"):
            raise HTTPException(410, "checkout_transfer_expired")
        target = None if paid else wallet.get("redirectUrl")
        if not paid and (not target or wallet.get("closedBankOrders") or details.get("paymentStatus") in
                         ("PAID", "UNKNOWN", "CHECK_FAILED", "CANCELLED", "REVOKED", "FAILED")):
            raise HTTPException(410, "checkout_transfer_expired")
        grant = {"browser": browser, "until": now + BROWSER_SECONDS, "visit": pending["visit"]}
        db.execute("""
            UPDATE life_card_payments SET sunlands_order=jsonb_set(
                sunlands_order::jsonb-'lunamuTransfer','{lunamuBrowser}',%s::jsonb)::text
            WHERE reference=%s
        """, (json.dumps(grant), row["reference"]))
    return {"redirect_url": target, "paid": paid, "visit_id": grant["visit"], "expires": grant["until"]}


def scoped_owner(store, request, browser, report_id, *, visit_id=None):
    # Called only from the selected report's read/checkout routes and its own
    # visit events. Never authorize report lists, app login, edits or deletion.
    if not report_id or request.headers.get("X-ZX-Report") != report_id:
        return browser
    with store.connect() as db:
        grant = db.execute("""
            SELECT r.owner,p.sunlands_order::jsonb#>>'{lunamuBrowser,visit}' AS visit
            FROM life_card_payments p JOIN life_reports r ON r.id=p.report_id
            WHERE r.id=%s AND p.sunlands_order::jsonb#>>'{lunamuBrowser,browser}'=%s
              AND (p.sunlands_order::jsonb#>>'{lunamuBrowser,until}')::double precision>%s
        """, (report_id, browser, time.time())).fetchone()
    if grant and (visit_id is None or grant["visit"] == str(visit_id)):
        return grant["owner"]
    return browser
