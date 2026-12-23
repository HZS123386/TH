from datetime import date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.landing_features import VisitInput, record_visit
from backend.app.main import create_app
from backend.app.storage import Storage
from h5_admin import pay59_media as media
from h5_admin.lunamu_line_stats import BEIJING, PaymentFilters, read_journey
from h5_admin.pay59_monitor import MonitorFilters


def test_gift_and_failed_submit_do_not_count_as_read_or_accepted(postgres_url):
    store = Storage(postgres_url)
    with store.connect() as db:
        for i,page in enumerate(("full_report","full_report","sky","futureGoals")):
            stamp=datetime.now(BEIJING).timestamp()-200
            events=[]
            page_id=uuid4()
            if i==0:
                samples=[("view",0),("paid_gift_seen",10),("btn_paid_gift_line",18000)]
            elif i==1:
                samples=[("view",0),("paid_gift_seen",10),("report_ready",18000),("btn_book_start",23000)]
            else:
                samples=[("view",0),("click_generate_report",2000)]
            for k,(action,ms) in enumerate(samples):
                events.append(dict(sequence=k+1,page_view_id=page_id,visible_ms=ms,state="visible",
                                   action=action,page=page,occurred_at=stamp+k))
            record_visit(db,VisitInput(id=uuid4(),events=events),str(i))
    data=read_journey(store,MonitorFilters(),monitor=True)
    book=next(p for p in data["page_metrics"] if p["page"]=="full_report")
    assert book["views"]==1 and book["total_ms"]==5000
    for rows in [data["events"],read_journey(store, PaymentFilters())["interactions"]]:
        gifts=[(e["page"],e["events"]) for e in rows if e["action"]=="paid_gift_seen"]
        assert gifts==[("paid_gift",2)]
    assert data["total_metrics"]["intents"]==2 and data["total_metrics"]["submitted"]==0
    assert data["total_metrics"]["paid_gifts"]==2 and data["total_metrics"]["paid_gift_clicks"]==1


def test_line_dialog_impressions_are_visible_separate_and_attributed_to_the_visit(postgres_url):
    store = Storage(postgres_url)
    now = datetime.now(BEIJING).timestamp() - 60

    def visit(owner, source, page, actions):
        view = uuid4()
        events = [dict(sequence=i, page=page, page_view_id=view, action=action, kind=kind,
                       state=state, visible_ms=i*50, occurred_at=now+i)
                  for i,(action,kind,state) in enumerate(actions,1)]
        batch = VisitInput(id=uuid4(), source=source, campaign="line", events=events)
        with store.connect() as db:
            record_visit(db,batch,owner)
            record_visit(db,batch,owner)

    def actions(*names):
        return [(name,"action","visible") for name in names]

    visit("same","ig","preview_report",actions(
        "offer_seen","btn_offer_toggle_qr","btn_offer_qr","click_line","offer_dismiss",
        "btn_offer_manual","offer_seen","btn_offer_line","click_line","offer_dismiss",
        "offer_seen","btn_offer_line","click_line"))
    visit("same","ig","preview_report",actions("offer_seen","offer_dismiss","offer_manual_seen","btn_offer_qr"))
    visit("same","ig","paid_gift",actions("paid_gift_seen","btn_paid_gift_line","click_line",
                                        "btn_paid_gift_qr","click_line","paid_gift_dismiss"))
    visit("second","fb","paid_gift",actions("paid_gift_seen","btn_paid_gift_copy","btn_paid_gift_toggle_qr"))
    visit("hidden","fb","paid_gift",[("paid_gift_seen","action","hidden"),("paid_gift_seen","state","visible")])
    visit("other","fb","full_report",actions("report_ready","btn_line_add","click_line"))

    data=read_journey(store,MonitorFilters(),monitor=True)
    expected=dict(offers=3,offer_people=1,offer_clicks=2,offer_line_people=1,manual_offers=2,
                  paid_gifts=2,paid_gift_people=2,paid_gift_clicks=2,paid_gift_line_people=1)
    for table in (data["total_metrics"], data["summary"],data["trend"][0]):
        assert {key: table[key] for key in expected} == expected
    groups = {r["origin"]: r for r in data["breakdown"]}
    assert groups["fb"]["offers"]==groups["fb"]["paid_gift_clicks"]==0
    assert groups["ig"]["offers"]==3 and groups["ig"]["paid_gifts"]==1
    assert read_journey(store,PaymentFilters(conversion="paid_gift"))["total"]==2
    assert read_journey(store,PaymentFilters(conversion="paid_gift_line"))["total"]==1
    exported=read_journey(store,PaymentFilters(source="instagram"),export=True)["items"]
    assert sum(row["offers"] for row in exported)==3
    assert sum(row["paid_gifts"] for row in exported)==1
    assert sum(row["manual_offers"] for row in exported)==2


