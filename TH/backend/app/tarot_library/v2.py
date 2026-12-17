"""Version 2. One position-aware plan per question, independent of display language."""

from dataclasses import dataclass
from functools import lru_cache

from .v1 import CARDS, SCENES
from .v1_preview import ANSWERS, BRIEF
from .v2_content import CONTEXT, FACES, LEADS

VERSION = "v2"
CLARITY_POSITIONS = (
    ("สิ่งที่รู้แน่แล้ว", "已知线索"), ("ที่มาของความกังวล", "担忧来源"), ("สิ่งที่ใช้ตัดสินใจ", "判断依据"),
)


@dataclass(frozen=True, slots=True)
class Rule:
    family: str
    focus: str
    domain: str = "love"


# The first field identifies the comparison to make. The second is the question's
# particular sign of progress, not a positive/negative score for an orientation.
RULES = {
    "love_next_3_months": Rule("trend", "turn"),
    "long_term_fit": Rule("fit", "balance"),
    "busy_or_avoidance": Rule("attitude", "clarity"),
    "sudden_coldness": Rule("cause", "care"),
    "speak_or_wait": Rule("options", "start"),
    "relationship_investment": Rule("fit", "mutual"),
    "pursue_or_pause": Rule("options", "mutual"),
    "sudden_distance": Rule("cause", "pause"),
    "work_fatigue": Rule("cause", "release", "daily"),
    "relationship_issue": Rule("cause", "balance"),
    "reunion_chance": Rule("reunion", "repair"),
    "new_opportunity": Rule("opportunity", "action", "daily"),
    "overthinking": Rule("clarity", "clarity", "daily"),
    "hesitation": Rule("cause", "rethink", "daily"),
    "exclusivity_concern": Rule("attitude", "promise"),
    "crush_interest": Rule("attitude", "mutual"),
    "stay_or_leave": Rule("fit", "care"),
    "resolve_conflict": Rule("action", "repair"),
    "exam_readiness": Rule("trend", "structure", "daily"),
    "career_direction": Rule("trend", "action", "daily"),
    "lost_item": Rule("action", "clarity", "daily"),
    "near_term_outlook": Rule("trend", "hope", "daily"),
    "difficult_situation": Rule("action", "release", "daily"),
    "money_outlook": Rule("trend", "balance", "daily"),
    "contact_again": Rule("trend", "start"),
    "current_feelings": Rule("attitude", "care"),
    "new_love": Rule("trend", "start"),
    "love_outlook": Rule("trend", "mutual"),
    "marriage_prospect": Rule("fit", "promise"),
    "love_feelings": Rule("attitude", "care"),
    "marriage_timing": Rule("trend", "promise"),
    "admission": Rule("trend", "turn", "daily"),
    "job_search": Rule("trend", "start", "daily"),
    "promotion": Rule("trend", "action", "daily"),
    "change_job": Rule("action", "change", "daily"),
    "relationship_trend": Rule("trend", "mutual"),
    "wait": Rule("action", "balance"),
    "initiate": Rule("action", "start"),
    "love_timing": Rule("trend", "turn"),
    "studies": Rule("trend", "structure", "daily"),
    "travel": Rule("trend", "balance", "daily"),
}

SUPPORT = frozenset("start care structure promise mutual action turn clarity balance release repair hope".split())
FRICTION = frozenset("haste drain control divide withdraw repeat imbalance stall break".split())
UNSETTLED = frozenset("doubt guard rethink change pause unfinished".split())
BONDS = frozenset("care mutual promise balance repair".split())
PROOF = frozenset("clarity promise action structure".split())
OUTCOMES = ("positive", "conditional", "cautious")
OPTIONS = ("slows", "holds", "opens")
TRANSITIONS = {"opens": "recovery", "holds": "continuity", "slows": "resistance"}
CONTEXTS = {
    "new_love": "meeting", "love_timing": "meeting", "love_outlook": "meeting",
    "marriage_prospect": "marriage", "marriage_timing": "marriage",
    "exam_readiness": "study", "studies": "study", "admission": "admission",
    "career_direction": "work", "job_search": "work", "promotion": "work", "change_job": "work",
    "money_outlook": "money", "travel": "travel", "lost_item": "lost",
}
# A contextual line belongs to a particular card face. Other cards can share its
# broad meaning without inheriting the same observation (e.g. Priestess vs Hermit).
CONTEXT_FACES = {
    "pause": 18, "start": 0, "turn": 20, "balance": 28, "action": 14, "care": 6, "repair": 40,
    "change": 26, "withdraw": 19, "doubt": 36, "clarity": 22, "promise": 10,
}


