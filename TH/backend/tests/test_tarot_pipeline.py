"""Report contract and persistence pipeline regressions; no live providers."""

import asyncio
import json
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import httpx
import pytest

from backend.app.bazi_reports import (InvalidBaziReport, replace_report_fields, report_progress_context, report_timing_context,
                                     report_progress_publication_allowed)
from backend.app.config import ProviderConfig, Settings
from backend.app.storage import Storage
from backend.app.tarot_readings import (MIRA_THREE, TarotWriter, TarotReadings, TarotOverviewRequest, TarotContinuation, WORD_CARD_MEANINGS,
                                       TarotRequest, check_frozen_card, formal_report_job_key, publish_full_card_excerpts,
                                       resume_continuation, validated_continuations)
from backend.tests.test_tarot_readings import (COPIES, FULL_CARD_PROSE, FULL_NEXT_STEP, GUIDANCE, SYNTHESES, staged_draw,
                                             wait_for_formal, REAL_HTTPX_CLIENT)
from backend.tests.mira_model_fixture import three_paragraph_draft

pytest_plugins = ["backend.tests.test_tarot_readings"]


def slot_bundle(language="zh", count=3):
    cards = [{"id": card, "reversed": index == 1} for index, card in enumerate((0, 5, 17)[:count])]
    for card in cards:
        card["meaning"] = WORD_CARD_MEANINGS[language][card["id"]][card["reversed"]]
    return {"reading": "tarot", "language": language, "include_synthesis": True, "topic": "general",
            "spread": "relationship-assessment", "question": "", "cards": cards}


def slot_story(language="zh", count=3):
    return {"headline": COPIES[language][0], "cards": {
        f"card_{index + 1}": {"interpretation": FULL_CARD_PROSE[language][index], "keyword": COPIES[language][3]}
        for index in range(count)
    }, "summary": COPIES[language][1], "synthesis": SYNTHESES[language], "next_step": FULL_NEXT_STEP[language],
        "guidance": GUIDANCE[language]}


@pytest.mark.parametrize("language", ["zh", "th"])
def test_full_contract_returns_text_slots_and_binds_authoritative_cards(language):
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = slot_bundle(language)
    schema = writer.response_format(bundle)["json_schema"]["schema"]
    cards = schema["properties"]["cards"]
    assert cards["type"] == "object"
    assert cards["required"] == ["card_1", "card_2", "card_3"]
    assert cards["additionalProperties"] is False
    raw = json.dumps(slot_story(language), ensure_ascii=False)
    normalized = writer.normalize_model_output(raw, bundle)
    report = writer.validate(normalized, bundle)
    assert [(card["id"], card["reversed"]) for card in report["cards"]] == [(0, False), (5, True), (17, False)]
    assert [card["interpretation"] for card in report["cards"]] == FULL_CARD_PROSE[language]


@pytest.mark.parametrize("problem", ["missing", "extra", "duplicate", "identity"])
def test_slot_contract_rejects_ambiguous_model_metadata(problem):
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    if problem == "missing":
        del story["cards"]["card_2"]
    elif problem == "extra":
        story["cards"]["card_4"] = story["cards"]["card_1"]
    elif problem == "identity":
        story["cards"]["card_2"]["id"] = 20
    raw = json.dumps(story, ensure_ascii=False)
    if problem == "duplicate":
        raw = raw.replace('"card_1":', '"card_1": {}, "card_1":', 1)
    with pytest.raises(InvalidBaziReport):
        writer.normalize_model_output(raw, slot_bundle())


def test_staged_contract_keeps_card_identity():
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = {**slot_bundle(), "tarot_phase": "preview"}
    fields = writer.response_format(bundle)["json_schema"]["schema"]["properties"]
    assert fields["cards"]["type"] == "array"
    assert fields["headline"]["maxLength"] == 263
    assert writer.response_format(slot_bundle())["json_schema"]["schema"]["properties"]["headline"]["maxLength"] == 160


def continuation_case():
    language = "th"
    bundle, story = slot_bundle(language), slot_story(language)
    openings = []
    cards = []
    for i, drawn in enumerate(bundle["cards"]):
        pick = {key: drawn[key] for key in ("id", "reversed")}
        prose = story["cards"][f"card_{i + 1}"]
        text = prose["interpretation"]
        openings.append({**pick, "interpretation": text[:15]})
        cards.append({**pick, **prose, "interpretation": text[15:]})
    story["cards"] = cards
    bundle.update(tarot_phase="continuation", frozen_preview={"headline": story.pop("headline"), "cards": openings})
    return bundle, story


@pytest.mark.parametrize("length", [160, 161, 263, 264])
def test_staged_preview_headline_survives_continuation(length):
    bundle, suffix = continuation_case()
    opening = bundle["frozen_preview"]
    opening["headline"] = ("มองเห็นทางข้างหน้า" * 20)[:length]
    preview = {**bundle, "tarot_phase": "preview"}
    raw = json.dumps(opening)
    if length > 263:
        with pytest.raises(InvalidBaziReport, match="tarot_structure"):
            TarotWriter.validate(raw, preview)
        return

    accepted = TarotWriter.validate(raw, preview)
    assert accepted["headline"] == opening["headline"]
    opening["source"] = "word"
    assert TarotWriter.validate(json.dumps(suffix), bundle)["headline"] == opening["headline"]


