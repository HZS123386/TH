"""Local matching and deterministic interpretation for supported Tarot questions."""

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from unicodedata import normalize

from . import v2, v3, v4, v5, v6, v6_1, v7, v8, v8_1, v9, v10, v11, v12, v13
from .catalog import verified_release
from .v1 import CARDS, RESPONSES, SCENES
from .v1_preview import ANSWERS, BRIEF, QUESTION_FOCUS
from .v1_topics import GENERAL_DETAILS
from .v2_content import LINKS, STEPS

CURRENT_VERSION = v8_1.VERSION
PAY_AFTER_VERIFY = (v12.VERSION, v13.VERSION)
NARRATIVE_VERSIONS = (v11.VERSION, *PAY_AFTER_VERIFY)
EDITIONS = {edition.VERSION: edition for edition in (v10, v11, v12, v13)}
EDITORIAL_VERSIONS = tuple(EDITIONS)
H5_PREVIEW_VERSION = CURRENT_VERSION
POSITIONAL_VERSIONS = {engine.VERSION: engine for engine in (v2, v3, v4, v5, v6, v7, v8, v8_1)}
TOPIC_VERSIONS = (v8.VERSION, v8_1.VERSION)
PARAGRAPH_VERSIONS = (v7.VERSION, *TOPIC_VERSIONS)
ROXY_SCENE = "roxy_general"
THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")


def question_key(question):
    text = normalize("NFKC", question).translate(THAI_DIGITS).strip().rstrip("。.!！？?").strip()
    text = re.sub(r"(?:นะ)?(?:ค่ะ|คะ|ครับ)$", "", text).strip()
    return re.sub(r"[\s,，]+", "", text)


def scene_for(version, scene_id):
    if version not in ("v1", v9.VERSION, *EDITORIAL_VERSIONS) and version not in POSITIONAL_VERSIONS:
        raise ValueError("unknown_tarot_library_version")
    if version != "v1" and scene_id == "overthinking":
        return {**SCENES[scene_id], "positions": v2.CLARITY_POSITIONS}
    return SCENES[scene_id]


def release_metadata(version):
    if version == "v1":
        return None
    if version not in (v6_1.VERSION, v9.VERSION, *EDITORIAL_VERSIONS) and version not in POSITIONAL_VERSIONS:
        raise ValueError("unknown_tarot_library_version")
    return {"version": version, "release": verified_release(version)}


PRESETS = {scene["preset"]: key for key, scene in SCENES.items() if scene["preset"]}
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


@lru_cache(maxsize=sum(len(scene["positions"]) for scene in SCENES.values()) * len(CARDS) * 2 * 2)
def material(version, scene_id, position, card_id, reversed_card, language):
    if version == v9.VERSION:
        raise ValueError("tarot_library_requires_full_draw")
    scene = scene_for(version, scene_id)
    direction, theme, th, zh = CARDS[card_id][int(reversed_card)]
    keyword, detail, sign = th if language == "th" else zh
    if scene.get("general_cards"):
        entry = roxy_cards()[card_id]["reversed" if reversed_card else "upright"][language]
        keyword, sign = entry["keyword"], entry["signal"]
        detail = GENERAL_DETAILS[card_id][int(reversed_card)][language == "th"]
    # Each scene and position gives the symbol a different job in the reader's question.
    if version in PARAGRAPH_VERSIONS:
        keyword, text = POSITIONAL_VERSIONS[version].passage(
            scene_id, position, card_id * 2 + int(reversed_card), language,
            roxy_cards(), scene["copy"][language])
    elif version == v6.VERSION:
        keyword, text = v6.passage(scene_id, position, card_id * 2 + int(reversed_card), language,
                                   roxy_cards(), scene["copy"][language])
    elif version == v5.VERSION:
        text = v5.paragraph(scene_id, scene["copy"][language], position, card_id * 2 + int(reversed_card),
                            language, roxy_cards())
    else:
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


def preview_concerns(question):
    # Only whole-question matches qualify for a complete static story. Here we can
    # recognize individual questions without dropping the rest of the user's text.
    concerns = []
    for part in re.split(r"[。！？?!；;\r\n]+|(?<=吗)|(?<=ไหม)|(?<=มั้ย)|(?<=หรือเปล่า)", question):
        text = question_key(part)
        if not text:
            continue
        scene, _ = match(part)
        if scene:
            concerns.append(scene)
        else:
            concerns.extend(hit.lastgroup for hit in QUESTION_FOCUS.finditer(text))
    return tuple(dict.fromkeys(concerns))[:2]


