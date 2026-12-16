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
    data = read_journey(store,PaymentFilters())
    assert [s["reached"] for s in data["survey"]] == [2,2,2,1,1,1,1,1]
    assert data["survey"][2]["lost"] == 1
    assert data["summary"]["submitted"] == data["summary"]["offer_line_people"] == 1
    assert data["summary"]["clicks"] == 1 and data["summary"]["full_clicks"] == 0
    assert data["summary"]["orders"] == 0
    assert next(p for p in data["logs"] if p["key"]=="origin")["exits"] == 1
    assert next(r for r in data["interactions"] if r["action"]=="btn_time_skip")["events"] == 2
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
                    VALUES(%s,%s,'test','sunlands:sample',3200,%s,%s,%s,%s,%s)""",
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
    assert (m["paid_orders"],m["paid_amount"],m["claim_people"],m["clicked_paid_people"]) == (2,6400,1,1)
    assert [s["reached"] for s in data["funnel"]] == [7,6,6,6,6,5,3,1,0,0]
    assert [s["lost"] for s in data["funnel"]] == [1,0,0,0,1,1,2,1,0,None]
    assert data["funnel"][6]["rate"] == 3/5 and data["funnel"][7]["overall"] == 1/7
    assert data["items"][0]["id"] == a and data["items"][0]["paid_amount"] == 6400
    assert "wallet.invalid" not in json.dumps(data)
    assert {r["key"]: r["events"] for r in data["logs"] if r["key"]=="open_payment"} == {"open_payment":5}
    assert sorted((r["pay_clicked"], r["linked_wallet"]) for r in data["items"] if r["pay_state"] == "unpaid") == [
        (False, False), (True, False)]
    assert all(r["linked_wallet"] for r in data["items"] if r["pay_state"] == "pending")
    for status, count in {"preorder":2, "unpaid":2, "pending":1, "failed":1, "review":1, "paid":1, "none":2,
                          "clicked":5, "not_clicked":3, "linked":3, "no_link":2, "claim":1, "cancelled":0}.items():
        assert read_journey(store, PaymentFilters(conversion=status))["total"] == count, status
    assert read_journey(store, PaymentFilters(exclude_test=False))["summary"]["paid_amount"] == 9600
    assert read_journey(store, PaymentFilters(source="ad",device="mobile",path="partial"))["total"] == 1
    assert read_journey(store, PaymentFilters(device="desktop"))["summary"]["paid_amount"] == 0
    app = FastAPI()
    routes = APIRouter()
    add_line_routes(routes,store,lambda: True)
    app.include_router(routes)
    with TestClient(app) as client:
        assert client.get("/h5-payment?conversion=paid&sort=amount").json()["summary"]["paid_amount"] == 6400
        assert client.get("/h5-payment?sort=other").status_code == 422
        response = client.get("/h5-payment/export?conversion=paid")
        assert response.status_code == 200
        with ZipFile(BytesIO(response.content)) as z:
            body = " ".join(ET.fromstring(z.read("xl/worksheets/sheet1.xml")).itertext())
            assert "到账金额" in body and "64.0" in body and a in body and again not in body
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
    assert manual["summary"]["paid_amount"] == 6400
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
    assert done["summary"]["full_clicks"] == 2 and done["items"][0]["full_ms"] == 4900
    assert done["summary"]["paid_amount"] == 6400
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
                       VALUES(%s,%s,'test','sunlands:sample',3200,'https://api-prod.sunlands.com',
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


def test_line_dashboard_and_export_require_admin():
    app=FastAPI(); routes=APIRouter()
    def deny(): raise HTTPException(403,"admin_permission_denied")
    add_line_routes(routes,None,deny);app.include_router(routes,prefix="/api/admin/zxpay")
    with TestClient(app) as client:
        for path in ("/line-friends","/line-friends/export","/h5-payment","/h5-payment/export"):
            assert client.get("/api/admin/zxpay"+path).status_code==403
            assert client.get("/api/admin"+path).status_code==404
