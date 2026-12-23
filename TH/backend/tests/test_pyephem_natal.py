import asyncio
import json as json_module
import time
from contextlib import asynccontextmanager
from datetime import date
from threading import Event

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient

from backend.app import deepseek_natal, pyephem_natal, relationship_book
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.config import ProviderConfig, Settings
from backend.app.life_reports import LifeInput, LifeProfile
from backend.app.main import create_app


PROFILE = {"birth_date": "1993-12-28", "birth_time": "06:04", "timezone": "Asia/Shanghai",
           "birthplace": "沧州", "latitude": 38.30, "longitude": 116.83, "language": "zh"}
REFERENCE = date(2026, 12, 2)
OWNER = {"X-Report-Key": "synthetic-pyephem-deepseek-report-owner"}


def test_sample_chart_matches_reference_without_remote_ephemeris():
    profile = LifeProfile(birth_date="1955-02-24", birth_time="19:15", birthplace="San Francisco",
                          timezone="America/Los_Angeles", latitude=37.7667, longitude=-122.4167)
    chart = pyephem_natal.calculate(profile, REFERENCE)
    raw = chart["raw"]
    assert (chart["engine"], chart["house_system"], len(raw["houses"])) == ("PyEphem", "placidus", 12)
    assert raw["planets"][0]["longitude"] == pytest.approx(335.748, abs=.03)
    assert raw["planets"][1]["longitude"] == pytest.approx(7.747, abs=.03)
    assert raw["ascendant"]["longitude"] == pytest.approx(172.294, abs=.04)
    assert len(raw["planets"]) == 10
    assert any(p["speed"] < 0 for p in raw["planets"])
    assert chart["transits"]["at_utc"] == "2026-12-02T00:00:00Z"
    assert chart["transits"]["contacts"]


def story_for():
    section = {"title": "别人眼里的你", "sentences": ["你通常先听。再开口。", "深入交谈才会说出自己的想法。"], "refs": ["sun"]}
    return {"opening": ("别人还在交换意见时，你往往已经找来纸笔，把这件事拆成了三步。"
                        "有人临时改了主意，你会先问哪一步要重做，等事情理顺了，才有心情说自己其实很失望。"),
            "personality": section,
            "tension": {**section, "title": "两种需要", "sentences": ["你想说清楚。", "也想留一点余地。", "完整的拉扯段落。"]},
            "resources": {**section, "title": "你带来的资源", "sentences": ["你会帮同伴把想法化成计划。"]},
            "timing": {**section, "title": "近期的节奏", "refs": ["sky_saturn"]},
            "action": {**section, "title": "试这一步", "sentences": ["在下次交谈前先写下一个问题。"]}}


def relationship_story(bundle):
    texts = {
        "personality": ["初次见面，你可能先记住对方怎么回应一次迟到。", "约会结束后，你会更关心承诺的电话有没有打来。", "如果总是由你确认下次见面，热络的语气也很难让你安心。"],
        "tension": ["你在意的是能不能把各自的计划讲明白。", "第一眼觉得合拍时，你仍会观察对方怎样回应分歧。", "年龄带来的距离，可以从讨论周末安排的节奏中辨认。"],
        "resources": ["两人的下班时间错开时，你会留意谁愿意提早约好见面。", "你想了解年收入时，可以回到两人是否都负担得起那次旅行。", "谈到房子和生意，你尤其在意各自愿意承担哪部分责任。"],
        "timing": ["如果一提婚期你就想先把所有细节排好，这段时间可以观察这种反应。", "旧人再次联系时，你会留意他有没有回应上次搁置的分歧。", "当你们都能把担忧说完，谈下一步才有具体内容。"],
        "action": ["在人多又嘈杂的地方，你容易错过对方说到一半的顾虑。", "急着结束争执时，你有时会替对方把答案说完。", "找一个安静的晚上，问对方哪一件共同责任最想先谈清楚。"],
    }
    opening = {"text": "约好的周末忽然改期时，你嘴上先把新时间敲定，回家却会重看那条消息，心里在意的是对方有没有留意到你也为这次见面空出了一天。", "refs": bundle["allowed"]["opening"][:1]}
    story = {"opening": opening}
    for key, lines in texts.items():
        required = bundle["required_groups"][key]
        refs = [group[0] for group in required] or bundle["allowed"][key][:1]
        story[key] = {"sentences": [{"text": line, "refs": [refs[min(index, len(refs) - 1)]]}
                                    for index, line in enumerate(lines)]}
    return story