def question_headline(question, language, outlook, movement, sign, timeframe, headline_limit):
    zh = language == "zh"
    separator = "" if zh else " "
    concerns = preview_concerns(question)
    # The three-month scene already states the window in both languages.
    prefix = ""
    if timeframe and "love_next_3_months" not in concerns:
        prefix = " ".join(timeframe.split()) + ("，" if zh else " ")
    space = headline_limit - len(prefix)
    locale = 0 if zh else 1
    direction = {"positive": 0, "conditional": 1, "cautious": 2}[outlook]
    answers = []
    evidence = {}
    for focus in concerns:
        if focus in ANSWERS:
            variants = ANSWERS[focus]
            answers.append(variants[direction][locale])
            evidence[len(answers) - 1] = variants[3][locale]
        else:
            scene = SCENES[focus]
            comparison = scene["spread"] == "two-options"
            if len(concerns) == 1:
                key = movement if comparison else outlook
                headline = scene["copy"][language]["headline"][key].format(sign=sign)
                if len(headline) <= space:
                    return prefix + headline
            index = {"slows": 0, "holds": 1, "opens": 2}[movement] if comparison else direction
            answers.append(BRIEF[focus][index][locale])

    # Budget both answers first. Separate Thai questions so a subject from the
    # first sentence cannot turn the second into a claim about a personal event.
    if answers:
        joiner = "" if zh else "\n"
        remaining = space - len(joiner.join(answers))
        if remaining >= 0:
            for index, detail in evidence.items():
                addition = separator + detail
                if len(addition) <= remaining:
                    answers[index] += addition
                    remaining -= len(addition)
            return prefix + joiner.join(answers)

    if re.search(r"何时|什么时候|多久|เมื่อไร|เมื่อไหร่|อีกนาน", question):
        text = ("可能还要等一阵子，先有个大致的时间，再慢慢定到哪一天。这段时间你可以照常安排自己的生活。" if zh else
                "อาจต้องรออีกสักพัก น่าจะรู้ช่วงเวลาคร่าว ๆ ก่อนแล้วค่อยได้วันที่แน่นอน ระหว่างนี้ใช้ชีวิตตามแผนของคุณได้เลย")
    elif re.search(r"要不要|该不该|应不应该|适不适合|ควร|ดีไหม", question):
        text = (
            ("倾向于先试一次，给自己留下可以调整或退出的余地。", "ลองได้สักครั้งหากยังมีทางปรับหรือถอยได้"),
            ("先别急着答应。等最在意的条件能确认，再决定是否继续。", "อย่าเพิ่งตอบตกลง ลองยืนยันเงื่อนไขสำคัญก่อนตัดสินใจ"),
            ("建议暂缓。如果必须勉强自己才能做到，就先保留原来的安排。", "แนะนำให้รอก่อน ถ้าต้องฝืนมาก ลองเก็บแผนเดิมไว้"),
        )[direction][locale]
    else:
        text = {
            "positive": ("有往期待的方向推进的空间。先试一件能看到结果的小事，再根据实际反馈决定下一步。",
                         "มีโอกาสขยับเข้าใกล้สิ่งที่หวัง ลองทำเรื่องเล็กที่เห็นผลได้ก่อนแล้วใช้ผลจริงตัดสินใจต่อ"),
            "conditional": ("这件事还有转机，只是来得慢一点。最让你犹豫的那一步，可以先小试一下，看看事情会怎么变。",
                            "เรื่องนี้ยังมีโอกาสเปลี่ยนไปในทางที่ดี แต่อาจต้องใช้เวลา ลองเริ่มจากก้าวเล็ก ๆ แล้วดูว่ามีอะไรเปลี่ยนไปบ้าง"),
            "cautious": ("眼下的阻力偏大，先别急着做决定。找出最难落实的条件，看看能否换一种做法。",
                         "ตอนนี้ยังมีอุปสรรคอยู่ ลองดูว่าเงื่อนไขไหนทำได้ยากที่สุดและมีทางปรับไหมก่อนตัดสินใจ"),
        }[outlook][locale]
    return prefix + text


