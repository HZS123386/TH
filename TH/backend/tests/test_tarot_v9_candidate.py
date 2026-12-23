import re
from dataclasses import replace
from itertools import permutations, product

import pytest

from backend.app import tarot_library
from backend.app.tarot_library import catalog, v2, v9
from backend.app.tarot_readings import (
    HEADLINE_MAX_LENGTH,
    MIRA_THREE,
    POSITIONS,
    STAGED_PUBLIC_CARD_MAX,
    SelectedCard,
    TarotLibraryOpening,
    TarotWriter,
    card_facts,
    continuation_capacity,
    future_timeframes,
    tarot_public_text,
)


def test_long_term_fit_candidate_matches_approved_draw():
    cards = [SelectedCard(id=i, reversed=r) for i, r in ((9, False), (18, False), (12, True))]
    draw = tarot_library.select_draw(v9.VERSION, v9.SCENE, cards, "我们适合长期在一起吗？")
    own, other, future = v9.public_cards(draw.plan, "zh")
    assert own.first.startswith("隐者独自站在山顶，手里的灯只照亮脚下几步。")
    assert other.title == "对方想和你走下去，却拿不准你的心意"
    assert "你只是想独处" in other.first
    assert other.lead.startswith("假如你说今晚想自己待一会儿")
    assert future.title == "如果总靠你让步，我不看好你们长期在一起"
    assert "心却越来越远" in future.first
    assert future.lead.startswith("「你告诉我该做什么，我来做。」")
    assert draw.headlines["zh"].startswith("如果你每次都要放弃自己的需要")
    thai = v9.public_cards(draw.plan, "th")
    assert "อยากไปต่อ" in thai[1].first and "อยู่ลำพัง" in thai[1].first
    assert "ใจห่าง" in thai[2].first


def test_v9_release_binds_bilingual_assets(monkeypatch):
    assert catalog.verified_release("v9") == catalog.digest(catalog.h5_preview_inventory())
    original = v9._read

    def changed(name):
        data = original(name)
        if name == "examples":
            data["examples"]["contact"][0][1] += "?"
        return data

    monkeypatch.setattr(v9, "_read", changed)
    with pytest.raises(ValueError, match="invalid_tarot_library_release"):
        catalog.verified_release.__wrapped__("v9")
    with pytest.raises(ValueError, match="tarot_library_card_count"):
        tarot_library.select_draw("v9", tarot_library.ROXY_SCENE, [])


def test_context_belongs_to_the_draw():
    def pick(*faces):
        return v9.public_cards(v2.make_plan(v9.SCENE, faces), "zh")

    with_hermit = pick(18, 36, 8)
    without_hermit = pick(4, 36, 8)
    with_sun = pick(18, 38, 8)
    assert "独处" not in without_hermit[1].text
    assert "独处" in with_hermit[1].text and "独处" in with_sun[1].text
    assert with_hermit[1].title != with_sun[1].title
    assert "规矩" in with_hermit[2].title
    assert "共同的打算" in with_sun[2].title
    assert "体贴" in pick(6, 25, 8)[1].title
    assert "体贴" not in pick(4, 25, 8)[1].title


