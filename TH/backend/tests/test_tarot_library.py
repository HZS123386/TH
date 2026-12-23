import asyncio
import json
import re
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, asynccontextmanager
from dataclasses import replace
from itertools import batched, permutations
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import tarot_library
from backend.app.tarot_library import catalog, v2, v3, v5
from backend.app.bazi_reports import InvalidBaziReport
from backend.app.config import ProviderConfig, Settings
from backend.app.main import create_app
from backend.app.storage import Storage
from backend.tests.postgres_fixture import mira_settings
from backend.app.tarot_readings import (
    HEADLINE_MAX_LENGTH, POSITIONS, PRODUCT_SPREADS, SelectedCard, TarotStory, TarotWriter, card_facts, future_timeframes, public_card_excerpt,
)


def test_v8_1_previews_keep_the_card_and_private_paragraph():
    from backend.app.tarot_library import v7, v8_1
    from backend.app.tarot_readings import tarot_public_text

    assert tarot_library.H5_PREVIEW_VERSION == tarot_library.CURRENT_VERSION == "v8.1"
    checked = 0
    for scene, config in tarot_library.SCENES.items():
        for face in range(44):
            cards = [SelectedCard(id=(face // 2 + j * 7) % 22, reversed=bool(face % 2))
                     for j in range(len(config["positions"]))]
            old = tarot_library.materials_for("v8", scene, cards)
            new = tarot_library.materials_for("v8.1", scene, cards)
            before = tarot_library.select_draw("v8", scene, cards)
            after = tarot_library.select_draw("v8.1", scene, cards)
            assert before.headlines == after.headlines
            for i, language in enumerate(("th", "zh")):
                story = tarot_library.assemble("v8.1", scene, cards, new[language], language, decision=after)
                public = tarot_public_text({**story, "library": {"version": "v8.1"}}, excerpts=True)
                for pos, (card, preview) in enumerate(zip(cards, public["card_previews"], strict=True)):
                    previous = old[language][pos]
                    current = new[language][pos]
                    old_preview, rest = previous.detail.split("\n\n", 1)
                    assert current.keyword == previous.keyword
                    assert current.detail == preview + "\n\n" + rest
                    assert len(old_preview) < len(preview) <= min(210, len(current.detail) // 2)
                    assert len(current.detail) <= 420
                    detail = v7._detail(scene, card.id * 2 + int(card.reversed), language, tarot_library.roxy_cards())
                    assert detail in preview and preview.endswith(v8_1.POSITIONS[scene][pos][1][i])
                    checked += 1
    assert checked == 95 * 44 * 2


def test_v8_1_version_checks_translations_independently(monkeypatch):
    from backend.app.tarot_library import catalog, v8_1

    assert catalog.verified_release("v8.1") == catalog.digest(catalog.preview_inventory())
    previous = catalog.verified_release("v8")
    (cue, observation), *rest = v8_1.POSITIONS["love_feelings"]
    changed = (cue, (observation[0], "另一种解读"))
    monkeypatch.setitem(v8_1.POSITIONS, "love_feelings", (changed, *rest))
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v8.1")
    assert catalog.verified_release.__wrapped__("v8") == previous


def test_v8_topics_are_paired_and_versioned(monkeypatch):
    from backend.app.tarot_library import catalog, v8

    assert catalog.verified_release("v8") == catalog.digest(catalog.topic_inventory())
    assert set(v8.TOPICS) == set(tarot_library.SCENES)
    assert len(v8.TOPICS) == 30
    previous = catalog.verified_release("v7")
    topic = v8.TOPICS["love_feelings"]
    monkeypatch.setitem(v8.TOPICS, "love_feelings", topic._replace(farewell=(topic.farewell[0], "另一个版本")))
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v8")
    assert catalog.verified_release.__wrapped__("v7") == previous


def test_v8_topic_copy_tracks_the_outlook_and_positions():
    from backend.app.tarot_library import v7, v8

    for scene, topic in v8.TOPICS.items():
        count = len(tarot_library.SCENES[scene]["positions"])
        seen = set()
        for offset in range(44):
            cards = [SelectedCard(id=(offset + j * 7) % 22, reversed=offset >= 22) for j in range(count)]
            draw = tarot_library.select_draw("v8", scene, cards)
            outcome = draw.plans[0].outlook
            # Both languages must have room for the specific card behind a measured answer.
            if outcome != "positive":
                assert "evidence" in draw.layout
            if outcome in seen:
                continue
            seen.add(outcome)
            meta, = draw.metadata(preview=False)
            assert meta["assets"]["farewell"] == draw.farewell_id
            materials = tarot_library.materials_for("v8", scene, cards)
            for i, lang in enumerate(("th", "zh")):
                story = tarot_library.assemble("v8", scene, cards, materials[lang], lang, decision=draw)
                if outcome == "conditional" or (outcome == "cautious" and scene != "exclusivity_concern"):
                    assert story["headline"].startswith(topic.headline[i])
                if outcome == "positive" or (scene == "exclusivity_concern" and outcome == "cautious"):
                    assert not story["headline"].startswith(topic.headline[i])
                for pos, card in enumerate(story["cards"]):
                    cue = topic.cues[pos] if pos < 3 else v7.CUES[scene][pos]
                    assert card["interpretation"].startswith(cue[i])
                closing = story.get("guidance", {}).get("farewell", story["next_step"])
                assert closing.endswith(draw.farewell[i]) and closing.count(draw.farewell[i]) == 1
        assert "conditional" in seen and "positive" in seen

    for scene, ids, face in (("long_term_fit", (0, 2, 14), 28), ("busy_or_avoidance", (0, 19, 2), 38),
                             ("busy_or_avoidance", (0, 18, 15), 37), ("work_fatigue", (0, 3, 2), 6)):
        cards = [SelectedCard(id=n, reversed=(n == face // 2 and face % 2 == 1)) for n in ids]
        draw = tarot_library.select_draw("v8", scene, cards)
        for i, lang in enumerate(("th", "zh")):
            assert v8.MEASURED_REASONS[scene, face][i] in draw.headlines[lang]

    for last in (9, 14):
        cards = [SelectedCard(id=n, reversed=False) for n in (2, 18, last)]
        draw = tarot_library.select_draw("v8", "long_term_fit", cards)
        assert ("隐者" in draw.farewell[1]) == (last == 9)
        assert ("ฤๅษี" in draw.farewell[0]) == (last == 9)


def test_library_matching_distinguishes_window_intent_and_context():
    for scene_id, scene in tarot_library.SCENES.items():
        for question in scene["question"]:
            if scene["preset"]:
                assert tarot_library.match(question, preset_id=scene["preset"]) == (scene_id, "preset")
            assert tarot_library.match(question) == (scene_id, "standard")
        for alias in scene["aliases"]:
            assert tarot_library.match(alias)[0] == scene_id
    for question in ("今后三个月我的感情如何", "ในอีก ๓ เดือนความรักของฉันจะเป็นอย่างไร"):
        assert tarot_library.match(question) == ("love_next_3_months", "intent")
    for question in ("未来三年感情怎么样", "三个月内能和前任复合吗", "我们不适合长期在一起吗",
                     "他是真的忙还是在躲我，他上周没回我", "สามปีข้างหน้าความรักจะเป็นยังไง",
                     "เขาไม่ได้หลบหน้าฉันใช่ไหม", "未来三个月我和他会不会分开"):
        assert tarot_library.match(question, preset_id="home_suggestion_1_1")[0] is None
    assert tarot_library.match("我们适合长期在一起吗？", background="我们异国两年")[0] is None


@pytest.mark.parametrize(("zh", "th", "scene_id", "zh_focus", "th_focus"), [
    ("能复合吗？前任有新暧昧对象吗？", "เราจะกลับมาคบกันได้ไหม แฟนเก่ามีคนคุยใหม่หรือยัง",
     None, ("复合", "新暧昧"), ("กลับมาคบ", "คนคุยใหม่")),
    ("感情会怎么发展？适合长期交往吗？", "ความรักจะเป็นยังไง เราเหมาะจะคบกันระยะยาวไหม",
     None, ("感情", "长期"), ("ความรัก", "ระยะยาว")),
    ("和前任还有机会复合吗？", "ยังมีโอกาสกลับมาคบกับแฟนเก่ามั้ยคะ",
     "reunion_chance", ("复合",), ("กลับมาคบ",)),
    ("我和对方会结婚吗？", "เราจะแต่งงานกันไหมคะ",
     "marriage_prospect", ("结婚",), ("แต่งงาน",)),
    ("对方爱我吗？", "เขารักเราไหม",
     "love_feelings", ("爱",), ("รัก",)),
])
def test_first_paragraph_answers_each_concern_in_either_language(zh, th, scene_id, zh_focus, th_focus):
    for question in (zh, th):
        assert tarot_library.match(question)[0] == scene_id
        for reversed_card in (False, True):
            picks = [SelectedCard(id=i, reversed=reversed_card) for i in (4, 7, 8, 11)]
            for lang, required in (("zh", zh_focus), ("th", th_focus)):
                # A user-selected universal spread must still answer the question.
                openings = [tarot_library.roxy_opening(picks[:3], lang, question=question)["headline"]]
                if scene_id:
                    cards = picks[:len(tarot_library.SCENES[scene_id]["positions"])]
                    materials = tarot_library.materials_for("v1", scene_id, cards)
                    openings.append(tarot_library.assemble("v1", scene_id, cards, materials[lang], lang)["headline"])
                for opening in openings:
                    assert len(opening) <= HEADLINE_MAX_LENGTH
                    assert all(term in opening for term in required), opening
                    assert [opening.index(term) for term in required] == sorted(opening.index(term) for term in required)


@pytest.mark.parametrize(("language", "reunion", "other", "hook", "interest", "avoid"), [
    ("zh", "能复合吗？", "前任有新暧昧对象吗？", "晚安", "好感",
     ("旧问题", "老问题", "线索不足", "不足以判断", "无法确认", "无法核实", "无法证明", "不能据此", "没有足够依据")),
    ("th", "เราจะกลับมาคบกันได้ไหม", "แฟนเก่ามีคนคุยใหม่หรือยัง", "ฝันดี", "สนใจ",
     ("ปัญหาเดิม", "ยังบอกไม่ได้", "ยืนยันไม่ได้", "ยังสรุปไม่ได้", "ยังไม่มีข้อมูลพอ", "ไพ่พิสูจน์")),
])
def test_reunion_and_new_interest_give_direct_readings(language, reunion, other, hook, interest, avoid):
    def opening(question, ids, reverse=False):
        cards = [SelectedCard(id=i, reversed=reverse) for i in ids]
        return tarot_library.roxy_opening(cards, language, question=question)["headline"]

    for question in (reunion, other, reunion + " " + other, other + " " + reunion):
        mixed = opening(question, (4, 2, 9))
        readings = {mixed, opening(question, (4, 7, 11)), opening(question, (4, 7, 11), True)}
        assert len(readings) == 3
        assert not any(phrase in text for phrase in avoid for text in readings)
        if reunion in question:
            assert hook in mixed
        if other in question:
            assert interest in mixed
        if language == "zh" and question.startswith(reunion):
            assert mixed.startswith("复合还有变数")
    for key in ("reunion_chance", "exclusivity_concern"):
        scene = tarot_library.SCENES[key]
        copy = scene["copy"][language]
        parts = [scene["analysis"][language == "zh"], *copy["headline"].values(), *copy["cards"]]
        assert not any(phrase in text for phrase in avoid for text in parts)


@pytest.mark.parametrize(("question", "expected"), [
    ("他有新欢吗？我们还能复合吗？", ("exclusivity_concern", "reunion_chance")),
    ("我们分开两个月了，他还爱不爱我？我该不该等他？", ("love_feelings", "wait")),
    ("เขายังรักเราไหมแล้วจะกลับมาไหม", ("love_feelings", "reunion_chance")),
    ("感情会怎么发展，适合长期交往吗", ("relationship_trend", "long_term_fit")),
    ("他喜欢我吗？他爱我吗？", ("crush_interest", "love_feelings")),
    ("以后会结婚吗？他会不会和我结婚？", ("marriage_prospect",)),
    ("我什么时候结婚", ("marriage_timing",)),
    ("เมื่อไหร่จะมีแฟน", ("love_timing",)),
    ("下个月他会联系我吗？我应该主动吗？", ("contact_again", "initiate")),
    ("明年我能考上吗，工作会顺利吗", ("admission", "career_direction")),
    ("我前任已经结婚了，我什么时候能脱单？", ("love_timing",)),
    ("想问下我这次旅行会顺利吗", ("travel",)),
    ("我的学业", ("studies",)),
    ("我能找到工作吗", ("job_search",)),
])
def test_preview_extracts_questions_in_order_without_confusing_context(question, expected):
    assert tarot_library.preview_concerns(question) == expected


@pytest.mark.parametrize(("question", "focus"), [
    ("เขายุ่งจริงหรือกำลังหลบหน้าเราไหม", "busy_or_avoidance"),
    ("เขายุ่งจริง ๆ หรือกำลังเลี่ยงเราไหม", "busy_or_avoidance"),
    ("จะได้เลื่อนตำแหน่งไหม", "promotion"),
    ("มีโอกาสเลื่อนตำแหน่งไหม", "promotion"),
])
def test_thai_preview_recognizes_both_forms_of_sara_am(question, focus):
    for text in (question, question.replace("ำ", "\u0e4d\u0e32")):
        assert tarot_library.preview_concerns(text) == (focus,)
        assert tarot_library.preview_concerns(text + " เขารักเราไหม") == (focus, "love_feelings")


def test_preview_preserves_both_answers_and_timeframe_without_repeating_user_details():
    cards = [SelectedCard(id=i, reversed=False) for i in (4, 7, 11)]
    for lang, window, question, terms in [
        ("th", "ในอีกสามเดือนข้างหน้า", "เขาจะทักมาไหม เราควรรอเขาไหม", ("ทัก", "รอ")),
        ("zh", "未来三个月", "这次旅行会顺利吗？我能升职吗？", ("旅行", "升职")),
    ]:
        raw = window + " 0123456789 " + question
        assert tarot_library.match(raw)[0] is None
        text = tarot_library.roxy_opening(cards, lang, question=raw, timeframe=window)["headline"]
        assert all(term in text for term in terms) and text.count(window) == 1
        assert "0123456789" not in text and len(text) <= HEADLINE_MAX_LENGTH
    assert tarot_library.roxy_opening(cards, "zh", question="") == tarot_library.roxy_opening(cards, "zh")
    assert "眼下先从" not in tarot_library.roxy_opening(cards, "zh", question="我该不该参加社团？")["headline"]


# These questions get a direct opening without selecting a full static story.
PREVIEW_QUESTIONS = {
    **{key: scene["question"] for key, scene in tarot_library.SCENES.items()},
    "marriage_timing": ("เมื่อไหร่จะแต่งงาน?", "什么时候能结婚？"),
    "admission": ("สอบติดไหม?", "能被录取吗？"),
    "job_search": ("จะได้งานไหม?", "能找到工作吗？"),
    "promotion": ("จะได้เลื่อนตำแหน่งไหม?", "有机会升职吗？"),
    "change_job": ("ควรเปลี่ยนงานไหม?", "要不要换工作？"),
    "relationship_trend": ("ความสัมพันธ์นี้จะพัฒนาอย่างไร?", "感情会怎么发展？"),
    "wait": ("ควรรอเขาไหม?", "该不该等他？"),
    "initiate": ("ควรทักเขาไหม?", "我该主动吗？"),
    "love_timing": ("เมื่อไหร่จะมีแฟน?", "什么时候能脱单？"),
    "studies": ("การเรียนเป็นยังไง?", "学业能如愿吗？"),
    "travel": ("เดินทางจะราบรื่นไหม?", "旅行顺利吗？"),
}


def test_static_openings_pass_the_continuation_headline_checks():
    assert PREVIEW_QUESTIONS.keys() == tarot_library.BRIEF.keys() | tarot_library.ANSWERS.keys()
    for focus, questions in PREVIEW_QUESTIONS.items():
        for question in questions:
            assert tarot_library.preview_concerns(question) == (focus,)
            for language in ("zh", "th"):
                timeframe = next(iter(future_timeframes(question, language)), None)
                readings = set()
                for outlook, movement in (("positive", "opens"), ("conditional", "holds"), ("cautious", "slows")):
                    headline = tarot_library.question_headline(
                        question, language, outlook, movement, "线索" if language == "zh" else "สัญญาณ", timeframe, HEADLINE_MAX_LENGTH,
                    )
                    readings.add(headline)
                    assert not any(phrase in headline for phrase in (
                        "线索不足", "旧问题", "无法判断", "还难下结论", "能否通过可能取决于", "协调成本", "升职尚未明朗",
                        "ยังบอกไม่ได้", "ยังสรุปไม่ได้", "ยังไม่มีข้อมูลพอ", "ไพ่ยืนยันไม่ได้",
                    )), (focus, headline)
                    TarotWriter.validate_full_sections(
                        [("headline", ("headline",), headline)], [],
                        {"question": question, "language": language, "topic": "general", "required_timeframe": timeframe},
                        headline=headline,
                    )
                assert len(readings) == 3, (focus, language)


def test_all_scene_pairs_fit_in_the_opening_in_both_languages():
    for language, index, window in (("zh", 1, "未来三个月"), ("th", 0, "ในอีกสามเดือนข้างหน้า")):
        # Prompts are Thai-first, but answer pairs are Chinese-first.
        answers = {key: tuple(row[1 - index] for row in rows[:3])
                   for key, rows in (tarot_library.BRIEF | tarot_library.ANSWERS).items()}
        for first, second in permutations(PREVIEW_QUESTIONS, 2):
            question = PREVIEW_QUESTIONS[first][index] + " " + PREVIEW_QUESTIONS[second][index]
            assert tarot_library.preview_concerns(question) == (first, second)
            for outlook, movement in (("positive", "opens"), ("conditional", "holds"), ("cautious", "slows")):
                headline = tarot_library.question_headline(question, language, outlook, movement, "", window, HEADLINE_MAX_LENGTH)
                assert len(headline) <= HEADLINE_MAX_LENGTH
                assert any(a in headline and b in headline.split(a, 1)[1]
                           for a in answers[first] for b in answers[second]), (question, headline)
                TarotWriter.validate_full_sections(
                    [("headline", ("headline",), headline)], [],
                    {"question": question, "language": language, "topic": "general"}, headline=headline,
                )


def test_v2_release_pairs_thai_sources_and_rejects_translation_drift(monkeypatch):
    assert set(v2.RULES) == PREVIEW_QUESTIONS.keys()
    assert len(catalog.verified_release()) == 64
    manifest = catalog.inventory()
    assert json.loads(catalog.MANIFEST.read_text(encoding="utf-8")) == manifest
    manifest["assets"]["love.18"]["zh_for_th"] = "stale"
    monkeypatch.setattr(catalog, "inventory", lambda: manifest)
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__()


def test_v2_same_outlook_uses_the_actual_reunion_card_and_one_bilingual_plan():
    texts = []
    for last in (9, 20, 14):
        cards = [SelectedCard(id=i, reversed=False) for i in (4, 2, 18, last)]
        draw = tarot_library.select_draw("v2", "reunion_chance", cards)
        decision, = draw.plans
        assert decision.outlook == "conditional" and draw.detail
        assert decision.metadata()["positions"]["sign"] == [4]
        assert decision.metadata()["assets"]["sign"] == f"love.{2 * last}"
        mats = tarot_library.materials_for("v2", "reunion_chance", cards)
        for lang in ("zh", "th"):
            full = tarot_library.assemble("v2", "reunion_chance", cards, mats[lang], lang, decision=draw)
            assert full["headline"] == draw.headlines[lang]
        texts.append(draw.headlines)
    assert all(len({t[lang] for t in texts}) == 3 for lang in ("zh", "th"))
    assert "最近好吗" in texts[0]["zh"] and "说出口" in texts[1]["zh"] and "每天" in texts[2]["zh"]


@pytest.mark.parametrize("focus", PREVIEW_QUESTIONS)
def test_v2_recomputes_for_face_card_and_position_changes(focus):
    scene = tarot_library.SCENES.get(focus)
    count = len(scene["positions"]) if scene else 3
    baseline = (8, 4, 36, 18)[-count:]
    previous = v2.make_plan(focus, baseline)
    pos = previous.anchor
    other = (pos + 1) % count
    reordered = list(baseline)
    reordered[other], reordered[pos] = reordered[pos], reordered[other]
    for ids in (baseline[:pos] + (38,) + baseline[pos + 1:],
                baseline[:pos] + (baseline[pos] ^ 1,) + baseline[pos + 1:], tuple(reordered)):
        plan = v2.make_plan(focus, ids)
        assert plan.metadata(preview=not scene)["slots"] != previous.metadata(preview=not scene)["slots"]
        assert plan.observation != previous.observation or plan.outlook != previous.outlook
        cards = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in ids]
        if scene:
            materials = tarot_library.materials_for("v2", focus, cards)
            reports = [tarot_library.assemble("v2", focus, cards, materials[lang], lang) for lang in ("th", "zh")]
            assert all([card["id"] for card in report["cards"]] == [c.id for c in cards] for report in reports)
        for index, lang in enumerate(("th", "zh")):
            question = PREVIEW_QUESTIONS[focus][index]
            draw = tarot_library.select_draw("v2", tarot_library.ROXY_SCENE, cards, question)
            assert draw.plans == (plan,) and draw.detail
            preview = tarot_library.roxy_opening(cards, lang, question=question, selection=draw)
            assert plan.lead[index] in preview["headline"] and plan.observation[1][index] in preview["headline"]


@pytest.mark.parametrize("version", ["v2", "v3", "v4", "v5"])
def test_bilingual_dual_questions_fit_and_keep_both_answers(version):
    for first, second in permutations(PREVIEW_QUESTIONS, 2):
        for ids in ((0, 2, 12), (8, 4, 18), (9, 15, 17)):
            cards = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in ids]
            for index, lang in enumerate(("th", "zh")):
                q = PREVIEW_QUESTIONS[first][index] + " " + PREVIEW_QUESTIONS[second][index]
                draw = tarot_library.select_draw(version, tarot_library.ROXY_SCENE, cards, q,
                                                {"th": "ในอีกสามเดือนข้างหน้า", "zh": "未来三个月"})
                assert tuple(p.scene for p in draw.plans) == (first, second)
                if version in ("v4", "v5"):
                    a, b = (r.lead[index] for r in draw.readings)
                    primary = draw.readings[0]
                    assert primary.card[index] in draw.headlines[lang]
                    assert primary.meaning[index] in draw.headlines[lang]
                    assert primary.action[index] in draw.headlines[lang]
                    if not primary.helps:
                        assert primary.comfort[index] in draw.headlines[lang]
                else:
                    a, b = ((v3.answer(p) if version == "v3" else p.lead)[index] for p in draw.plans)
                headline = draw.headlines[lang]
                assert len(headline) <= HEADLINE_MAX_LENGTH and a in headline and b in headline.split(a, 1)[1]
                TarotWriter.validate_full_sections(
                    [("headline", ("headline",), headline)], [],
                    {"question": q, "language": lang, "topic": "general"}, headline=headline,
                )


def test_v3_release_pins_existing_decisions_and_new_bilingual_copy(monkeypatch):
    assert catalog.verified_release("v2") == "120401591cabef5e0656c8a0bde4dfd021ad62fb441f19068b4ad5c1f6c1ab4c"
    manifest = catalog.opening_inventory()
    assert manifest["base"] == catalog.verified_release("v2")
    assert catalog.verified_release("v3") == catalog.digest(manifest)
    assert len(manifest["assets"]) == 41 * 12
    manifest["assets"]["reunion_chance.conditional.1"]["zh_for_th"] = "old"
    monkeypatch.setattr(catalog, "opening_inventory", lambda: manifest)
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v3")


def test_v3_reunion_varies_the_actual_answer_with_the_same_outlook():
    first = set()
    for last in (9, 20, 14):
        cards = [SelectedCard(id=i, reversed=False) for i in (4, 2, 18, last)]
        old = tarot_library.select_draw("v2", "reunion_chance", cards)
        draw = tarot_library.select_draw("v3", "reunion_chance", cards)
        plan, = draw.plans
        assert draw.plans == old.plans and plan.outlook == "conditional"
        assert draw == tarot_library.select_draw("v3", "reunion_chance", cards)
        assert all(len(draw.headlines[lang]) > len(old.headlines[lang]) for lang in ("th", "zh"))
        first.add(v3.answer(plan))
        with pytest.raises(ValueError, match="tarot_library_plan_mismatch"):
            mats = tarot_library.materials_for("v3", plan.scene, cards)["zh"]
            tarot_library.assemble("v3", plan.scene, cards, mats, "zh", decision=old)
    assert all(len({pair[i] for pair in first}) == 3 for i in (0, 1))


@pytest.mark.parametrize("scene", PREVIEW_QUESTIONS)
def test_v3_scene_openings_cover_each_language_and_record_real_assets(scene):
    assets = json.loads(catalog.V3_MANIFEST.read_text(encoding="utf-8"))["assets"]
    for locale in (0, 1):
        assert len({pair[locale] for row in v3.OPENINGS[scene][:3] for pair in row}) == 9
    for face in range(44):
        others = [f for f in (4, 14, 8, 36) if f // 2 != face // 2][:2]
        cards = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in (*others, face)]
        for index, lang in enumerate(("th", "zh")):
            q = PREVIEW_QUESTIONS[scene][index]
            draw = tarot_library.select_draw("v3", tarot_library.ROXY_SCENE, cards, q)
            plan, = draw.plans
            data, = draw.metadata(True)
            assert plan.scene == scene and data["positions"]["support"] == [plan.anchor + 1]
            assert data["assets"]["lead"] in assets and data["assets"]["support"] in assets
            assert draw.supported == 1 and draw.detail
            headline = draw.headlines[lang]
            assert headline.startswith(v3.answer(plan)[index]) and v3.support(plan)[index] in headline
            assert headline.endswith(plan.observation[1][index]) and len(headline) <= HEADLINE_MAX_LENGTH
            TarotWriter.validate_full_sections(
                [("headline", ("headline",), headline)], [],
                {"question": q, "language": lang, "topic": "general"}, headline=headline,
            )


def test_v3_compact_preview_keeps_both_answers_with_tight_budget():
    cards = [SelectedCard(id=i, reversed=False) for i in (4, 2, 18, 9)]
    scenes = ("reunion_chance", "exclusivity_concern")
    normal = v3.select(scenes, cards, {}, HEADLINE_MAX_LENGTH)
    minimum = max(sum(len(v3.answer(p)[i]) for p in normal.plans) + i + 1 for i in (0, 1))
    compact = v3.select(scenes, cards, {}, minimum)
    assert not compact.detail and not compact.supported
    for data in compact.metadata(True):
        assert "support" not in data["assets"] and "sign" not in data["assets"]
    with pytest.raises(ValueError, match="library_lead_too_long"):
        v3.select(scenes, cards, {}, minimum - 1)


def test_v4_release_binds_the_new_reasons_to_the_original_reading(monkeypatch):
    manifest = catalog.guidance_inventory()
    assert manifest["base"] == "705aa43de1b1941bc6eeab8cf46b61306c312ec5b699d303243e7f8e8b0d0d50"
    assert catalog.verified_release("v4") == catalog.digest(manifest)
    manifest["assets"]["why.busy_or_avoidance.36"]["zh_for_th"] = "old"
    monkeypatch.setattr(catalog, "guidance_inventory", lambda: manifest)
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v4")


def test_v4_compact_window_keeps_both_questions_and_the_correct_material_ids():
    q = "我在这份工作里为什么会这么累？ 我们之间最大的问题是什么？"
    cards = [SelectedCard(id=i, reversed=True) for i in (4, 7, 8)]
    times = {"th": "ในอีกสามเดือนข้างหน้า", "zh": "未来三个月"}
    draw = tarot_library.select_draw("v4", tarot_library.ROXY_SCENE, cards, q, times)
    assert [p.scene for p in draw.plans] == ["work_fatigue", "relationship_issue"]
    assert draw.included[0] == ("lead", "card", "meaning", "comfort", "action")
    first, second = draw.metadata(True)
    assert first["assets"]["comfort"] == "brief.comfort"
    assert set(second["assets"]) == {"lead"}
    for i, language in enumerate(("th", "zh")):
        assert draw.headlines[language].startswith(times[language])
        for reading in draw.readings:
            assert reading.lead[i] in draw.headlines[language]
        assert draw.readings[0].comfort[i] in draw.headlines[language]
    with pytest.raises(ValueError, match="library_lead_too_long"):
        tarot_library.select_draw("v4", tarot_library.ROXY_SCENE, cards, q, times, limit=8)


def test_v4_same_moon_answers_the_actual_question():
    cards = [SelectedCard(id=i, reversed=False) for i in (2, 18, 9)]
    cases = [
        ("love_feelings", "还谈不上爱", "感情升温", "陪我聊十分钟", "ยังไม่ถึงกับรัก"),
        ("busy_or_avoidance", "更像在躲你", "不利于沟通", "哪天方便聊聊", "หลบคุณ"),
        ("exclusivity_concern", "没有新暧昧", "削弱信任", "和别人约会吗", "ไม่มีคนคุยใหม่"),
    ]
    previous = set()
    for key, verdict, effect, action, thai in cases:
        draw = tarot_library.select_draw("v4", key, cards)
        assert draw.plans == tarot_library.select_draw("v3", key, cards).plans
        line = draw.headlines["zh"]
        assert verdict in line.split("。", 1)[0]
        assert line.index("月亮正位") < line.index(effect) < line.index(action)
        assert "เดอะมูนตั้งตรง" in draw.headlines["th"] and thai in draw.headlines["th"]
        assert all(bad not in line for bad in ("既忙", "听听说话时的语气", "线索不足", "旧问题"))
        reading, = draw.readings
        assert not reading.helps and reading.comfort[1] in line
        assert not previous.intersection((reading.meaning, reading.impact, reading.action))
        previous.update((reading.meaning, reading.impact, reading.action))


def test_v4_hermit_helps_study_but_slows_reunion_and_reversed_is_not_always_bad():
    cards = [SelectedCard(id=i, reversed=False) for i in (4, 2, 18, 9)]
    reunion = tarot_library.select_draw("v4", "reunion_chance", cards)
    exam = tarot_library.select_draw("v4", "exam_readiness", cards[1:])
    assert not reunion.readings[0].helps and "隐者正位" in reunion.headlines["zh"]
    assert exam.readings[0].helps and "隐者正位" in exam.headlines["zh"]
    assert "复习" in exam.headlines["zh"] and "复合" in reunion.headlines["zh"]
    turned = cards[:2] + [SelectedCard(id=20, reversed=False), SelectedCard(id=18, reversed=True)]
    clear = tarot_library.select_draw("v4", "reunion_chance", turned)
    assert clear.readings[0].helps and "月亮逆位" in clear.headlines["zh"]


@pytest.mark.parametrize("key", PREVIEW_QUESTIONS)
def test_v4_answer_card_impact_and_action_in_both_languages(key):
    inventory = json.loads(catalog.V4_MANIFEST.read_text(encoding="utf-8"))["assets"]
    leads = json.loads(catalog.V3_MANIFEST.read_text(encoding="utf-8"))["assets"]
    count = len(tarot_library.SCENES[key]["positions"]) if key in tarot_library.SCENES else 3
    for face in range(44):
        ids = [(face // 2 + i) % 22 for i in range(count)]
        for pos in (1, count - 1):
            rotated = ids[-pos:] + ids[:-pos]
            cards = [SelectedCard(id=c, reversed=bool(face % 2)) for c in rotated]
            for i, lang in enumerate(("th", "zh")):
                question = PREVIEW_QUESTIONS[key][i]
                draw = tarot_library.select_draw("v4", tarot_library.ROXY_SCENE, cards, question)
                data, = draw.metadata(True)
                reading, = draw.readings
                assert data["scene"] == key
                assert data["positions"]["impact"] == [reading.position + 1]
                card = cards[reading.position]
                assert data["assets"]["card"] == f"title.{card.id * 2 + int(card.reversed)}"
                assert all(asset in inventory or asset in leads for asset in data["assets"].values())
                assert ("comfort" in data["assets"]) == (not data["helps"])
                text = draw.headlines[lang]
                assert text.startswith(reading.lead[i]) and text.endswith(reading.action[i])
                assert all(part[i] in text for part in (reading.card, reading.meaning, reading.impact))
                assert len(text) <= HEADLINE_MAX_LENGTH
                TarotWriter.validate_full_sections(
                    [("headline", ("headline",), text)], [],
                    {"language": lang, "question": question, "topic": "general"}, headline=text,
                )


def test_v5_release_covers_all_topics_and_pins_the_thai_and_chinese_pair(monkeypatch):
    assert v5.FOCUS.keys() == PREVIEW_QUESTIONS.keys()
    assert len(v5.LENSES) == 11
    manifest = catalog.story_inventory()
    assert manifest["base"] == catalog.verified_release("v4")
    assert catalog.verified_release("v5") == catalog.digest(manifest)
    manifest["assets"]["focus.busy_or_avoidance"]["zh_for_th"] = "stale"
    monkeypatch.setattr(catalog, "story_inventory", lambda: manifest)
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v5")


def test_v7_binds_every_topic_and_both_languages_to_the_release(monkeypatch):
    from backend.app.tarot_library import v7

    assert tarot_library.preview_version() == "v7"
    assert set(v7.MOMENTS) == set(PREVIEW_QUESTIONS) == set(v2.RULES)
    assert catalog.verified_release("v7") == catalog.digest(catalog.scene_inventory())
    first, *rest = v7.MOMENTS["travel"]
    monkeypatch.setitem(v7.MOMENTS, "travel", ((first[0], "被改写的译文"), *rest))
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v7")


def test_v7_reunion_varies_with_last_card_and_dual_questions_keep_both_answers():
    openings = []
    for last, name in ((9, "隐者"), (20, "审判"), (14, "节制")):
        cards = [SelectedCard(id=i, reversed=False) for i in (4, 2, 18, last)]
        draw = tarot_library.select_draw("v7", "reunion_chance", cards)
        assert name in draw.headlines["zh"]
        assert draw.plans[0].outlook == "conditional"
        openings.append(draw.headlines)
    for language in ("zh", "th"):
        assert len({item[language][:12] for item in openings}) == 3
    mixed = "还能复合吗？前任有新暧昧对象吗？"
    draw = tarot_library.select_draw("v7", tarot_library.ROXY_SCENE, cards, mixed)
    assert [p.scene for p in draw.plans] == ["reunion_chance", "exclusivity_concern"]
    for i, language in enumerate(("th", "zh")):
        assert all(item.lead[i] in draw.headlines[language] for item in draw.answers)
        assert len(draw.headlines[language]) <= HEADLINE_MAX_LENGTH
    with pytest.raises(ValueError, match="plan_mismatch"):
        tarot_library.roxy_opening(cards[::-1], "zh", selection=draw)


@pytest.mark.parametrize("scene", PREVIEW_QUESTIONS)
def test_v7_bilingual_decisions_include_a_concrete_example(scene):
    full = scene in tarot_library.SCENES
    size = len(tarot_library.SCENES[scene]["positions"]) if full else 3
    for rev in (False, True):
        cards = [SelectedCard(id=i, reversed=rev) for i in (4, 2, 18, 9)[-size:]]
        target = scene if full else tarot_library.ROXY_SCENE
        draws = [tarot_library.select_draw("v7", target, cards, q) for q in PREVIEW_QUESTIONS[scene]]
        assert draws[0] == draws[1]
        draw = draws[0]
        assert draw.plans[0].scene == scene
        assert len(draw.metadata(not full)[0]["slots"]) == size
        for i, language in enumerate(("th", "zh")):
            assert draw.answers[0].lead[i] in draw.headlines[language]
            assert draw.answers[0].moment[i] in draw.headlines[language]
            if not full:
                opening = tarot_library.roxy_opening(cards, language, selection=draw)
                assert all(8 <= len(card["interpretation"]) <= 210 for card in opening["cards"])


def test_v6_guidance_is_paid_only_and_tracks_the_actual_cards():
    assert catalog.verified_release("v6") == catalog.digest(catalog.mira_inventory())
    scene = "love_next_3_months"
    picks = [SelectedCard(id=i, reversed=i == 18) for i in (9, 18, 19)]
    for language in ("zh", "th"):
        def compose(cards):
            return tarot_library.assemble("v6", scene, cards,
                                           tarot_library.materials_for("v6", scene, cards)[language], language)
        reading = compose(picks)
        alternate = compose([*picks[:2], SelectedCard(id=19, reversed=True)])
        assert reading["headline"] != alternate["headline"]
        assert reading["guidance"] != alternate["guidance"]
        assert len(reading["guidance"]["stages"]) == 3 and len(reading["guidance"]["week"]) == 4
        assert all("\n\n" in card["interpretation"] for card in reading["cards"])
        assert len(reading["cards"][2]["interpretation"]) >= 260
        if language == "zh":
            assert "稳定约会" in reading["headline"] and "手里那盏" in reading["summary"]
            assert "手里那盏" not in alternate["summary"]


def test_v5_identical_cards_answer_different_questions_and_explain_the_adverse_reading():
    cards = [SelectedCard(id=n, reversed=False) for n in (2, 18, 9)]
    reports = {}
    for scene in ("busy_or_avoidance", "love_feelings", "exclusivity_concern", "exam_readiness"):
        draw = tarot_library.select_draw("v5", scene, cards)
        mats = tarot_library.materials_for("v5", scene, cards)
        for i, lang in enumerate(("th", "zh")):
            report = tarot_library.assemble("v5", scene, cards, mats[lang], lang, decision=draw)
            reports[scene, lang] = report
            assert report["headline"].startswith(draw.readings[0].lead[i])
            assert report["synthesis"] == [v5.FOCUS[scene][1][i]]
            assert len(draw.metadata(False)[0]["assets"]["beats"]) == 3
            for item in report["cards"]:
                assert tarot_library.roxy_cards()[item["id"]]["name"][lang] in item["interpretation"]
        with pytest.raises(ValueError, match="plan_mismatch"):
            tarot_library.assemble("v5", scene, cards[::-1], mats["th"], "th", decision=draw)
    for lang, answer, care, step in (("zh", "躲", "怪自己", "我有点想你"),
                                     ("th", "หลบ", "โทษตัวเอง", "คิดถึง")):
        story = reports["busy_or_avoidance", lang]
        assert answer in story["headline"] and care in story["headline"] and step in story["next_step"]
        assert all(tarot_library.roxy_cards()[card.id]["name"][lang] in story["headline"] for card in cards)
    assert "好感" in reports["love_feelings", "zh"]["headline"]
    assert "新暧昧" in reports["exclusivity_concern", "zh"]["headline"]
    assert "复习" in reports["exam_readiness", "zh"]["headline"]


@pytest.mark.parametrize("scene", v5.LENSES)
def test_v5_preview_keeps_the_question_in_the_opening_and_excerpts(scene):
    for offset in range(44):
        cards = [SelectedCard(id=(offset // 2 + 7 * j) % 22, reversed=bool((offset + j) % 2)) for j in range(3)]
        for i, lang in enumerate(("th", "zh")):
            question = PREVIEW_QUESTIONS[scene][i]
            decision = tarot_library.select_draw("v5", tarot_library.ROXY_SCENE, cards, question)
            data = tarot_library.roxy_opening(cards, lang, question=question, selection=decision)
            assert data["headline"].startswith(decision.readings[0].lead[i])
            assert decision.readings[0].action[i] in data["headline"]
            assert len(data["headline"]) <= HEADLINE_MAX_LENGTH
            for j, item in enumerate(data["cards"]):
                assert item["interpretation"].startswith(v5.LENSES[scene][j][i])
                assert len(item["interpretation"]) <= 420
            assert "synthesis" not in data and "next_step" not in data


@pytest.mark.parametrize("scene", PREVIEW_QUESTIONS)
def test_v5_reacts_to_face_orientation_and_position_without_losing_the_question(scene):
    key = scene if scene in tarot_library.SCENES else tarot_library.ROXY_SCENE
    count = len(tarot_library.SCENES[scene]["positions"]) if key == scene else 3
    ids = (8, 4, 36, 18)[-count:]
    variants = (ids, (*ids[:-1], 38), (*ids[:-1], 19), (*ids[:-2], 18, 36))
    selections = []
    for faces in variants:
        cards = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in faces]
        paired = [tarot_library.select_draw("v5", key, cards, q) for q in PREVIEW_QUESTIONS[scene]]
        assert paired[0] == paired[1]
        selections.append(paired[0])
    for lang in ("th", "zh"):
        assert len({d.headlines[lang] for d in selections}) == len(variants)
    for q in PREVIEW_QUESTIONS[scene]:
        assert tarot_library.question_focus(key, q) == v5.FOCUS[scene][0]


def test_v5_double_focus_and_unmatched_questions():
    assert tarot_library.question_focus(tarot_library.ROXY_SCENE, "能复合吗？前任有新暧昧对象吗？") == (
        v5.focus(("reunion_chance", "exclusivity_concern"))
    )
    assert tarot_library.question_focus(tarot_library.ROXY_SCENE, "我该参加社团吗？") is None
    assert tarot_library.question_focus(tarot_library.ROXY_SCENE, "") is None


def test_library_covers_published_prompts_and_spreads():
    backend = Path(__file__).resolve().parents[1]
    home = (backend / "tarot_web/content.js").read_text(encoding="utf-8").split("TAROT_CONTENT.studioPrompts = ")[1]
    prompts = re.findall(r"\{\s*zh:\s*'([^']+)',\s*th:\s*'([^']+)'", home)
    assert len(prompts) == len(tarot_library.PRESETS) == 15
    for index, pair in enumerate(prompts):
        preset = f"home_suggestion_{index // 3 + 1}_{index % 3 + 1}"
        for question in pair:
            assert tarot_library.match(question, preset_id=preset) == (tarot_library.PRESETS[preset], "preset")
    mira = (backend / "mira_web/src/content.ts").read_text(encoding="utf-8")
    examples = re.findall(r"questionExamples:\s*\[([^\]]+)\]", mira)
    assert len(examples) == 2
    for group in examples:
        texts = re.findall(r"'([^']+)'", group)
        assert len(texts) == 9
        for index, text in enumerate(texts):
            assert tarot_library.match(text)[0] == tarot_library.match(prompts[index][0])[0]
    assert {scene["spread"] for scene in tarot_library.SCENES.values()} == set(PRODUCT_SPREADS)
    assert tarot_library.match("他喜欢我吗", preset_id="home_suggestion_2_1") == ("crush_interest", "alias")
    assert tarot_library.match("她还会再主动联系我吗？") == ("contact_again", "intent")
    assert tarot_library.match("ตอนนี้เขาคิดยังไงกับเราบ้างคะ?") == ("current_feelings", "intent")
    for question in ("我们还能复合吗？他已经结婚了", "下个月我的财运怎么样", "这次考试我能通过吗，工作会顺利吗",
                     "下周会脱单吗", "เขาไม่ชอบเราใช่ไหม", "การเงินกับความรัก", "การงาน\nความรัก", "เราจะกลับมาคบกันได้ไหมในอีกสองปี"):
        assert tarot_library.match(question)[0] is None
    assert tarot_library.match("我和前任还有可能吗", clarified_question="想问他是否愿意见面")[0] is None


def test_library_uses_the_outcome_position_and_compares_both_options():
    def story(scene, picks):
        cards = [SelectedCard(id=i, reversed=rev) for i, rev in picks]
        materials = tarot_library.materials_for("v1", scene, cards)
        return tarot_library.assemble("v1", scene, cards, materials["zh"], "zh")

    base = [(0, False), (1, False), (2, False)]
    for scene in ("reunion_chance", "career_direction"):
        first = story(scene, [*base, (7, False)])
        changed = story(scene, [*base, (7, True)])
        assert first["headline"] != changed["headline"] and first["synthesis"] != changed["synthesis"]
        assert first["cards"][:3] == changed["cards"][:3]
        assert first["cards"][3]["reversed"] is False and changed["cards"][3]["reversed"] is True
    a, b = (7, False), (7, True)
    for scene in ("speak_or_wait", "pursue_or_pause"):
        def headline(left, right):
            return story(scene, [(3, False), (7, left), (1, right)])["headline"]

        assert headline(False, False) == headline(True, True)
        assert len({headline(False, False), headline(False, True), headline(True, False)}) == 3
        assert story(scene, [(3, True), a, (1, True)])["headline"] == headline(False, True)
        assert story(scene, [(3, True), b, (1, False)])["headline"] == headline(True, False)


@pytest.mark.parametrize("version", ["v1", "v5", "v6", "v7", "v8", "v8.1"])
@pytest.mark.parametrize(("scene_id", "scene"), tarot_library.SCENES.items())
def test_library_validates_all_bilingual_card_positions(scene_id, scene, version):
    # Rotate through every position in both the three- and four-card spreads.
    count = len(POSITIONS[scene["spread"]])
    assert len(scene["positions"]) == count
    for reversed_card in (False, True):
        for offset in range(22):
            cards = [SelectedCard(id=(offset + 7 * index) % 22, reversed=reversed_card) for index in range(count)]
            materials = tarot_library.materials_for(version, scene_id, cards)
            assert tarot_library.decision_for(materials["th"]) == tarot_library.decision_for(materials["zh"])
            for language, question in zip(("th", "zh"), scene["question"], strict=True):
                story = TarotStory.model_validate(tarot_library.assemble(
                    version, scene_id, cards, materials[language], language,
                ))
                facts = [card_facts(card, role, language)
                         for card, role in zip(cards, POSITIONS[scene["spread"]], strict=True)]
                TarotWriter.validate_full(story, {
                    "language": language, "question": question, "topic": "general", "cards": facts,
                    "required_timeframe": next(iter(future_timeframes(question, language)), None),
                })


def test_library_combination_changes_headline_and_advice():
    scene = "love_next_3_months"
    original = [SelectedCard(id=9, reversed=False), SelectedCard(id=18, reversed=False),
                SelectedCard(id=19, reversed=False)]
    reversed_sun = [*original[:2], SelectedCard(id=19, reversed=True)]
    reordered = [original[2], original[1], original[0]]
    reports = [tarot_library.assemble("v1", scene, cards,
               tarot_library.materials_for("v1", scene, cards)["zh"], "zh")
               for cards in (original, reversed_sun, reordered)]
    assert len({report["headline"] for report in reports}) == 3
    assert reports[0]["next_step"] != reports[1]["next_step"]
    assert reports[0]["synthesis"] != reports[2]["synthesis"]


def test_library_only_rejects_disabled_library_and_unknown_draw(postgres_url):
    reference = {"request_key": "ab" * 16, "report_id": "MIRA-LIBRARY-ONLY", "revision": 1}
    positions = [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]
    shared = {"question": "未来三个月，感情会有什么变化？", "language": "zh", "draw_reference": reference}
    question = {**shared, "spread_options": {"timeline": positions}}
    reading = {**shared, "topic": "general", "spread_id": "timeline",
               "cards": [{"id": i, "reversed": i == 1} for i in range(3)]}
    plan_path = "/api/tarot/question-analysis?library_only=true"
    read_path = "/api/tarot/readings?library_only=true"
    with TestClient(create_app(Settings(database_url=postgres_url))) as client:
        for path, body in [(plan_path, question), (read_path, reading)]:
            response = client.post(path, json=body)
            assert response.status_code == 503 and response.json()["code"] == "tarot_library_unavailable"
    with TestClient(create_app(Settings(database_url=postgres_url, tarot_static_library_enabled=True))) as client:
        assert client.post(read_path, json=reading).status_code == 409
        assert client.post(read_path + "&full_report_test=true", json=reading).status_code == 503
        for path, body in [(plan_path, question), (read_path, reading)]:
            assert client.post(path, json={**body, "draw_reference": None}).status_code == 503


@pytest.mark.parametrize(("entry", "scene_id"), [
    ("", "love_next_3_months"), ("?entry=mira", "love_next_3_months"), ("", "reunion_chance"),
])
def test_library_draw_persists_both_languages_and_unlocks_one_saved_report(postgres_url, monkeypatch, entry, scene_id):
    origin = "http://127.0.0.1:8001"
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True,
                        tarot_payment_test_mode=True, tarot_checkout_enabled=True, sunlands_order_only=True,
                        sunlands_app_key="local_payment_test", sunlands_app_secret="local-payment-test-only",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_amount=3200, tarot_sunlands_return_url=origin + "/tarot/")
    reference = {"request_key": "4a" * 16, "report_id": "MIRA-STATIC-TEST", "revision": 1}
    cards = [{"id": 9, "reversed": False}, {"id": 18, "reversed": False}, {"id": 19, "reversed": False}]
    scene = tarot_library.SCENES[scene_id]
    positions = [{"zh": "过去", "th": "อดีต"}, {"zh": "现在", "th": "ปัจจุบัน"}, {"zh": "未来", "th": "อนาคต"}]
    if scene_id == "reunion_chance":
        cards.append({"id": 7, "reversed": True})
        positions = [{"zh": zh, "th": th} for zh, th in (
            ("分手原因", "เหตุที่เลิกกัน"), ("双方现状", "สถานะตอนนี้"),
            ("复合障碍", "อุปสรรค"), ("复合机会", "โอกาสกลับมาคบ"),
        )]
    reading = {"topic": "general", "spread_id": scene["spread"], "language": "zh", "cards": cards,
               "question": scene["question"][1], "draw_reference": reference}
    question = {"question": reading["question"], "language": "zh", "spread_options": {scene["spread"]: positions},
                "preset_id": scene["preset"], "draw_reference": reference}
    plan_path = "/api/tarot/question-analysis"
    draw_path = "/api/tarot/draw-drafts"
    report_path = "/api/tarot/readings"
    pay_path = "/api/tarot/payment"
    checkout_key = {"request_key": "4b" * 16, "report_id": reference["report_id"]}
    payment = {**reading, **checkout_key, "expected_amount": 3200, "method": "FM_ANTOM_TRUEMONEY"}
    with TestClient(create_app(settings), base_url=origin) as client:
        result = client.post(plan_path, json=question).json()
        assert result["plan"]["library"] == {"version": "v8.1", "scene": scene_id, "topic": "general"}
        assert result["plan"]["analysis"]["zh"] == v5.FOCUS[scene_id][0][1]
        assert client.post(plan_path + "/status", json=question).json() == {"state": "ready", "result": result}
        for count in range(1, len(cards)):
            assert client.post(draw_path, json={**reference, "picked_cards": cards[:count]}).status_code == 204
        changed_first = [{"id": 9, "reversed": True}, *cards[1:]]
        assert client.post(draw_path, json={**reference, "picked_cards": changed_first}).status_code == 409
        assert client.post(report_path, json=reading).status_code == 409
        real_assemble = tarot_library.assemble

        def fail_thai(*args, **kwargs):
            if args[-1] == "th":
                raise InvalidBaziReport("test_library_failure")
            return real_assemble(*args, **kwargs)

        with monkeypatch.context() as fault:
            fault.setattr(tarot_library, "assemble", fail_thai)
            assert client.post(draw_path, json={**reference, "picked_cards": cards}).json()["code"] == (
                "tarot_library_assembly_failed"
            )
            with Storage(postgres_url).connect() as db:
                assert db.execute("SELECT COUNT(*) AS count FROM tarot_report_previews").fetchone()["count"] == 0
            assert client.post(pay_path, json=payment).status_code == 409
            changed_last = [*cards[:-1], cards[-1] | {"reversed": not cards[-1]["reversed"]}]
            assert client.post(draw_path, json={**reference, "picked_cards": changed_last}).status_code == 409
        assert client.post(draw_path, json={**reference, "picked_cards": cards}).status_code == 204
        assert client.post(draw_path, json={**reference, "picked_cards": cards[:1]}).status_code == 204
        assert client.post(draw_path, json={**reference, "picked_cards": cards}).status_code == 204
        public = {lang: client.post(report_path, json={**reading, "language": lang}).json() for lang in ("zh", "th")}
        with Storage(postgres_url).connect() as db:
            assembly, = db.execute("""SELECT context FROM tarot_activity WHERE visitor_hash='server'
                                    AND event='library_assembled' AND report_id=%s""", (reference["report_id"],)).fetchall()
            assert assembly["context"]["duration_ms"] >= 0
            saved = db.execute("""
                SELECT p.library_meta AS report, d.library_meta AS draft
                FROM tarot_report_previews p JOIN tarot_draw_drafts d USING (report_id)
                WHERE p.report_id=%s
            """, (reference["report_id"],)).fetchall()
        assert len(saved) == 2 and saved[0] == saved[1]
        assert saved[0]["draft"] == tarot_library.release_metadata("v8.1")
        assert saved[0]["report"]["release"] == saved[0]["draft"]["release"]
        selection, = saved[0]["report"]["plans"]
        assert selection["positions"]["headline"] == list(range(1, len(cards) + 1))
        assert len(selection["slots"]) == len(cards)
        assert "library_meta" not in str(public) and "slots" not in str(public)
        assert all(report["source"] == "library" and not {"synthesis", "translation", "guidance"}.intersection(report)
                   for report in public.values())
        if entry:
            assert client.post(pay_path + "?entry=https://foreign.example", json=payment).status_code == 422
            assert client.post(pay_path + entry, json={**payment, "draw_reference": None}).status_code == 409
        opened = client.post(pay_path + entry, json=payment)
        assert opened.status_code == 200, opened.json()
        assert "reading" not in opened.json()
        wallet = opened.json()["redirect_url"]
        assert "reading" not in client.post(pay_path + "/status", json=checkout_key).json()
        returned = client.post(wallet, headers={"Origin": origin}, follow_redirects=False)
        assert returned.status_code == 303
        destination = urlsplit(returned.headers["location"])
        assert destination.path == ("/tarot/mira/" if entry else "/tarot/")
        assert destination.netloc == urlsplit(origin).netloc and "payment-return" not in destination.query
        assert client.post(pay_path + "/status", json={"report_id": reference["report_id"],
                                                        "return_token": "0" * 64}).json() == {"state": "none"}
        paid = client.post(pay_path + "/status?check=true", json=checkout_key).json()
        assert paid["state"] == "paid"
        for lang, story in (("zh", paid["reading"]), ("th", paid["reading"]["translation"])):
            assert story["language"] == lang and story["headline"] == public[lang]["summary"]
            assert len(story["guidance"]["week"]) == 4 and story["guidance"]["farewell"]
            assert all(card["interpretation"].startswith(text)
                       for card, text in zip(story["cards"], public[lang]["card_previews"], strict=True))
        token = parse_qs(urlsplit(returned.headers["location"]).fragment)["payment-return"][0]
        recovered = client.post(pay_path + "/status", json={"report_id": reference["report_id"], "return_token": token})
        assert recovered.json()["reading"] == paid["reading"]
        assert client.post(report_path, json={**reading, "topic": "connection"}).status_code == 409
    with TestClient(create_app(replace(settings, tarot_static_library_enabled=False)), base_url=origin) as restarted:
        assert restarted.post(report_path, json=reading).json() == public["zh"]
        new_ref = {**reference, "report_id": "MIRA-STATIC-OFF", "request_key": "4c" * 16}
        assert restarted.post(plan_path, json={**question, "draw_reference": new_ref}).json()["plan"]["source"] == "fallback"


# Each scene reads the full story and two previews within the API's 30 reads/minute.
@pytest.mark.parametrize("topics", tuple(batched(tarot_library.SCENES.items(), 10)))
def test_library_saves_new_topics_and_preserves_the_selected_spread(postgres_url, topics):
    settings = mira_settings(postgres_url)
    assert not settings.providers
    positions = {key: [{"zh": f"位置{i}", "th": f"ตำแหน่งที่ {i}"} for i in range(1, len(roles) + 1)]
                 for key, roles in PRODUCT_SPREADS.items()}
    plan_path = "/api/tarot/question-analysis?library_only=true"
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186", client=("127.0.0.1", 50000)) as client:
        for index, (scene_id, scene) in enumerate(topics, 1):
            spread = scene["spread"]
            reference = {"request_key": f"{index:032x}", "report_id": f"MIRA-TOPIC-{index}", "revision": 1}
            body = {"question": scene["question"][index % 2], "language": ("th", "zh")[index % 2], "draw_reference": reference}
            plan = client.post(plan_path, json={**body, "spread_options": positions})
            assert plan.status_code == 200, (scene_id, plan.text)
            assert plan.json()["spread_id"] == spread and plan.json()["plan"]["library"]["scene"] == scene_id
            count = len(positions[spread])
            cards = [{"id": (index + i) % 22, "reversed": bool(i % 2)} for i in range(count)]
            saved = client.post("/api/tarot/draw-drafts", json={**reference, "picked_cards": cards})
            assert saved.status_code == 204, (scene_id, saved.text)
            report = {**body, "spread_id": spread, "topic": "general", "cards": cards}
            response = client.post("/api/tarot/readings?full_report_test=true", json=report)
            assert response.status_code == 200, (scene_id, response.text)
            full = response.json()["test_reading"]
            assert full["library"]["scene"] == scene_id and full["language"] != full["translation"]["language"]
            for reading in (full, full["translation"]):
                assert reading["source"] == "library"
                assert [{"id": card["id"], "reversed": card["reversed"]} for card in reading["cards"]] == cards
                public = client.post("/api/tarot/readings?library_only=true", json={**report, "language": reading["language"]}).json()
                assert "translation" not in public and "synthesis" not in public
                assert public["summary"] == reading["headline"]
                for card, excerpt in zip(reading["cards"], public["card_previews"], strict=True):
                    assert excerpt == card["interpretation"].split("\n\n")[0]
                    assert 8 <= len(excerpt) <= len(card["interpretation"]) // 2

        other = {"request_key": "af" * 16, "report_id": "MIRA-MISMATCH", "revision": 1}
        mismatch = client.post(plan_path, json={"question": "我们还有机会复合吗？", "language": "zh",
                                              "draw_reference": other, "spread_options": {"exam": positions["exam"]}})
        assert mismatch.json()["spread_id"] == "exam"
        assert mismatch.json()["plan"]["library"]["scene"] == tarot_library.ROXY_SCENE


def test_paid_h5_keeps_the_original_preview_release_on_resume(postgres_url, monkeypatch):
    settings = mira_settings(postgres_url, wallet_port=8001)
    root = "http://127.0.0.1:8001/api/tarot/"
    scene = tarot_library.SCENES["reunion_chance"]
    picks = [{"id": i, "reversed": i == 18} for i in (4, 2, 18, 9)]
    positions = [{"th": f"ตำแหน่ง {i}", "zh": f"位置{i}"} for i in range(1, 5)]
    snapshots = []
    with TestClient(create_app(settings), base_url=root) as client:
        for i, (version, after) in enumerate((("v8.1", "v9"), ("v9", "v8.1")), 1):
            monkeypatch.setattr(tarot_library, "H5_PREVIEW_VERSION", version)
            ref = {"request_key": f"{i:032x}", "report_id": f"MIRA-H5-RESUME-{i}", "revision": 1}
            body = {"question": scene["question"][1], "language": "zh", "draw_reference": ref}
            analysis = {**body, "spread_options": {"reunion": positions}}
            path = "question-analysis?entry=h5"
            plan = client.post(path, json=analysis).json()["plan"]
            assert plan["library"]["version"] == version
            monkeypatch.setattr(tarot_library, "H5_PREVIEW_VERSION", after)
            assert client.post(path, json=analysis).json()["plan"] == plan
            save = {**ref, "picked_cards": picks}
            with ThreadPoolExecutor(max_workers=2) as pool:
                assert list(pool.map(lambda _: client.post("draw-drafts", json=save).status_code, range(2))) == [204, 204]
            report = {**body, "topic": "general", "spread_id": "reunion", "cards": picks}
            preview = client.post("readings", json=report).json()
            assert len(preview["card_previews"]) == 4 and ("card_titles" in preview) == (version == "v9")
            assert "reading" not in preview and "synthesis" not in preview
            snapshots.append((report, preview))
    with TestClient(create_app(settings), base_url=root) as restarted:
        for report, previous in snapshots:
            assert restarted.post("readings", json=report).json() == previous


def test_frozen_library_version_survives_upgrade_concurrent_save_and_rollback(postgres_url, monkeypatch):
    settings = mira_settings(postgres_url)
    scene = tarot_library.SCENES["reunion_chance"]
    cards = [{"id": i, "reversed": False} for i in (4, 2, 18, 9)]
    positions = [{"th": f"ตำแหน่ง {i}", "zh": f"位置{i}"} for i in range(1, 5)]
    root = "http://127.0.0.1:5186"
    with TestClient(create_app(settings), base_url=root, client=("127.0.0.1", 50000)) as client:
        snapshots = []
        for i, (version, after) in enumerate((("v1", "v5"), ("v2", "v5"), ("v3", "v5"), ("v4", "v5"),
                                              ("v5", "v6"), ("v6", "v7"), ("v7", "v6"),
                                              ("v7", "v8"), ("v8", "v7"), ("v8", "v8.1"), ("v8.1", "v8")), 1):
            monkeypatch.setattr(tarot_library, "CURRENT_VERSION", version)
            ref = {"request_key": f"{i:032x}", "report_id": f"MIRA-UPGRADE-{i}", "revision": 1}
            body = {"question": scene["question"][1], "language": "zh", "draw_reference": ref}
            analysis = {**body, "spread_options": {"reunion": positions}}
            response = client.post("/api/tarot/question-analysis?library_only=true", json=analysis)
            assert response.status_code == 200, response.text
            plan = response.json()["plan"]
            assert plan["library"]["version"] == version
            monkeypatch.setattr(tarot_library, "CURRENT_VERSION", after)

            def save(_):
                return client.post("/api/tarot/draw-drafts", json={**ref, "picked_cards": cards}).status_code

            with ThreadPoolExecutor(max_workers=2) as pool:
                assert list(pool.map(save, range(2))) == [204, 204]
            report = {**body, "topic": "general", "spread_id": "reunion", "cards": cards}
            path = "/api/tarot/readings?library_only=true"
            result = client.post(path, json=report).json()
            with Storage(postgres_url).connect() as db:
                rows = db.execute("SELECT library_meta FROM tarot_report_previews WHERE report_id=%s",
                                  (ref["report_id"],)).fetchall()
                assert len(rows) == 2 and all((r["library_meta"] is None) == (version == "v1") for r in rows)
            assert ("晚安" in result["summary"]) == (version == "v1")
            assert ("越是独处" in result["summary"]) == (version == "v3")
            assert ("隐者正位" in result["summary"]) == (version == "v4")
            assert result["summary"].startswith("眼下更适合给彼此一点空间。") == (version in {"v8", "v8.1"})
            assert ("再走近之前" in result["summary"]) == (version == "v5")
            assert ("隐者手里的灯" in result["summary"]) == (version == "v7")
            snapshots.append((report, result))
    with TestClient(create_app(settings), base_url=root, client=("127.0.0.1", 50000)) as restarted:
        for report, previous in snapshots:
            assert restarted.post(path, json=report).json() == previous


@pytest.mark.parametrize("host,entry", [("fatespread.top", ""), ("fatehoro.top", "?entry=h5")])
def test_blank_draw_uses_saved_roxy_cards_without_a_model(postgres_url, host, entry):
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True)
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True}, {"id": 11, "reversed": False}]
    reference = {"request_key": "5c" * 16, "report_id": "MIRA-ROXY-BLANK", "revision": 1}
    with TestClient(create_app(settings), base_url="http://" + host) as client:
        for language in ("zh", "th"):
            draw = {"question": "", "cards": cards, "language": language, "draw_reference": reference}
            response = client.post("/api/tarot/spread-focus" + entry, json=draw)
            assert response.status_code == 200, response.text
            plan = response.json()["plan"]
            assert plan["source"] == "library" and plan["library"]["scene"] == tarot_library.ROXY_SCENE
            assert plan["core_question"] is None
            assert plan.get("report_style") == ("mira_three_paragraphs" if entry else None)
            preview = client.post("/api/tarot/readings", json={**draw, "spread_id": "universal", "topic": "general"})
            assert preview.status_code == 200, preview.text
            assert preview.json()["source"] == "library" and preview.json()["language"] == language
            assert preview.json()["card_previews"] == [
                public_card_excerpt(tarot_library.roxy_cards()[card["id"]][
                    "reversed" if card["reversed"] else "upright"][language]["detail"])
                for card in cards
            ]
        changed = [{**cards[0], "reversed": True}, *cards[1:]]
        assert client.post("/api/tarot/spread-focus" + entry, json={**draw, "cards": changed}).status_code == 409


@pytest.mark.parametrize(("question", "language"), [("", "th"), ("我的学业", "zh")])
def test_line_published_draw_requests_reuse_static_cards(postgres_url, question, language):
    settings = Settings(database_url=postgres_url, app_env="production", tarot_static_library_enabled=True)
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True}, {"id": 11, "reversed": False}]
    reference = {"request_key": "3e" * 16, "report_id": "MIRA-ROXY-LINE-CARDS", "revision": 1}
    with TestClient(create_app(settings), base_url="https://fatespread.top") as client:
        if question:
            analysis = client.post("/api/tarot/question-analysis", json={
                "question": question, "language": language, "spread_id": "universal",
                "position_names": tarot_library.roxy_positions(),
            })
            assert analysis.status_code == 200, analysis.text
            plan = analysis.json()["plan"]
        else:
            focus = client.post("/api/tarot/spread-focus", json={"question": "", "language": language, "cards": cards})
            assert focus.status_code == 200, focus.text
            plan = {"core_question": None, "intent": None,
                    "analysis": {"zh": "看看这三张牌各自带来的提示。", "th": "ลองดูข้อคิดจากไพ่ทั้งสามใบ"},
                    "positions": [{"sequence": index, "name": label, "question": label}
                                  for index, label in enumerate(focus.json()["positions"], 1)]}

        draft = {**reference, "spread_id": "universal", "original_question": question, "reading_question": question,
                 "background": "", "question_plan": plan, "drawn_cards": cards}
        saved = client.post("/api/tarot/draw-drafts", json=draft)
        assert saved.status_code == 204, saved.text
        assert client.post("/api/tarot/draw-drafts", json=draft).status_code == 204
        report = {"question": question, "topic": "general", "spread_id": "universal", "language": language,
                  "cards": cards, "draw_reference": reference}
        preview = client.post("/api/tarot/readings", json=report)
        assert preview.status_code == 200 and preview.json()["source"] == "library", preview.text
        if question:
            excerpt = preview.json()["card_previews"][1]
            assert excerpt.startswith("复习最没把握的部分时，节制逆位")
            assert excerpt.endswith(v5.FOCUS["studies"][1][1])
        else:
            detail = tarot_library.roxy_cards()[14]["reversed"][language]["detail"]
            assert preview.json()["card_previews"][1] == public_card_excerpt(detail)
        receipt = client.post("/api/tarot/receipts?line_claim=true", json={
            **report, "request_key": "4e" * 16, "report_id": reference["report_id"],
        })
        assert receipt.status_code == 200 and receipt.json()["claim_code"], receipt.text
        assert not client.get("/api/tarot/payment").json()["enabled"]


@pytest.fixture
def continuation_writer(monkeypatch, reading_language):
    calls = []
    passages = (
        "ลองเลือกเรื่องที่ทั้งสองฝ่ายพร้อมพูดถึง แล้วถามอีกฝ่ายว่าตอนนี้สะดวกคุยเรื่องนั้นไหม",
        "ถ้ามีจังหวะคุยอีกครั้ง ลองเลือกวิธีที่ทั้งคู่คุยกันได้สบาย แล้วดูว่าจะพูดเรื่องค้างได้ครบไหม",
        "หากความเห็นยังต่างกัน ลองหาข้อตกลงเล็ก ๆ ที่ทั้งสองคนทดลองทำได้",
        "ถ้าได้คุยกันอีกครั้ง ให้สังเกตว่าคำตอบนำไปสู่การตกลงเวลาหรือนัดหมายได้จริงไหม",
    )

    async def continue_report(_writer, bundle, **_kwargs):
        calls.append(bundle["frozen_preview"])
        assert bundle["tarot_phase"] == "continuation"
        assert bundle["language"] == reading_language
        continuation = {
            "summary": "เริ่มจากเรื่องที่ทั้งคู่คุยกันได้อย่างใจเย็น แล้วดูว่าจะให้พื้นที่กันพอไหม",
            "synthesis": ["เมื่อทั้งคู่พูดถึงความต้องการของตัวเองได้ชัด ก็มีพื้นที่ทบทวนความเห็นต่างที่เคยค้างอยู่",
                          "ลองตกลงเรื่องที่ทำได้จริงสักอย่าง ถ้าอีกฝ่ายเสนอเวลาที่สะดวก ก็อาจมีพื้นที่ให้สานต่อการติดต่อ"],
            "next_step": "ลองชวนคุยหนึ่งครั้งโดยให้เวลาอีกฝ่ายตอบ ถ้าเขาเสนอเวลาที่ชัดเจน ค่อยตกลงขั้นต่อไป",
        }
        localized_passages, keyword = passages, "คุยให้ชัด"
        if reading_language == "zh":
            continuation = {
                "summary": "现在的线索还比较有限，可以从一次简短的交流看对方是否愿意接话。",
                "synthesis": ["愿意接话和愿意重新相处是两件事，可以再留意双方有没有持续的投入。"],
                "next_step": "选一个容易回答的话题发出邀请，再根据实际回应决定要不要往下谈。",
            }
            localized_passages, keyword = (
                "先回想哪件小事最容易引发分歧，等条件合适再谈这件具体的事。",
                "如果还想主动联系，可以观察对方能不能把话题接下去。",
                "留意两人对下一次联系的期待有没有差别，再决定各自愿意付出多少。",
                "如果交流能稳定下来，可以试着约一次双方都有空的短聊。",
            ), "沟通边界"
        from backend.tests.test_tarot_readings import GUIDANCE
        continuation["guidance"] = GUIDANCE[reading_language]
        continuation["cards"] = [{"id": card["id"], "reversed": card["reversed"], "keyword": keyword,
                                  "interpretation": passage}
                                 for card, passage in zip(bundle["cards"], localized_passages[:len(bundle["cards"])], strict=True)]
        return TarotWriter.validate(json.dumps(continuation, ensure_ascii=False), bundle)

    monkeypatch.setattr(TarotWriter, "write", continue_report)
    return calls


FRIEND_QUESTIONS = {
    "zh": "我和最好的朋友因为一场误会，已经两个月没说话了。下周在同学聚会上又要见面了，如果我先跟她打招呼，我们还能像以前那样亲近吗？",
    "th": "ฉันกับเพื่อนสนิทเข้าใจผิดกันจนไม่ได้คุยกันมาสองเดือนแล้ว สัปดาห์หน้าจะเจอกันที่งานเลี้ยงรุ่น ถ้าฉันทักเขาก่อน เราจะกลับมาสนิทกันเหมือนเดิมได้ไหม",
}
SPEECH_QUESTIONS = {
    "zh": "下周第一次上台演讲，现场能顺利吗？",
    "th": "สัปดาห์หน้าฉันจะขึ้นพูดบนเวทีครั้งแรก จะราบรื่นไหม",
}


def contextual_draw(question, faces=(32, 16, 34)):
    version, focus = tarot_library.preview_plan(question, "timeline", contextual=True)
    assert version == "v6.1" and all(focus)
    cards = [SelectedCard(id=face // 2, reversed=bool(face % 2)) for face in faces]
    windows = {lang: next(iter(future_timeframes(question, lang)), None) for lang in ("zh", "th")}
    return tarot_library.select_draw(version, tarot_library.ROXY_SCENE, cards, question, windows)


def test_contextual_openings_answer_the_question_and_respond_to_changed_cards():
    assert catalog.verified_release("v6.1") == catalog.digest(catalog.context_inventory())
    for lang in ("zh", "th"):
        question = FRIEND_QUESTIONS[lang]
        friend = contextual_draw(question)
        speech = contextual_draw(SPEECH_QUESTIONS[lang])
        assert friend.metadata(True) == contextual_draw(FRIEND_QUESTIONS["th"]).metadata(True)
        assert friend.outlook == "warm" and friend.headlines[lang] != speech.headlines[lang]
        assert all(a != b for a, b in zip(friend.passages[lang], speech.passages[lang], strict=True))
        assert ("下周" if lang == "zh" else "สัปดาห์หน้า") in friend.headlines[lang]
        assert ("同学聚会" if lang == "zh" else "งานเลี้ยงรุ่น") in friend.headlines[lang]
        assert ("两个月" if lang == "zh" else "2 เดือน") in friend.passages[lang][0]
        assert ("第一次上台" if lang == "zh" else "ครั้งแรก") in speech.headlines[lang]
        for i in range(3):
            faces = [32, 16, 34]
            faces[i] += 1
            reverse = contextual_draw(question, faces)
            assert reverse.headlines[lang] != friend.headlines[lang]
            assert reverse.passages[lang][i] != friend.passages[lang][i]
        assert contextual_draw(question, (34, 16, 32)).outlook == "slow"
        assert contextual_draw(question, (32, 16, 30)).outlook == "slow"
        assert contextual_draw(question, (32, 16, 31)).outlook == "warm"
        # The original draw still gets its old version after a retry.
        original = [SelectedCard(id=i, reversed=False) for i in (16, 8, 17)]
        assert tarot_library.select_draw("v6", tarot_library.ROXY_SCENE, original, question) is None


def test_contextual_preview_uses_only_stated_repair_details():
    message = contextual_draw("我跟闺蜜吵架两周没联系了，想给她发消息，我们还能和好吗？")
    zh = message.headlines["zh"] + "".join(message.passages["zh"])
    assert "两周" in zh and "消息" in zh and "两个月" not in zh and "误会" not in zh and "聚会" not in zh
    assert "2 สัปดาห์" in message.passages["th"][0] and "ส่งข้อความ" in message.headlines["th"]
    for q in ("我和男朋友产生了误会，能和好吗？", "朋友误会了我，说别再联系，还能和好吗？",
              "我和朋友有误会，她会主动跟我和好吗？", "我女儿下周第一次上台演讲，会顺利吗？",
              "ลูกจะขึ้นพูดบนเวทีครั้งแรก จะราบรื่นไหม", "帮同事问，她们两个好朋友闹误会后还能和好吗？",
              "下周同学聚会上我要演讲吗？", "下周第一次上台演讲，同事有机会升职吗？",
              "เพื่อนบอกว่าอย่าติดต่ออีก เราจะคืนดีหลังจากทะเลาะกันได้ไหม", "她爱我吗？他有别人吗？"):
        assert tarot_library.preview_plan(q, "timeline", contextual=True)[0] == "v7"
    for spread in ("timeline", "universal", "triangle"):
        assert tarot_library.preview_plan(FRIEND_QUESTIONS["zh"], spread, contextual=True)[0] == "v6.1"
    assert tarot_library.preview_plan(FRIEND_QUESTIONS["zh"], "reunion", contextual=True)[0] == "v7"
    assert tarot_library.preview_plan(FRIEND_QUESTIONS["zh"], "timeline", contextual=False)[0] == "v7"


@pytest.mark.parametrize("reading_language", ["th", "zh"])
def test_contextual_draw_preserves_public_sentences_into_continuation(postgres_url, reading_language, continuation_writer):
    settings = replace(mira_settings(postgres_url), tarot_report_provider="openai",
                       providers={"openai": ProviderConfig(key="test", base_url="https://fixture.invalid", model="test")})
    reference = {"request_key": "af" * 16, "report_id": "MIRA-CONTEXT-TEST", "revision": 1}
    cards = [{"id": i, "reversed": False} for i in (16, 8, 17)]
    positions = [{"zh": zh, "th": th} for zh, th in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    question = FRIEND_QUESTIONS[reading_language]
    data = {"question": question, "language": reading_language, "draw_reference": reference}
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186/api/tarot/",
                    client=("127.0.0.1", 50000)) as client:
        plan_request = {**data, "spread_options": {"timeline": positions}}
        plan = client.post("question-analysis?library_only=true", json=plan_request).json()["plan"]
        assert plan["library"] == {"scene": "roxy_general", "topic": "general", "version": "v6.1"}
        save = {**reference, "picked_cards": cards}
        for _ in range(2):
            assert client.post("draw-drafts", json=save).status_code == 204
        assert client.post("draw-drafts", json={**save, "picked_cards": cards[::-1]}).status_code == 409
        request = {**data, "spread_id": "timeline", "topic": "general", "cards": cards}
        draw = contextual_draw(question)
        for lang in ("th", "zh"):
            preview = client.post("readings?library_only=true", json={**request, "language": lang}).json()
            assert preview["summary"] == draw.headlines[lang]
            assert preview["card_previews"] == list(draw.passages[lang])
            assert not {"synthesis", "library_meta", "guidance", "translation"}.intersection(preview)
        assert not continuation_writer
        response = client.post("readings?full_report_test=true", json=request)
        assert response.status_code == 200, response.text
        full = response.json()["test_reading"]
        assert len(continuation_writer) == 1 and full["headline"] == draw.headlines[reading_language]
        for card, opening in zip(full["cards"], draw.passages[reading_language], strict=True):
            assert card["interpretation"].startswith(opening) and len(card["interpretation"]) > len(opening)
        assert client.post("readings?full_report_test=true", json=request).json()["test_reading"] == full
        assert len(continuation_writer) == 1
        with Storage(postgres_url).connect() as db:
            rows = db.execute("SELECT library_meta FROM tarot_report_previews WHERE report_id=%s",
                              (reference["report_id"],)).fetchall()
            assert len(rows) == 2 and rows[0] == rows[1]
            assert rows[0]["library_meta"]["plans"] == draw.metadata(True)
            assert not db.execute("SELECT 1 FROM life_card_payments").fetchone()


@pytest.mark.parametrize("scene_id", ["love_next_3_months", "reunion_chance"])
def test_mira_draw_before_question_is_bound_to_the_same_spread_and_cards(postgres_url, scene_id):
    settings = mira_settings(postgres_url)
    ref = {"request_key": "fb" * 16, "report_id": "MIRA-DRAW-FIRST", "revision": 1}
    scene = tarot_library.SCENES[scene_id]
    spread = scene["spread"]
    cards = [{"id": i, "reversed": i == 2} for i in (2, 8, 11, 17)[:len(scene["positions"])]]
    positions = [{"zh": f"位置{i}", "th": f"ตำแหน่ง {i}"} for i in range(len(cards))]
    draw = {**ref, "spread_id": spread, "picked_cards": cards}
    question = {"question": scene["question"][1], "language": "zh", "draw_reference": ref,
                "spread_options": {spread: positions}}
    url = "question-analysis?library_only=true&entry=mira"
    headers = {"X-Mira-Preview": "stream", "X-Mira-Draw": "saved"}
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186/api/tarot/") as client:
        assert client.post(url, json=question, headers=headers).json()["code"] == "mira_draw_expired"
        for invalid in (cards[:-1], [cards[0], *cards[:-1]]):
            assert client.post("draw-drafts", json={**draw, "picked_cards": invalid}).status_code == 422
        for _ in range(2):
            assert client.post("draw-drafts", json=draw).status_code == 204
        for change in ({"picked_cards": cards[::-1]}, {"picked_cards": [cards[0] | {"reversed": False}, *cards[1:]]},
                       {"report_id": "MIRA-ANOTHER"}, {"revision": 2}):
            assert client.post("draw-drafts", json={**draw, **change}).status_code == 409
        with Storage(postgres_url).connect() as db:
            assert not db.execute("SELECT 1 FROM tarot_draw_drafts").fetchone()
            assert not db.execute("SELECT 1 FROM tarot_report_previews").fetchone()
            assert not db.execute("SELECT 1 FROM tarot_receipts").fetchone()
            assert not db.execute("SELECT 1 FROM report_model_usage").fetchone()
            cached = db.execute("SELECT payload FROM bazi_reports WHERE cache_key LIKE 'mira-draw:%'").fetchall()
            assert len(cached) == 1 and ref["request_key"] not in cached[0]["payload"]
            db.execute("UPDATE bazi_reports SET expires=0 WHERE cache_key LIKE 'mira-draw:%'")
        assert client.post(url, json=question, headers=headers).json()["code"] == "mira_draw_expired"
        assert client.post("draw-drafts", json=draw).status_code == 204
        other = "triangle" if len(cards) == 3 else "breakup-choice"
        for change in ({"draw_reference": {**ref, "report_id": "MIRA-ANOTHER"}}, {"spread_options": {other: positions}}):
            assert client.post(url, json={**question, **change}, headers=headers).status_code == 409
        for _ in range(2):
            result = client.post(url, json=question, headers=headers)
            assert result.status_code == 200, result.text
            assert result.json()["plan"]["library"]["scene"] == scene_id
        request = {"question": question["question"], "language": "th", "draw_reference": ref,
                   "spread_id": spread, "topic": "general", "cards": cards}
        path = "readings?library_only=true"
        assert client.post(path, json={**request, "cards": cards[::-1]}).status_code == 409
        assert client.post(path, json=request).json()["source"] == "library"


def test_mira_preview_quota_is_atomic_per_browser_and_network(postgres_url):
    from backend.tests.mira_model_fixture import simulated_mira_model

    settings = mira_settings(postgres_url)
    picks = [{"id": i, "reversed": i == 2} for i in (8, 2, 11)]
    positions = [{"zh": zh, "th": th} for zh, th in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    with simulated_mira_model(settings), TestClient(create_app(settings), base_url="http://127.0.0.1:5186/api/tarot/",
                                                     client=("127.0.0.1", 50000)) as client:
        def prepare(i):
            ref = {"request_key": f"{i:032x}", "report_id": f"MIRA-QUOTA-{i}", "revision": 1}
            data = {"question": "朋友说了我的秘密，还能信任他吗？", "language": "zh", "draw_reference": ref}
            assert client.post("draw-drafts", json={**ref, "spread_id": "timeline", "picked_cards": picks}).status_code == 204
            plan = client.post("question-analysis?library_only=true&entry=mira",
                               headers={"X-Mira-Preview": "stream", "X-Mira-Draw": "saved"},
                               json={**data, "spread_options": {"timeline": positions}})
            assert plan.json()["plan"]["ai_preview"] is True
            return {**data, "spread_id": "timeline", "topic": "general", "cards": picks}

        def request(body, visitor):
            headers = {"X-Tarot-Visitor": visitor} if visitor else {}
            return client.post("readings?library_only=true", headers=headers, json=body)

        first = prepare(1)
        assert request(first, "a"*32).status_code == request(first, "a"*32).status_code == 200
        for i in range(2, 5):
            assert request(prepare(i), f"{i:032x}").status_code == 200
        for i, visitor in enumerate(("", "invalid"), start=5):
            assert request(prepare(i), visitor).status_code == 429
        assert request(prepare(7), "a"*32).status_code == 200
        # Only one of two parallel draws can spend this browser's last slot.
        bodies = [prepare(8), prepare(9)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(lambda body: request(body, "a"*32).status_code, bodies)) == [200, 429]
        assert request(prepare(10), "b"*32).status_code == 200
        final = prepare(11)
        # Only the model budget is exhausted. The draft endpoint has its own daily allowance.
        settings.fortune_network_per_day = 7
        assert request(final, "c"*32).status_code == 429
        with Storage(postgres_url).connect() as db:
            for prefix in ("tarot:network:", "tarot:mira:preview:"):
                assert db.execute("SELECT count(*) AS n FROM roxy_usage WHERE starts_with(scope,%s)", (prefix,)).fetchone()["n"] == 7


@pytest.mark.parametrize("lang,interrupted", [("zh", False), ("th", False), ("zh", True)])
def test_mira_stream_repairs_only_bad_parts_and_preserves_preview(postgres_url, monkeypatch, lang, interrupted):
    from backend.tests.mira_model_fixture import three_paragraph_draft

    settings = replace(mira_settings(postgres_url), tarot_report_provider="openai", providers={
        "openai": ProviderConfig(key="test-key", base_url="https://fixture.invalid", model="gpt-6.1-sol")})
    ref = {"request_key": "ed" * 16, "report_id": "MIRA-STREAM", "revision": 1}
    picks = [{"id": i, "reversed": i == 2} for i in (8, 2, 11)]
    positions = [{"zh": zh, "th": th} for zh, th in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    data = {"question": "朋友 Sun 说了我的秘密，还能信任他吗？" if lang == "zh" else "เพื่อน Sun เล่าความลับของฉันให้คนอื่นฟัง ยังไว้ใจได้ไหม",
            "language": lang, "draw_reference": ref}
    report = {**data, "spread_id": "timeline", "topic": "general", "cards": picks}
    name = "女祭司" if lang == "zh" else "ไพ่สตรีผู้หยั่งรู้"
    phrases = (["先观察对方是否愿意尊重你的决定。", "现在需要先厘清彼此的界限。", "接下来看看对方会怎么做。"] if lang == "zh" else
               ["ให้ดูว่าเพื่อนเคารพการตัดสินใจของคุณไหม", "ลองบอกขอบเขตที่สบายใจก่อน", "ลองสังเกตการกระทำในครั้งต่อไป"])
    calls = []
    heading = (phrases[0] * 25)[:263]
    replacement = "[[card_2]] [[orientation_2]] " + phrases[1]

    def respond(request):
        payload = json.loads(request.content)
        bundle = json.loads(payload["messages"][1]["content"])
        calls.append(bundle)
        assert bundle["cards"][1]["card"] == name and bundle["cards"][1]["position"] == positions[1][lang]
        assert bundle["question"] == data["question"]
        if bundle["tarot_phase"] == "continuation":
            draft = three_paragraph_draft(lang, picks)
            draft["summary"] = "[[card_2]] Sun " + draft["summary"]
            for card in draft["cards"]:
                del card["id"], card["reversed"]
        elif "correction" in bundle:
            assert set(bundle["correction"]["fields"]) == {"headline", "card_2"}
            if interrupted and len(calls) == 2:
                raise httpx.ReadTimeout("interrupted repair")
            draft = {"headline": heading, "card_2": {"interpretation": replacement} if interrupted else replacement}
        else:
            draft = {"headline": heading + phrases[0], "cards": [
                {"interpretation": "Strength Sun " + phrases[0]},
                {"interpretation": ("月亮女王" if lang == "zh" else "ไพ่ราชินีพระจันทร์") + phrases[1]},
                {"interpretation": "[[card_3]] " + phrases[2]},
            ]}
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(draft)}}]})

    @asynccontextmanager
    async def model_client(self, config=None):
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            yield client

    monkeypatch.setattr(TarotWriter, "model_client", model_client)
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186/api/tarot/", client=("127.0.0.1", 50000)) as client:
        headers = {"X-Mira-Preview": "stream"}
        if not interrupted:
            assert client.post("draw-drafts", json={**ref, "spread_id": "timeline", "picked_cards": picks}).status_code == 204
            headers["X-Mira-Draw"] = "saved"
        plan = client.post("question-analysis?library_only=true&entry=mira", headers=headers,
                           json={**data, "spread_options": {"timeline": positions}})
        assert plan.json()["plan"]["ai_preview"] is True
        if interrupted:
            assert client.post("draw-drafts", json={**ref, "picked_cards": picks}).status_code == 204
        assert client.post("readings?full_report_test=true", json=report).status_code == 409
        assert not calls
        path = "readings?library_only=true"
        response = client.post(path, json=report, headers={"accept": "text/event-stream"})
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
        if interrupted:
            assert [e["type"] for e in events] == ["card", "card", "error"]
            first = events[:2]
            response = client.post(path, json=report, headers={"accept": "text/event-stream"})
            events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            assert events[:2] == first
        assert [(e["type"], e.get("index")) for e in events] == [
            ("card", 0), ("card", 2), ("headline", None), ("card", 1), ("result", None)], response.text
        public = events[-1]["report"]
        assert public["summary"] == heading
        assert public["card_previews"] == [events[i]["text"] for i in (0, 3, 1)]
        assert public["card_previews"][1].startswith(name)
        assert public["card_previews"][0].startswith("力量 Sun " if lang == "zh" else "ไพ่พลังใจ Sun ")
        assert client.post(path, json=report).json() == public
        assert len(calls) == 2 + int(interrupted)
        with Storage(postgres_url).connect() as db:
            assert not db.execute("SELECT 1 FROM tarot_report_previews WHERE reading IS NOT NULL").fetchone()
            assert not db.execute("SELECT 1 FROM tarot_receipts").fetchone()
        result = client.post("readings?full_report_test=true", json=report)
        assert result.status_code == 200, result.text
        full = result.json()["test_reading"]
        assert full["summary"].startswith(name + " Sun ") and full["headline"] == heading
        for i, card in enumerate(full["cards"]):
            assert card["id"] == picks[i]["id"] and card["reversed"] == picks[i]["reversed"]
            assert card["interpretation"].startswith(public["card_previews"][i] + "\n\n")
        assert len(calls) == 3 + int(interrupted)
        assert client.post(path, json=report).json() == public


@pytest.mark.parametrize("reading_language", ["th", "zh"])
def test_mira_report_continues_the_original_preview_only_once(postgres_url, reading_language,
                                                             continuation_writer):
    assert not mira_settings(postgres_url).providers
    with pytest.raises(RuntimeError, match="Only simulated model responses"):
        mira_settings(postgres_url, ai_report=True)
    # continuation_writer supplies an offline response. Never enable the live fixture.
    settings = replace(mira_settings(postgres_url), tarot_report_provider="openai",
                       providers={"openai": ProviderConfig(key="fixture", base_url="https://writer.invalid/v1", model="test")})
    assert list(settings.providers) == ["openai"] and not settings.tarot_checkout_enabled
    assert settings.database_url == postgres_url and settings.app_env == "development"
    reference = {"request_key": "fe" * 16, "report_id": "MIRA-LOCAL-FULL", "revision": 1}
    cards = [{"id": i, "reversed": rev} for i, rev in [(7, False), (14, True), (11, False), (18, True)]]
    positions = [{"zh": zh, "th": th} for zh, th in (
        ("分手原因", "เหตุที่เลิกกัน"), ("双方现状", "สถานะตอนนี้"),
        ("复合障碍", "อุปสรรค"), ("复合机会", "โอกาสกลับมาคบ"),
    )]
    mixed_question = ("เราอยู่คนละเมือง จะกลับมาคบกันได้ไหม แฟนเก่ามีคนคุยใหม่หรือยัง" if reading_language == "th"
                      else "我们在不同城市，还有机会复合吗？前任有新暧昧对象吗？")
    question = {"question": mixed_question,
                "language": reading_language, "draw_reference": reference}
    report = {**question, "spread_id": "reunion", "topic": "general", "cards": cards}
    path = "/api/tarot/readings?full_report_test=true"
    with TestClient(create_app(settings), base_url="http://127.0.0.1:5186", client=("127.0.0.1", 50000)) as client:
        plan = client.post("/api/tarot/question-analysis?library_only=true",
                           json={**question, "spread_options": {"reunion": positions}})
        assert plan.json()["plan"]["library"]["scene"] == "roxy_general"
        assert client.post("/api/tarot/draw-drafts", json={**reference, "picked_cards": cards}).status_code == 204
        preview_path = "/api/tarot/readings?library_only=true"
        preview = client.post(preview_path, json=report).json()
        assert preview["source"] == "library" and "synthesis" not in preview
        concerns = ("กลับมาคบ", "คนคุยใหม่") if reading_language == "th" else ("复合", "新暧昧")
        assert all(term in preview["summary"] for term in concerns)
        assert client.post(path, json=report, headers={"Host": "fate.example"}).status_code == 404
        assert client.post(path, json={**report, "cards": cards[::-1]}).status_code == 409
        assert not continuation_writer
        response = client.post(path, json=report)
        assert response.status_code == 200, response.text
        full = response.json()["test_reading"]
        assert full["language"] == reading_language and full["source"] == "word"
        assert full["headline"] == preview["summary"] and full["synthesis"] and full["next_step"]
        for card, pick, text in zip(full["cards"], cards, preview["card_previews"], strict=True):
            assert card["id"] == pick["id"] and card["reversed"] == pick["reversed"]
            assert card["keyword"] and card["interpretation"].startswith(text) and card["interpretation"] != text
        assert client.post(path, json=report).json()["test_reading"] == full
        assert client.post(preview_path, json=report).json() == preview
        assert len(continuation_writer) == 1
        with Storage(postgres_url).connect() as db:
            assert not db.execute("SELECT 1 FROM tarot_receipts").fetchone()
            assert not db.execute("SELECT 1 FROM life_card_payments").fetchone()


@pytest.mark.parametrize("entry,lang,repair,scene,handoff", [
    ("mira", "zh", False, None, None), ("mira", "th", True, None, None),
    ("mira", "zh", True, "stream", None),
    ("h5", "zh", False, "long_term_fit", None), ("h5", "th", False, "long_term_fit", None),
    ("h5", "th", False, "long_term_fit", "early"),
    ("h5_v9", "zh", False, "long_term_fit", None), ("h5_v9", "th", False, "long_term_fit", None),
    ("h5_v9", "th", False, "long_term_fit", "early"),
    ("h5_v9", "zh", False, "love_next_3_months", "timeout"),
    ("h5_v9", "zh", True, "love_next_3_months", None), ("h5_v9", "th", False, "love_next_3_months", None),
    ("h5", "zh", True, "roxy_general", "during"),
    ("h5", "zh", False, "roxy_general", "outage"),
    ("h5", "zh", "recover", "roxy_general", "during"),
    ("h5", "zh", "recover", "roxy_general", "before_paid"),
    ("mira", "zh", "recover", "roxy_general", None),
    ("mira", "zh", "overflow", "roxy_general", None),
    ("mira", "zh", "exhaust", "roxy_general", None),
    ("h5", "zh", False, "love_next_3_months", "timeout"),
    *((entry, lang, repair, scene, None) for entry in ("mira", "h5") for lang, repair, scene in (
        ("zh", False, "roxy_general"), ("th", True, "roxy_general"),
        ("zh", True, "love_next_3_months"), ("th", False, "love_next_3_months"),
    )),
])
def test_mira_paid_cards_arrive_before_final_report(postgres_url, monkeypatch, entry, lang, repair, scene, handoff):
    from backend.tests.mira_model_fixture import three_paragraph_draft
    from backend.app.tarot_readings import MIRA_THREE, TarotReadings
    from backend.tests.test_tarot_readings import COPIES, FULL_CARD_PROSE, FULL_NEXT_STEP, GUIDANCE, SYNTHESES

    v9_preview = entry == "h5_v9"
    if v9_preview:
        entry = "h5"
    origin = "http://127.0.0.1:8001"
    settings = replace(mira_settings(postgres_url, wallet_port=8001), tarot_sunlands_amount=3200,
                       tarot_line_pay_enabled=handoff != "early",
                       tarot_prepare_enabled=entry == "h5", tarot_prepare_percent=100,
                       tarot_report_provider="openai", providers={"openai": ProviderConfig(
                           key="test-key", base_url="https://fixture.invalid", model="gpt-6.1-sol")})
    reference = {"request_key": "ad" * 16, "report_id": "MIRA-PAID-CARDS", "revision": 1}
    key = {"report_id": reference["report_id"], "request_key": "bd" * 16}
    picks = [{"id": i, "reversed": False} for i in (16, 8, 17)]
    stream = scene == "stream"
    if stream:
        scene = "roxy_general"
    matched = scene in ("love_next_3_months", "long_term_fit")
    spread = tarot_library.SCENES[scene]["spread"] if matched else "timeline"
    if scene == "long_term_fit":
        picks = [{"id": i, "reversed": r} for i, r in ((9, False), (18, False), (12, True))]
    # In the Thai matched case the reader changes language after drawing in Chinese.
    draw_language = "zh" if matched else lang
    question = tarot_library.SCENES[scene]["question"][int(draw_language == "zh")] if matched else FRIEND_QUESTIONS[lang]
    data = {"question": question, "language": draw_language, "draw_reference": reference}
    report = {**data, "language": lang, "spread_id": spread, "topic": "general", "cards": picks}
    positions = [{"zh": zh, "th": th} for zh, th in (("过去", "อดีต"), ("现在", "ปัจจุบัน"), ("未来", "อนาคต"))]
    cards = [{**pick, "keyword": COPIES[lang][3], "interpretation": prose}
             for pick, prose in zip(picks, FULL_CARD_PROSE[lang], strict=True)]
    if scene:
        cards = three_paragraph_draft(lang, picks)["cards"]
    calls, release, waiting = [], Event(), Event()
    fail_after_payment = Event()

    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            draft = {"summary": COPIES[lang][1], "cards": [dict(card) for card in cards],
                     "synthesis": SYNTHESES[lang], "next_step": FULL_NEXT_STEP[lang], "guidance": GUIDANCE[lang]}
            if scene:
                draft = three_paragraph_draft(lang, picks)
            if repair == "overflow":
                draft["cards"][1]["interpretation"] = "长" * 521
            elif repair:
                draft["cards"][1]["interpretation"] = FULL_CARD_PROSE[lang][1] if scene else preview["card_previews"][1]
            raw = json.dumps(draft, ensure_ascii=False)
            boundary = raw.index('}, {') + 2
            for index, fragment in enumerate((raw[:boundary], raw[boundary:])):
                if index:
                    waiting.set()
                    assert await asyncio.to_thread(release.wait, 12)
                choice = {"finish_reason": "stop" if index else None, "delta": {"content": fragment}}
                yield f"data: {json.dumps({'choices': [choice]})}\n\n".encode()

    async def respond(request):
        payload = json.loads(request.content)
        model_input = json.loads(payload["messages"][1]["content"])
        if stream and model_input["tarot_phase"] == "preview":
            assert not calls
            public = {"headline": "下周如果你主动开口，可以先留意朋友愿不愿意停下脚步，听你把招呼打完。",
                      "cards": [{"interpretation": text} for text in (
                          "[[card_1]]提示先想想那次误会留下的顾虑。", "给对方留一点选择如何回应的空间。",
                          "看这次招呼能不能换来一句主动的问候。")]}
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(public)}}]})
        assert payload["reasoning_effort"] == "medium"
        calls.append(model_input)
        if handoff == "timeout" and len(calls) == 1:
            raise httpx.ReadTimeout("fixture interrupted before first card", request=request)
        if handoff == "outage" and len(calls) == 1:
            waiting.set()
            assert await asyncio.to_thread(fail_after_payment.wait, 12)
            return httpx.Response(503, json={"error": "temporarily unavailable"})
        if scene:
            assert model_input["report_style"] == MIRA_THREE and model_input["language"] == lang
            assert model_input["frozen_preview"]["headline"] == preview["summary"]
            assert model_input["question"] == question
            if "correction" not in model_input:
                assert "three new paragraphs" in payload["messages"][0]["content"]
        if "correction" in model_input:
            fields = model_input["correction"]["fields"]
            if repair == "overflow":
                assert fields == {"card_2_interpretation": ["cards", 1, "interpretation"]}
                if len(calls) == 2:
                    raise httpx.ReadTimeout("repair interrupted", request=request)
                value = {"card_2_interpretation": cards[1]["interpretation"]}
            elif entry == "mira" and len(calls) >= 3 and repair in ("recover", "exhaust"):
                assert fields == {"card_2_interpretation": ["cards", 1, "interpretation"]}
                value = {"card_2_interpretation": FULL_CARD_PROSE[lang][1] if repair == "exhaust"
                         else cards[1]["interpretation"]}
            elif len(calls) == 3 and repair == "recover":
                assert "card_1" not in fields and "card_2" in fields
                draft = three_paragraph_draft(lang, picks)
                value = {name: draft["cards"][path[1]] if path[0] == "cards" else draft[name]
                         for name, path in fields.items()}
            else:
                assert fields == {"card_2_interpretation": ["cards", 1, "interpretation"]}
                value = {"card_2_interpretation": FULL_CARD_PROSE[lang][1] if repair in ("recover", "exhaust")
                         else cards[1]["interpretation"]}
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(value)}}]})
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=Stream())

    @asynccontextmanager
    async def model_client(self, config=None):
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            yield client

    monkeypatch.setattr(TarotWriter, "model_client", model_client)
    with TestClient(create_app(settings), base_url=origin + "/api/tarot/") as client:
        path = ("question-analysis?entry=h5" if entry == "h5" else
                "question-analysis?library_only=true" + ("&entry=mira" if scene else ""))
        # Create a historical V9 plan, then save cards and unlock under the current release.
        with monkeypatch.context() as release_patch:
            if v9_preview:
                release_patch.setattr(tarot_library, "H5_PREVIEW_VERSION", "v9")
            plan = client.post(path, json={**data, "spread_options": {spread: positions}},
                               headers={"X-Mira-Preview": "stream"} if stream else {})
        assert plan.json()["plan"]["library"]["scene"] == (scene or "roxy_general")
        if matched:
            assert plan.json()["plan"]["library"]["version"] == ("v9" if v9_preview else "v8.1")
        assert plan.json()["plan"].get("report_style") == (MIRA_THREE if scene else None)
        assert client.post("draw-drafts", json={**reference, "picked_cards": picks}).status_code == 204
        if draw_language != lang:
            first = client.post("readings?library_only=true", json={**report, "language": draw_language}).json()
            assert first["language"] == draw_language and not calls
        preview = client.post("readings?library_only=true", json=report).json()
        if stream:
            assert preview.get("ai_preview") and preview["card_previews"][0].startswith("高塔"), preview
        assert preview["language"] == lang
        if matched:
            other = {**reference, "request_key": "bc" * 16, "report_id": "MIRA-OLD-STATIC"}
            assert client.post("question-analysis?library_only=true", json={
                **data, "draw_reference": other, "spread_options": {spread: positions}}).status_code == 200
            assert client.post("draw-drafts", json={**other, "picked_cards": picks}).status_code == 204
            old = client.post("readings?library_only=true", json={**report, "draw_reference": other}).json()
            if v9_preview:
                assert old["card_previews"] != preview["card_previews"] and "card_titles" not in old
                assert all(len(text.split("\n\n")) == 2 for text in preview["card_previews"])
                assert len(preview["card_titles"]) == len(picks)
                if scene == "long_term_fit" and lang == "zh":
                    assert preview["card_titles"][1] == "对方想和你走下去，却拿不准你的心意"
                    assert preview["card_previews"][0].startswith("隐者独自站在山顶")
                    assert preview["card_previews"][2].endswith("也得由你先想清楚每一步呢？")
            else:
                assert old == preview
            with Storage(postgres_url).connect() as db:
                assert db.execute("SELECT count(reading) AS n FROM tarot_report_previews WHERE report_id=%s",
                                  (key["report_id"],)).fetchone()["n"] == 0
                assert db.execute("SELECT count(reading) AS n FROM tarot_report_previews WHERE report_id=%s",
                                  (other["report_id"],)).fetchone()["n"] == 2
        payment_path = "payment?entry=mira" if entry == "mira" else "payment"
        payload = {**report, **key, "method": "FM_ANTOM_TRUEMONEY", "expected_amount": 3200}
        if entry == "h5":
            receipt = {**report, **key, "language": draw_language}
            payload.update(language=draw_language, reading_language=lang)
            assert client.post("payment/prepare", json=receipt).json()["state"] == "prepared"
            if matched and lang == "th":
                with TestClient(create_app(replace(settings, providers={})), base_url=origin + "/api/tarot/") as offline:
                    assert offline.get("payment", params={"report_id": key["report_id"]}).json()["enabled"] is False
                    assert offline.post("payment", json=payload).json()["code"] == "provider_unconfigured"
        if handoff == "early":
            payload["prefetch"] = True
        opened = client.post(payment_path, json=payload)
        assert opened.status_code == 200, opened.text
        assert "card_progress" not in client.post("payment/status", json=key).json() and not calls
        if scene:
            service = TarotReadings(Storage(postgres_url), settings, asyncio.Semaphore(1))
            assert not service.due_checkout_jobs([], 1)
            assert service.checkout_input(service.store.hash(key["request_key"])) is None
        signal = {**key, "method": payload["method"], "order_reference": opened.json()["order_reference"]}
        if entry == "mira":
            assert client.post("payment/handoff", json=signal).status_code == 204
            assert not calls
        if handoff:
            assert client.post("payment/handoff", json=signal, headers={"Origin": "https://other.invalid"}).status_code == 403
            for invalid in ({"request_key": "ff" * 16}, {"order_reference": "0" * 12}, {"method": "FM_ANTOM_LINEPAY"}):
                assert client.post("payment/handoff", json={**signal, **invalid}).status_code == 204
            assert not service.due_formal_jobs([], 1) and not calls
            assert client.post("payment/handoff", json=signal).status_code == 204
            if handoff == "timeout":
                # Resume from PostgreSQL in a new worker without another wallet navigation or status poll.
                deadline = monotonic() + 6
                job = None
                while monotonic() < deadline:
                    rows = service.due_formal_jobs([], 1)
                    if rows and json.loads(rows[0]["recovery"]).get("attempts") == 1:
                        job = rows[0]
                        break
                    sleep(.05)
                assert job and job["unpaid"] and len(calls) == 1
                client.portal.call(service.dispatch_formal_jobs)
            assert waiting.wait(6)
            assert client.post("payment/handoff", json=signal).status_code == 204
            if handoff in ("early", "timeout"):
                release.set()
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    with service.store.connect() as db:
                        ready = db.execute("SELECT reading FROM tarot_report_previews WHERE report_id=%s AND reading IS NOT NULL",
                                           (key["report_id"],)).fetchone()
                    if ready:
                        break
                    sleep(.05)
                assert ready and ready["reading"]["language"] == lang
                assert client.post("payment/handoff", json=signal).status_code == 204
            pending = client.post("payment/status", json=key).json()
            assert pending["state"] == "pending" and not {"reading", "card_progress", "claim_code"} & pending.keys()
            assert client.post("readings?library_only=true", json=report).json() == preview
            with service.store.connect() as db:
                assert db.execute("SELECT paid_reading FROM tarot_receipts WHERE report_id=%s",
                                  (key["report_id"],)).fetchone()["paid_reading"] is None
            assert len(calls) == 1 + int(handoff == "timeout")
        if handoff == "before_paid":
            release.set()
            deadline = monotonic() + 6
            while monotonic() < deadline:
                with service.store.connect() as db:
                    due = db.execute("""
                        SELECT 1 FROM bazi_reports WHERE cache_key LIKE 'tarot-formal:%'
                        AND payload::jsonb->>'paid_continuation'='true' AND retry_after<=extract(epoch from now())
                    """).fetchone()
                if due:
                    break
                sleep(.1)
            assert due and not service.due_formal_jobs([], 1)
            assert client.post("payment/handoff", json=signal).status_code == 204
            assert client.post("payment/status", json=key).json()["state"] == "pending"
            assert len(calls) == 2
        returned = client.post(opened.json()["redirect_url"], headers={"Origin": origin}, follow_redirects=False)
        token, = parse_qs(urlsplit(returned.headers["Location"]).fragment)["payment-return"]
        try:
            if handoff == "before_paid":
                assert not service.due_formal_jobs([], 1)
            initial = client.post("payment/status?check=true", json=key).json()
            if handoff in ("early", "timeout"):
                assert initial["state"] == "paid" and initial["reading"] == ready["reading"]
                restored = client.post("payment/status", json={"report_id": key["report_id"], "return_token": token}).json()
                assert restored["reading"] == initial["reading"]
                assert len(calls) == 1 + int(handoff == "timeout")
                return
            assert initial["state"] == "paid_generating"
            if not handoff:
                assert not initial["card_progress"]["cards"]
            if handoff == "outage":
                waiting.clear()
                # Fail the handoff only once the verified checkout poll has joined the in-flight task.
                sleep(.8)
                assert client.post("payment/status", json=key).json()["state"] == "paid_generating"
                fail_after_payment.set()
                deadline = monotonic() + 7
                while not waiting.is_set() and monotonic() < deadline:
                    state = client.post("payment/status", json=key).json()
                    assert state["state"] == "paid_generating", state
                    # Match the initial H5 poll interval without exhausting the per-report budget.
                    waiting.wait(min(1, max(0, deadline - monotonic())))
                assert len(calls) == 2
            assert waiting.wait(6)
            interim = initial if handoff == "before_paid" else client.post("payment/status", json=key).json()
            assert interim["state"] == "paid_generating" and "reading" not in interim
            progress = interim["card_progress"]
            separator = "\n\n" if scene else " " if lang == "th" else ""
            first_card = {**cards[0], "interpretation": separator + cards[0]["interpretation"]}
            if v9_preview:
                assert progress["card_titles"] == preview["card_titles"]
                first_card["keyword"] = preview["card_titles"][0]
            assert progress["cards"] == [first_card]
            assert progress["card_previews"] == preview["card_previews"]
            assert client.post("readings?library_only=true", json=report).json() == preview
            assert "card_progress" not in client.post("payment/status", json={**key, "request_key": "ae" * 16}).json()
            restored = client.post("payment/status", json={"report_id": key["report_id"], "return_token": token}).json()
            if handoff != "before_paid":
                assert restored["card_progress"] == progress and restored["report"]["language"] == lang
        finally:
            release.set()
        if entry == "mira" and repair in ("recover", "overflow", "exhaust"):
            # The isolated wallet has no background scanner. Drive the real dispatcher without a browser.
            for attempt in range(1, 6 if repair == "exhaust" else 2):
                deadline = monotonic() + 12
                while monotonic() < deadline:
                    with service.store.connect() as db:
                        job = db.execute("""
                            UPDATE bazi_reports SET retry_after=0 WHERE cache_key LIKE 'tarot-formal:%%'
                            AND split_part(cache_key, ':', 3)=%s AND retry_after>0
                            AND payload::jsonb->>'attempts'=%s RETURNING cache_key
                        """, (key["report_id"], str(attempt))).fetchone()
                    if job:
                        break
                    sleep(.1)
                assert job and len(calls) == attempt + 1
                if repair == "overflow":
                    saved = service.formal_for_receipt(service.store.hash(key["request_key"]))["frozen_cards"]
                    assert "paid" not in saved["1"]
                    assert saved["2"]["paid"]["interpretation"] == "\n\n" + cards[2]["interpretation"]
                deadline = monotonic() + 6
                while len(calls) == attempt + 1 and monotonic() < deadline:
                    client.portal.call(service.dispatch_formal_jobs)
                    sleep(.1)
        deadline = monotonic() + 6
        while monotonic() < deadline:
            result = client.post("payment/status", json=key).json()
            if result["state"] != "paid_generating":
                break
            sleep(.2 if repair in ("recover", "exhaust") else .05)
        if repair == "exhaust":
            assert result["state"] == "paid_report_failed" and result["report_resolution"] == "manual_review"
            assert result["card_progress"]["cards"] == [first_card]
            assert client.post("payment/status?retry_report=true", json=key).json() == result
            assert len(calls) == 7
            return
        assert result["state"] == "paid", result
        restored = client.post("payment/status?restore_draw=true", json=key).json()
        assert restored["report"]["cards"] == picks and restored["reading"] == result["reading"]
        assert client.post("payment/status?restore_draw=true", json={**key, "request_key": "ae" * 16}).json() == {"state": "none"}
        assert len(calls) == (3 if repair in ("recover", "overflow") else 1 + int(repair) + int(handoff == "outage"))
        assert result["reading"]["cards"][0]["interpretation"] == preview["card_previews"][0] + progress["cards"][0]["interpretation"]
        if v9_preview:
            assert [card["keyword"] for card in result["reading"]["cards"]] == preview["card_titles"]
            assert client.post("readings?library_only=true", json=report).json() == preview
        if scene:
            assert result["reading"]["report_style"] == MIRA_THREE and "translation" not in result["reading"]
            assert result["reading"]["guidance"] == three_paragraph_draft(lang, picks)["guidance"]
            for part, card, suffix in zip(preview["card_previews"], result["reading"]["cards"], cards, strict=True):
                assert card["interpretation"] == part + "\n\n" + suffix["interpretation"]
        else:
            assert result["reading"]["guidance"] == GUIDANCE[lang]