def test_library_continuation_keeps_original_headline_limit():
    bundle, suffix = continuation_case()
    bundle["frozen_preview"].update(source="library", headline="ก" * 161)
    with pytest.raises(InvalidBaziReport, match="tarot_structure"):
        TarotWriter.validate(json.dumps(suffix), bundle)


@pytest.mark.parametrize("tarot_settings", ["staged-openai"], indirect=True)
@pytest.mark.parametrize("length, attempts", [(263, 1), (264, 2)])
def test_staged_preview_retries_only_above_headline_limit(tarot_client, length, attempts):
    client, prompts, behavior = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    headline = ("先看对方是否愿意继续沟通。" * 24)[:length]
    behavior["invalid_scalar_once"] = ("headline", headline)
    response = client.post("/api/tarot/readings", json=request)
    assert response.status_code == 200, response.text
    previews = [item for item in prompts if item["tarot_phase"] == "preview"]
    assert len(previews) == attempts
    assert response.json()["summary"] == (headline if attempts == 1 else COPIES["zh"][0])
    if attempts == 2:
        assert previews[1]["correction"]["fields"] == {"headline": ["headline"]}


@pytest.mark.parametrize("language", ["zh", "th"])
def test_mira_preview_uses_localized_draw_references(language):
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = slot_bundle(language)
    bundle["tarot_phase"] = "preview"
    names = (["力量", "皇帝", "正义"] if language == "zh" else ["ไพ่พลังใจ", "ไพ่จักรพรรดิ", "ไพ่ความยุติธรรม"])
    position = "现在" if language == "zh" else "ปัจจุบัน"
    for card, number in zip(bundle["cards"], (8, 4, 11), strict=True):
        card.update(id=number, position_name=position)
    data = writer.model_input(bundle)
    assert [card["card"] for card in data["cards"]] == names
    assert data["cards"][1]["orientation"] == ("逆位" if language == "zh" else "กลับหัว")
    assert data["cards"][1]["position"] == position
    schema = writer.response_format(bundle)["json_schema"]["schema"]
    assert schema["$defs"]["TarotStagedCard"]["required"] == ["interpretation"]
    text = ["ไพ่ Strength", "[[card_2]] [[orientation_2]] [[position_2]]", "Justice"]
    draft = {"headline": COPIES[language][0],
             "cards": [{"interpretation": item + FULL_CARD_PROSE[language][i][:60]} for i, item in enumerate(text)]}
    normalized = writer.normalize_model_output(json.dumps(draft), bundle)
    story = writer.validate(normalized, bundle)
    for card, name in zip(story["cards"], names, strict=True):
        assert card["interpretation"].startswith(name)
    assert position in story["cards"][1]["interpretation"]
    for invalid in ("[[card_1]]", "[[card_4]]", "ไพ่ราชินีพระจันทร์", "月亮女王", "Strength"):
        draft["cards"][1]["interpretation"] = invalid + FULL_CARD_PROSE[language][1][:60]
        with pytest.raises(InvalidBaziReport) as error:
            writer.validate(writer.normalize_model_output(json.dumps(draft), bundle), bundle)
        assert list(error.value.repair_fields.values()) == [("cards", 1, "interpretation")]


@pytest.mark.parametrize("lang", ["zh", "th"])
@pytest.mark.parametrize("drawn", [True, False])
def test_mira_preserves_reader_name_with_and_without_matching_card(lang, drawn):
    from backend.app.tarot_readings import render_references, validated_preview_parts

    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    question = "我和 Sun 还能继续聊吗？" if lang == "zh" else "ฉันกับ Sun จะได้คุยกันอีกไหม"
    bundle = {**slot_bundle(lang), "question": question, "tarot_phase": "preview"}
    if drawn:
        bundle["cards"][0].update(id=19, meaning=WORD_CARD_MEANINGS[lang][19][False])
    card = ("太阳" if lang == "zh" else "ไพ่พระอาทิตย์") if drawn else ("愚者" if lang == "zh" else "ไพ่ผู้เริ่มต้น")
    text = ("[[card_1]]提醒你先看看 Sun 愿不愿意接着聊。" if lang == "zh"
            else "[[card_1]] ชวนให้ดูว่า Sun พร้อมคุยต่อหรือเปล่า")
    draft = {"headline": "Sun " + COPIES[lang][0],
             "cards": [{"interpretation": text}, *[{"interpretation": part[:65]} for part in FULL_CARD_PROSE[lang][1:]]]}
    raw = json.dumps(draft)
    heading, parts = validated_preview_parts(raw, bundle, {}, None, set())
    story = writer.validate(writer.normalize_model_output(raw, bundle), bundle)
    assert heading == story["headline"] == draft["headline"]
    assert dict(parts)[0]["interpretation"] == story["cards"][0]["interpretation"] == text.replace("[[card_1]]", card)
    assert render_references("ไพ่ Sun", bundle, 0) == (card if drawn else "[[invalid_card]]")
    assert render_references("Sun 这张牌", bundle, 1).startswith("[[invalid_card]]")
    assert render_references("SUN", bundle, 1) == "Sun"
    assert render_references("Sunrise Sun88", bundle) == "Sunrise Sun88"
    assert render_references("Sun", {**bundle, "question": "Sunrise Sun88"}, 1) == "[[invalid_card]]"
    assert render_references("Moon", {**bundle, "background": "Moon"}, 0) == "Moon"
    assert render_references("Star", {**bundle, "clarified_question": "Star"}, 0) == "Star"
    assert render_references("The Sun", bundle, 1) == "[[invalid_card]]"


