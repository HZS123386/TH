"""Bilingual openings for matched paid H5 draws with a frozen preview and paid continuation."""

import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from . import v2

VERSION = "v9"
SCENE = "long_term_fit"
LANGUAGES = ("zh", "th")
FACE_COUNT = 2 * len(v2.CARDS)


@dataclass(frozen=True, slots=True)
class PublicCard:
    title: str
    first: str
    lead: str

    @property
    def text(self) -> str:
        return self.first + "\n\n" + self.lead


def _read(name):
    data = json.loads(Path(__file__).with_name(f"v9_{name}.json").read_text(encoding="utf-8"))
    if data["version"] != VERSION:
        raise ValueError("invalid_tarot_candidate")
    return data


@cache
def _faces(language):
    if language not in LANGUAGES:
        raise ValueError("unsupported_tarot_candidate")
    data = _read(f"long_term_fit_{language}")
    faces = data["faces"]
    if (data["scene"], data["language"]) != (SCENE, language) or len(faces) != FACE_COUNT:
        raise ValueError("invalid_tarot_candidate")
    for face, entry in enumerate(faces):
        if entry["card_id"] != face // 2 or entry["reversed"] is not bool(face % 2):
            raise ValueError("invalid_tarot_candidate_face")
    return faces


@cache
def _catalog():
    positions, examples, headlines = (_read(name) for name in ("positions", "examples", "headlines"))
    if any(tuple(data["languages"]) != LANGUAGES for data in (positions, examples, headlines)):
        raise ValueError("invalid_tarot_candidate_language_order")
    groups = positions["face_groups"]
    if sorted(f for group in groups for f in group) != list(range(FACE_COUNT)):
        raise ValueError("invalid_tarot_candidate_group")
    by_face = {face: index for index, group in enumerate(groups) for face in group}
    topics = positions["topics"]
    leads = examples["examples"]
    openings = headlines["headlines"]
    if set(topics) != set(v2.SCENES) - {SCENE} or set(openings) != set(v2.SCENES):
        raise ValueError("invalid_tarot_candidate_topics")
    if any(set(choices) != set(v2.OUTCOMES) for choices in openings.values()):
        raise ValueError("invalid_tarot_candidate_outcomes")
    for scene, topic in topics.items():
        roles = topic["positions"]
        if (len(roles) != len(v2.SCENES[scene]["positions"])
                or any(len(role) != len(groups) for role in roles)
                or len(leads.get(topic["examples"], ())) != FACE_COUNT):
            raise ValueError("invalid_tarot_candidate_positions")
    return topics, leads, by_face, positions["daily_meanings"], openings


def _validate(plan, language):
    if plan.scene not in v2.SCENES or language not in LANGUAGES:
        raise ValueError("unsupported_tarot_candidate")
    count = len(v2.SCENES[plan.scene]["positions"])
    if (len(plan.faces) != count or any(type(f) is not int or not 0 <= f < FACE_COUNT for f in plan.faces)
            or len({f // 2 for f in plan.faces}) != count or plan != v2.make_plan(plan.scene, plan.faces)):
        raise ValueError("tarot_library_plan_mismatch")


def public_headline(plan: v2.Plan, language: str) -> str:
    _validate(plan, language)
    *_, openings = _catalog()
    return openings[plan.scene][plan.outlook][LANGUAGES.index(language)]


def public_cards(plan: v2.Plan, language: str) -> tuple[PublicCard, ...]:
    """Keep face numbering and spread order aligned with v2.face_ids."""
    _validate(plan, language)
    faces = _faces(language)
    join = " " if language == "th" else ""
    if plan.scene != SCENE:
        topics, leads, by_face, daily, _ = _catalog()
        topic = topics[plan.scene]
        examples = leads[topic["examples"]]
        neutral = daily if v2.RULES[plan.scene].domain == "daily" else {}
        column = LANGUAGES.index(language)
        cards = []
        for role, face in zip(topic["positions"], plan.faces, strict=True):
            entry = faces[face]
            title, reading = role[by_face[face]][column]
            meaning = neutral[str(face)][column] if str(face) in neutral else entry["meaning"]
            first = join.join((entry["image"], meaning, reading))
            cards.append(PublicCard(title, first, examples[face][column]))
        return tuple(cards)

    own, partner, future = (faces[f] for f in plan.faces)
    # Specific references to the reader's card require a matching first face.
    attitude = partner.get("partner_by_self", {}).get(str(plan.faces[0]), partner["partner"])

    def card(face, copy):
        first = join.join((face["image"], face["meaning"], copy["reading"]))
        return PublicCard(copy["title"], first, copy["lead"])

    return (card(own, own["self"]), card(partner, attitude), card(future, future["future"][plan.outlook]))


@dataclass(frozen=True, slots=True)
class Draw:
    plan: v2.Plan
    headlines: dict[str, str]

    def metadata(self, preview):
        plan = self.plan
        slots = [f"{plan.scene}.{i}.{face // 2}.{face % 2}" for i, face in enumerate(plan.faces, 1)]
        return [{"scene": plan.scene, "rule": v2.RULES[plan.scene].family, "outlook": plan.outlook,
                 "slots": slots, "assets": {"lead": f"{plan.scene}.{plan.outlook}"},
                 "positions": {"headline": list(range(1, len(slots) + 1))}}]

    def opening(self, language):
        copies = public_cards(self.plan, language)
        return {
            "headline": self.headlines[language],
            "card_titles": [copy.title for copy in copies],
            "cards": [{"id": face // 2, "reversed": bool(face % 2), "interpretation": copy.text}
                      for face, copy in zip(self.plan.faces, copies, strict=True)],
        }


def select(scene, cards, timeframes, limit):
    plan = v2.make_plan(scene, v2.face_ids(cards))
    headlines = {}
    for language in LANGUAGES:
        text = public_headline(plan, language)
        window = timeframes.get(language)
        if window and scene != "love_next_3_months" and window not in text:
            text = " ".join(window.split()) + ("，" if language == "zh" else " ") + text
        if len(text) > limit:
            raise ValueError("tarot_headline_limit")
        headlines[language] = text
    return Draw(plan, headlines)