def test_ad_hourly_thb_pagination_and_midnight():
    cfg={"account":"54321","token":"dummy-token-local","campaigns":[{"campaign_id":"40001","source":"fb","campaign":"landing"}]}
    def graph(request):
        assert request.url.host=="graph.facebook.com"
        assert "dummy-token-local" not in str(request.url)
        if not request.url.path.endswith("insights"):
            return httpx.Response(200,json={"account_id":"54321","currency":"THB","timezone_name":"Asia/Bangkok"})
        row={"campaign_id":"40001","date_start":"2026-06-01",media.HOURLY:"23:00:00 - 23:59:59",
             "spend":"14.75","impressions":"500","inline_link_clicks":"10"}
        if "after" not in request.url.params:
            return httpx.Response(200,json={"data":[row],"paging":{"next":"https://ignored.invalid/","cursors":{"after":"second"}}})
        return httpx.Response(200,json={"data":[dict(row,date_start="2026-06-02",**{media.HOURLY:"00:00:00 - 00:59:59"})]})
    result=media.fetch_rows(cfg,1,transport=httpx.MockTransport(graph),today=date(2026,6,2))
    assert len(result)==1 and result[0].day==date(2026,6,2)
    assert result[0].impressions==1000 and result[0].spend_minor==2950 and result[0].clicks==20


def test_calendar_ownership_retries_and_media_history(postgres_url,monkeypatch,tmp_path):
    monkeypatch.setenv("PAY59_META_DIR",str(tmp_path))
    app=create_app(Settings(database_url=postgres_url, admin_username="owner",admin_password_hash=password_hash("owner-check")))
    today=datetime.now(BEIJING).date()
    with TestClient(app) as client:
        def login():
            session=client.post("/api/admin/login",headers={"X-Admin-Request":"1"},json={"username":"owner","password":"owner-check"})
            return {"X-CSRF-Token":session.json()["csrf"]}
        auth=login()
        root="/api/admin/zxpay/"
        vid=str(uuid4())
        headers={"X-Report-Key":"a"*36,"X-Visit-Id":vid,"Idempotency-Key":str(uuid4())}
        assert client.post("/api/landing/visits",headers=headers,json={"id":vid}).status_code==200
        for i in range(3):
            assert client.post("/api/life-reports",headers=headers,json={"invalid":"bad"}).status_code==422
        issues=client.get(root+"visits/"+vid).json()["failures"]
        assert len(issues)==1 and issues[0]["attempts"]==3
        for path in ("overview","records/visits","records/orders","records/issues","page-diagnostics","line-contacts","ad-funnel"):
            response=client.get(root+path,params={"period":"year","anchor":str(today)})
            assert response.status_code==200, (path,response.text[:100])
        assert client.get(root+"records/visits",params={"period":"day","anchor":str(today-timedelta(days=2))}).json()["total"]==0
        assert client.get(root+"records/visits",params={"period":"day","anchor":str(today)}).json()["total"]==1
        assert client.get(root+"monitor?period=custom&grain=hour&start_date=2025-01-01&end_date=2025-01-17").json()["grain"]=="day"
        row=dict(day=str(today),source="fb",campaign="launch",impressions=500,clicks=20,spend_minor=3600)
        for cost in [3600,4100,4100]:
            assert client.post(root+"monitor/media",headers=auth,json={"rows":[dict(row,spend_minor=cost)]}).status_code==200
        items=client.get(root+"monitor").json()["media_history"]
        assert len(items)==2 and items[0]["before_values"]["spend_minor"]==3600 and items[0]["after_values"]["spend_minor"]==4100
        assert client.get(root+"records/audit").json()["total"]==2
        longrows=[dict(row,source='投'*64,campaign='ส'*61+str(i).zfill(3)) for i in range(150)]
        assert client.post(root+"monitor/media",headers=auth,json={"rows":longrows}).json()["updated"]==150
        cfg={"account":"45678","token":"dummy-synthetic-auth","campaigns":[{"campaign_id":"54321","source":"fb","campaign":"launch"}]}
        def pull(config,days):
            config["timezone"]="Asia/Bangkok"
            return [media.DailyMedia(**row),media.DailyMedia(**dict(row,campaign="api"))]
        monkeypatch.setattr(media,"fetch_rows",pull)
        assert client.post(root+"monitor/meta",json=cfg).status_code==403
        assert client.post(root+"monitor/meta",headers=auth,json=cfg).json()=={"updated":1,"skipped":1}
        status=client.get(root+"monitor/meta")
        assert cfg["token"] not in status.text and status.json()["connected"]
        assert client.post(root+"monitor/meta/sync",headers=auth,json={}).json()=={"updated":0,"skipped":1}
        assert client.post(root+"monitor/meta/disconnect",headers=auth,json={}).status_code==200
        assert not client.get(root+"monitor/meta").json()["connected"]