@pytest.mark.parametrize("birth_date,birth_time,place,latitude,longitude", [
    ("1999-02-20", "07:15", "邯郸", 36.62, 114.49), ("1993-12-28", "06:04", "沧州", 38.30, 116.83),
    ("1993-12-28", None, "沧州", 38.30, 116.83)])
def test_relationship_guide_matches_the_measured_chart_and_both_editions(birth_date,birth_time,place,latitude,longitude):
    profile = LifeProfile(**{**PROFILE, "birth_date": birth_date, "birth_time": birth_time, "birthplace": place,
                             "latitude": latitude, "longitude": longitude})
    chart = pyephem_natal.calculate(profile, REFERENCE)
    chart["version"] = deepseek_natal.RELATIONSHIP_VERSION
    bundle = deepseek_natal.bundle_for(chart, profile, "relationship")
    draft = relationship_story(bundle)
    free, full = deepseek_natal.editions(json_module.dumps(draft), bundle)
    assert [s["title"] for s in full[1:]] == [s["title"] for s in deepseek_natal.RELATIONSHIP_GUIDE["zh"]["sections"].values()]
    assert [s["key"] for s in free] == ["opening", "personality", "tension"]
    local = deepseek_natal.local_preview(chart, LifeInput(profile=profile, year=2026, report_kind="marriage"))["sections"]
    for edition in (local, free):
        intro = edition[0]["paragraphs"][0]
        assert place in intro and 80 <= deepseek_natal.character_count(intro) <= 100 and "（" in intro
        assert [s["title"] for s in edition] == [s["title"] for s in full[:3]]
    for s in full[1:]:
        for row in draft[s["key"]]["sentences"]:
            assert "（" + bundle["facts"][row["refs"][0]]["label"] + "）" in s["paragraphs"][0]
    assert full[1]["paragraphs"][0].startswith(free[1]["paragraphs"][0]) and "如果总是" not in free[1]["paragraphs"][0]
    if birth_time:
        orbs = [bundle["facts"][key]["orb"] for key in bundle["allowed"]["tension"]]
        assert orbs == sorted(a["orb"] for a in chart["raw"]["aspects"])[:3]
    else:
        assert all("此处需确认出生时间" in full[i]["paragraphs"][0] for i in (1, 2, 3, 4))
        assert "此处需确认出生时间" in local[2]["paragraphs"][0]
    draft["timing"]["sentences"][0]["refs"] = ["imaginary_transit"]
    with pytest.raises(InvalidBaziReport) as caught:
        deepseek_natal.editions(json_module.dumps(draft), bundle)
    assert caught.value.repair_fields == {"timing": ["timing"]}


def test_missing_time_and_excerpt_boundaries():
    profile = LifeProfile(**{**PROFILE, "birth_time": None})
    chart = pyephem_natal.calculate(profile, REFERENCE)
    bundle = deepseek_natal.bundle_for(chart, profile, "general")
    assert "moon" not in bundle["facts"] and "ascendant" not in bundle["facts"]
    assert not chart["raw"]["houses"] and not chart["transits"]["contacts"]
    assert not bundle["opening_values"].get("birth_time")
    assert bundle["facts"]["sun"]["sign"] == "摩羯座"
    story = story_for()
    free, full = deepseek_natal.editions(json_module.dumps(story), bundle)
    assert [s["key"] for s in free] == list(deepseek_natal.KEYS[:3])
    assert full[0] == free[0] and "12:00" not in free[0]["paragraphs"][0]
    assert free[0]["paragraphs"][0].endswith(story["opening"]) and "月亮" not in free[0]["paragraphs"][0]
    assert free[1]["paragraphs"] == ["你通常先听。再开口。"]
    for a, b in zip(free[1:], full[1:3], strict=True):
        assert b["paragraphs"][0].startswith(a["paragraphs"][0]) and a != b
    story["timing"]["refs"] = ["made_up"]
    with pytest.raises(InvalidBaziReport, match="natal_chart_reference"):
        deepseek_natal.editions(json_module.dumps(story), bundle)


def test_thai_excerpt_keeps_writer_sentence_boundaries():
    lines = ["คุณมักจะฟังก่อน", "เมื่อพร้อมจึงค่อยพูด", "จากนั้นจึงเล่าความคิดที่แท้จริง"]
    assert deepseek_natal.sentences(lines) == lines
    english = ["You listen to Dr. Lane first.", "You ask at 3.5 minutes.", "Then you reflect."]
    assert deepseek_natal.sentences([" ".join(english)]) == english


