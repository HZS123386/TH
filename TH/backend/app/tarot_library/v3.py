"""V3 keeps the established spread decisions and varies the opening in both languages."""

from dataclasses import dataclass

from . import v2
from .v3_content import OPENINGS

VERSION = "v3"

# The anchor determines the subject of the sentence. The preceding position
# selects equivalent wording without changing the direction of the answer.
ANGLES = ("reflection", "initiative", "everyday")
REFLECTION = frozenset("doubt pause withdraw guard rethink stall unfinished drain haste".split())
INITIATIVE = frozenset("start turn action change repair clarity break release".split())


def angle(face):
    meaning = v2.FACES[face][0]
    if meaning in REFLECTION:
        return 0
    if meaning in INITIATIVE:
        return 1
    return 2


def wording(plan):
    focus = angle(plan.faces[plan.anchor])
    previous = angle(plan.faces[plan.anchor - 1])
    return (focus + previous) % 3, focus


def answer(plan):
    variant, _ = wording(plan)
    return OPENINGS[plan.scene][v2.OUTCOMES.index(plan.outlook)][variant]


def support(plan):
    return OPENINGS[plan.scene][3][wording(plan)[1]]


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple[v2.Plan, ...]
    headlines: dict[str, str]
    detail: bool
    supported: int

    def metadata(self, preview):
        result = []
        for i, plan in enumerate(self.plans):
            data = plan.metadata(preview=preview, detail=self.detail and i == 0)
            variant, focus = wording(plan)
            data["assets"]["lead"] = f"{plan.scene}.{plan.outlook}.{variant}"
            if i < self.supported:
                data["assets"]["support"] = f"{plan.scene}.{ANGLES[focus]}"
                data["positions"]["support"] = [plan.anchor + 1]
            result.append(data)
        return result


def select(scenes, cards, timeframes, limit):
    faces = v2.face_ids(cards)
    plans = tuple(v2.make_plan(scene, faces) for scene in scenes)
    starts = tuple(answer(p) for p in plans)
    reasons = tuple(support(p) for p in plans)
    sign = plans[0].observation[1]
    # For two questions keep both direct answers, dropping only whole optional
    # clauses in both languages together. Never trim the Thai translation to fit.
    layouts = ((True, 1), (False, 2), (True, 0), (False, 1), (False, 0))
    for detail, supported in layouts:
        if supported > len(plans):
            continue
        texts = {}
        for locale, language in enumerate(("th", "zh")):
            prefix = timeframes.get(language)
            if prefix and "love_next_3_months" not in scenes:
                prefix = " ".join(prefix.split()) + ("，" if locale else " ")
            else:
                prefix = ""
            parts = []
            for i, start in enumerate(starts):
                part = start[locale]
                if i < supported:
                    part += ("，" if locale else " ") + reasons[i][locale]
                elif locale:
                    part += "。"
                if detail and i == 0:
                    part += ("" if locale else " ") + sign[locale]
                parts.append(part)
            texts[language] = prefix + ("" if locale else "\n").join(parts)
        if max(map(len, texts.values())) <= limit:
            return Draw(plans, texts, detail, supported)
    raise ValueError("library_lead_too_long")