def _transition(before, after):
    if after in SUPPORT and before not in SUPPORT:
        return "recovery"
    if after in FRICTION and before not in FRICTION:
        return "resistance"
    if after in UNSETTLED:
        if before in FRICTION:
            return "recovery"
        if before in SUPPORT:
            return "resistance"
    return "continuity"


def _choice(a, b):
    # Options occupy separate positions. A pause supports waiting, not sending another message.
    if a in SUPPORT and b in FRICTION:
        return "positive"
    if b in SUPPORT and a in FRICTION:
        return "cautious"
    if b == "pause" and a not in SUPPORT:
        return "cautious"
    if a == "pause" and b not in FRICTION:
        return "cautious"
    if a in SUPPORT and b in UNSETTLED - {"pause"}:
        return "positive"
    if b in SUPPORT and a in UNSETTLED:
        return "cautious"
    return "conditional"


def _outcome(rule, meanings):
    first, last = meanings[0], meanings[-1]
    middle = meanings[1] if len(meanings) > 2 else first
    before = meanings[-2] if len(meanings) > 1 else first
    family = rule.family
    if family == "options" and len(meanings) >= 3:
        return _choice(middle, last)
    if family == "clarity":
        if last in PROOF or (middle == "doubt" and last == "rethink"):
            return "positive"
        if last in {"doubt", "repeat", "stall", "drain"} or middle in FRICTION and last not in SUPPORT:
            return "cautious"
        return "conditional"
    if family == "reunion":
        # 2 is readiness to talk, 3 is what might separate them again, 4 is a fresh opening.
        if last in FRICTION and (before not in SUPPORT or middle in FRICTION):
            return "cautious"
        if before in FRICTION or middle in {"withdraw", "control", "break"}:
            return "conditional"
        if last in BONDS | {"start", "hope", "turn"} and (middle in SUPPORT or before == "repair"):
            return "positive"
        return "conditional"
    if family == "fit":
        if last in FRICTION or (middle in {"control", "imbalance"} and last not in BONDS):
            return "cautious"
        if last in BONDS | {"structure"} and (middle in SUPPORT or first == rule.focus):
            return "positive"
        return "conditional"
    if family == "attitude":
        # The observed response and follow-through matter more than an inferred private state.
        if middle in FRICTION and last not in SUPPORT or last in FRICTION and middle not in SUPPORT:
            return "cautious"
        if middle in BONDS | PROOF and last in SUPPORT or middle == rule.focus and last not in FRICTION:
            return "positive"
        return "conditional"
    if family == "cause":
        if middle in FRICTION and last not in SUPPORT or last in FRICTION and first in FRICTION:
            return "cautious"
        if middle == rule.focus or (last in SUPPORT and middle not in FRICTION):
            return "positive"
        return "conditional"
    if family == "opportunity":
        # The universal spread asks about the attraction, the cost, and a reversible first step.
        if middle in FRICTION and last not in PROOF or last in {"control", "stall", "break"}:
            return "cautious"
        if first in SUPPORT and last in SUPPORT and middle not in FRICTION:
            return "positive"
        return "conditional"
    if last in FRICTION and (before not in SUPPORT or last in {"control", "break", "drain"}):
        return "cautious"
    if last == rule.focus and before not in FRICTION:
        return "positive"
    if last in SUPPORT and (before in SUPPORT or (first == rule.focus and before not in FRICTION)):
        return "positive"
    return "conditional"