@pytest.mark.parametrize("language", deepseek_natal.TITLES)
def test_localized_opening_removes_old_inventory_and_keeps_the_writers_words(language):
    fields = {"birth_date": "2000-04-05", "birthplace": "St. Louis", "choice": "Aries", "response": "Gemini", "voice_sign": "Aries"}
    birth = deepseek_natal.birth_sentence(language, fields)
    _, _, _, sun, moon, group, sep, end = deepseek_natal.OPENING[language]
    signs = deepseek_natal.SIGN_LABELS[language]
    sky = sep.join(t.format(value=s) for t, s in zip((sun, moon, group), signs[:3], strict=True)) + end
    story = story_for()["opening"]
    original = [{"key": "opening", "paragraphs": [birth + sky, story]}]
    current = [{"key": "opening", "paragraphs": [birth + story]}]
    assert deepseek_natal.public_sections(original, language, fields) == current
    assert deepseek_natal.public_sections(current, language, fields) == current
    assert "2000-04-05" in birth and "St. Louis" in birth and "12:00" not in birth


@pytest.mark.parametrize("repeated", [
    "你出生于一个具体的时刻，太阳落在巨蟹座22.24度，月亮在白羊座15.83度，并且摩羯座聚集了土星、天王星和海王星三颗行星，",
    "你出生于一个太阳落在巨蟹座、月亮落在白羊座的时刻，出生于一个太阳落在巨蟹座、月亮落在白羊座的时刻，星盘中摩羯座的能量尤为集中。",
    "太阳在巨蟹座，月亮落入白羊座。多颗行星集中在摩羯座。",
], ids=["degrees", "repeated-birth-frame", "placements-only"])
def test_edited_chinese_opening_keeps_the_interpretation_in_new_and_saved_editions(repeated):
    interpretation = ("你给人的第一印象是温暖而略带防备。真正驱动你的是月亮白羊那股想立刻行动的冲动。"
                      "别人还在斟酌怎么开口，你可能已经替那个被冷落的朋友拉来一把椅子。")
    bundle = {"language": "zh", "facts": {"sun": {}, "sky_saturn": {}}, "opening_values": {
        "birth_date": "2000年6月30日", "choice": "Cancer", "response": "Aries", "voice_sign": "Aries"}}
    summary = "你出生于2000年6月30日。那时太阳落在巨蟹座，月亮位于白羊座，多颗行星集中在摩羯座。"
    birth = deepseek_natal.birth_sentence("zh", bundle["opening_values"])
    expected = birth + interpretation
    story = {**story_for(), "opening": repeated + interpretation}
    free, full = deepseek_natal.editions(json_module.dumps(story), bundle)
    assert free[0]["paragraphs"] == full[0]["paragraphs"] == [expected]
    with_echo = interpretation.replace("。", "。" + birth, 1)
    assert deepseek_natal.chinese_opening(bundle["opening_values"], [with_echo]) == [expected]
    original = summary + repeated + interpretation
    next_section = {"key": "tension", "paragraphs": ["太阳与土星的相位相差1度。"]}
    sections = [{"key": "opening", "paragraphs": [original]}, next_section]
    assert deepseek_natal.public_sections(sections, "zh", bundle["opening_values"]) == [
        {"key": "opening", "paragraphs": [expected]}, next_section]
    assert sections[0]["paragraphs"] == [original]
    assert deepseek_natal.public_sections(free, "zh", bundle["opening_values"]) == free


def test_opening_preserves_placements_that_explain_behavior_and_keeps_birth_summary_once():
    birth = "你出生于2000年6月30日。"
    summary = birth + "那时太阳落在巨蟹座。"
    interpretation = "太阳落在巨蟹座让你把关心落到小事上。朋友有烦恼时，你会先问对方有没有吃饭。"
    assert deepseek_natal.opening_paragraphs("zh", birth, [summary + summary + interpretation]) == [birth + interpretation]
    assert deepseek_natal.opening_paragraphs("zh", birth, ["太阳位于巨蟹座，让你更在意家人的需要。"]) == [birth + "你更在意家人的需要。"]
    saved = [{"key": "opening", "paragraphs": ["太阳在巨蟹座。朋友有烦恼时，你会先问对方有没有吃饭。"]}]
    fields = {"birth_date": "2000年6月30日", "choice": "Cancer", "response": "Aries", "voice_sign": "Aries"}
    edited = deepseek_natal.public_sections(saved, "zh", fields)[0]["paragraphs"][0]
    assert 80 <= len(edited) <= 100 and "太阳在巨蟹座" not in edited


