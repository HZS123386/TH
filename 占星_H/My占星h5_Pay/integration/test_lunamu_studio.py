"""Staff-only RoxyAPI chart and GPT interpretation, independent of public orders."""
from datetime import date
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
import pytest

from backend.app.astrology import MAJOR_PLANETS, RoxyAstrology
from backend.app.roxy import RoxyError
from backend.app.storage import Storage
from h5_admin.lunamu_conversations import reserve_reading
from h5_admin.lunamu_studio import Subject
from h5_admin.lunamu_studio import PLANS, OpenAIReports, studio_router, validate_studio_chart


class Staff:
    def __init__(self, url):
        self.store = Storage(url)

    def write_session(self, request: Request):
        if not request.headers.get("test-user"):
            raise HTTPException(401)
        if request.headers.get("x-csrf-token") != "session-token":
            raise HTTPException(403)
        return {"role": request.headers["test-user"], "username": request.headers.get("test-name","sample-staff")}


def sample_event(stamp):
    return {"datetime": stamp, "type": "transit-aspect", "body": "Venus", "target": "Sun",
            "aspect": "trine", "significance": 52, "description": "unsolicited provider text"}


@pytest.fixture
def client(monkeypatch,postgres_url):
    calls, prompts = [], []

    async def request(self, operation, data, lang, owner, network):
        assert lang == "en" and owner != network and "sample-staff" not in owner
        calls.append((operation, data))
        if operation == "natal":
            return {"data": {
                "birthDetails": data,
                "planets": [{"name": "Sun", "sign": "Virgo", "house": 4},
                            {"name": "Moon", "sign": "Taurus", "house": 5},
                            {"name": "Venus", "sign": "Leo" if data["time"] == "23:59:00" else "Cancer", "house": 6}],
                "ascendant": {"sign": "Leo"}, "midheaven": {"sign": "Aries"},
                "aspects": [{"planet1": "Moon", "planet2": "Sun", "type": "TRINE", "orb": 2}],
            }}
        assert operation == "transits"
        dates = ["2026-12-16T16:59:59Z", "2026-12-16T17:00:00Z", "2026-12-17T17:00:00Z",
                 "2026-12-31T17:00:00Z", "2027-03-30T12:00:00Z", "2027-12-31T16:59:59Z", "2027-12-31T17:00:00Z"]
        events = [sample_event(d) for d in dates if data["startDate"] <= d[:10] <= data["endDate"]]
        return {"data": {"endDate": data["endDate"], "events": events}}

    async def write(self, stage, context, purpose, schema, lang):
        prompts.append(context)
        assert stage == "studio_" + context["mode"] or (stage == "studio_months" and context["mode"] == "year")
        assert lang == "bilingual"
        assert context["sky"]["provider"] == "RoxyAPI"
        assert not any(key in str(context) for key in ("birth_date", "birth_time", "latitude", "longitude",
                                                       "birthDetails", "sample-staff", "unsolicited provider text"))
        assert len(schema["properties"]) == len(context["sections"]) + int(stage != "studio_months")
        text = {"zh": "中文回答", "th": "คำตอบภาษาไทย"}
        return {key: text if key == "intro" else {field: text for field in spec["properties"]}
                for key, spec in schema["properties"].items()}
    monkeypatch.setattr(RoxyAstrology, "request", request)
    monkeypatch.setattr(OpenAIReports, "write", write)
    app = FastAPI()
    settings = SimpleNamespace(providers={}, life_preview_openai_languages=[], life_chart_concurrency=2)
    staff = Staff(postgres_url)
    app.include_router(studio_router(staff, settings))
    test_client = TestClient(app)
    test_client.store = staff.store
    assert test_client.post(THREADS, json=THREAD, headers=STAFF).status_code == 200
    test_client.calls, test_client.prompts = calls, prompts
    return test_client


URL = "/api/admin/studio/generate"
THREADS = "/api/admin/studio/conversations"
THREAD = {"id":str(uuid4()),"title":"示例","folder":"工作","revision":0,"draft":{"year":2027,"date":"1996-09-12"}}
SAMPLE = {"thread_id":THREAD["id"],"revision":1,"mode": "daily", "window": "2026-12-17", "birth_date": "1996-09-12", "birth_time": "14:20",
          "zone": "Asia/Bangkok", "latitude": 18.79311, "longitude": 98.72821}
STAFF = {"test-user": "report_support", "x-csrf-token": "session-token"}
GUIDANCE = {**SAMPLE, "mode": "guidance", "window": "natal"}


