"""Connect the main card to the reader's question before giving a concrete next step."""

from dataclasses import dataclass, replace

from . import v2, v3
from .v4_content import CONTEXT, DIRECT, GUIDES, MEANINGS

VERSION = "v4"
ORIENTATIONS = (("ตั้งตรง", "正位"), ("กลับหัว", "逆位"))
GUIDE_FIELDS = ("benefit", "obstacle", "comfort", "act", "ease")
BRIEF_COMFORT = ("พักได้นะ", "你可以缓一缓。")


def _helps(scene, face):
    meaning = v2.FACES[face][0]
    if face == 18 and scene in {"exam_readiness", "studies", "lost_item", "career_direction", "money_outlook", "hesitation"}:
        return True
    if scene in {"change_job", "career_direction", "new_opportunity"} and meaning == "change":
        return True
    if scene == "overthinking" and meaning == "rethink":
        return True
    if scene == "wait_to_talk" and meaning in {"pause", "rethink"}:
        return True
    return meaning in v2.SUPPORT


def evidence(plan):
    """The two options are separate paths. Read the card for the path being discussed."""
    scene, faces, pos = plan.scene, plan.faces, plan.anchor
    if v2.RULES[scene].family == "options" and len(faces) >= 3:
        if plan.outlook == "cautious" or (scene == "pursue_or_pause" and plan.outlook == "conditional"):
            if _helps("wait_to_talk", faces[2]):
                return 2, "wait_to_talk"
        return 1, scene
    # If the deciding obstacle or support is elsewhere, cite that actual card.
    if plan.outlook != "conditional":
        want_help = plan.outlook == "positive"
        if _helps(scene, faces[pos]) != want_help:
            for index in range(len(faces) - 1, -1, -1):
                if _helps(scene, faces[index]) == want_help:
                    return index, scene
    return pos, scene


def _variants(plan, helps):
    scene, outlook = plan.scene, plan.outlook
    if outlook == "conditional":
        if scene == "exclusivity_concern" or (not helps and scene in DIRECT):
            return f"direct.{scene}", DIRECT[scene]
        if scene in {"busy_or_avoidance", "love_feelings", "current_feelings"}:
            outlook = "positive"
    return f"{scene}.{outlook}", v3.OPENINGS[scene][v2.OUTCOMES.index(outlook)]


@dataclass(frozen=True, slots=True)
class Reading:
    position: int
    helps: bool
    lead: tuple
    card: tuple
    meaning: tuple
    impact: tuple
    comfort: tuple
    action: tuple
    ids: dict


def explain(plan, deck):
    pos, guide = evidence(plan)
    face = plan.faces[pos]
    card, reverse = divmod(face, 2)
    helps = _helps(guide, face)
    prefix, versions = _variants(plan, helps)
    index = v3.wording(plan)[0]
    lead_id, lead = f"{prefix}.{index}", versions[index]
    name = deck[card]["name"]
    title = tuple(name[lang] + ORIENTATIONS[reverse][i] for i, lang in enumerate(("th", "zh")))
    domain = v2.RULES[plan.scene].domain
    if (plan.scene, face) in CONTEXT:
        meaning = CONTEXT[plan.scene, face]
        source = plan.scene
    else:
        meaning = MEANINGS[face][int(domain == "daily")]
        source = domain
    parts = GUIDES[guide]
    effect, step = (0, 3) if helps else (1, 4)
    ids = {"lead": lead_id, "card": f"title.{face}", "meaning": f"why.{source}.{face}",
           "impact": f"{guide}.{GUIDE_FIELDS[effect]}", "action": f"{guide}.{GUIDE_FIELDS[step]}"}
    if not helps:
        ids["comfort"] = f"{guide}.comfort"
    return Reading(pos, helps, lead, title, meaning, parts[effect], parts[2], parts[step], ids)


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple[v2.Plan, ...]
    readings: tuple[Reading, ...]
    headlines: dict[str, str]
    included: tuple[tuple[str, ...], ...]

    def metadata(self, preview):
        result = []
        for plan, reading, fields in zip(self.plans, self.readings, self.included, strict=True):
            data = plan.metadata(preview=preview, detail=False)
            data["assets"].update({key: reading.ids[key] for key in fields})
            if "card" in fields:
                data["positions"]["impact"] = [reading.position + 1]
                data["helps"] = reading.helps
            result.append(data)
        return result


def _parts(reading, level):
    fields = ["lead"]
    if level >= 2:
        fields.extend(("card", "meaning"))
    if level >= 3:
        fields.append("impact")
    if level >= 1:
        if not reading.helps:
            fields.append("comfort")
        fields.append("action")
    return tuple(fields)


def _render(reading, fields, locale):
    if locale == 0:
        words = [getattr(reading, key)[0] for key in fields]
        if "meaning" in fields and "impact" not in fields:
            words[fields.index("meaning")] = ("ดีที่" if reading.helps else "ติดที่") + reading.meaning[0]
        return " ".join(words)
    text = reading.lead[1] + "。"
    if "card" in fields:
        text += reading.card[1] + reading.meaning[1]
        if "impact" in fields:
            text += "，" + reading.impact[1]
        else:
            text += "，这对你有利。" if reading.helps else "，这对你不利。"
    if "comfort" in fields:
        text += reading.comfort[1]
    if "action" in fields:
        text += reading.action[1]
    return text


def _shorter(plan, reading, locale, *, brief=False):
    prefix, variants = _variants(plan, reading.helps)
    index = min(range(len(variants)), key=lambda i: len(variants[i][locale]))
    ids = {**reading.ids, "lead": f"{prefix}.{index}"}
    if brief and not reading.helps and len(BRIEF_COMFORT[locale]) < len(reading.comfort[locale]):
        ids["comfort"] = "brief.comfort"
        return replace(reading, lead=variants[index], ids=ids, comfort=BRIEF_COMFORT)
    return replace(reading, lead=variants[index], ids=ids)


def select(scenes, cards, timeframes, limit, deck):
    faces = v2.face_ids(cards)
    plans = tuple(v2.make_plan(scene, faces) for scene in scenes)
    readings = tuple(explain(plan, deck) for plan in plans)
    # Keep both answers. Only trade complete clauses for space, identically in both languages.
    layouts = ((3,), (2,)) if len(plans) == 1 else ((3, 3), (3, 0), (2, 0), (1, 0), (0, 0))
    prefixes = {}
    for lang in ("th", "zh"):
        prefix = "" if "love_next_3_months" in scenes else timeframes.get(lang)
        prefixes[lang] = " ".join(prefix.split()) + ("，" if lang == "zh" else " ") if prefix else ""
    for levels in layouts:
        fields = tuple(_parts(r, level) for r, level in zip(readings, levels, strict=True))
        choices = readings
        for attempt in range(2):
            texts = {}
            for locale, language in enumerate(("th", "zh")):
                sentences = [_render(r, keys, locale) for r, keys in zip(choices, fields, strict=True)]
                texts[language] = prefixes[language] + ("" if locale else "\n").join(sentences)
            if max(map(len, texts.values())) <= limit:
                return Draw(plans, choices, texts, fields)
            if attempt == 0:
                locale = int(len(texts["zh"]) > len(texts["th"]))
                choices = tuple(_shorter(p, r, locale, brief=levels[0] == 2)
                                for p, r in zip(plans, readings, strict=True))
                if choices == readings:
                    break
    raise ValueError("library_lead_too_long")