def test_hohhot_opening_keeps_the_hook_in_both_editions_and_on_reopening():
    fields = {"birth_date": "2009年2月5日", "birth_time": "14:09", "birthplace": "呼和浩特市",
              "choice": "Aquarius", "response": "Gemini", "voice_sign": "Cancer"}
    birth = "你出生于2009年2月5日 14:09，地点是呼和浩特市。"
    sky = "那时太阳落在水瓶座，月亮位于双子座，多颗行星集中在水瓶座。"
    repeated = "你出生在太阳水瓶座、月亮双子座的日子里，四颗星聚在水瓶座，让"
    hook = ("身边的人先感受到你的独立与冷静，但别被这层外表骗了，真正推动你行动的是火星与木星在第八宫合相那份深不见底的执着，"
            "尤其在关系里，你既想保持自由，又忍不住去探究对方的全部真相。")
    draft = {**story_for(), "opening": repeated + hook}
    bundle = {"language": "zh", "opening_values": fields, "facts": {"sun": {}, "sky_saturn": {}}}
    for edition in deepseek_natal.editions(json_module.dumps(draft), bundle):
        opening, = edition[0]["paragraphs"]
        assert 80 <= len("".join(opening.split())) <= 100
        assert opening.startswith(birth + "身边的人先感受到你的独立与冷静。")
        assert "你既想保持自由，又忍不住去探究对方的全部真相" in opening
        assert opening.count("火星与木星在第八宫合相") == 1 and "别被" not in opening
        assert opening.count("出生") == 1 and "四颗星" not in opening
        for original in ([birth + sky + repeated + hook], [birth, sky, repeated + hook]):
            saved = [{**edition[0], "paragraphs": original}, *edition[1:]]
            assert deepseek_natal.public_sections(saved, "zh", fields) == edition
        assert deepseek_natal.public_sections(edition, "zh", fields) == edition


@pytest.mark.parametrize("size", [80, 100])
def test_chinese_opening_includes_the_birth_details_in_the_budget(size):
    fields = {"birth_date": "1993年12月28日", "birth_time": "06:04", "birthplace": "沧州",
              "choice": "Capricorn", "response": "Gemini", "voice_sign": "Sagittarius"}
    birth = deepseek_natal.chinese_birth(fields)
    hook = "你" + "字" * (size - len("".join(birth.split())) - 2) + "。"
    assert deepseek_natal.chinese_opening(fields, [hook]) == [birth + hook]


def test_local_chinese_portraits_cover_all_signs_and_birth_detail_lengths():
    counts = set()
    for sun in deepseek_natal.SIGNS:
        for response in deepseek_natal.SIGNS:
            for place_size in (0, 2, 5, 16, 25, 30, 33, 100):
                fields = {"birth_date": "2000年1月1日", "birthplace": "城" * place_size,
                          "birth_time": None if place_size < 2 else "07:15",
                          "choice": sun, "response": response, "voice_sign": response}
                intro, = deepseek_natal.chinese_opening(fields, [])
                count = len("".join(intro.split()))
                assert 80 <= count <= 100 and intro.endswith("。")
                assert intro.count(fields["birth_date"]) == 1
                if 0 < place_size <= 16:
                    assert fields["birthplace"] in intro
                counts.add(count)
    assert len(counts) > 1


def test_old_local_previews_reopen_with_the_same_personalized_opening_as_new_ones():
    intros = []
    for born, clock, city, lat, lon in [
        ("1993-12-28", "06:04", "沧州市", 38.31, 116.85),
        ("1999-02-20", "07:15", "邯郸市", 36.61, 114.49),
        ("2009-02-05", "14:09", "呼和浩特市", 40.82, 111.66),
    ]:
        profile = LifeProfile(**{**PROFILE, "birth_date": born, "birth_time": clock, "birthplace": city,
                                 "latitude": lat, "longitude": lon})
        body = LifeInput(profile=profile, year=2026)
        chart = pyephem_natal.calculate(profile, REFERENCE)
        fields = deepseek_natal.opening_fields(profile, chart)
        preview = deepseek_natal.local_preview(chart, body)["sections"]
        previous = deepseek_natal.chart_interpretations(chart, profile, "general")[0]["paragraphs"]
        saved = [{**preview[0], "paragraphs": previous}, *preview[1:]]
        assert deepseek_natal.public_sections(saved, "zh", fields) == preview
        assert deepseek_natal.public_sections(preview, "zh", fields) == preview
        intro, = preview[0]["paragraphs"]
        assert intro.count(city) == intro.count(clock) == 1
        intros.append(intro.removeprefix(deepseek_natal.chinese_birth(fields)))
    assert len(set(intros)) == 3


