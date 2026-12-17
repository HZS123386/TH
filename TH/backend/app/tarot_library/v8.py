"""Topic-specific copy for full spreads. The position and outlook rules stay unchanged."""

from dataclasses import dataclass, replace

from . import v2, v4, v5, v7
from .v8_content import MEASURED_REASONS, TOPICS, WITHOUT_HERMIT

VERSION = "v8"


def passage(scene, position, face, language, deck, copy):
    i = v5.LANGUAGES.index(language)
    cues = TOPICS[scene].cues
    # The five four-card spreads retain their own final position.
    cue = cues[position] if position < len(cues) else v7.CUES[scene][position]
    template = v5.POSITIONS[scene][position][i] if scene in v5.POSITIONS else copy["cards"][position]
    after = template.split("{detail}")[1].removeprefix("。").strip()
    opening = v7.join(i, cue[i], v7._detail(scene, face, language, deck))
    rest = v7.join(i, v7.IMAGES[face][i], after)
    daily = v2.RULES[scene].domain == "daily"
    keyword = v5.NUANCE.get((scene, face), v5.BEATS[face][int(daily)])[i]
    return keyword, f"{opening}\n\n{rest}"


@dataclass(frozen=True, slots=True)
class Draw(v7.Draw):
    farewell_id: str
    farewell: tuple[str, str]

    def metadata(self, preview):
        rows = super(Draw, self).metadata(preview)
        if not preview:
            rows[0]["assets"]["farewell"] = self.farewell_id
        return rows


def select(scene, cards, timeframes, limit, deck):
    faces = v2.face_ids(cards)
    plan = v2.make_plan(scene, faces)
    reading = v4.explain(plan, deck)
    item = v7.answer(plan, reading, deck)
    topic = TOPICS[scene]
    # The supplied exclusivity example leans toward no new partner, never invert a caution.
    measured = plan.outlook != "positive" and not (scene == "exclusivity_concern" and plan.outlook == "cautious")
    if measured:
        item = replace(item, lead_id=f"topic.{scene}.headline", lead=topic.headline)
        face = faces[reading.position]
        if evidence := MEASURED_REASONS.get((scene, face)):
            item = replace(item, evidence_id=f"topic.{scene}.reason.{face}", evidence=evidence)
    names = tuple(tuple(deck[f // 2]["name"][lang] for lang in v5.LANGUAGES) for f in faces)
    farewell_id, farewell = f"topic.{scene}.farewell", topic.farewell
    if scene == "long_term_fit" and not any(f // 2 == 9 for f in faces):
        farewell_id, farewell = "topic.long_term_fit.without_hermit", WITHOUT_HERMIT

    # Pick the same complete sentences in both languages, leaving the card detail in the body if needed.
    for layout in (("evidence", "moment"), ("evidence",), ("moment",), ()):
        headlines = {}
        for i, lang in enumerate(v5.LANGUAGES):
            window = "" if scene == "love_next_3_months" else timeframes.get(lang)
            prefix = " ".join(window.split()) + ("，" if i else " ") if window else ""
            lead = item.lead[i] + ("。" if i and not measured else "")
            headlines[lang] = prefix + v7.join(i, lead, *(getattr(item, k)[i] for k in layout))
        if max(map(len, headlines.values())) <= limit:
            return Draw((plan,), (reading,), names, (item,), headlines, layout, farewell_id, farewell)
    raise ValueError("tarot_headline_limit")