def test_mira_preview_repairs_last_sentence_and_keeps_prefix():
    bundle = {**slot_bundle(), "tarot_phase": "preview"}
    text = "先看看这件事接下来的变化。" * 14
    draft = {"headline": COPIES["zh"][0],
             "cards": [{**{k: c[k] for k in ("id", "reversed")}, "interpretation": FULL_CARD_PROSE["zh"][i][:50]}
                       for i, c in enumerate(bundle["cards"])]}
    draft["cards"][2]["interpretation"] = text + "你可以挑一个合适的时机，把最重要的事情说清楚，再看看具体的回应。"
    with pytest.raises(InvalidBaziReport) as error:
        TarotWriter.validate(json.dumps(draft), bundle)
    assert error.value.repair_fields == {"card_3_interpretation": ("cards", 2, "interpretation")}
    assert error.value.repair_spans["card_3_interpretation"][0] == len(text)


@pytest.mark.parametrize("invalid", [
    {"id": 12}, {"reversed": False}, {"keyword": "ตั้งตรง"}, {"keyword": "中文"},
    {"interpretation": "ก"}, {"interpretation": "ก" * 405}, {"interpretation": "เมื่อวานคุณส่งข้อความไปสามครั้งแล้ว"},
    {"interpretation": "คำอ่าน (ไม่สมบูรณ์)"}, {"interpretation": "นี่คือข้อความที่เขียนเป็นภาษาไทย（เพิ่ม）"},
    {"interpretation": "repeat"},
])
def test_paid_continuation_stops_at_the_first_invalid_card(invalid):
    bundle, story = continuation_case()
    preview = bundle["frozen_preview"]
    preview["source"] = "library"
    if invalid.get("interpretation") == "repeat":
        invalid = {"interpretation": preview["cards"][1]["interpretation"] + story["cards"][1]["interpretation"]}
    story["cards"][1].update(invalid)
    raw = json.dumps(story, ensure_ascii=False)
    ready = validated_continuations(raw, bundle, [])
    assert [item["id"] for item in ready] == [story["cards"][0]["id"]]
    assert validated_continuations(raw, bundle, ready) == []
    with pytest.raises(InvalidBaziReport) as rejected:
        TarotWriter.validate(raw, bundle)
    assert {path[:2] for path in rejected.value.repair_fields.values()} == {("cards", 1)}


def test_paid_continuation_waits_for_closed_card_and_preserves_it_on_resume():
    bundle, story = continuation_case()
    preview = bundle["frozen_preview"]
    preview["source"] = "library"
    raw = json.dumps(story, ensure_ascii=False)
    boundary = raw.index('}, {')
    assert validated_continuations(raw[:boundary], bundle, []) == []
    ready = validated_continuations(raw[:boundary + 1], bundle, [])
    assert len(ready) == 1
    assert len(validated_continuations(raw, bundle, ready)) == 2
    resume = resume_continuation(ready, 3, "th")
    assert set(resume["fields"]) == {"card_2", "card_3", "summary", "synthesis", "next_step", "guidance"}
    values = {name: story[path[0]] if len(path) == 1 else story["cards"][path[1]]
              for name, path in resume["fields"].items()}
    merged = replace_report_fields(json.loads(resume["draft"]), resume["fields"], values)
    card = TarotWriter.validate(json.dumps(merged), bundle)["cards"][0]
    prefix = preview["cards"][0]["interpretation"]
    saved = {"card": preview["cards"][0], "text": prefix, "public_end": len(prefix), "paid": ready[0]}
    check_frozen_card(card, saved)
    for change in ({"keyword": "แก้ไข"}, {"interpretation": card["interpretation"] + " ใหม่"}):
        with pytest.raises(InvalidBaziReport, match="tarot_frozen_conflict"):
            check_frozen_card({**card, **change}, saved)