@pytest.mark.parametrize("entry", ["", "?entry=mira"])
@pytest.mark.parametrize("reading_language", ["th", "zh"])
def test_roxy_fallback_stays_static_until_checkout_and_keeps_its_opening(postgres_url, continuation_writer, reading_language, entry):
    paid_origin = "http://127.0.0.1:8001"
    line_origin = "http://fatespread.top"
    calls = continuation_writer
    settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True,
                        providers={"qwen": ProviderConfig(key="fixture", base_url="https://writer.example/v1", model="test")},
                        tarot_payment_test_mode=True, tarot_checkout_enabled=True, tarot_prepare_enabled=True,
                        sunlands_order_only=True,
                        sunlands_app_key="local_payment_test", sunlands_app_secret="local-payment-test-only",
                        sunlands_order_mobile="13000000000", sunlands_province_id="4",
                        tarot_sunlands_amount=3200, tarot_sunlands_return_url=paid_origin + "/tarot/")
    spreads = {
        "universal": [{"zh": zh, "th": th} for zh, th in (
            ("眼下", "สถานการณ์"), ("影响", "ปัจจัย"), ("下一步", "ก้าวถัดไป"),
        )],
        "reunion": [{"zh": zh, "th": th} for zh, th in (
            ("分手原因", "เหตุที่เลิกกัน"), ("双方现状", "สถานะตอนนี้"),
            ("复合障碍", "อุปสรรค"), ("复合机会", "โอกาสกลับมาคบ"),
        )],
    }
    cards = [{"id": 7, "reversed": False}, {"id": 14, "reversed": True},
             {"id": 11, "reversed": False}, {"id": 18, "reversed": True}]
    with ExitStack() as clients:
        line_settings = Settings(database_url=postgres_url, tarot_static_library_enabled=True)
        line = clients.enter_context(TestClient(create_app(line_settings), base_url=line_origin))
        paid_client = clients.enter_context(TestClient(create_app(settings), base_url=paid_origin))
        assert line.get("/api/tarot/payment").json()["enabled"] is False
        for client, question, spread, count, id_suffix, digit in (
            (line, "我的学业", "universal", 3, "LINE", "6"),
            (paid_client, "ในอีกสามเดือนข้างหน้า ฉันกับแฟนเก่ายังมีโอกาสกลับมาคบกันไหม", "reunion", 4, "PAID", "7"),
        ):
            reference = {"request_key": digit * 32, "report_id": "MIRA-ROXY-" + id_suffix, "revision": 1}
            body = {"question": question, "language": "zh", "spread_options": spreads, "draw_reference": reference}
            plan = client.post("/api/tarot/question-analysis", json=body)
            assert plan.status_code == 200, plan.text
            assert plan.json()["spread_id"] == spread
            assert plan.json()["plan"]["library"]["scene"] == tarot_library.ROXY_SCENE
            for index in range(1, count + 1):
                assert client.post("/api/tarot/draw-drafts",
                                   json={**reference, "picked_cards": cards[:index]}).status_code == 204
            report = {"question": question, "spread_id": spread, "topic": "general", "cards": cards[:count],
                      "draw_reference": reference}
            for language in ("zh", "th"):
                response = client.post("/api/tarot/readings", json={**report, "language": language})
                assert response.status_code == 200, response.text
                preview = response.json()
                assert preview["source"] == "library"
                scene = "studies" if question == "我的学业" else "reunion_chance"
                assert preview["card_previews"][1].endswith(v5.FOCUS[scene][1][int(language == "zh")])
                assert all(8 <= len(text) <= 210 for text in preview["card_previews"])
            assert not calls

        client = paid_client
        paid_preview = client.post("/api/tarot/readings", json={**report, "language": reading_language}).json()
        if reading_language == "th":
            assert "ในอีกสามเดือนข้างหน้า" in paid_preview["summary"]
        assert len(paid_preview["summary"]) <= HEADLINE_MAX_LENGTH
        checkout_key = {"request_key": "8" * 32, "report_id": reference["report_id"]}
        receipt_language = reading_language if entry else ("zh" if reading_language == "th" else "th")
        receipt = {**report, **checkout_key, "language": receipt_language}
        path = "/api/tarot/payment" + entry
        payment = {**receipt, "expected_amount": 3200, "method": "FM_ANTOM_TRUEMONEY"}
        if entry:
            offline = clients.enter_context(TestClient(create_app(mira_settings(postgres_url, wallet_port=8001)),
                                                       base_url=paid_origin))
            assert offline.get(path).json()["ai_enabled"] is False
            assert offline.post(path, json=payment).json()["code"] == "provider_unconfigured"
            assert not offline.app.state.life_reports.card_payments.local_test.orders
            assert client.get(path).json()["ai_enabled"] is True
        else:
            prepared = client.post("/api/tarot/payment/prepare", json=receipt)
            assert prepared.status_code == 200, prepared.text
            assert prepared.json()["state"] == "prepared"
            payment["reading_language"] = reading_language
        opened = client.post(path, json=payment)
        assert opened.status_code == 200, opened.text
        if not entry:
            assert opened.json()["order_reference"] == prepared.json()["order_reference"]
        assert "reading" not in opened.json()
        repeated = client.post(path, json={**payment, "reading_language": receipt_language})
        assert repeated.json()["redirect_url"] == opened.json()["redirect_url"]
        assert "reading" not in client.post("/api/tarot/payment/status", json=checkout_key).json()
        assert not client.app.state.h5_admin.tarot_readings.due_checkout_jobs([], 1)
        assert not calls
        returned = client.post(opened.json()["redirect_url"], headers={"Origin": paid_origin}, follow_redirects=False)
        assert returned.status_code == 303
        assert urlsplit(returned.headers["Location"]).path == ("/tarot/mira/" if entry else "/tarot/")
        deadline = monotonic() + 6
        while monotonic() < deadline:
            paid = client.post("/api/tarot/payment/status?check=true", json=checkout_key).json()
            if paid["state"] != "paid_generating":
                break
            sleep(0.05)
        assert paid["state"] == "paid", paid
        assert len(calls) == 1
        assert paid["reading"]["language"] == reading_language
        assert paid["reading"]["headline"] == paid_preview["summary"]
        assert all(card["interpretation"].startswith(text) for card, text in zip(
            paid["reading"]["cards"], paid_preview["card_previews"], strict=True,
        ))
        token, = parse_qs(urlsplit(returned.headers["Location"]).fragment)["payment-return"]
        recovered = client.post("/api/tarot/payment/status", json={"report_id": reference["report_id"], "return_token": token})
        assert recovered.json()["report"]["language"] == reading_language
        assert recovered.json()["reading"] == paid["reading"]
