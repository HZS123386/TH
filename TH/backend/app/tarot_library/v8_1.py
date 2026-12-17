"""V8.1 gives each full-spread position a longer, question-specific public paragraph."""

from . import v2, v5, v7, v8
from .v8 import Draw, select  # Same plan, headline, evidence and closing as V8.
from .v8_1_content import POSITIONS

VERSION = "v8.1"


def passage(scene, position, face, language, deck, copy):
    i = v5.LANGUAGES.index(language)
    template = v5.POSITIONS[scene][position][i] if scene in v5.POSITIONS else copy["cards"][position]
    after = template.split("{detail}")[1].removeprefix("。").strip()
    rest = v7.join(i, v7.IMAGES[face][i], after)
    cue, observation = POSITIONS[scene][position]
    detail = v7._detail(scene, face, language, deck)
    # Keep whole sentences and leave at least half of the static reading after the preview.
    limit = min(210, len(rest) + 2, 420 - len(rest) - 2)
    opening = v7.join(i, cue[i], detail, observation[i])
    if scene not in {"busy_or_avoidance", "long_term_fit", "overthinking"}:
        cues = v8.TOPICS[scene].cues
        original = cues[position] if position < len(cues) else v7.CUES[scene][position]
        expanded = v7.join(i, original[i], detail, observation[i])
        if len(opening) < len(expanded) <= limit:
            opening = expanded
    if len(opening) > limit:
        raise ValueError("tarot_public_card_limit")
    daily = v2.RULES[scene].domain == "daily"
    keyword = v5.NUANCE.get((scene, face), v5.BEATS[face][int(daily)])[i]
    return keyword, f"{opening}\n\n{rest}"