@pytest.mark.parametrize("language", ["zh", "th"])
def test_mira_three_paragraph_contract_and_recovery(language):
    bundle = slot_bundle(language)
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    original_prompt = writer.prompt(bundle)
    picks = [{k: card[k] for k in ("id", "reversed")} for card in bundle["cards"]]
    preview = {"source": "library", "headline": COPIES[language][0],
               "cards": [{**pick, "interpretation": part} for pick, part in zip(picks, FULL_CARD_PROSE[language])]}
    bundle.update(tarot_phase="continuation", frozen_preview=preview, report_style=MIRA_THREE)
    assert "three new paragraphs" in writer.prompt(bundle) and "three new paragraphs" not in original_prompt
    data = writer.model_input(bundle)
    assert all(card["image_reference"] for card in data["cards"])
    assert "image_reference" not in bundle["cards"][0]
    for part in data["frozen_preview"]["cards"]:
        assert len(part["interpretation"]) + part["max_continuation_characters"] + 2 == 420
    story = three_paragraph_draft(language, picks)
    raw = json.dumps(story, ensure_ascii=False)
    ready = validated_continuations(raw, bundle, [])
    assert len(ready) == 3 and ready[0]["interpretation"].startswith("\n\n")
    retry = resume_continuation(ready, len(picks), language, MIRA_THREE)
    assert json.loads(retry["draft"])["cards"] == story["cards"]
    assert set(retry["fields"]) == {"summary", "synthesis", "next_step", "guidance"}
    final = TarotWriter.validate(raw, bundle)
    assert final["headline"] == preview["headline"]
    for i, part in enumerate(ready):
        assert final["cards"][i]["interpretation"] == preview["cards"][i]["interpretation"] + part["interpretation"]


@pytest.mark.parametrize("invalid", [
    "开头太短。\n\n只有两段。", "只有一句话的逐牌解读。",
    "第一段占了这整段文字的绝大多数内容，也没有给判断留下空间。\n\n第二段。\n\n如果聊就聊，如果走就走。",
    "塔顶落下。\n\n你可以从对方会不会接话来判断。\n\n先主动打声招呼。",
])
def test_mira_three_paragraph_format_repair_preserves_ready_cards(invalid):
    bundle = slot_bundle("zh")
    bundle.update(tarot_phase="continuation", report_style=MIRA_THREE,
                  frozen_preview={"source": "library", "headline": COPIES["zh"][0],
                                  "cards": [{"interpretation": part} for part in FULL_CARD_PROSE["zh"]]})
    story = three_paragraph_draft("zh", bundle["cards"])
    story["cards"][1]["interpretation"] = invalid
    story["guidance"]["farewell"] = "这里缺少了应该展示的两组建议。"
    story["synthesis"] = story["synthesis"][:1]
    raw = json.dumps(story, ensure_ascii=False)
    assert len(validated_continuations(raw, bundle, [])) == 1
    with pytest.raises(InvalidBaziReport) as rejected:
        TarotWriter.validate(raw, bundle)
    assert set(rejected.value.repair_fields.values()) == {
        ("cards", 1, "interpretation"), ("guidance", "farewell"), ("synthesis",),
    }


def test_continuation_instructions_match_validation_limits():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    prompt = writer.prompt(continuation_case()[0])
    schema = TarotContinuation.model_json_schema()
    fields = schema["properties"]
    synthesis = fields["synthesis"]
    assert f"{synthesis['minItems']}-{synthesis['maxItems']} paragraphs" in prompt
    for field in (fields["summary"], fields["next_step"], synthesis["items"],
                  schema["$defs"]["CardReading"]["properties"]["keyword"]):
        assert f"{field['minLength']}-{field['maxLength']} characters" in prompt


def test_continuation_repairs_only_overlong_fields_including_remaining_card_space():
    bundle, story = continuation_case()
    story.update(summary="ก" * 561, synthesis=["ข" * 300, "ค" * 301], next_step="ง" * 261)
    story["cards"][0]["keyword"] = "จ" * 51
    story["cards"][1]["interpretation"] = "ฉ" * 405
    story["cards"][2]["interpretation"] = "ช" * 404
    with pytest.raises(InvalidBaziReport, match="tarot_structure") as failure:
        TarotWriter.validate(json.dumps(story, ensure_ascii=False), bundle)
    assert failure.value.repair_fields == {
        "summary": ("summary",), "synthesis_2": ("synthesis", 1), "next_step": ("next_step",),
        "card_1_keyword": ("cards", 0, "keyword"), "card_2_interpretation": ("cards", 1, "interpretation"),
    }


def test_continuation_does_not_repair_mismatched_cards_or_invalid_structure_as_length():
    bundle, story = continuation_case()
    story["next_step"] = "ก" * 261
    for invalid in ({**story, "cards": story["cards"][::-1]}, {**story, "summary": None},
                    {**story, "headline": "unexpected"}):
        with pytest.raises(InvalidBaziReport, match="tarot_structure") as failure:
            TarotWriter.validate(json.dumps(invalid), bundle)
        assert not failure.value.repair_fields


