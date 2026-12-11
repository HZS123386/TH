"""Local matching and deterministic interpretation for supported Tarot questions."""

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from unicodedata import normalize

from .v1 import CARDS, RESPONSES, SCENES

CURRENT_VERSION = "v1"
ROXY_SCENE = "roxy_general"
THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")


def question_key(question):
    text = normalize("NFKC", question).translate(THAI_DIGITS).strip().rstrip("。.!！？?").strip()
    text = re.sub(r"(?:นะ)?(?:ค่ะ|คะ|ครับ)$", "", text).strip()
    return re.sub(r"[\s,，]+", "", text)


def scene_for(version, scene_id):
    if version != "v1":
        raise ValueError("unknown_tarot_library_version")
    return SCENES[scene_id]


PRESETS = {scene["preset"]: key for key, scene in SCENES.items()}
QUESTIONS = {question_key(text): key for key, scene in SCENES.items() for text in scene["question"]}
ALIASES = {question_key(text): key for key, scene in SCENES.items() for text in scene["aliases"]}
INTENTS = tuple((re.compile(pattern), key) for key, scene in SCENES.items() for pattern in scene["intent_rules"])


def match(question, *, preset_id=None, background="", clarified_question=None):
    if background.strip() or clarified_question or "\n" in question or "\r" in question:
        return None, "context_requires_ai"
    text = question_key(question)
    if (preset := PRESETS.get(preset_id)) and QUESTIONS.get(text) == preset:
        return preset, "preset"
    if scene := QUESTIONS.get(text):
        return scene, "standard"
    if scene := ALIASES.get(text):
        return scene, "alias"
    matches = {scene for rule, scene in INTENTS if rule.fullmatch(text)}
    if len(matches) == 1:
        return matches.pop(), "intent"
    return None, "ambiguous" if matches else "uncovered"


@dataclass(frozen=True)
class Material:
    direction: int
    theme: str
    keyword: str
    detail: str
    sign: str


@lru_cache(maxsize=792)
def material(version, scene_id, position, card_id, reversed_card, language):
    scene = scene_for(version, scene_id)
    direction, theme, th, zh = CARDS[card_id][int(reversed_card)]
    keyword, detail, sign = th if language == "th" else zh
    # Each scene and position gives the symbol a different job in the reader's question.
    text = scene["copy"][language]["cards"][position].format(detail=detail, sign=sign, keyword=keyword)
    return Material(direction, theme, keyword, text, sign)


def materials_for(version, scene_id, cards):
    return {
        language: tuple(material(version, scene_id, index, card.id, card.reversed, language)
                        for index, card in enumerate(cards))
        for language in ("th", "zh")
    }


@lru_cache(maxsize=1)
def _roxy_data():
    return json.loads(Path(__file__).with_name("tarot_all.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def roxy_cards():
    return {card["card_id"]: card for card in _roxy_data()["cards"]}


def roxy_positions():
    return tuple(position["label"] for position in _roxy_data()["positions"])


def roxy_opening(cards, language, *, timeframe=None):
    result = []
    for card in cards:
        material = roxy_cards()[card.id]["reversed" if card.reversed else "upright"][language]
        result.append({"id": card.id, "reversed": card.reversed, "keyword": material["keyword"],
                       "interpretation": material["detail"]})
    first, last = result[0]["keyword"], result[-1]["keyword"]
    headline = (
        f"眼下先从「{first}」看这件事的处境。接下来留意「{last}」会怎样影响你可以尝试的做法。"
        if language == "zh" else
        f"ตอนนี้ให้ดูเรื่อง{first} ก้าวต่อไปลองพิจารณา{last}"
    )
    if timeframe:
        headline = (f"这次看{timeframe}的变化。" if language == "zh" else f"อ่าน{timeframe} ") + headline
    return {"headline": headline, "cards": result}


def preload():
    roxy_cards()
    for scene_id, scene in SCENES.items():
        for position in range(len(scene["positions"])):
            for card_id in range(len(CARDS)):
                for reversed_card in (False, True):
                    for language in ("th", "zh"):
                        material(CURRENT_VERSION, scene_id, position, card_id, reversed_card, language)


def decision_for(materials):
    if len(materials) < 2:
        return None, None, None
    first, middle = materials[:2]
    if first.direction > middle.direction:
        approach = "resistance"
    elif first.direction < middle.direction:
        approach = "recovery"
    else:
        approach = "continuity"
    if len(materials) == 2:
        return None, None, approach
    last = materials[2]
    if last.direction > middle.direction:
        movement = "opens"
    elif last.direction < middle.direction:
        movement = "slows"
    else:
        movement = "holds"
    # The outcome card leads, with the first two cards distinguishing a clear trend from a conditional one.
    weight = first.direction + middle.direction + 3 * last.direction
    outlook = "positive" if weight >= 4 else "cautious" if weight <= -4 else "conditional"
    return outlook, movement, approach


def assemble(version, scene_id, cards, materials, language, *, decision=None):
    scene = scene_for(version, scene_id)
    copy = scene["copy"][language]
    first, middle, last = materials
    outlook, movement, approach = decision or decision_for(materials)
    response = RESPONSES[language][last.theme]
    fields = {
        "first": first.keyword, "middle": middle.keyword, "last": last.keyword,
        "sign": last.sign, "action": response,
    }
    links = (
        "",
        copy["approach"][approach].format(**fields),
        copy["movement"][movement].format(**fields),
    )
    return {
        "headline": copy["headline"][outlook].format(**fields),
        "cards": [
            {"id": card.id, "reversed": card.reversed, "keyword": entry.keyword, "interpretation": entry.detail + link}
            for card, entry, link in zip(cards, materials, links, strict=True)
        ],
        "summary": copy["summary"][outlook].format(**fields),
        "synthesis": [
            copy["synthesis"][0].format(**fields),
            copy["synthesis"][1][movement].format(**fields),
        ],
        "next_step": copy["next_step"].format(**fields),
    }