def test_guidance_uses_only_natal_chart_and_keeps_all_three_chapters(client):
    thread = {**THREAD, "revision": 1, "draft": {**THREAD["draft"], "mode": "guidance"}}
    assert client.post(THREADS, json=thread, headers=STAFF).status_code == 200
    body = {**GUIDANCE, "revision": 2, "question": "和熟人合作"}
    result = client.post(URL, json=body, headers=STAFF).json()
    assert not result["reused"] and result["subject"]["window"] == "natal"
    sections = result["reading"]["sections"]
    assert len(sections) == 14
    assert [i for i, s in enumerate(sections) if "chapter" in s] == [0, 4, 8]
    assert [s["title"]["zh"] for s in sections if "signal" in s] == ["事业运", "贵人运", "财运", "感情运"]
    assert all(s["signal"]["th"] for s in sections[8:12])
    assert client.prompts[0]["question"] == body["question"]
    assert set(client.prompts[0]["sky"]) == {"provider", "natal", "natal_aspects"}
    repeat = client.post(URL, json=body, headers=STAFF).json()
    assert repeat["reused"] and repeat["id"] == result["id"] and len(client.prompts) == 1
    assert [op for op, _ in client.calls] == ["natal"]
    saved = client.get(THREADS + "/" + THREAD["id"], headers=STAFF).json()
    assert saved["draft"]["mode"] == "guidance" and saved["entries"][0]["reading"] == result["reading"]
    follow = {**body, "mode": "question", "question": "怎样知道有改善？", "reply_to": result["id"]}
    assert client.post(URL, json=follow, headers=STAFF).status_code == 200
    history = client.prompts[-1]["memory"]["previous"][-1]
    assert history["follow_up_to"] and history["points"][8].count("中文回答") == 2
    assert all(op == "natal" for op, _ in client.calls)


def test_guidance_without_time_uses_stable_signs_only(client):
    result = client.post(URL, json={**GUIDANCE, "birth_time": None}, headers=STAFF)
    assert result.status_code == 200
    assert [(op, data["time"]) for op, data in client.calls] == [("natal", "00:00:00"), ("natal", "23:59:00")]
    sky = client.prompts[0]["sky"]
    assert sky["natal"] == [{"body": "Sun", "sign": "Virgo"}]
    assert not sky["natal_aspects"] and "periods" not in sky


def test_natal_window_is_reserved_for_guidance_and_followups(client):
    for change in [{"mode":"daily"}, {"mode":"year"}, {"mode":"question","question":"谈谈财运"},
                   {"window":"2027"}, {"window":"2026-12-17"}]:
        assert client.post(URL, json={**GUIDANCE, **change}, headers=STAFF).status_code == 422
    assert not client.calls


def test_failed_guidance_translation_cannot_leave_a_partial_report(client, monkeypatch):
    original = OpenAIReports.write

    async def incomplete(self, *args):
        result = await original(self, *args)
        result["s9"]["signal"] = {"zh":"改善迹象", "th":"missing"}
        return result

    monkeypatch.setattr(OpenAIReports, "write", incomplete)
    assert client.post(URL, json=GUIDANCE, headers=STAFF).status_code == 503
    assert client.get(THREADS + "/" + THREAD["id"], headers=STAFF).json()["entries"] == []
    monkeypatch.setattr(OpenAIReports, "write", original)
    assert client.post(URL, json=GUIDANCE, headers=STAFF).status_code == 200


def test_requires_staff_and_csrf(client):
    assert client.post(URL, json=SAMPLE).status_code == 401
    assert client.post(URL, json=SAMPLE, headers={"test-user": "admin"}).status_code == 403
    assert client.post(URL, json=SAMPLE, headers={**STAFF, "test-user": "guest"}).status_code == 403
    assert not client.calls and not client.prompts


