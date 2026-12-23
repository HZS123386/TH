"""Bilingual V13 openings and offline response sizes for the shared checkout tests."""

import pytest

from backend.app import tarot_library as library
from backend.app.tarot_library import catalog, v13
from backend.app.tarot_readings import (
    POSITIONS, LongLibraryOpening, LongOpening, SelectedCard, TarotWriter, card_facts,
)


def test_long_inventory():
    assert catalog.verified_release("v13") == catalog.digest(catalog.long_inventory())
    for length in (180, 205, 238):
        first = "字" * length
        assert not v13.opening_issue(first)
        assert v13.minimum(first) + length + 2 <= 600
        assert v13.minimum(first) + length + 2 >= 450
    assert v13.opening_issue("字" * 179)
    assert v13.opening_issue("字" * 239)


@pytest.mark.parametrize("scene", library.SCENES)
def test_every_position(scene):
    cfg = library.SCENES[scene]
    for face in range(44):
        picks = [SelectedCard(id=(face // 2 + j * 7) % 22, reversed=bool((face + j) % 2)) for j in range(5)]
        cards = picks[:len(cfg["positions"])]
        draw = library.select_draw("v13", scene, cards)
        for language, question in zip(("th", "zh"), cfg["question"], strict=True):
            facts = [card_facts(c, p, language) for c, p in zip(cards, POSITIONS[cfg["spread"]], strict=True)]
            opening = LongLibraryOpening.model_validate(draw.opening(language))
            TarotWriter.validate_full(opening, {
                "language": language, "question": question, "topic": "general", "cards": facts,
                "required_timeframe": None,
            }, public_only=True)
            selected = library.select_draw("v8.1", library.ROXY_SCENE, picks, question)
            alternate = library.roxy_opening(picks, language, question=question, selection=selected)
            v13.adapt_spread(alternate, scene, language)
            other = [card_facts(c, p, language) for c, p in zip(picks, POSITIONS["decision"], strict=True)]
            TarotWriter.validate_full(LongOpening.model_validate(alternate), {
                "language": language, "question": question, "topic": "general", "cards": other,
                "required_timeframe": None,
            }, public_only=True)


def size_fixture(data, response):
    # Unique synthetic spans exercise the length limits without calling a model.
    letters = "甲乙丙丁戊己庚辛壬癸" if data["language"] == "zh" else "กขคงจฉชซญด"
    filler = "".join(a + b + c for a in letters for b in letters for c in letters)
    opening = data["tarot_phase"] == "preview"
    for i, card in enumerate(response["cards"]):
        if opening:
            target = 200
        else:
            limits = data["frozen_preview"]["cards"][i]
            target = (limits["min_continuation_characters"] + limits["max_continuation_characters"]) // 2
        text = card["interpretation"]
        gap = target - len(text)
        assert gap > 0
        card["interpretation"] = text[:-1] + filler[i * 300:i * 300 + gap] + text[-1]
    if not opening:
        for field, target in ((response["synthesis"], 190), (response["guidance"]["stages"], 160)):
            for i, text in enumerate(field):
                start = 1000 + 200 * i + target
                field[i] = text[:-1] + filler[start:start + target - len(text)] + text[-1]