@dataclass(frozen=True, slots=True)
class Plan:
    scene: str
    faces: tuple[int, ...]
    outlook: str
    movement: str
    approach: str
    anchor: int
    step: str

    @property
    def lead(self):
        index = OUTCOMES.index(self.outlook)
        if self.scene in LEADS:
            return LEADS[self.scene][index]
        zh, th = (ANSWERS.get(self.scene) or BRIEF[self.scene])[index]
        return th, zh

    @property
    def observation(self):
        domain = RULES[self.scene].domain
        face = self.faces[self.anchor]
        meaning, love, daily = FACES[face]
        context = CONTEXTS.get(self.scene)
        if context and meaning in CONTEXT[context] and face == CONTEXT_FACES[meaning]:
            return f"{context}.{meaning}", CONTEXT[context][meaning]
        return f"{domain}.{face}", love if domain == "love" else daily

    def metadata(self, *, preview=False, detail=True):
        rule = RULES[self.scene]
        count = len(self.faces)
        positions = list(range(1, count + 1))
        evidence = {"headline": positions}
        assets = {"lead": f"{self.scene}.{self.outlook}"}
        if detail:
            assets["sign"] = self.observation[0]
            evidence["sign"] = [self.anchor + 1]
        if not preview:
            evidence.update(summary=positions, synthesis=positions, approach=[1, 2],
                            movement=[count - 1, count], next_step=positions)
            scene = SCENES[self.scene]
            summary = self.movement if rule.family == "options" else self.outlook
            step = "step." + self.step
            if "{action}" in scene["copy"]["th"]["next_step"]:
                step = "action." + CARDS[self.faces[-1] // 2][self.faces[-1] % 2][1]
            assets.update(approach=f"{self.scene}.approach", movement=f"{self.scene}.movement", step=step,
                          summary=f"{self.scene}.summary", synthesis=f"{self.scene}.synthesis",
                          next_step=f"{self.scene}.next_step")
            assets["variants"] = {"approach": self.approach, "movement": self.movement, "summary": summary}
            if rule.family != "options":
                assets["link"] = "link." + TRANSITIONS[self.movement]
        return {"scene": self.scene, "rule": rule.family, "outlook": self.outlook,
                "slots": [f"{self.scene if not preview else 'general'}.{i}.{face // 2}.{face % 2}"
                          for i, face in enumerate(self.faces, 1)],
                "assets": assets, "positions": evidence}


def make_plan(scene, faces):
    rule = RULES[scene]
    meanings = tuple(FACES[face][0] for face in faces)
    outcome, movement, approach, anchor, step = _resolve(rule, meanings)
    return Plan(scene, faces, outcome, movement, approach, anchor, step)


@lru_cache(maxsize=8192)
def _resolve(rule, meanings):
    last = meanings[-1]
    outlook = _outcome(rule, meanings)
    anchor = len(meanings) - 1
    movement = "holds"
    approach = "continuity"
    if len(meanings) >= 3:
        approach = _transition(*meanings[:2])
        movement = {"recovery": "opens", "continuity": "holds", "resistance": "slows"}[
            _transition(*meanings[-2:])]
        if rule.family == "options":
            movement = OPTIONS[OUTCOMES.index(outlook)]
            anchor = 0 if outlook == "conditional" else 1 if outlook == "positive" else 2
        elif rule.family in {"cause", "attitude"}:
            anchor = 1
        elif rule.family == "clarity" and outlook == "cautious":
            anchor = 1

    if rule.family == "options" and outlook != "positive":
        step = "wait"
    elif rule.domain == "daily":
        step = "check" if last in UNSETTLED | {"clarity", "repeat"} else "small"
    elif outlook == "cautious" or last in {"control", "drain", "withdraw"}:
        step = "limit"
    elif last in {"pause", "guard", "rethink", "doubt"}:
        step = "pace"
    else:
        step = "listen" if last in BONDS else "try"
    return outlook, movement, approach, anchor, step


def face_ids(cards):
    if not cards or len({card.id for card in cards}) != len(cards) or any(not 0 <= card.id < 22 for card in cards):
        raise ValueError("invalid_tarot_library_draw")
    return tuple(card.id * 2 + int(card.reversed) for card in cards)


def openings(plans, timeframes, limit=160):
    """Select the same detail in both languages, always budgeting both direct answers first."""
    result, expanded = {}, {}
    detail = plans[0].observation[1]
    for locale, language in enumerate(("th", "zh")):
        prefix = timeframes.get(language)
        if not prefix or any(plan.scene == "love_next_3_months" for plan in plans):
            prefix = ""
        else:
            prefix = " ".join(prefix.split()) + ("，" if language == "zh" else " ")
        joiner = "\n" if language == "th" else ""
        answers = [plan.lead[locale] for plan in plans]
        result[language] = prefix + joiner.join(answers)
        answers[0] += (" " if language == "th" else "") + detail[locale]
        expanded[language] = prefix + joiner.join(answers)
    if max(map(len, result.values())) > limit:
        raise ValueError("library_lead_too_long")
    if max(map(len, expanded.values())) <= limit:
        return expanded, True
    return result, False


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple[Plan, ...]
    headlines: dict[str, str]
    detail: bool

    def metadata(self, preview):
        return [p.metadata(preview=preview, detail=self.detail and index == 0)
                for index, p in enumerate(self.plans)]


def select(scenes, cards, timeframes, limit=160):
    faces = face_ids(cards)
    plans = tuple(make_plan(scene, faces) for scene in scenes)
    texts, detail = openings(plans, timeframes, limit)
    return Draw(plans, texts, detail)