def test_shared_history_is_isolated_by_conversation_not_by_birthdate(client):
    colleague = {**STAFF, "test-user":"admin","test-name":"other-colleague"}
    first = client.post(URL, json={**SAMPLE,"mode":"question","window":"2027","question":"换工作？"}, headers=STAFF).json()
    assert not first["reused"]
    calls = len(client.calls)
    saved = client.post(URL, json={**SAMPLE,"mode":"question","window":"2027","question":"换 工作?"}, headers=colleague).json()
    assert saved["reused"] and saved["id"] == first["id"]
    assert len(client.calls) == calls and len(client.prompts) == 1
    old = client.get(THREADS+"/"+THREAD["id"], headers=colleague).json()
    assert old["entries"][0]["reading"] == first["reading"]
    new = str(uuid4())
    assert client.post(THREADS, json={**THREAD,"id":new},headers=colleague).status_code == 200
    duplicate = client.post(URL,json={**SAMPLE,"thread_id":new,"mode":"question","window":"2027","question":"换工作？"},headers=colleague).json()
    assert not duplicate["reused"] and duplicate["id"] != first["id"]
    assert not client.prompts[-1]["memory"]["previous"]
    link = {**SAMPLE,"mode":"question","question":"那明年呢？","reply_to":first["id"]}
    assert client.post(URL,json={**link,"thread_id":new},headers=STAFF).status_code == 422
    assert client.post(URL,json=link,headers=STAFF).status_code == 200
    prev = client.prompts[-1]["memory"]["previous"]
    assert len(prev)==1 and prev[0]["follow_up_to"] and prev[0]["question"]=="换工作？"
    again = client.post(URL,json={**link,"force":True},headers=STAFF).json()
    assert not again["reused"]
    assert len(client.get(THREADS+"/"+new,headers=STAFF).json()["entries"])==1
    assert len(client.get(THREADS+"/"+THREAD["id"],headers=colleague).json()["entries"])==3


def test_conversation_permissions_conflicts_archive_and_generation_lock(client):
    for path in (THREADS,THREADS+"/"+THREAD["id"]):
        assert client.get(path).status_code==401
        assert client.get(path,headers={"test-user":"admin"}).status_code==403
        assert client.get(path,headers={**STAFF,"test-user":"guest"}).status_code==403
    assert client.post(URL,json={**SAMPLE,"thread_id":str(uuid4())},headers=STAFF).status_code==404
    assert client.post(THREADS,json={**THREAD,"archived":True,"revision":1},headers=STAFF).json()["revision"]==2
    assert client.post(THREADS,json={**THREAD,"revision":1},headers=STAFF).status_code==409
    assert client.get(THREADS,headers=STAFF).json()[0]["archived"]
    assert client.post(URL,json=SAMPLE,headers=STAFF).status_code==409
    current={**SAMPLE,"revision":2}
    reserve_reading(client.store,Subject(**current))
    assert client.post(URL,json=current,headers=STAFF).status_code==409
    assert not client.calls and not client.prompts