@pytest.mark.parametrize(("date_on_cusp", "missing", "choice", "response"), [
    ("2000-01-19", "Mercury", "Sun", "Venus"),
    ("2000-01-21", "Sun", "Mars", "Mercury"),
])
def test_unknown_birth_time_on_sign_change_still_creates_and_reopens_a_reading(
        postgres_url, monkeypatch, date_on_cusp, missing, choice, response):
    profile = LifeProfile(**{**PROFILE, "birth_date": date_on_cusp, "birth_time": None})
    chart = pyephem_natal.calculate(profile, REFERENCE)
    signs = {planet["name"]: planet["sign"] for planet in chart["raw"]["planets"]}
    assert missing not in signs
    bundle = deepseek_natal.bundle_for(chart, profile, "general")
    fields = bundle["opening_values"]
    assert (fields["choice"], fields["response"]) == (signs[choice], signs[response])
    assert missing.lower() not in bundle["facts"]
    body = LifeInput(profile=profile, report_kind="marriage", year=2026)
    preview = deepseek_natal.local_preview(chart, body)["sections"]
    assert deepseek_natal.public_sections(preview, "zh", fields) == preview
    assert 80 <= deepseek_natal.character_count(preview[0]["paragraphs"][0]) <= 100

    async def reading(self, bundle, model):
        return deepseek_natal.editions(json_module.dumps(relationship_story(bundle)), bundle)

    monkeypatch.setattr(deepseek_natal.DeepSeekNatalWriter, "reading", reading)
    config = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek",
                      providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "test-model")})
    with TestClient(create_app(config)) as client:
        created = client.post("/api/life-reports", headers=OWNER, json=body.model_dump(mode="json"))
        assert created.status_code == 200
        report = created.json()
        assert report["natal"]["source"] == "deepseek"
        reopened = client.get("/api/life-reports/" + report["id"], headers=OWNER)
        assert reopened.status_code == 200 and reopened.json()["natal"]["preview"] == report["natal"]["preview"]


def test_stream_credits_the_opening_as_it_is_written():
    opening = '{"opening":"你做决定时会先观察身边人各自需要什么'
    assert 0 < deepseek_natal.progress(opening)["preview_summary"] < 15
    assert deepseek_natal.progress(opening + '。","personality":{"sentences":["你有自己的步调。')["preview_summary"] > 15


@pytest.mark.parametrize("full_reply", [False, True], ids=["requested-sections", "full-draft"])
def test_retry_repairs_the_same_story_with_deepseek(postgres_url, monkeypatch, full_reply):
    calls = []

    @asynccontextmanager
    async def stream(_client, method, url, *, headers, json: dict, extensions=None):
        assert method == "POST" and url == "https://deepseek.example/chat/completions"
        data = json_module.loads(json["messages"][1]["content"])
        story = story_for()
        calls.append(data)
        if len(calls) == 1:
            story["personality"]["refs"] = ["made_up"]
            story["timing"]["refs"] = ["sun"]
        else:
            story["opening"] = "这句不能覆盖已通过的开头。"
            story["personality"]["title"] = "已按星盘核对的章节"
            if full_reply:
                story["other"] = "额外字段也不进入报告。"
            else:
                story = {key: story[key] for key in ("personality", "timing")}
        yield httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json_module.dumps(story)}}]})

    monkeypatch.setattr(httpx.AsyncClient, "stream", stream)
    config = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek",
                      providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "deepseek-flash")})
    with TestClient(create_app(config)) as client:
        body = {"profile": {**PROFILE, "birth_time": None}, "year": 2026, "report_kind": "fortune"}
        report = client.post("/api/life-reports", headers=OWNER, json=body).json()
        assert report["preview_state"] == "ready" and len(calls) == 2
        correction = calls[1]["correction"]
        assert correction["error"] == "natal_chart_reference"
        assert correction["fields"] == {"personality": ["personality"], "timing": ["timing"]}
        assert correction["field_errors"] == [{"field": "personality", "rule": "natal_chart_reference"},
                                              {"field": "timing", "rule": "natal_timing_reference"}]
        preview = report["natal"]["preview"]
        assert preview[0]["paragraphs"][0].endswith(story_for()["opening"])
        assert preview[1]["title"] == "已按星盘核对的章节" and preview[2]["title"] == story_for()["tension"]["title"]
        assert "opening_fields" not in calls[1] and "opening_values" not in calls[1]
        assert report["natal"]["full"] is None and report["chart"]["houses"] == []


