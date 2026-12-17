"""Offline v5 decision audit. No database, model, report or payment writes."""

from collections import Counter
from itertools import permutations, product
from math import perm
from pathlib import Path
import sys
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.app import tarot_library as library  # noqa: E402
from backend.app.tarot_library import v2, v3, v4, v5  # noqa: E402
from backend.app.tarot_readings import (  # noqa: E402
    CARD_INTERPRETATION_MAX, HEADLINE_MAX_LENGTH, POSITIONS, SelectedCard, TarotStory, TarotWriter,
    card_facts, future_timeframes, tarot_public_text,
)

DECK = tuple((2 * index, 2 * index + 1) for index in range(22))


def check_slots(key, scene):
    """Each v5 paragraph is determined by the scene, position and face."""
    size = len(scene["positions"])
    for lang in ("th", "zh"):
        for position in range(size):
            for face in range(44):
                value = library.material(v5.VERSION, key, position, face // 2, bool(face % 2), lang)
                assert value.detail and value.keyword and value.sign
                assert len(value.detail) <= CARD_INTERPRETATION_MAX
    return size * 44


def check_report(key, scene, faces):
    cards = [SelectedCard(id=f // 2, reversed=bool(f % 2)) for f in faces]
    decision = library.select_draw(v5.VERSION, key, cards)
    reading, = decision.readings
    assert "story" in decision.included
    assert "impact" in decision.included or "turn" in decision.included
    assert bool({"comfort", "turn"}.intersection(decision.included)) == (not reading.helps)
    data, = decision.metadata(False)
    assert len(data["slots"]) == len(cards)
    assert data["positions"]["impact"] == [reading.position + 1]
    mats = library.materials_for(v5.VERSION, key, cards)
    for lang, question in zip(("th", "zh"), scene["question"], strict=True):
        story = library.assemble(v5.VERSION, key, cards, mats[lang], lang, decision=decision)
        assert story["next_step"] and story["synthesis"] == [v5.FOCUS[key][1][int(lang == "zh")]]
        assert story["headline"].startswith(reading.lead[int(lang == "zh")])
        assert tarot_public_text(story, excerpts=True)["summary"] == decision.headlines[lang]
        assert len(story["headline"]) <= HEADLINE_MAX_LENGTH
        facts = [card_facts(c, role, lang) for c, role in zip(cards, POSITIONS[scene["spread"]], strict=True)]
        TarotWriter.validate_full(TarotStory.model_validate(story), {
            "language": lang, "question": question, "topic": "general", "cards": facts,
            "required_timeframe": next(iter(future_timeframes(question, lang)), None),
        })
    return decision.headlines


def audit():
    if not __debug__:
        raise RuntimeError("Run without Python -O to enable validation")
    start = perf_counter()
    print("release", library.release_metadata(v5.VERSION)["release"], flush=True)
    total = presets = slots = preset_slots = checked = 0
    for key, scene in library.SCENES.items():
        count = len(scene["positions"])
        scene_slots = check_slots(key, scene)
        slots += scene_slots
        groups = Counter()
        examples = {}
        # Enumerate every decision. Render one example per rule branch, not every wording.
        for ids in permutations(DECK, count):
            for faces in product(*ids):
                plan = v2.make_plan(key, faces)
                pos, guide = v4.evidence(plan)
                choice = (plan.outlook, v5._link(plan), pos, guide, faces[pos], v3.wording(plan)[0])
                examples.setdefault(choice, faces)
                groups[choice] += 1
        assert {s[0] for s in groups} == set(v2.OUTCOMES)
        n = sum(groups.values())
        assert n == perm(22, count) * 2 ** count
        total += n
        if scene["preset"]:
            presets += n
            preset_slots += scene_slots
        for faces in examples.values():
            try:
                check_report(key, scene, faces)
            except Exception as exc:
                print("failed", key, faces, getattr(exc, "field_errors", str(exc)), flush=True)
                raise
        checked += len(examples)
        print(key, "draws", n, "bilingual_examples", len(groups), flush=True)
    print("presets", presets, "preset_slots", preset_slots, "full_draws", total,
          "slots", slots, "bilingual_branches", checked, "seconds", round(perf_counter() - start, 1))


if __name__ == "__main__":
    audit()