def test_recognition_is_explicit_and_does_not_persist_original_images(client,monkeypatch):
    url="/api/admin/studio/recognize"
    calls=[]
    async def recognize(self,stage,parts,purpose,schema,lang):
        assert stage=="studio_intake" and lang=="extract"
        assert parts[1]["type"]=="image_url" and parts[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
        calls.append(stage)
        return {"history":"已收到年度报告","question":"接着问","covered":"-"}
    monkeypatch.setattr(OpenAIReports,"write",recognize)
    assert client.post(url,json={}).status_code==401
    assert client.post(url,json={"images":["https://example.invalid/image"]},headers=STAFF).status_code==422
    result=client.post(url,json={"images":["data:image/jpeg;base64,/9j//9k="]},headers=STAFF)
    assert result.json()=={"history":"已收到年度报告","question":"接着问","covered":""}
    assert calls==["studio_intake"]
    assert "data:image" not in client.get(THREADS+"/"+THREAD["id"],headers=STAFF).text


@pytest.mark.parametrize("mode,window", [("question","2027"), ("year","2027"), ("daily","2026-12-17"), ("question","2026-12-17")])
def test_bilingual_document(client, mode, window):
    resp = client.post(URL, json={**SAMPLE, "mode": mode, "window": window, "question":"งานปีหน้าเป็นอย่างไร"}, headers=STAFF)
    assert resp.status_code == 200
    assert resp.headers.get("set-cookie") is None
    assert len(resp.json()["reading"]["sections"]) == len(PLANS[mode])
    assert set(resp.json()["reading"]["intro"]) == {"zh","th"}
    assert len(client.prompts) == (2 if mode == "year" else 1)
    sky = client.prompts[0]["sky"]
    if mode == "year":
        assert client.prompts[1]["sky"] == sky
        assert [len(ctx["sections"]) for ctx in client.prompts] == [5, 12]
    assert sky["natal"][0] == {"body": "Sun", "sign": "Virgo", "house": 4}
    assert sky["natal"][-2] == {"body": "ascendant", "sign": "Leo"}
    assert sky["natal_aspects"][0]["aspect"] == "trine"
    assert "งานปีหน้าเป็นอย่างไร" not in str(client.calls)
    first = client.calls[0][1]
    assert first["date"] == SAMPLE["birth_date"] and first["time"] == "14:20:00"
    assert first["latitude"] == SAMPLE["latitude"] and first["longitude"] == SAMPLE["longitude"]
    spans = [data for operation, data in client.calls if operation == "transits"]
    periods = sky["periods"]
    if window == "2027":
        assert [p["period"] for p in periods] == [f"2027-{m:02d}" for m in range(1, 13)]
        assert len(spans) == 5
        assert all((date.fromisoformat(s["endDate"]) - date.fromisoformat(s["startDate"])).days < 90 for s in spans)
        assert all(a["endDate"] == b["startDate"] for a, b in zip(spans, spans[1:]))
        assert [e["date"] for p in periods for e in p["events"]] == ["2027-01-01", "2027-03-30", "2027-12-31"]
    else:
        assert len(spans) == 1 and len(periods[0]["events"]) == 1
        assert sky["local_noon_signs"]["Sun"] == "Virgo"
        assert any(data.get("date") == window and data.get("time") == "12:00:00" for _, data in client.calls)


def test_missing_data(client):
    for change in [{"mode":"question"}, {"window":"2026-02-30"}, {"sky":{"natal":[{}]}}, {"mode":"year"},
                   {"birth_time":"25:00"}, {"longitude":None}, {"zone":"Unknown/Test"}, {"mode":"year","window":"0000"}]:
        assert client.post(URL, json={**SAMPLE, **change}, headers=STAFF).status_code == 422
    assert not client.calls and not client.prompts


def test_time_unknown_discards_unstable_signs_and_personal_aspects(client):
    assert client.post(URL, json={**SAMPLE, "birth_time": None}, headers=STAFF).status_code == 200
    sky = client.prompts[0]["sky"]
    assert sky["natal"] == [{"body": "Sun", "sign": "Virgo"}]
    assert not sky["natal_aspects"] and not sky["periods"][0]["events"]
    assert not client.prompts[0]["time_known"]


def test_no_city_omits_angles_and_houses(client):
    assert client.post(URL, json={**SAMPLE, "latitude": None, "longitude": None}, headers=STAFF).status_code == 200
    sky = client.prompts[0]["sky"]
    assert [p["body"] for p in sky["natal"]] == ["Sun", "Moon", "Venus"]
    assert all("house" not in p for p in sky["natal"])
    assert not client.prompts[0]["place_known"]


@pytest.mark.parametrize("fault", ["natal", "transits", "partial"])
def test_provider_failure_prevents_writing(client, monkeypatch, fault):
    original = RoxyAstrology.request

    async def fail(self, operation, *args):
        if operation == fault:
            raise RoxyError("roxy_unavailable")
        if operation == "transits" and fault == "partial":
            return {"data": {"endDate": "2026-12-16", "events": []}}
        return await original(self, operation, *args)

    monkeypatch.setattr(RoxyAstrology, "request", fail)
    # The host application's RoxyError handler maps these to HTTP 503.
    with pytest.raises(RoxyError):
        client.post(URL, json=SAMPLE, headers=STAFF)
    assert not client.prompts
    monkeypatch.setattr(RoxyAstrology,"request",original)
    assert client.post(URL,json=SAMPLE,headers=STAFF).status_code==200


def test_incomplete_year_is_not_delivered(client, monkeypatch):
    original = OpenAIReports.write

    async def incomplete(self, stage, *args):
        result = await original(self, stage, *args)
        if stage == "studio_months":
            result["s17"]["text"] = {"zh": "年末", "th": "missing translation"}
        return result

    monkeypatch.setattr(OpenAIReports, "write", incomplete)
    response = client.post(URL, json={**SAMPLE, "mode": "year", "window": "2027"}, headers=STAFF)
    assert response.status_code == 503
    assert "sections" not in response.json()


def test_optional_lunar_node_speeds_dont_invalidate_the_verified_planets():
    birth = {"date":"2026-12-17", "time":"12:00:00", "latitude":0, "longitude":0, "timezone":"Asia/Bangkok",
             "houseSystem":"placidus", "nodeType":"true"}
    point = {"longitude":10, "degree":10, "sign":"Aries"}
    chart = {"birthDetails": {**birth, "timezone":7}, "houseSystem":"placidus", "aspects":[],
             "houses":[{**point, "number":i} for i in range(1, 13)], "ascendant":point, "midheaven":point,
             "planets":[{**point, "name":name, "isRetrograde":False, "house":1,
                         "speed":1 if name in MAJOR_PLANETS else -0.0018}
                        for name in (*MAJOR_PLANETS, "North Node", "South Node")]}
    validate_studio_chart("natal", chart, birth)
    chart["planets"][0]["speed"] = -1
    with pytest.raises(RoxyError):
        validate_studio_chart("natal", chart, birth)