def book_reply(bundle):
    rows = {}
    if bundle["needs_title"]:
        rows["title"] = "你把关心放进行动，也珍惜一句回应"
    for key, question in bundle["rows"].items():
        rows[key] = {"question": question, "text": question + "想起上次约好出门又临时改期时，你可以把让你介意的那句话写下来。给对方留出机会，听听那次安排对他意味着什么。",
                     "refs": bundle["evidence_by_question"][key][:2]}
    return rows


def test_book_evidence_is_specific_to_the_question_and_unknown_time():
    facts = {"venus": "金星", "mars": "火星", "mercury": "水星", "unknown_time": "出生时间待确认"}
    bundle = relationship_book.batch(("love",), facts, "zh")
    assert bundle["evidence_by_question"]["love2"] == ["unknown_time"]
    rows = book_reply(bundle)
    assert relationship_book.validate(json_module.dumps(rows), bundle)["love1"]["evidence"] == ["金星", "火星"]
    rows["love1"]["refs"] = ["mercury"]
    with pytest.raises(relationship_book.InvalidBaziReport, match="book_evidence"):
        relationship_book.validate(json_module.dumps(rows), bundle)


@pytest.mark.parametrize("saved_legacy_full", [False, True], ids=["new-book", "saved-before-first-unlock"])
def test_h5_deepseek_editions_and_access(postgres_url, monkeypatch, saved_legacy_full):
    requests = []

    @asynccontextmanager
    async def stream(_client, method, url, *, headers, json: dict, extensions=None):
        assert method == "POST" and url == "https://deepseek.example/chat/completions"
        assert json["model"] == "deepseek-flash" and json["thinking"] == {"type": "disabled"}
        assert json["response_format"] == {"type": "json_object"}
        data = json_module.loads(json["messages"][1]["content"])
        requests.append(data)
        if data.get("stage") == "relationship_book":
            assert "opening" not in data["rows"] and "lead" not in data["rows"]
            yield httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":json_module.dumps(book_reply(data))}}]})
            return
        prompt = json["messages"][0]["content"]
        assert "80–100 characters" in prompt and "exactly ONE doable action" in prompt
        assert "沧州" not in prompt and "1993" not in prompt
        assert "沧州" not in str(data) and "1993-12-28" not in str(data)
        assert data["facts"]["moon"]["sign"] == "双子座"
        assert "opening_fields" not in data and "opening_values" not in data
        story = relationship_story(data)
        yield httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json_module.dumps(story)}}]})

    monkeypatch.setattr(httpx.AsyncClient, "stream", stream)
    config = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek", life_astrology_provider="roxy",
                      h5_gemini_api_key="unused-test-value", h5_checkout_enabled=True,
                      providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "deepseek-flash", reasoning_effort="none")})
    body = {"profile": PROFILE, "year": 2026, "focus": "relationship", "report_kind": "marriage"}
    with TestClient(create_app(config)) as client:
        response = client.post("/api/life-reports", headers=OWNER, json=body)
        assert response.status_code == 200, response.text
        report = response.json()
        assert report["preview_state"] == "ready" and report["natal"]["source"] == "deepseek"
        assert report["method"]["name"] == "PyEphem" and report["method"]["house_engine"] == "Swiss Ephemeris"
        assert report["natal"]["full"] is None and "book" not in report["natal"] and "年龄带来的距离" not in response.text
        free = report["natal"]["preview"]
        intro, = free[0]["paragraphs"]
        assert all(intro.count(part) == 1 for part in ("1993年12月28日", "06:04", "沧州"))
        assert 80 <= len("".join(intro.split())) <= 100 and "（" in intro
        assert [row["title"] for row in report["catalog"]][1:] == [row["title"] for row in requests[0]["section_guide"].values()]
        path = "/api/life-reports/" + report["id"]
        if saved_legacy_full:
            with psycopg.connect(postgres_url) as db:
                stored_chart, = db.execute("SELECT chart FROM life_reports WHERE id=%s", (report["id"],)).fetchone()
                legacy = deepseek_natal.bundle_for(json_module.loads(stored_chart), LifeProfile(**PROFILE), "relationship")
                _, saved_sections = deepseek_natal.editions(json_module.dumps(relationship_story(legacy)), legacy)
                db.execute("UPDATE life_reports SET chapters=%s WHERE id=%s",
                           (json_module.dumps({"natal": saved_sections}), report["id"]))
            assert client.get(path, headers=OWNER).json()["natal"]["full"] is None
        assert client.get(path, headers={"X-Report-Key": "different-synthetic-report-owner"}).status_code == 404
        assert client.post("/api/life-reports", headers=OWNER, json=body).json()["id"] == report["id"]
        assert client.post(path + "/unlock", headers=OWNER).status_code == 402
        order = client.post(path + "/payment", headers=OWNER, json={}).json()
        assert client.post(path + "/payment/simulate", headers=OWNER, json={"reference": order["reference"]}).json()["paid"]
        assert client.post(path + "/unlock", headers=OWNER).status_code == 200
        for _ in range(100):
            result = client.get(path, headers=OWNER).json()
            if result["full_state"] == "ready":
                break
            time.sleep(.03)
        assert result["full_state"] == "ready"
        if saved_legacy_full:
            assert len(requests) == 1
            assert result["natal"]["full"] == saved_sections and "book" not in result["natal"]
            return
        assert len(requests) == 1 + len(relationship_book.GROUPS)
        full = result["natal"]["full"]
        book = result["natal"]["book"]
        assert [s["key"] for s in full] == list(relationship_book.QUESTIONS)
        assert [len(s["items"]) for s in book["sections"]] == [6,3,3,3,3,3,3,3]
        assert book["title"] == result["title"] and book["sky"]["known"]
        assert all(q["evidence"] for s in book["sections"] for q in s["items"])
        assert all(len(w["samples"]) == 15 for w in book["sky"]["windows"])
        assert client.get(path, headers=OWNER).json()["natal"]["book"] == book
        assert result["natal"]["preview"] == free and "写给你" not in str(book)