@pytest.mark.parametrize("language", ["zh", "th"])
def test_all_ordered_long_term_draws(language):
    seen = [set(), set(), set()]
    choices = set()
    for ids in permutations(range(22), 3):
        for signs in product((0, 1), repeat=3):
            faces = tuple(2 * i + sign for i, sign in zip(ids, signs, strict=True))
            plan = v2.make_plan(v9.SCENE, faces)
            for i, copy in enumerate(v9.public_cards(plan, language)):
                seen[i].add((faces[i], copy))
            choices.add((faces[2], plan.outlook))
    assert [len(options) for options in seen] == [44, 47, 74]
    assert len(choices) == 74
    for options in seen:
        assert {face for face, _ in options} == set(range(44))
        assert len({copy.text for _, copy in options}) == len(options)
        for face, copy in options:
            entry = v9._faces(language)[face]
            assert entry["name"] == tarot_library.roxy_cards()[face // 2]["name"][language]
            assert 2 <= len(copy.title) <= 50 and copy.title[-1] not in "？?"
            sep = " " if language == "th" else ""
            assert copy.first.startswith(sep.join((entry["image"], entry["meaning"])))
            assert copy.text.split("\n\n") == [copy.first, copy.lead]
            if language == "zh":
                assert copy.first.endswith(("。", "！", "？", "」")) and copy.lead.endswith(("。", "！", "？", "」"))
            assert len(copy.text) <= STAGED_PUBLIC_CARD_MAX


@pytest.mark.parametrize("language,foreign", [("zh", r"[ก-๛]"), ("th", r"[一-龥]")])
def test_catalog_positions_and_frozen_boundaries(language, foreign):
    texts = set()
    for scene, spec in v2.SCENES.items():
        size = len(spec["positions"])
        seen = [set() for _ in range(size)]
        for n in range(44):
            faces = tuple((n + 14 * i) % 44 for i in range(size))
            plan = v2.make_plan(scene, faces)
            headline = v9.public_headline(plan, language)
            assert 3 <= len(headline) <= HEADLINE_MAX_LENGTH and not re.search(foreign, headline)
            copies = v9.public_cards(plan, language)
            assert len({c.lead for c in copies}) == size
            cards = []
            for i, (face, copy) in enumerate(zip(faces, copies, strict=True)):
                assert 2 <= len(copy.title) <= 50
                assert copy.first.startswith(v9._faces(language)[face]["image"])
                assert copy.text.split("\n\n") == [copy.first, copy.lead]
                assert not re.search(foreign, copy.title + copy.text)
                assert continuation_capacity(copy.text, language, MIRA_THREE) >= 208
                seen[i].add(face)
                texts.add(copy.text)
                cards.append({"id": face // 2, "reversed": bool(face % 2), "interpretation": copy.text})
            question = spec["question"][int(language == "zh")]
            window = next(iter(future_timeframes(question, language)), None)
            picks = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in faces]
            draw = tarot_library.select_draw("v9", scene, picks, question, {language: window})
            preview = TarotLibraryOpening.model_validate(draw.opening(language))
            facts = [card_facts(c, role, language) for c, role in zip(picks, POSITIONS[spec["spread"]], strict=True)]
            TarotWriter.validate_full(preview, {"language": language, "question": question, "topic": "general",
                                                "cards": facts, "required_timeframe": window}, public_only=True)
            opening = preview.model_dump()
            assert opening["card_titles"] == [copy.title for copy in copies]
            assert opening["cards"] == cards
            full = [dict(card, interpretation=card["interpretation"] + "\n\n...") for card in cards]
            projection = tarot_public_text(dict(opening, cards=full), frozen=opening)
            assert projection == {"summary": headline, "card_previews": [copy.text for copy in copies]}
        assert all(faces_seen == set(range(44)) for faces_seen in seen)
    assert len(texts) == 4180


def test_context_and_choice_across_topics():
    faces = (6, 12, 25)
    work = v9.public_cards(v2.make_plan("work_fatigue", faces), "zh")
    love = v9.public_cards(v2.make_plan("love_feelings", faces), "zh")
    assert "感情从" not in work[0].first and "感情从" in love[0].first
    assert "选择彼此" not in work[1].first and "选择彼此" in love[1].first
    speak = v2.make_plan("speak_or_wait", (18, 6, 25))
    wait = v2.make_plan("speak_or_wait", (18, 25, 6))
    assert "先开口" in v9.public_headline(speak, "zh")
    assert "先等" in v9.public_headline(wait, "zh")
    assert "พูดก่อน" in v9.public_headline(speak, "th")
    assert "รอก่อน" in v9.public_headline(wait, "th")


def test_reject_unsupported_or_inconsistent_plan():
    plan = v2.make_plan(v9.SCENE, (18, 36, 25))
    with pytest.raises(ValueError, match="unsupported_tarot_candidate"):
        v9.public_cards(plan, "en")
    with pytest.raises(ValueError, match="unsupported_tarot_candidate"):
        v9.public_cards(replace(plan, scene="roxy_general"), "zh")
    for change in (dict(outlook="positive"), dict(faces=(18, 19, 25)), dict(faces=(18, 36, -1)), dict(faces=(18, 36))):
        with pytest.raises(ValueError, match="tarot_library_plan_mismatch"):
            v9.public_cards(replace(plan, **change), "zh")
    plan = v2.make_plan("career_direction", (0, 6, 18, 25))
    for faces in ((0, 6, 18), (0, 6, 18, 19), (0, 6, 18, 44), (True, 6, 18, 25)):
        with pytest.raises(ValueError, match="tarot_library_plan_mismatch"):
            v9.public_headline(replace(plan, faces=faces), "th")