def generate_continuation(settings, bundle):
    body = TarotRequest(language="th", topic="general", question="ควรตัดสินใจอย่างไรดี",
                        spread_id=bundle["spread"],
                        cards=[{"id": card["id"], "reversed": card["reversed"]} for card in bundle["cards"]])
    service = TarotReadings(Storage(settings.database_url), settings, asyncio.Semaphore(1))
    return asyncio.run(service.generate(body, "test", "test", staged=("continuation", bundle["frozen_preview"])))


@pytest.mark.parametrize(("field", "value", "expected"), [
    ("next_step", "ก" * 261, {"next_step": ["next_step"]}),
    ("synthesis", [SYNTHESES["th"][0], "ก" * 301], {"synthesis_2": ["synthesis", 1]}),
    ("synthesis", SYNTHESES["th"] + ["ก" * 10], {"synthesis": ["synthesis"]}),
])
def test_continuation_merges_only_requested_replacements(tarot_settings, tarot_transport, field, value, expected):
    prompts, behavior = tarot_transport
    behavior["invalid_scalar_once"] = (field, value)
    bundle, _ = continuation_case()
    result = generate_continuation(tarot_settings, bundle)
    assert len(prompts) == 2
    assert prompts[1]["correction"]["fields"] == expected
    assert prompts[0]["frozen_preview"] == prompts[1]["frozen_preview"]
    assert "max_continuation_characters" in behavior["instructions"][0]
    assert result["headline"] == bundle["frozen_preview"]["headline"]
    assert result["next_step"] == FULL_NEXT_STEP["th"]
    assert result["synthesis"] == (SYNTHESES["th"][:2] if "synthesis_2" in expected else SYNTHESES["th"])
    for card, opening, text in zip(result["cards"], bundle["frozen_preview"]["cards"], FULL_CARD_PROSE["th"], strict=True):
        assert card["interpretation"] == opening["interpretation"] + " " + text[15:].lstrip()


@pytest.mark.parametrize(("replacement", "error"), [
    ({"next_step": FULL_NEXT_STEP["th"], "summary": "unexpected"}, "repair_schema"),
    ({"next_step": "ก" * 261}, "tarot_structure"),
    ({"next_step": "This replacement is in the wrong language."}, "tarot_prose"),
])
def test_continuation_rejects_bad_replacement_without_third_call(tarot_settings, tarot_transport, replacement, error):
    prompts, behavior = tarot_transport
    behavior.update(invalid_scalar_once=("next_step", "ก" * 261), sentence_replacements=replacement)
    bundle, _ = continuation_case()
    with pytest.raises(InvalidBaziReport, match=error):
        generate_continuation(tarot_settings, bundle)
    assert len(prompts) == 2
    assert prompts[1]["correction"]["fields"] == {"next_step": ["next_step"]}


def test_closed_slots_publish_in_their_authoritative_positions():
    story = slot_story()
    story["cards"] = {key: story["cards"][key] for key in ("card_2", "card_1", "card_3")}
    raw = json.dumps(story, ensure_ascii=False)
    raw = raw[:raw.index(', "card_3":')] + ', "card_3": {"interpretation": "'
    published, headlines = [], []
    publish_full_card_excerpts(raw, {**slot_bundle(), "card_slots": True}, set(), None,
                               on_validated=lambda index, card: published.append((index, card)),
                               on_headline=headlines.append)
    assert headlines == [story["headline"]]
    assert [(index, card["id"], card["reversed"]) for index, card in published] == [(1, 5, True), (0, 0, False)]


@pytest.mark.parametrize("language", ["zh", "th"])
def test_guidance_contract_rejects_incomplete_week_and_preserves_old_preview(language):
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    bundle = slot_bundle(language)
    story = slot_story(language)
    schema = writer.response_format(bundle)["json_schema"]["schema"]
    assert "guidance" in schema["required"]
    assert schema["$defs"]["TarotGuidance"]["required"] == ["stages", "week", "farewell"]
    story["guidance"] = {**story["guidance"], "week": story["guidance"]["week"][:3]}
    with pytest.raises(InvalidBaziReport, match="tarot_structure"):
        writer.validate(writer.normalize_model_output(json.dumps(story), bundle), bundle)
    continuation, suffix = continuation_case()
    result = writer.validate(json.dumps(suffix), continuation)
    assert result["guidance"] == GUIDANCE["th"]
    assert result["headline"] == continuation["frozen_preview"]["headline"]
    for prefix, card in zip(continuation["frozen_preview"]["cards"], result["cards"], strict=True):
        assert card["interpretation"].startswith(prefix["interpretation"])


def test_guidance_repair_targets_only_the_bad_day():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["guidance"] = {**story["guidance"], "week": [*story["guidance"]["week"][:3], "你一定会得到想要的回应。"]}
    with pytest.raises(InvalidBaziReport, match="tarot_prose") as raised:
        writer.validate(writer.normalize_model_output(json.dumps(story), slot_bundle()), slot_bundle())
    assert list(raised.value.repair_fields.values()) == [("guidance", "week", 3)]