def test_failed_preview_can_be_retried_by_owner_without_duplicate_generation(postgres_url, monkeypatch):
    attempts = 0
    finish_retry = Event()

    @asynccontextmanager
    async def stream(_client, method, url, **kwargs):
        nonlocal attempts
        attempts += 1
        story = story_for()
        if attempts <= 2:
            story["timing"]["refs"] = ["invalid"]
        else:
            assert await asyncio.to_thread(finish_retry.wait, 5)
        yield httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json_module.dumps(story)}}]})

    monkeypatch.setattr(httpx.AsyncClient, "stream", stream)
    config = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek",
                      providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "deepseek-flash")})
    with TestClient(create_app(config)) as client:
        result = client.post("/api/life-reports", headers=OWNER, json={"profile": PROFILE, "year": 2026, "report_kind": "fortune"}).json()
        assert result["preview_state"] == "ready" and result["can_retry_preview"] and attempts == 2
        assert result["natal"]["source"] == "pyephem_local" and not result["natal"]["refining"]
        assert result["method"]["writer"] == "pyephem_local" and result["method"]["model"] is None
        assert [s["key"] for s in result["natal"]["preview"]] == ["opening", "personality", "tension"]
        path = "/api/life-reports/" + result["id"]
        retry = path + "/retry-preview"
        # A failed job written by the previous release also opens with its original chart and claim.
        with psycopg.connect(postgres_url) as db:
            db.execute("UPDATE life_reports SET preview=NULL, preview_state='generating', preview_network='', "
                       "lease='expired-worker', lease_until=0 WHERE id=%s", (result["id"],))
        recovered = client.get(path, headers=OWNER).json()
        assert recovered["natal"] == result["natal"] and recovered["claim_code"] == result["claim_code"]
        assert client.post(retry, headers={"X-Report-Key": "different-synthetic-report-owner"}).status_code == 404
        for _ in range(2):
            pending = client.post(retry, headers=OWNER).json()
            assert pending["preview_state"] == "ready" and pending["natal"]["refining"] and not pending["can_retry_preview"]
            assert pending["natal"]["preview"] == result["natal"]["preview"]
        finish_retry.set()
        for _ in range(100):
            if client.get(path, headers=OWNER).json()["natal"]["source"] == "deepseek":
                break
            time.sleep(.03)
        ready = client.post(retry, headers=OWNER).json()
        assert ready["id"] == result["id"] and ready["claim_code"] == result["claim_code"]
        assert ready["preview_state"] == "ready" and not ready["can_retry_preview"] and attempts == 3
        assert ready["method"]["writer"] == "DeepSeek" and ready["method"]["model"] == "deepseek-flash"
        assert ready["access"] == "preview" and ready["natal"]["full"] is None