def select_draw(version, scene_id, cards, question="", timeframes=None, limit=160):
    if version == "v1":
        return None
    if version == v6_1.VERSION and scene_id == ROXY_SCENE:
        return v6_1.select(question, cards, timeframes or {}, limit)
    if version == v13.VERSION:
        return v13.select(scene_id, cards, timeframes or {}, limit)
    if version == v9.VERSION:
        if scene_id not in SCENES or len(cards) != len(SCENES[scene_id]["positions"]):
            raise ValueError("tarot_library_card_count")
        return v9.select(scene_id, cards, timeframes or {}, limit)
    if version not in POSITIONAL_VERSIONS:
        raise ValueError("unknown_tarot_library_version")
    if scene_id == ROXY_SCENE:
        scenes = preview_concerns(question)
        if not scenes:
            return None
    else:
        if len(cards) != len(scene_for(version, scene_id)["positions"]):
            raise ValueError("tarot_library_card_count")
        scenes = (scene_id,)
    if version in TOPIC_VERSIONS and scene_id != ROXY_SCENE:
        return POSITIONAL_VERSIONS[version].select(scene_id, cards, timeframes or {}, limit, roxy_cards())
    if version in PARAGRAPH_VERSIONS:
        return v7.select(scenes, cards, timeframes or {}, limit, roxy_cards())
    if version == v6.VERSION and scene_id != ROXY_SCENE:
        return v6.select(scene_id, cards, timeframes or {}, limit, roxy_cards())
    if version in (v5.VERSION, v6.VERSION):
        return v5.select(scenes, cards, timeframes or {}, limit, roxy_cards(), preview=scene_id == ROXY_SCENE)
    if version == v4.VERSION:
        return v4.select(scenes, cards, timeframes or {}, limit, roxy_cards())
    return POSITIONAL_VERSIONS[version].select(scenes, cards, timeframes or {}, limit)


def preview_version():
    # The supplementary topics and mixed questions keep the V7 preview release.
    return v7.VERSION if CURRENT_VERSION in TOPIC_VERSIONS else CURRENT_VERSION


def question_focus(scene_id, question):
    if preview_version() not in (v5.VERSION, v6.VERSION, v7.VERSION):
        return None
    scenes = preview_concerns(question) if scene_id == ROXY_SCENE else (scene_id,)
    return v5.focus(scenes) if scenes else None


def preview_plan(question, spread, *, contextual):
    focus = question_focus(ROXY_SCENE, question)
    if contextual and not focus and preview_version() in (v6.VERSION, v7.VERSION) and spread in ("timeline", "triangle", "universal"):
        context = v6_1.detect(question)
        if context:
            return v6_1.VERSION, context.focus
    return preview_version(), focus


def roxy_opening(cards, language, *, question="", timeframe=None, headline_limit=160, selection=None):
    if isinstance(selection, v7.Draw):
        if selection.plans[0].faces != v2.face_ids(cards):
            raise ValueError("tarot_library_plan_mismatch")
        return v7.opening(selection, cards, language, roxy_cards())
    if isinstance(selection, v6_1.Draw):
        if selection.faces != v2.face_ids(cards):
            raise ValueError("tarot_library_plan_mismatch")
        return {"headline": selection.headlines[language], "cards": [
            {"id": card.id, "reversed": card.reversed, "interpretation": passage}
            for card, passage in zip(cards, selection.passages[language], strict=True)
        ]}
    result = []
    plan = selection.plans[0] if isinstance(selection, v5.Draw) else None
    if plan and plan.faces != v2.face_ids(cards):
        raise ValueError("tarot_library_plan_mismatch")
    for position, card in enumerate(cards):
        material = roxy_cards()[card.id]["reversed" if card.reversed else "upright"][language]
        detail = (v5.preview_paragraph(plan, position, language, roxy_cards())
                  if plan and plan.scene in v5.LENSES else material["detail"])
        result.append({"id": card.id, "reversed": card.reversed, "keyword": material["keyword"],
                       "interpretation": detail})
    if selection is not None:
        headline = selection.headlines[language]
    elif question.strip():
        variants = [CARDS[card.id][int(card.reversed)] for card in cards]
        if len(variants) < 3:
            outlook, movement = "conditional", "holds"
        else:
            outlook, movement, _ = _decision([entry[0] for entry in variants])
        sign = variants[-1][2 if language == "th" else 3][2]
        headline = question_headline(question, language, outlook, movement, sign, timeframe, headline_limit)
    else:
        first, last = result[0]["keyword"], result[-1]["keyword"]
        headline = (
            f"眼下先从「{first}」看这件事的处境。接下来留意「{last}」会怎样影响你可以尝试的做法。"
            if language == "zh" else
            f"ตอนนี้ให้ดูเรื่อง{first} ก้าวต่อไปลองพิจารณา{last}"
        )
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
    return _decision([item.direction for item in materials])