def test_visible_card_title_is_checked_even_if_the_full_card_text_is_valid():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["cards"]["card_2"]["keyword"] = "你一定会成功"
    with pytest.raises(InvalidBaziReport, match="tarot_prose") as raised:
        writer.validate(writer.normalize_model_output(json.dumps(story), slot_bundle()), slot_bundle())
    assert list(raised.value.repair_fields.values()) == [("cards", 1, "keyword")]


def test_prose_failure_identifies_only_the_field_to_repair():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["cards"]["card_2"]["interpretation"] = "你一定会立刻得到自己想要的回答。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert raised.value.repair_fields == {"card_2": ("cards", 1, "interpretation")}


def test_schema_and_content_failures_are_collected_without_rewriting_good_fields():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["summary"] = ""
    story["cards"]["card_2"]["keyword"] = ""
    story["cards"]["card_3"]["interpretation"] = "你一定会立刻得到自己想要的回答。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert set(raised.value.repair_fields.values()) == {("summary",), ("cards", 1, "keyword"), ("cards", 2, "interpretation")}


def test_schema_repair_keeps_original_indices_for_later_orientation_errors():
    writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
    story = slot_story()
    story["cards"]["card_1"]["interpretation"] = ""
    story["cards"]["card_2"]["interpretation"] += "这张牌的正位说明当前仍有阻碍。"
    raw = writer.normalize_model_output(json.dumps(story, ensure_ascii=False), slot_bundle())
    with pytest.raises(InvalidBaziReport) as raised:
        writer.validate(raw, slot_bundle())
    assert set(raised.value.repair_fields.values()) == {("cards", 0, "interpretation"), ("cards", 1, "interpretation")}


def test_model_usage_runs_in_managed_background_tasks(monkeypatch):
    from threading import Event
    async def exercise():
        started, release = Event(), Event()
        writer = TarotWriter(None, Settings(), asyncio.Semaphore(1))
        writer._usage_tasks = set()

        def save(*args, **kwargs):
            started.set()
            assert release.wait(3)

        monkeypatch.setattr(writer, "record_model_usage", save)
        task = asyncio.create_task(writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None))
        try:
            assert await asyncio.to_thread(started.wait, 1)
            await asyncio.wait_for(asyncio.shield(task), 0.5)
            assert len(writer._usage_tasks) == 1
        finally:
            release.set()
            await task
            await asyncio.gather(*writer._usage_tasks)
        assert not writer._usage_tasks

    asyncio.run(exercise())


def test_model_receives_remaining_output_while_progress_storage_is_blocked(monkeypatch):
    async def exercise():
        started, release, received = asyncio.Event(), asyncio.Event(), asyncio.Event()
        raw = json.dumps(slot_story(), ensure_ascii=False)
        boundary = raw.index(', "cards":') + 1

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                for index, text in enumerate((raw[:boundary], raw[boundary:])):
                    if index:
                        await started.wait()
                        received.set()
                    packet = {"choices": [{"delta": {"content": text}, "finish_reason": "stop" if index else None}]}
                    yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()

        @asynccontextmanager
        async def client(_config=None):
            async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(
                200, headers={"Content-Type": "text/event-stream"}, stream=Stream()))) as value:
                yield value

        settings = Settings(providers={"qwen": ProviderConfig(key="test", base_url="https://fixture.invalid", model="test")})
        writer = TarotWriter(None, settings, asyncio.Semaphore(1))
        monkeypatch.setattr(writer, "model_client", client)
        monkeypatch.setattr(writer, "record_model_usage", lambda *args, **kwargs: None)

        async def save(_raw):
            started.set()
            await release.wait()

        token = report_progress_context.set(save)
        task = asyncio.create_task(writer.write(slot_bundle()))
        try:
            await asyncio.wait_for(received.wait(), 1)
            assert not task.done(), "Final validation must wait for progress persistence"
        finally:
            release.set()
            await asyncio.wait_for(task, 2)
            report_progress_context.reset(token)

    asyncio.run(exercise())