@pytest.mark.parametrize("language", list(deepseek_natal.TITLES))
def test_local_pyephem_preview_works_with_unknown_time(language):
    body = LifeInput(profile=LifeProfile(**{**PROFILE, "birth_time": None, "language": language}), year=2026, report_kind="marriage")
    chart = pyephem_natal.calculate(body.profile, REFERENCE)
    result = deepseek_natal.local_preview(chart, body)
    assert result["source"] == "pyephem_local"
    assert [s["key"] for s in result["sections"]] == list(deepseek_natal.KEYS[:3])
    assert all(s["title"] and s["paragraphs"][0].strip() for s in result["sections"])
    if language == "zh":
        assert "沧州" in result["sections"][0]["paragraphs"][0]
        assert all(term not in str(result) for term in ("06:04", "月亮", "上升", "第1宫"))


def test_reader_can_open_the_chart_while_waiting_for_a_model_slot(postgres_url, monkeypatch):
    entered, release = Event(), Event()
    models = []

    async def reading(self, bundle, model):
        models.append(model)
        entered.set()
        assert await asyncio.to_thread(release.wait, 10)
        return deepseek_natal.editions(json_module.dumps(story_for()), bundle)

    monkeypatch.setattr(deepseek_natal.DeepSeekNatalWriter, "reading", reading)
    settings = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek", life_generation_concurrency=1,
                        providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "deepseek-flash")})
    payload = {"profile": PROFILE, "report_kind": "fortune", "year": 2026}
    with TestClient(create_app(settings)) as client:
        try:
            first = client.post("/api/life-reports?wait=false", headers=OWNER, json=payload).json()
            assert entered.wait(5)
            second_owner = {"X-Report-Key": "different-synthetic-report-owner"}
            second = client.post("/api/life-reports?wait=false", headers=second_owner, json=payload).json()
            assert first["id"] != second["id"] and len(models) == 1
            opened = client.get("/api/life-reports/" + second["id"], headers=second_owner).json()
            assert opened["preview_state"] == "ready" and opened["natal"]["refining"]
            assert opened["natal"]["source"] == "pyephem_local" and opened["natal"]["preview"]
        finally:
            release.set()
        for _ in range(100):
            opened = client.get("/api/life-reports/" + second["id"], headers=second_owner).json()
            if opened["natal"]["source"] == "deepseek":
                break
            time.sleep(.03)
        assert opened["natal"]["source"] == "deepseek" and opened["claim_code"] == second["claim_code"]
        assert len(models) == 2


@pytest.mark.parametrize("fail_first", [False, True])
def test_local_reading_survives_early_unlock_and_finishes_with_deepseek(postgres_url, monkeypatch, fail_first):
    entered, release = Event(), Event()
    calls = []

    async def reading(self, bundle, model):
        calls.append(model)
        if bundle.get("stage") == "relationship_book":
            return relationship_book.validate(json_module.dumps(book_reply(bundle)), bundle)
        if len(calls) == 1:
            entered.set()
            assert await asyncio.to_thread(release.wait, 10)
            if fail_first:
                raise TimeoutError("simulated model timeout")
        return deepseek_natal.editions(json_module.dumps(relationship_story(bundle)), bundle)

    monkeypatch.setattr(deepseek_natal.DeepSeekNatalWriter, "reading", reading)
    settings = Settings(database_url=postgres_url, h5_natal_provider="pyephem-deepseek", h5_checkout_enabled=True,
                        providers={"deepseek": ProviderConfig("test-key", "https://deepseek.example", "deepseek-flash")})
    with TestClient(create_app(settings)) as client:
        first = client.post("/api/life-reports?wait=false", headers=OWNER, json={"profile": PROFILE, "report_kind": "marriage", "year": 2026}).json()
        path = "/api/life-reports/" + first["id"]
        try:
            assert first["natal"]["source"] == "pyephem_local" and first["natal"]["refining"] and entered.wait(5)
            assert first["natal"]["full"] is None and client.post(path + "/unlock", headers=OWNER).status_code == 402
            order = client.post(path + "/payment", headers=OWNER, json={}).json()
            assert client.post(path + "/payment/simulate", headers=OWNER, json={"reference": order["reference"]}).json()["paid"]
            pending = client.post(path + "/unlock", headers=OWNER).json()
            assert pending["full_state"] == "queued" and pending["natal"]["full"] is None
            assert pending["natal"]["preview"] == first["natal"]["preview"] and len(calls) == 1
        finally:
            release.set()
        for _ in range(100):
            report = client.get(path, headers=OWNER).json()
            if report["full_state"] == "ready":
                break
            time.sleep(.03)
        assert report["claim_code"] == first["claim_code"] and report["full_state"] == "ready"
        assert report["natal"]["book"]["writer"] == "DeepSeek" and len(report["natal"]["full"]) == len(relationship_book.QUESTIONS)
        assert calls == ["deepseek-flash"] * (1 + len(relationship_book.GROUPS))
