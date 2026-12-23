import json
import time
from datetime import date, timedelta
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile
from xml.etree import ElementTree as ET

import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend.app.landing_features import VisitInput, record_visit
from backend.app.storage import Storage
from h5_admin.lunamu_line_stats import LineFilters, PaymentFilters, add_line_routes, read_journey, visit_workbook


def test_zx_line_journey_real_visits_reports_and_scopes(postgres_url):
    store = Storage(postgres_url)
    t = time.time()-3600
    stages = [("welcome","view"),("welcome","click_welcome_start"),("birth_form","view"),
              ("birth_form","click_generate_report"),("generating_preview","generate"),("preview_report","report_ready")]
    def visit(owner, source, campaign, events, hidden=False):
        visit_id = str(uuid4())
        page_ids = {page: str(uuid4()) for page,_ in events}
        payload = VisitInput(id=visit_id, source=source,campaign=campaign, events=[
            {"sequence": i+1,"page":p,"action":a,"kind":"action","state":"hidden" if hidden else "visible",
             "page_view_id":page_ids[p],"visible_ms":i*1000 if not hidden else 0,"occurred_at":t+i}
            for i,(p,a) in enumerate(events)])
        with store.connect() as db:
            record_visit(db,payload,owner,device_type="mobile" if source=="fb" else "desktop")
            record_visit(db,payload,owner)  # Retransmits must not add clicks or visits.
            db.execute("UPDATE landing_visits SET visited_at=%s,last_activity_at=%s WHERE id=%s",(t,t+20,visit_id))
        return visit_id
    def report(v,owner,partial=False,confirmed=False,lunamu=True):
        rid = str(uuid4())
        inp={"profile":{"birth_time":None if partial else "06:04","birthplace":"sample"}}
        if lunamu: inp["lunamu"]={"goals":["career"]}
        with store.connect() as db:
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state,line_confirmed_at)
                VALUES(%s,%s,%s,%s,'{}',%s,'[]','ready',%s)""",(rid,owner,rid,json.dumps(inp),t+4,t+20 if confirmed else None))
            db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,%s)",(v,rid))
            for stage,when,ms in [("opening",5,1000),("preview",7,2000)]:
                db.execute("""INSERT INTO report_model_usage(created,report_id,phase,stage,reading,provider,model,
                    prompt_tokens,completion_tokens,cached_tokens,usage_received,validated,duration_ms)
                    VALUES(%s,%s,'preview',%s,'lunamu','test','test',0,0,0,0,1,%s)""",(t+when,rid,stage,ms))
        return rid
    a=visit("aa","fb","123",stages+[("preview_report","click_line")]*2)
    hidden=visit("aa","fb","123",[stages[0]],True)
    b=visit("bb","ig","123",stages+[("preview_report","line_qr_shown")])
    visit("cc","ads","launch",stages[:3])
    visit("test","fb","qa-smoke",stages)
    visit("direct","","",stages)
    linked=report(a,"aa")
    report(b,"bb",partial=True,confirmed=True)
    report(b,"wrong-owner",confirmed=True)
    report(b,"bb",confirmed=True,lunamu=False)
    with store.connect() as db:
        db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,%s)",(hidden,linked))
    metrics=read_journey(store,LineFilters())
    m=metrics["summary"]
    assert (m["visits"],m["visitors"],m["reports"],m["generated"],m["viewed"])==(4,3,2,2,2)
    assert (m["clicks"],m["line_people"],m["confirmed"],m["generation_ms"],m["p95_ms"])==(2,1,1,3000,3000)
    assert [s["reached"] for s in metrics["funnel"]]==[3,3,2,2,2,1]
    assert [s["lost"] for s in metrics["funnel"]]==[0,1,0,0,1,None]
    assert {r["path"] for r in metrics["paths"]}=={"complete","partial","unsubmitted"}
    assert {r["key"]:r["events"] for r in metrics["logs"] if r["key"] in ("click_line","line_qr_shown")}=={"click_line":2,"line_qr_shown":1}
    assert {r["key"]:r["events"] for r in metrics["logs"] if r["kind"]=="page"}["preview_report"]==2
    fb=read_journey(store,LineFilters(device="mobile",source="facebook",conversion="clicked",path="complete",page=99,sort="report_time"))
    assert fb["total"]==fb["page"]==1 and fb["items"][0]["wait_ms"]==1000
    direct=read_journey(store,LineFilters(source="unattributed"))
    assert direct["total"]==1 and direct["funnel"][0]["reached"]==0
    assert read_journey(store,LineFilters(source="all",exclude_test=False))["total"]==6
    empty=read_journey(store,LineFilters(path="partial",conversion="clicked"))
    assert empty["items"]==[] and empty["summary"]["generation_ms"] is None and empty["summary"]["clicks"]==0
    with ZipFile(BytesIO(visit_workbook(fb["items"]))) as z:
        sheet=ET.fromstring(z.read("xl/worksheets/sheet1.xml")); body=" ".join(sheet.itertext())
        assert a in body and "Facebook" in body and "事业发展" in body and b not in body
    with pytest.raises(HTTPException):
        LineFilters(period="custom",start_date=date.today(),end_date=date.today()+timedelta(days=2)).bounds()


def test_wallet_timings_pair_the_same_page_and_the_latest_attempt(postgres_url):
    store = Storage(postgres_url)
    now = time.time()-100
    vid, view = str(uuid4()), str(uuid4())
    actions = ["wallet_prepare", "wallet_prepared", "open_payment", "wallet_hot", "wallet_link_ready",
               "open_cashier", "wallet_launch_hidden", "open_payment", "open_payment", "wallet_request",
               "wallet_link_ready", "open_cashier", "wallet_launch_hidden"]
    events = [dict(page="preview_report", action=action, kind="action", state="visible",
                   page_view_id=view if i<12 else str(uuid4()), sequence=i+1, visible_ms=50, occurred_at=now+i)
              for i,action in enumerate(actions)]
    with store.connect() as db:
        record_visit(db, VisitInput(id=vid,events=events), "pay-timing")
    data = read_journey(store, PaymentFilters())
    timing = {r["step"]:r for r in data["wallet_timings"]}
    assert timing["prepare"]["p50_ms"] == timing["request"]["p50_ms"] == 1000
    assert timing["launch"]["samples"] == timing["launch"]["slow"] == 2
    assert timing["link"]["max_ms"] == 2000
    assert timing["hidden"]["samples"] == 1
    assert read_journey(store, PaymentFilters(source="ad"))["wallet_timings"] == []


def test_survey_page_exits_controls_and_offer_are_separate(postgres_url):
    store = Storage(postgres_url)
    now = time.time()-4000
    def put(owner, pages):
        vid = str(uuid4())
        seq = 0
        with store.connect() as db:
            for page, actions in pages:
                view_id = str(uuid4())
                events = []
                for action in actions:
                    seq += 1
                    events.append(dict(page=page,action=action,kind="action",page_view_id=view_id,
                                       state="visible",sequence=seq,visible_ms=seq*100,occurred_at=now+seq))
                visit = VisitInput(id=vid,events=events)
                record_visit(db,visit,owner)
                record_visit(db,visit,owner)
            db.execute("UPDATE landing_visits SET visited_at=%s,last_activity_at=%s WHERE id=%s",(now,now+seq,vid))
    first = [("welcome",["view","btn_gender_female","click_welcome_start"]),("birth",["view","btn_date_submit"]),
             ("time",["view","btn_time_skip"])]
    put("one",first + [("origin",["view","city_search","btn_city_select","btn_next"]),
        ("chart",["view","btn_chart_sun"]),("relationship",["view","btn_status_single"]),
        ("futureGoals",["view","btn_goal_travel"]),("sky",["view","btn_color_blue","click_generate_report"]),
        ("generating_preview",["generate"]),("preview_report",["view","report_ready","offer_seen",
            "btn_offer_qr","click_line","offer_dismiss"])])
    put("two",first + [("origin",["view","city_search","city_error","btn_city_retry","city_empty"])])
    put("three",first + [("origin",["view","btn_city_skip"]), ("chart",["view"]), ("relationship",["view"]),
        ("futureGoals",["view","btn_goal_family","btn_generate_report","click_generate_report"]),
        ("generating_preview",["generate"])])
    data = read_journey(store,PaymentFilters())
    assert [s["step"] for s in data["survey"]] == [
        "birth", "time", "origin", "chart", "relationship", "futureGoals", "generating_preview"]
    assert data["activity_labels"]["pages"]["generating_preview"] == "7 · 生成免费报告"
    assert [s["reached"] for s in data["survey"]] == [3,3,3,2,2,2,2]
    assert data["survey"][2]["lost"] == 1
    assert data["survey"][5]["lost"] == 0 and data["survey"][6]["rate"] == 1
    assert data["summary"]["generate_people"] == data["summary"]["generate_clicks"] == 2
    exported = read_journey(store,PaymentFilters(),export=True)
    assert sorted(row["generate_clicks"] for row in exported["items"]) == [0,1,1]
    assert data["summary"]["offer_line_people"] == 1
    assert any(p["key"] == "sky" for p in data["logs"])
    assert any(r["action"] == "btn_generate_report" for r in data["interactions"])
    assert data["summary"]["submitted"] == 0  # No server acknowledgement in this sample.
    assert data["summary"]["clicks"] == 1 and data["summary"]["full_clicks"] == 0
    assert data["summary"]["orders"] == 0
    assert next(p for p in data["logs"] if p["key"]=="origin")["exits"] == 1
    assert next(r for r in data["interactions"] if r["action"]=="btn_time_skip")["events"] == 3
    assert read_journey(store,PaymentFilters(conversion="city_error"))["total"] == 1
    assert read_journey(store,PaymentFilters(conversion="offer_line"))["total"] == 1


def test_payment_journey_attributes_orders_once_and_requires_verified_receipts(postgres_url):
    store = Storage(postgres_url)
    t = time.time() - 3600
    live = "https://api-prod.sunlands.com"
    base = [("welcome","view"), ("birth_form","view"), ("birth_form","click_generate_report"),
            ("generating_preview","generate"), ("preview_report","report_ready")]

    def visit(owner, *actions, entry_only=False, active=False, source="", campaign=""):
        vid = str(uuid4())
        events = base[:1] if entry_only else base + [("preview_report", a) for a in actions]
        payload = VisitInput(id=vid,source=source,campaign=campaign,events=[
            {"page": p,"action": a,"sequence": i+1,"kind": "action","state": "visible",
             "page_view_id": str(uuid4()),"visible_ms": 100,"occurred_at": t+i}
            for i,(p,a) in enumerate(events)])
        with store.connect() as db:
            record_visit(db, payload, owner, device_type="mobile")
            record_visit(db, payload, owner, device_type="mobile")
            db.execute("UPDATE landing_visits SET visited_at=%s,last_activity_at=%s WHERE id=%s",
                       (t,time.time() if active else t+40,vid))
        return vid

    def report(vid, owner, status=None, *, contact=False, associate=True, gateway=live):
        rid = str(uuid4())
        with store.connect() as db:
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state,line_contact_at)
                VALUES(%s,%s,%s,%s,'{}',%s,'[]','ready',%s)""",
                (rid,owner,rid,json.dumps({"lunamu":{"goals":["family"]}}),t+3,t+25 if contact else None))
            if associate:
                db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,%s)",(vid,rid))
            if status:
                receipt = {"state":"CREATED","gateway":gateway,"paymentStatus":"NOT_CHECKED","lunamuWallet":None}
                provider = None
                if status != "preorder":
                    receipt["lunamuWallet"] = {"startedAt":t+6}
                    if status != "started":
                        receipt["lunamuWallet"]["redirectUrl"] = "https://wallet.invalid/private"
                if status in ("paid","invalid"):
                    receipt.update(paymentStatus="PAID", paidAt=t+15)
                    provider = gateway + "/" + (rid if status=="paid" else "mismatch")
                db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,provider_order,
                    sunlands_gateway,sunlands_order_number,sunlands_order,landing_visit_id)
                    VALUES(%s,%s,'test','sunlands:sample',5900,%s,%s,%s,%s,%s)""",
                    (rid,rid,provider,gateway,rid,json.dumps(receipt),vid))
        return rid

    a = visit("a","open_payment","open_payment","open_cashier","click_line",source="fb",campaign="launch")
    rid = report(a,"a","paid",contact=True)
    report(a,"a","paid")
    again = visit("a",entry_only=True)
    with store.connect() as db:
        db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,%s)",(again,rid))
    report(visit("b","click_line"),"b","preorder")
    legacy = report(visit("c"),"c","linked",associate=False)  # Legacy order without front-end events.
    report(visit("d","open_payment","cashier_failed"),"d")
    report(visit("e","open_payment","open_cashier","click_line"),"e","invalid",contact=True)
    f = visit("f",entry_only=True)
    report(f,"f","paid",gateway="https://api-test.sunlands.com",associate=False)
    report(f,"different-owner","paid",associate=False)
    report(visit("g","open_payment",active=True),"g","started")
    report(visit("test",source="fb",campaign="qa-smoke"),"test","paid")

    data = read_journey(store, PaymentFilters(sort="amount"))
    m = data["summary"]
    assert (m["visits"],m["visitors"],m["reports"],m["orders"]) == (8,7,7,5)
    assert read_journey(store, PaymentFilters(conversion="not_clicked"))["summary"]["orders"] == 0
    assert (m["pay_people"],m["no_pay_click_people"],m["link_people"],m["paid_people"]) == (5,2,3,1)
    assert (m["paid_orders"],m["paid_amount"],m["claim_people"],m["clicked_paid_people"]) == (2,11800,1,1)
    from h5_admin.pay59_monitor import MonitorFilters
    for offset, expected in [(-1, 0), (0, 11800)]:
        with store.connect() as db:
            db.execute("""INSERT INTO pay59_media_daily(day,source,campaign,impressions,clicks,spend_minor,actor)
                          VALUES((to_timestamp(%s) AT TIME ZONE 'Asia/Shanghai')::date + %s,'fb','launch',50,2,100,'owner')""",
                       (t,offset))
        dashboard = read_journey(store, MonitorFilters(), monitor=True)
        assert dashboard["total_metrics"]["amount"] == 11800
        assert dashboard["total_metrics"]["buyers"] == 1
        assert dashboard["media"][0]["receipts"] == expected
        assert dashboard["media"][0]["spend"] == (2+offset)*100
    assert [s["reached"] for s in data["funnel"]] == [7,6,6,6,6,5,3,1,0,0]
    assert [s["lost"] for s in data["funnel"]] == [1,0,0,0,1,1,2,1,0,None]
    assert data["funnel"][6]["rate"] == 3/5 and data["funnel"][7]["overall"] == 1/7
    assert data["items"][0]["id"] == a and data["items"][0]["paid_amount"] == 11800
    assert sum(r["people"] for r in data["browsers"]) == m["pay_people"]
    assert data["browsers"][0]["browser"] == "pay_browser_unknown"
    assert "wallet.invalid" not in json.dumps(data)
    assert {r["key"]: r["events"] for r in data["logs"] if r["key"]=="open_payment"} == {"open_payment":5}
    assert sorted((r["pay_clicked"], r["linked_wallet"]) for r in data["items"] if r["pay_state"] == "unpaid") == [
        (False, False), (True, False)]
    assert all(r["linked_wallet"] for r in data["items"] if r["pay_state"] == "pending")
    for status, count in {"preorder":2, "unpaid":2, "pending":1, "failed":1, "review":1, "paid":1, "none":2,
                          "clicked":5, "not_clicked":2, "linked":3, "no_link":2, "claim":1, "cancelled":0}.items():
        assert read_journey(store, PaymentFilters(conversion=status))["total"] == count, status
    unclicked = read_journey(store, PaymentFilters(conversion="not_clicked"))
    assert unclicked["summary"]["visitors"] == m["no_pay_click_people"]
    assert again not in {v["id"] for v in unclicked["items"]}
    assert read_journey(store, PaymentFilters(exclude_test=False))["summary"]["paid_amount"] == 17700
    assert read_journey(store, PaymentFilters(source="ad",device="mobile",path="partial"))["total"] == 1
    assert read_journey(store, PaymentFilters(device="desktop"))["summary"]["paid_amount"] == 0
    app = FastAPI()
    routes = APIRouter()
    add_line_routes(routes,store,lambda: True)
    app.include_router(routes)
    with TestClient(app) as client:
        assert client.get("/h5-payment?conversion=paid&sort=amount").json()["summary"]["paid_amount"] == 11800
        assert client.get("/h5-payment?sort=other").status_code == 422
        response = client.get("/h5-payment/export?conversion=paid")
        assert response.status_code == 200
        with ZipFile(BytesIO(response.content)) as z:
            body = " ".join(ET.fromstring(z.read("xl/worksheets/sheet1.xml")).itertext())
            assert "到账金额" in body and "118.0" in body and a in body and again not in body
            assert "支付成功" in body
        for status, label in (("unpaid","未支付"), ("pending","待支付")):
            response = client.get("/h5-payment/export?conversion=" + status)
            with ZipFile(BytesIO(response.content)) as z:
                assert label in " ".join(ET.fromstring(z.read("xl/worksheets/sheet1.xml")).itertext())
    # Confirming a manual scan fills both dates at once. It is a delivery record, not a button click.
    with store.connect() as db:
        db.execute("UPDATE life_reports SET line_confirmed_at=line_contact_at WHERE id=%s",(rid,))
    manual = read_journey(store, PaymentFilters(conversion="paid"))
    assert manual["summary"]["claim_people"] == manual["funnel"][-1]["reached"] == 0
    assert manual["summary"]["paid_amount"] == 11800
    # A completed book, a customer-service click on the progress page, and a hidden
    # render are not evidence that the customer actually saw the full report.
    book_page = str(uuid4())
    def append(seq, page, action, state="visible"):
        event = VisitInput(id=a,source="fb",campaign="launch",events=[dict(page=page,action=action,
            page_view_id=book_page,sequence=seq,state=state,occurred_at=t+seq,visible_ms=seq*100)])
        with store.connect() as db:
            record_visit(db, event, "a")
            record_visit(db, event, "a")
    with store.connect() as db:
        db.execute("UPDATE life_reports SET full_state='ready' WHERE id=%s",(rid,))
    append(36,"preview_report","pay_browser_facebook")
    append(37,"report_loading","external_opened")
    append(38,"preview_report","open_cashier")
    append(39,"preview_report","wallet_return")
    append(41,"generating_full","click_line")
    append(42,"full_report","view","hidden")
    # An older progress-page help link could carry a full_report label before the book opened.
    append(43,"full_report","click_line")
    not_seen = read_journey(store, PaymentFilters(conversion="paid_not_viewed"))
    assert not_seen["summary"]["ready_paid"] == 1 and not_seen["summary"]["full_people"] == 0
    append(44,"full_report","report_ready")
    append(45,"full_report","report_ready")
    opened = read_journey(store, PaymentFilters(conversion="full"))
    assert [s["reached"] for s in opened["funnel"][-2:]] == [1,0]
    assert opened["summary"]["full_views"] == 1 and opened["summary"]["full_clicks"] == 0
    append(46,"full_report","btn_line_add")
    append(47,"full_report","click_line")
    append(48,"full_report","btn_line_qr")
    append(49,"full_report","click_line")
    done = read_journey(store, PaymentFilters(conversion="full_line"))
    assert [s["reached"] for s in done["funnel"][-2:]] == [1,1]
    assert done["summary"]["full_line_people"] == done["summary"]["paid_full_people"] == 1
    assert done["summary"]["full_clicks"] == 2 and done["items"][0]["full_ms"] == 500  # 4.9s on the page, 0.5s since the book became visible.
    assert done["summary"]["paid_amount"] == 11800
    assert done["browsers"] == [{"browser":"pay_browser_facebook","people":1,"continued":1,"launches":1,"returned":1,"paid":1}]
    assert read_journey(store, PaymentFilters(conversion="paid_not_viewed"))["total"] == 0
    with store.connect() as db:
        db.execute("""UPDATE life_card_payments SET sunlands_order=jsonb_set(
                      sunlands_order::jsonb,'{lunamuWallet}',%s::jsonb)::text WHERE report_id=%s""",
                   (json.dumps({"startedAt":t+6,"closedBankOrders":["bank-1"]}),legacy))
    closed = read_journey(store, PaymentFilters(conversion="cancelled"))
    assert closed["total"] == 1 and closed["items"][0]["pay_clicked"]
    assert closed["summary"]["paid_amount"] == 0


def test_order_count_uses_first_payment_click_per_report_across_visits(postgres_url):
    from backend.app.config import Settings
    from backend.app.main import create_app
    admin = create_app(Settings(database_url=postgres_url)).state.h5_admin
    store = admin.store
    owner = "client"
    first, second = str(uuid4()), str(uuid4())
    ids = [str(uuid4()) for _ in range(3)]
    t = time.time() - 180
    with store.connect() as db:
        for vid in (first, second):
            record_visit(db, VisitInput(id=vid), owner, device_type="mobile")
            db.execute("UPDATE landing_visits SET visited_at=%s WHERE id=%s", (t, vid))
        for rid in ids:
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state)
                          VALUES(%s,%s,%s,'{"lunamu":{}}','{}',%s,'[]','ready')""",(rid,owner,rid,t))
            db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,
                       sunlands_gateway,sunlands_order,landing_visit_id)
                       VALUES(%s,%s,'test','sunlands:sample',5900,'https://api-prod.sunlands.com',
                              '{"state":"CREATED","delivery":"line","lunamuWallet":null}',%s)""",(rid,rid,first))
    def clicks(vid, rid, seq, kind="action"):
        batch = VisitInput(id=vid,events=[dict(page="preview_report",action="open_payment",kind=kind,
            payment_report_id=rid,sequence=seq,state="visible",page_view_id=str(uuid4()),visible_ms=0,occurred_at=t+seq)])
        with store.connect() as db:
            record_visit(db,batch,owner)
            record_visit(db,batch,owner)
    clicks(first,ids[2],1,"state")
    assert admin.overview(7)["metrics"]["orders"] == 0
    assert read_journey(store,PaymentFilters())["summary"]["orders"] == 0
    clicks(second,ids[0],12)
    clicks(first,ids[0],2)
    clicks(first,ids[0],3)
    clicks(first,ids[1],4)
    assert admin.overview(7)["metrics"]["orders"] == 2
    visit = read_journey(store,PaymentFilters(conversion="ordered"))
    assert visit["total"] == 1 and visit["items"][0]["id"] == first
    assert visit["items"][0]["order_count"] == 2 and visit["items"][0]["first_click_at"] == t+2
    data = read_journey(store,PaymentFilters())
    assert data["summary"]["pay_people"] == 1 and data["summary"]["orders"] == 2
    assert data["summary"]["paid_amount"] == 0 and data["summary"]["paid_orders"] == 0
    assert sum(r["orders"] for r in data["channels"]) == sum(r["orders"] for r in data["paths"]) == 2
    assert {r["id"]: r["order_count"] for r in data["items"]} == {first:2,second:0}
    # The overview opens a report-level list. Preorders and repeated clicks are absent,
    # even when several reports belong to the same visit.
    detail = admin.records("orders", 7, "", "", "", 1, 25, time_basis="clicked")
    assert detail["total"] == 2
    assert [(item["report_id"], item["first_click_at"]) for item in detail["items"]] == [
        (ids[1], t+4), (ids[0], t+2)]
    assert admin.records("orders", 7, "", "", "", 1, 25)["total"] == 3
    # A click without a payment row still counts. A pre-order can predate the chosen range.
    with store.connect() as db:
        db.execute("DELETE FROM life_card_payments WHERE report_id=%s", (ids[1],))
        db.execute("UPDATE life_card_payments SET sunlands_order=jsonb_set(sunlands_order::jsonb, "
                   "'{createdAt}', to_jsonb(%s::double precision))::text WHERE report_id=%s", (t-8*86400, ids[0]))
    detail = admin.records("orders", 7, "", "", "", 1, 1, time_basis="clicked")
    assert detail["total"] == admin.overview(7)["metrics"]["orders"] == 2
    assert detail["items"][0]["status"] == "none" and detail["items"][0]["amount"] is None
    match = admin.records("orders", 7, ids[0], "unpaid", "", 1, 25, time_basis="clicked")
    assert match["total"] == 1 and match["items"][0]["report_id"] == ids[0]
    assert admin.records("orders", 7, "", "", "", 1, 25, time_basis="verified")["total"] == 0


def test_order_status_and_verified_revenue_agree_across_admin_pages(postgres_url):
    from backend.app.config import Settings
    from backend.app.main import create_app

    admin = create_app(Settings(database_url=postgres_url)).state.h5_admin
    now = time.time()
    gateway = "https://api-prod.sunlands.com"
    expected, visits = {}, {}
    with admin.store.connect() as db:
        for state, status, order_state, visit_state in [
            ("CREATED", "CANCELLED", "cancelled", "cancelled"),
            ("CREATED", "FAILED", "failed", "failed"),
            ("CREATED", "UNKNOWN", "needs_review", "review"),
            ("NOT_SENT", "NOT_CHECKED", "create_failed", "failed"),
            ("REJECTED", "NOT_CHECKED", "create_failed", "failed"),
            ("CREATED", "CHECK_FAILED", "check_failed", "review"),
            ("CREATED", "PENDING", "pending", "pending"),
            ("CREATED", "PAID", "paid", "paid"),
            ("CREATED", "PAID", "needs_review", "review"),
        ]:
            vid, rid = str(uuid4()), str(uuid4())
            record_visit(db, VisitInput(id=vid), rid)
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state)
                          VALUES(%s,%s,%s,'{"lunamu":{}}','{}',%s,'[]','ready')""", (rid, rid, rid, now))
            number = "" if status == "PAID" and order_state == "needs_review" else rid
            receipt = {"state": state, "gateway": gateway, "paymentStatus": status, "paidAt": now,
                       "delivery": "line", "lunamuWallet": {"startedAt": now, "redirectUrl": "https://wallet.invalid"}}
            db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,provider_order,
                          sunlands_gateway,sunlands_order_number,sunlands_order,landing_visit_id)
                          VALUES(%s,%s,'test','sunlands:sample',5900,%s,%s,%s,%s,%s)""",
                       (rid, rid, gateway + "/" + number if status == "PAID" else None,
                        gateway, number, json.dumps(receipt), vid))
            expected[rid], visits[vid] = order_state, visit_state
    listed = admin.records("orders", 7, "", "", "", 1, 25)
    assert {r["report_id"]: r["status"] for r in listed["items"]} == expected
    data = read_journey(admin.store, PaymentFilters())
    assert {r["id"]: r["pay_state"] for r in data["items"]} == visits
    overview = admin.overview(7)["metrics"]
    assert data["summary"]["paid_amount"] == overview["revenue"] == 5900
    assert data["summary"]["paid_orders"] == overview["paid"] == 1


def test_preparation_failures_are_separate_from_failed_clicks(postgres_url):
    from backend.app.config import Settings
    from backend.app.main import create_app

    admin = create_app(Settings(database_url=postgres_url)).state.h5_admin
    t = time.time()-60
    with admin.store.connect() as db:
        for i, state in enumerate(("NOT_SENT", "UNKNOWN", "NOT_SENT")):
            rid, vid = str(uuid4()), str(uuid4())
            events = [dict(page="preview_report",action="report_ready",page_view_id=str(uuid4()),
                           sequence=1,state="visible",visible_ms=0,occurred_at=t)]
            if i==2:
                events.append(dict(events[0],sequence=2,action="open_payment",payment_report_id=rid))
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state)
                          VALUES(%s,%s,%s,'{"lunamu":{}}','{}',%s,'[]','ready')""", (rid,rid,rid,t))
            record_visit(db, VisitInput(id=vid,events=events), rid)
            receipt = {"state":state,"paymentStatus":"NOT_CHECKED","delivery":"line","lunamuWallet":None}
            db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,
                       sunlands_gateway,sunlands_order,landing_visit_id)
                       VALUES(%s,%s,'test','sunlands:sample',5900,'https://api-prod.sunlands.com',%s,%s)""",
                       (rid,rid,json.dumps(receipt),vid))
    overview = admin.overview(7)["metrics"]
    assert (overview["orders"],overview["prepare_issues"],overview["order_issues"]) == (1,2,1)
    assert admin.records("orders",7,"","prepare_failed","",1,25)["total"] == 2
    assert read_journey(admin.store,PaymentFilters(conversion="failed"))["total"] == 1
    prep = read_journey(admin.store,PaymentFilters(conversion="prepare_failed"))
    assert prep["total"] == prep["summary"]["prepare_issues"] == 2
    assert prep["summary"]["pay_people"] == prep["summary"]["paid_amount"] == 0


def test_paid_view_matches_the_same_report_across_visits_without_duplicating_revenue(postgres_url):
    store = Storage(postgres_url)
    t = time.time()-600
    owner = "returning"
    original, later, unrelated, paid, other = [str(uuid4()) for _ in range(5)]
    gateway = "https://api-prod.sunlands.com"
    def shown(vid, report, sequence=1, visitor=owner):
        event = dict(page="full_report",action="report_ready",state="visible",page_view_id=str(uuid4()),
                     sequence=sequence,visible_ms=10,occurred_at=t+60,payment_report_id=report)
        with store.connect() as db:
            record_visit(db,VisitInput(id=vid,events=[event]),visitor)
    with store.connect() as db:
        record_visit(db,VisitInput(id=original,source="fb",campaign="新年 ๒๕๗๐"),owner)
        for rid in (paid,other):
            db.execute("""INSERT INTO life_reports(id,owner,fingerprint,input,chart,created,preview,preview_state,full_state)
                    VALUES(%s,%s,%s,'{"lunamu":{}}','{}',%s,'[]','ready','ready')""",(rid,owner,rid,t))
        receipt = {"state":"CREATED","paymentStatus":"PAID","paidAt":t+5,"lunamuWallet":{"startedAt":t}}
        db.execute("""INSERT INTO life_card_payments(reference,report_id,network,merchant,amount,provider_order,
                      sunlands_gateway,sunlands_order_number,sunlands_order,landing_visit_id)
                      VALUES(%s,%s,'test','sunlands:sample',5900,%s,%s,%s,%s,%s)""",
                   (paid,paid,gateway+'/'+paid,gateway,paid,json.dumps(receipt),original))
    shown(unrelated,paid,visitor="different-owner")
    shown(later,other)
    missed = PaymentFilters(conversion="paid_not_viewed")
    assert read_journey(store,missed)["total"] == 1
    shown(later,paid,2)
    shown(later,paid,3)
    assert read_journey(store,missed)["total"] == 0
    data = read_journey(store,PaymentFilters(source="facebook"))
    assert data["summary"]["paid_full_people"] == data["summary"]["paid_orders"] == 1
    assert data["summary"]["paid_amount"] == 5900
    assert data["items"][0]["paid_viewed"] and data["items"][0]["full_views"] == 0
    # Older viewers had no explicit report. An ambiguous visit must not be guessed.
    with store.connect() as db:
        db.execute("UPDATE landing_visit_activity SET report_id=NULL WHERE visit_id=%s",(later,))
        for rid in (paid,other):
            db.execute("INSERT INTO landing_visit_reports(visit_id,report_id) VALUES(%s,%s)",(later,rid))
    assert read_journey(store,missed)["total"] == 1
    with store.connect() as db:
        db.execute("DELETE FROM landing_visit_reports WHERE visit_id=%s AND report_id=%s",(later,other))
    assert read_journey(store,missed)["total"] == 0


def test_visible_visitors_generation_events_unicode_and_loss_counter(postgres_url):
    from backend.app.config import Settings
    from backend.app.main import create_app
    admin = create_app(Settings(database_url=postgres_url)).state.h5_admin
    t = time.time()-60
    with admin.store.connect() as db:
        for i, state in enumerate(("visible","hidden","visible")):
            vid, page_id = str(uuid4()), str(uuid4())
            actions = [("welcome","view"),("generating_preview","generate"),("generating_preview","retry_generation")]
            if i==2:
                actions = [("welcome","browser_prerender")]
            sample = VisitInput(id=vid,source="fb",campaign="清迈 สงกรานต์ ๒๕๗๐",dropped_events=4,events=[
                dict(page=p,action=a,sequence=j,state=state,visible_ms=100,page_view_id=page_id,occurred_at=t+j)
                for j,(p,a) in enumerate(actions,1)])
            record_visit(db,sample,vid)
            record_visit(db,sample.model_copy(update={"dropped_events":2}),vid)
    metrics = admin.overview(7)["metrics"]
    assert (metrics["visits"],metrics["visitors"],metrics["unseen_visits"]) == (3,1,2)
    flow = admin.visit_funnel(7)["report_flow"]["generation_page"]
    assert flow == {"people":1,"visits":1,"events":1}
    data = read_journey(admin.store,PaymentFilters(source="facebook"))
    assert data["summary"]["dropped_events"] == 12
    assert data["summary"]["visitors"] == data["summary"]["no_pay_click_people"] == 1
    assert read_journey(admin.store,PaymentFilters(conversion="not_clicked"))["total"] == 1


def test_line_dashboard_and_export_require_admin():
    app=FastAPI(); routes=APIRouter()
    def deny(): raise HTTPException(403,"admin_permission_denied")
    add_line_routes(routes,None,deny);app.include_router(routes,prefix="/api/admin/zxpay")
    with TestClient(app) as client:
        for path in ("/line-friends","/line-friends/export","/h5-payment","/h5-payment/export"):
            assert client.get("/api/admin/zxpay"+path).status_code==403
            assert client.get("/api/admin"+path).status_code==404
