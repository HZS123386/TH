from datetime import date, datetime, timedelta
from uuid import uuid4
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend.app.accounts import password_hash
from backend.app.config import Settings
from backend.app.landing_features import VisitInput, record_visit
from backend.app.main import create_app
from backend.app.storage import Storage
from h5_admin.lunamu_line_stats import BEIJING
from h5_admin.pay59_monitor import MonitorFilters

ROOT = "/api/admin/zxpay/monitor"


@pytest.mark.parametrize("period,start,end", [
    ("day","2024-02-29","2024-03-01"), ("week","2024-02-26","2024-03-04"),
    ("month","2024-02-01","2024-03-01"), ("year","2024-01-01","2025-01-01"),
])
def test_calendar_boundaries(period,start,end):
    bounds = MonitorFilters(period=period,anchor=date(2024,2,29)).bounds()
    assert [datetime.fromtimestamp(t, BEIJING).date().isoformat() for t in bounds]==[start,end]


def test_analytics_auth_attribution_and_dwell(postgres_url, monkeypatch):
    monkeypatch.delenv("ADMIN_ZX_PAY_HOST", raising=False)
    monkeypatch.setenv("PAY59_OPERATORS","1")
    password="local-check-only"
    store = Storage(postgres_url)
    today = datetime.now(BEIJING).date()
    day = today-timedelta(days=75)
    at = datetime.combine(day, datetime.min.time(), BEIJING).timestamp()+200
    visit_id = str(uuid4())
    with store.connect() as db:
        db.execute("INSERT INTO pay59_operators(username,password_hash) VALUES(%s,%s)",("owner",password_hash(password)))
        page = uuid4()
        second = uuid4()
        body = VisitInput(id=visit_id,source="facebook",campaign="launch",region="TH",
                          traffic={"content":"creative-2","referrer":"example.org","medium":"cpc",
                                   "browser":"instagram","entry":"facebook","basis":"utm"},
                          events=[dict(sequence=i+1,page_view_id=pid,kind=kind,action=action,state=state,visible_ms=ms,
                                       occurred_at=at+i,page="welcome")
                                  for i,(pid,kind,state,action,ms) in enumerate([
                                      (page,"action","visible","view",0),
                                      (page,"dwell","visible","view",6000),
                                      (page,"action","visible","btn_lang_th",7500),
                                      (page,"state","hidden","view",8000),
                                      (second,"action","visible","view",0),
                                      (second,"dwell","visible","view",5000),
                                      (uuid4(),"action","hidden","view",0)])])
        record_visit(db,body,"test-owner",device_type="mobile")
        record_visit(db,body,"test-owner",device_type="mobile")
        db.execute("UPDATE landing_visits SET visited_at=%s WHERE id=%s",(at,visit_id))
        record_visit(db, VisitInput(id=uuid4(),source="ig",campaign="test"),"other")
    app = create_app(Settings(database_url=postgres_url,report_support_username="staff",
                              report_support_password_hash=password_hash(password)))
    with TestClient(app) as client:
        def login(user, pwd=password):
            response=client.post("/api/admin/login",headers={"X-Admin-Request":"1"},json={"username":user,"password":pwd})
            assert response.status_code==200, response.text
            return {"X-CSRF-Token":response.json()["csrf"]}
        assert client.get(ROOT).status_code==401
        for path in ("/admin/","/admin/monitor.css","/admin/monitor.js"):
            assert client.get(path).status_code==200
        support=login("staff")
        assert client.get(ROOT).status_code==403
        assert client.post(ROOT+"/media",headers=support,json={"rows":[]}).status_code==403
        auth=login("owner")
        args=dict(period="day",anchor=str(day),grain="hour",utm_campaign="launch",utm_source="facebook")
        def get(**updates):
            response = client.get(ROOT,params={**args,**updates})
            assert response.status_code==200,response.text
            return response.json()
        data = get()
        assert data["start"]==data["end"]==str(day)
        assert data["summary"]["visitors"]==data["total_metrics"]["visits"]==1
        assert data["total_metrics"]["duration"]==13000
        assert data["page_metrics"][0]["views"]==2 and data["page_metrics"][0]["avg_ms"]==6500
        assert next(r for r in data["events"] if r["action"]=="btn_lang_th")["events"]==1
        assert data["trend"][0]["visitors"]==1 and data["breakdown"][0]["tag"]=="launch"
        assert get(utm_source="instagram")["total_metrics"]["visits"]==0
        assert get(browser="instagram",dimension="entry")["breakdown"][0]["tag"]=="facebook"
        assert get(browser="facebook")["total_metrics"]["visits"]==0
        assert get(dimension="browser")["breakdown"][0]["tag"]=="instagram"
        export=client.get("/api/admin/zxpay/h5-payment/export",params={
            "period":"day", "anchor":str(day), "browser":"instagram", "source":"all"})
        assert export.status_code==200
        with ZipFile(BytesIO(export.content)) as workbook:
            sheet=workbook.read("xl/worksheets/sheet1.xml").decode()
            assert "Instagram 内置" in sheet and "UTM 标签" in sheet and "Facebook" in sheet
        assert get(region="US")["page_metrics"]==[]
        for grain in ("day","week","month","year"):
            x=get(period="year",grain=grain,dimension="content")
            assert x["breakdown"][0]["tag"]=="creative-2"
            assert x["trend"][0]["duration"]==13000
        row=dict(day=str(day),source="facebook",campaign="launch",clicks=20,impressions=320,spend_minor=900)
        assert client.post(ROOT+"/media",json={"rows":[row]}).status_code==403
        assert client.post(ROOT+"/media",json={"rows":[row,row]},headers=auth).status_code==422
        for amount in [950,1200]:
            assert client.post(ROOT+"/media",json={"rows":[{**row,"spend_minor":amount}]},headers=auth).json()["updated"]==1
            assert get()["media"][0]["spend"]==amount
        assert get(device="mobile")["media"]==[]
        assert get(browser="instagram")["media"]==[]
        assert client.get(ROOT,params={**args,"anchor":str(today+timedelta(days=1))}).status_code==422
        new="changed-for-the-test"
        assert client.post(ROOT+"/password",json={"current":password,"replacement":new},headers=auth).status_code==200
        assert client.get(ROOT).status_code==401
        login("owner",new)
        assert client.get(ROOT).status_code==200