def test_frozen_draw_read_does_not_wait_for_a_row_lock(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    service.bind_draw_plan(body, draft["report_id"], body.draw_reference)
    with ThreadPoolExecutor(1) as pool:
        with service.store.connect() as db:
            db.execute("SELECT 1 FROM tarot_draw_drafts WHERE report_id=%s FOR UPDATE", (draft["report_id"],))
            future = pool.submit(service.bind_draw_plan, body, draft["report_id"], body.draw_reference)
            try:
                assert future.result(timeout=0.5)["question_plan"] == draft["question_plan"]
            finally:
                db.rollback()


def test_first_draw_binding_cannot_overwrite_a_concurrent_winner(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    barrier = Barrier(2)

    def bind(cards):
        from fastapi import HTTPException
        body = TarotOverviewRequest.model_validate({**request, "cards": cards})
        barrier.wait()
        try:
            service.bind_draw_plan(body, draft["report_id"], body.draw_reference)
            return 200
        except HTTPException as error:
            return error.status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(bind, (request["cards"], request["cards"][::-1]))) == [200, 409]


def test_request_preparation_uses_one_database_transaction(tarot_client, tarot_settings, monkeypatch):
    from contextlib import contextmanager
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    store = Storage(tarot_settings.database_url)
    connect = store.connect
    calls = []

    @contextmanager
    def counted():
        calls.append(True)
        with connect() as db:
            yield db

    monkeypatch.setattr(store, "connect", counted)
    service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
    plan, row = service.prepare_formal(TarotOverviewRequest.model_validate(request), draft["report_id"], "test:network")
    assert len(calls) == 1
    assert plan["question_plan"] == draft["question_plan"]
    assert row["reading"] is None


def test_database_timings_separate_connection_queries_and_commit(tarot_client, tarot_settings):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    events = []
    token = report_timing_context.set(lambda event, **values: events.append((event, values)))
    try:
        service.prepare_formal(TarotOverviewRequest.model_validate(request), draft["report_id"], "test:network")
    finally:
        report_timing_context.reset(token)
    timing, = [data for event, data in events if event == "database_transaction"]
    assert timing["operation"] == "prepare" and timing["succeeded"]
    assert timing["query_count"] >= 4
    assert all(timing[key] >= 0 for key in ("connection_ms", "sql_ms", "locking_sql_ms", "commit_ms"))


def test_last_card_and_preview_share_a_transaction(tarot_client, tarot_settings, monkeypatch):
    client, _, _ = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    store = Storage(tarot_settings.database_url)
    service = TarotReadings(store, tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    key = (draft["report_id"], service.preview_input_hash(body))
    service.formal_report(key, body=body, recovery_network="test:network")
    connection, owner = service.lock_formal(formal_report_job_key(key))
    try:
        assert service.claim_formal(owner)
        cards = [(i, {**card, "interpretation": FULL_CARD_PROSE["zh"][i], "keyword": COPIES["zh"][3]})
                 for i, card in enumerate(request["cards"])]
        frozen, public = service.save_frozen_progress(key, headline=COPIES["zh"][0], cards=cards[:2], previous={},
                                                      owner=owner, language="zh", base_meanings=["a", "b", "c"])
        assert public is None
        with store.connect() as db:
            db.execute("ALTER TABLE tarot_report_previews ADD CONSTRAINT preview_failure CHECK (payload IS NULL) NOT VALID")
        import psycopg
        with pytest.raises(psycopg.errors.CheckViolation):
            service.save_frozen_progress(key, cards=cards[2:], previous=frozen, owner=owner,
                                         language="zh", base_meanings=["a", "b", "c"])
        row = service.formal_report(key)
        assert row["payload"] is None and "2" not in row["frozen_cards"]
        with store.connect() as db:
            db.execute("ALTER TABLE tarot_report_previews DROP CONSTRAINT preview_failure")
        frozen, public = service.save_frozen_progress(key, cards=cards[2:], previous=frozen, owner=owner,
                                                      language="zh", base_meanings=["a", "b", "c"])
        assert public["card_previews"] == [frozen[str(i)]["text"] for i in range(3)]
    finally:
        connection.close()


def test_repaired_card_and_preview_publish_before_repair_stream_finishes(tarot_client, tarot_settings):
    client, prompts, behavior = tarot_client
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    gate, started = Event(), Event()
    behavior.update(invented_sentences_once="你一定会立刻得到自己想要的回答。", repair_tail_gate=gate, repair_started=started)
    store = Storage(tarot_settings.database_url)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(client.post, "/api/tarot/readings", json=request, headers={"Accept": "text/event-stream"})
        try:
            assert started.wait(5), "Repair stream did not reach the unfinished tail"
            response = future.result(timeout=3)
            events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            assert events[-1]["type"] == "result", events
            assert sorted(event["index"] for event in events if event["type"] == "card") == [0, 1, 2]
            row = store.connect()
            with row as db:
                row = db.execute("SELECT payload,reading FROM tarot_report_previews WHERE report_id=%s", (draft["report_id"],)).fetchone()
            assert row["payload"] is not None and row["reading"] is None
            assert prompts[1]["correction"]["fields"] == {"card_2": ["cards", "card_2", "interpretation"]}
        finally:
            gate.set()
    assert wait_for_formal(store, draft["report_id"])["reading"] is not None


@pytest.mark.parametrize("repair_non_streamed", [False, True])
def test_cancel_waits_for_started_commit_and_suppresses_publication(tarot_client, tarot_settings, monkeypatch, repair_non_streamed):
    client, _, behavior = tarot_client
    behavior["non_streamed_report"] = repair_non_streamed
    draft, request = staged_draw()
    assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
    service = TarotReadings(Storage(tarot_settings.database_url), tarot_settings, asyncio.Semaphore(1))
    body = TarotOverviewRequest.model_validate(request)
    plan, _ = service.prepare_formal(body, draft["report_id"], "test:network")
    key = (draft["report_id"], service.preview_input_hash(body))
    connection, owner = service.lock_formal(formal_report_job_key(key))
    started, release, finished = Event(), Event(), Event()
    save = service.save_frozen_progress
    published = []

    def blocked(*args, **kwargs):
        started.set()
        assert release.wait(5)
        try:
            return save(*args, **kwargs)
        finally:
            finished.set()

    monkeypatch.setattr(service, "save_frozen_progress", blocked)

    async def exercise():
        assert service.claim_formal(owner)
        frozen = None
        if repair_non_streamed:
            service.save_frozen_headline(key, COPIES["zh"][0], owner=owner)
            frozen = {"headline": COPIES["zh"][0]}
        task = asyncio.create_task(service.generate(
            TarotRequest.model_validate(body.model_dump(exclude={"draw_reference", "background"})), "test:network", "test", plan,
            formal_key=key, formal_owner=owner, frozen=frozen, on_card=lambda *args: published.append(args),
            on_preview=lambda *args: published.append(args),
        ))
        try:
            assert await asyncio.to_thread(started.wait, 2)
            task.cancel()
            await asyncio.sleep(0.02)
            task.cancel()  # shutdown and owner-watch cleanup may cancel the same task twice
            await asyncio.sleep(0.02)
            assert not task.done(), "Ownership must outlive the in-progress commit"
        finally:
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert finished.is_set()
        assert published == []

    try:
        asyncio.run(exercise())
    finally:
        connection.close()


def test_full_slot_counts_follow_the_spread():
    writer = TarotWriter(None, Settings(tarot_report_provider="doubao"), asyncio.Semaphore(1))
    for count in (1, 3, 5):
        bundle = {**slot_bundle(), "cards": [{"id": index, "reversed": False} for index in range(count)]}
        cards = writer.response_format(bundle)["json_schema"]["schema"]["properties"]["cards"]
        assert cards["required"] == [f"card_{index + 1}" for index in range(count)]


def test_usage_queue_full_falls_back_and_shutdown_drains_started_writes(monkeypatch):
    async def exercise():
        service = TarotReadings(None, Settings(), asyncio.Semaphore(1))
        started, release = Event(), Event()

        def save(*args, **kwargs):
            started.set()
            assert release.wait(3)

        monkeypatch.setattr(service.writer, "record_model_usage", save)
        service.writer._usage_tasks = {object() for _ in range(64)}
        task = asyncio.create_task(service.writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None))
        try:
            assert await asyncio.to_thread(started.wait, 1)
            assert not task.done()
        finally:
            release.set()
            await task
        assert len(service.writer._usage_tasks) == 64

        started.clear()
        release.clear()

        async def managed():
            async with service.model_clients():
                await service.writer.save_model_usage(slot_bundle(), (slot_bundle(), {}, "request", True), {}, None)

        closing = asyncio.create_task(managed())
        try:
            assert await asyncio.to_thread(started.wait, 1)
            assert not closing.done()
        finally:
            release.set()
            await closing
        assert service.writer._usage_tasks is None

    asyncio.run(exercise())


def test_upstream_error_stops_publication_before_transport_cleanup(monkeypatch):
    async def exercise():
        started, release_save, saved = asyncio.Event(), asyncio.Event(), asyncio.Event()
        closing, release_close = asyncio.Event(), asyncio.Event()
        published = []

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                packet = {"choices": [{"delta": {"content": json.dumps(slot_story(), ensure_ascii=False)}, "finish_reason": None}]}
                yield f"data: {json.dumps(packet, ensure_ascii=False)}\n\n".encode()
                await started.wait()
                raise httpx.ReadError("Synthetic receive failure")

            async def aclose(self):
                closing.set()
                await release_close.wait()

        @asynccontextmanager
        async def client(_config=None):
            async with REAL_HTTPX_CLIENT(transport=httpx.MockTransport(lambda _: httpx.Response(
                200, headers={"Content-Type": "text/event-stream"}, stream=Stream()))) as value:
                yield value

        settings = Settings(providers={"qwen": ProviderConfig(key="test", base_url="https://fixture.invalid", model="test")})
        writer = TarotWriter(None, settings, asyncio.Semaphore(1))
        monkeypatch.setattr(writer, "model_client", client)
        monkeypatch.setattr(writer, "record_model_usage", lambda *args, **kwargs: None)

        async def progress(_raw):
            started.set()
            await release_save.wait()
            if report_progress_publication_allowed():
                published.append(True)
            saved.set()

        token = report_progress_context.set(progress)
        task = asyncio.create_task(writer.write(slot_bundle()))
        try:
            await asyncio.wait_for(closing.wait(), 1)
            release_save.set()
            await asyncio.wait_for(saved.wait(), 1)
            assert published == []
        finally:
            release_save.set()
            release_close.set()
            with pytest.raises(httpx.ReadError):
                await task
            report_progress_context.reset(token)

    asyncio.run(exercise())