def _decision(directions):
    if len(directions) < 2:
        return None, None, None
    first, middle = directions[:2]
    if first > middle:
        approach = "resistance"
    elif first < middle:
        approach = "recovery"
    else:
        approach = "continuity"
    if len(directions) == 2:
        return None, None, approach
    previous, last = directions[-2:]
    if last > previous:
        movement = "opens"
    elif last < previous:
        movement = "slows"
    else:
        movement = "holds"
    # The outcome leads, with all earlier positions providing context.
    weight = sum(directions[:-1]) + 3 * last
    outlook = "positive" if weight >= 4 else "cautious" if weight <= -4 else "conditional"
    return outlook, movement, approach


def assemble(version, scene_id, cards, materials, language, *, decision=None):
    scene = scene_for(version, scene_id)
    copy = scene["copy"][language]
    first, middle, *extra, last = materials
    if version in POSITIONAL_VERSIONS:
        decision = decision or select_draw(version, scene_id, cards)
        if not isinstance(decision, POSITIONAL_VERSIONS[version].Draw):
            raise ValueError("tarot_library_plan_mismatch")
        plan, = decision.plans
        if plan.scene != scene_id or plan.faces != v2.face_ids(cards):
            raise ValueError("tarot_library_plan_mismatch")
        outlook, movement, approach = plan.outlook, plan.movement, plan.approach
    else:
        outlook, movement, approach = decision or decision_for(materials)
    if version in PARAGRAPH_VERSIONS:
        report = v7.compose(decision, cards, materials, language, guidance=v6)
        if version in TOPIC_VERSIONS:
            report["guidance"]["farewell"] = decision.farewell[v5.LANGUAGES.index(language)]
        return report
    if version == v6.VERSION:
        return v6.compose(decision, cards, materials, language)
    if version == v5.VERSION:
        summary, synthesis, next_step = v5.closing(decision, language)
        return {
            "headline": decision.headlines[language],
            "cards": [
                {"id": card.id, "reversed": card.reversed, "keyword": entry.keyword, "interpretation": entry.detail}
                for card, entry in zip(cards, materials, strict=True)
            ],
            "summary": summary, "synthesis": synthesis, "next_step": next_step,
        }
    if scene["spread"] == "two-options":
        # Compare A and B directly. An equally strong pair does not favour B.
        outlook = movement
    response = RESPONSES[language][last.theme]
    fields = {
        "first": first.keyword, "middle": middle.keyword, "last": last.keyword,
        "third": materials[2].keyword, "sign": last.sign, "action": response,
    }
    links = (
        "",
        copy["approach"][approach].format(**fields),
        *("" for _ in extra),
        copy["movement"][movement].format(**fields),
    )
    synthesis = [copy["synthesis"][0].format(**fields), copy["synthesis"][1][movement].format(**fields)]
    next_step = copy["next_step"].format(**fields)
    if version in POSITIONAL_VERSIONS:
        locale = int(language == "zh")
        headline = decision.headlines[language]
        if scene["spread"] != "two-options":
            transition = v2.TRANSITIONS[movement]
            synthesis[1] = LINKS[transition][locale].format(before=materials[-2].keyword, last=last.keyword)
        if "{action}" not in copy["next_step"]:
            next_step += (" " if not locale else "") + STEPS[plan.step][locale]
    else:
        headline = copy["headline"][outlook].format(**fields)
    return {
        "headline": headline,
        "cards": [
            {"id": card.id, "reversed": card.reversed, "keyword": entry.keyword, "interpretation": entry.detail + link}
            for card, entry, link in zip(cards, materials, links, strict=True)
        ],
        "summary": copy["summary"][outlook].format(**fields),
        "synthesis": synthesis,
        "next_step": next_step,
    }
