"""Offline source/translation pairs. A release is immutable once drafts reference it."""

import hashlib
import json
from functools import lru_cache
from pathlib import Path

from . import v2, v3, v4, v5, v6, v6_1, v7, v8, v8_1, v9, v10, v11, v12, v13
from .v1 import CARDS, RESPONSES, SCENES
from .v1_preview import ANSWERS, BRIEF
from .v1_topics import GENERAL_DETAILS
from .v2_content import CONTEXT, FACES, LEADS, LINKS, STEPS

MANIFEST = Path(__file__).with_name("v2_release.json")
V3_MANIFEST = MANIFEST.with_name("v3_release.json")
V4_MANIFEST = MANIFEST.with_name("v4_release.json")
V5_MANIFEST = MANIFEST.with_name("v5_release.json")
V6_MANIFEST = MANIFEST.with_name("v6_release.json")
CONTEXT_MANIFEST = MANIFEST.with_name("v6_1_release.json")
V7_MANIFEST = MANIFEST.with_name("v7_release.json")
V8_MANIFEST = MANIFEST.with_name("v8_release.json")
V8_1_MANIFEST = MANIFEST.with_name("v8_1_release.json")
V10_MANIFEST = MANIFEST.with_name("v10_release.json")
V11_MANIFEST = MANIFEST.with_name("v11_release.json")
V12_MANIFEST = MANIFEST.with_name("v12_release.json")
V13_MANIFEST = MANIFEST.with_name("v13_release.json")
V9_MANIFEST = MANIFEST.with_name("v9_release.json")


def digest(data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()


def _pair(th, zh):
    if not th or not zh:
        raise ValueError("invalid_tarot_asset")
    source = digest(th)
    return {"th": source, "zh_for_th": digest((source, zh))}


def inventory():
    """Bind each translation to its Thai source, including shared slot templates."""
    assets = {}

    def record(key, th, zh):
        if key in assets:
            raise ValueError("invalid_tarot_asset")
        assets[key] = _pair(th, zh)

    if set(v2.RULES) != BRIEF.keys() | ANSWERS.keys() or len(FACES) != len(CARDS) * 2:
        raise ValueError("incomplete_tarot_rules")
    for key, scene in SCENES.items():
        positions = v2.CLARITY_POSITIONS if key == "overthinking" else scene["positions"]
        for pos, (th, zh) in enumerate(positions, 1):
            record(f"{key}.position.{pos}", (th, scene["copy"]["th"]["cards"][pos - 1]),
                   (zh, scene["copy"]["zh"]["cards"][pos - 1]))
        for section in ("approach", "movement", "summary", "synthesis", "next_step"):
            record(f"{key}.{section}", scene["copy"]["th"][section], scene["copy"]["zh"][section])
        record(f"{key}.analysis", *scene["analysis"])
        record(f"{key}.question", *scene["question"])
    for scene in v2.RULES:
        for i, outcome in enumerate(v2.OUTCOMES):
            lead = LEADS[scene][i] if scene in LEADS else (ANSWERS.get(scene) or BRIEF[scene])[i][::-1]
            record(f"{scene}.{outcome}", *lead)
    for face, (meaning, love, daily) in enumerate(FACES):
        if meaning not in v2.SUPPORT | v2.FRICTION | v2.UNSETTLED:
            raise ValueError("unknown_tarot_meaning")
        record(f"love.{face}", *love)
        record(f"daily.{face}", *daily)
        card, reverse = divmod(face, 2)
        _, _, th, zh = CARDS[card][reverse]
        record(f"card.{card}.{reverse}", th, zh)
        record(f"general.{card}.{reverse}", *GENERAL_DETAILS[card][reverse][::-1])
    for topic, entries in CONTEXT.items():
        for meaning, pair in entries.items():
            if FACES[v2.CONTEXT_FACES[meaning]][0] != meaning:
                raise ValueError("tarot_context_face_mismatch")
            record(f"{topic}.{meaning}", *pair)
    for name, pair in STEPS.items():
        record(f"step.{name}", *pair)
    for name, pair in LINKS.items():
        record(f"link.{name}", *pair)
    for theme in RESPONSES["th"]:
        record(f"action.{theme}", RESPONSES["th"][theme], RESPONSES["zh"][theme])
    raw = json.loads(MANIFEST.with_name("tarot_all.json").read_text(encoding="utf-8"))
    for card in raw["cards"]:
        for orientation in ("upright", "reversed"):
            record(f"preview.{card['card_id']}.{orientation}", card[orientation]["th"], card[orientation]["zh"])
    rules = {"logic": MANIFEST.with_name("v2.py").read_text(encoding="utf-8")}
    rules["faces"] = [(m, CARDS[i // 2][i % 2][1]) for i, (m, _, _) in enumerate(FACES)]
    rules["spread"] = {k: (s["spread"], s.get("general_cards", False)) for k, s in SCENES.items()}
    return {"version": v2.VERSION, "rules": digest(rules), "assets": assets}


def opening_inventory():
    assets = {}
    if v3.OPENINGS.keys() != v2.RULES.keys():
        raise ValueError("incomplete_tarot_openings")
    for scene, groups in v3.OPENINGS.items():
        if len(groups) != 4 or any(len(group) != 3 for group in groups):
            raise ValueError("incomplete_tarot_openings")
        for outcome, variants in zip(v2.OUTCOMES, groups[:3], strict=True):
            for index, pair in enumerate(variants):
                assets[f"{scene}.{outcome}.{index}"] = _pair(*pair)
        for focus, pair in zip(v3.ANGLES, groups[3], strict=True):
            assets[f"{scene}.{focus}"] = _pair(*pair)
    return {"version": v3.VERSION, "base": verified_release(v2.VERSION),
            "rules": digest(V3_MANIFEST.with_name("v3.py").read_text(encoding="utf-8")), "assets": assets}


def guidance_inventory():
    assets = {"brief.comfort": _pair(*v4.BRIEF_COMFORT)}
    if (v4.GUIDES.keys() != v2.RULES.keys() | {"wait_to_talk"} or len(v4.MEANINGS) != 44
            or not v4.DIRECT.keys() <= v2.RULES.keys()):
        raise ValueError("incomplete_tarot_guidance")
    deck = json.loads(MANIFEST.with_name("tarot_all.json").read_text(encoding="utf-8"))["cards"]
    names = {c["card_id"]: c["name"] for c in deck}
    for face, pairs in enumerate(v4.MEANINGS):
        name = names[face // 2]
        title = v4.ORIENTATIONS[face % 2]
        assets[f"title.{face}"] = _pair(name["th"] + title[0], name["zh"] + title[1])
        for domain, pair in zip(("love", "daily"), pairs, strict=True):
            assets[f"why.{domain}.{face}"] = _pair(*pair)
    for (scene, face), pair in v4.CONTEXT.items():
        assets[f"why.{scene}.{face}"] = _pair(*pair)
    for scene, pairs in v4.GUIDES.items():
        for field, pair in zip(v4.GUIDE_FIELDS, pairs, strict=True):
            assets[f"{scene}.{field}"] = _pair(*pair)
    for scene, pairs in v4.DIRECT.items():
        for index, pair in zip(range(3), pairs, strict=True):
            assets[f"direct.{scene}.{index}"] = _pair(*pair)
    return {"version": v4.VERSION, "base": verified_release(v3.VERSION),
            "rules": digest(V4_MANIFEST.with_name("v4.py").read_text(encoding="utf-8")), "assets": assets}


def story_inventory():
    if v5.FOCUS.keys() != v2.RULES.keys() or len(v5.BEATS) != len(CARDS) * 2:
        raise ValueError("incomplete_tarot_story")
    assets = {"invitation": _pair(*v5.INVITATION)}
    if v5.LENSES.keys() != v2.RULES.keys() - SCENES.keys():
        raise ValueError("incomplete_tarot_preview")
    for scene, lenses in v5.LENSES.items():
        for role, pair in zip(("start", "middle", "last"), lenses, strict=True):
            assets[f"lens.{scene}.{role}"] = _pair(*pair)
    for scene, pair in v5.TURN.items():
        assets[f"turn.{scene}"] = _pair(*pair)
    for scene, (focus, signal) in v5.FOCUS.items():
        assets[f"focus.{scene}"] = _pair(*focus)
        assets[f"signal.{scene}"] = _pair(*signal)
    for scene, paragraphs in v5.POSITIONS.items():
        if len(paragraphs) != len(SCENES[scene]["positions"]):
            raise ValueError("incomplete_tarot_positions")
        for index, pair in enumerate(paragraphs, 1):
            assets[f"{scene}.position.{index}"] = _pair(*pair)
    for face, pairs in enumerate(v5.BEATS):
        for domain, pair in zip(("love", "daily"), pairs, strict=True):
            assets[f"beat.{domain}.{face}"] = _pair(*pair)
    for (scene, face), pair in v5.NUANCE.items():
        assets[f"beat.{scene}.{face}"] = _pair(*pair)
    for branch, pair in v5.LINKS.items():
        assets[f"pair.{branch}"] = _pair(*pair)
    return {"version": v5.VERSION, "base": verified_release(v4.VERSION),
            "rules": digest(V5_MANIFEST.with_name("v5.py").read_text(encoding="utf-8")), "assets": assets}


def mira_inventory():
    if v6.VOICES.keys() != SCENES.keys() or len(v6.REFLECTIONS) != len(CARDS):
        raise ValueError("incomplete_mira_readings")
    assets = {f"reflection.{card}": _pair(*pair) for card, pair in enumerate(v6.REFLECTIONS)}
    for scene, voice in v6.VOICES.items():
        for key, pair in voice._asdict().items():
            assets[f"{scene}.{key}"] = _pair(*pair)
    for group, pairs in (("review", v6.REVIEW), ("turn", v6.TURN), ("passage", v6.PASSAGES),
                         ("light", dict(enumerate(v6.LIGHT))), ("sunny", dict(enumerate(v6.SUNNY)))):
        for key, pair in pairs.items():
            assets[f"{group}.{key}"] = _pair(*pair)
    return {"version": v6.VERSION, "base": verified_release(v5.VERSION),
            "rules": digest(V6_MANIFEST.with_name("v6.py").read_text(encoding="utf-8")), "assets": assets}


def context_inventory():
    assets = {}
    for scene, motifs in v6_1.MOTIFS.items():
        if len(motifs) != 2 * len(CARDS):
            raise ValueError("incomplete_contextual_reading")
        for face, pair in enumerate(motifs):
            assets[f"{scene}.face.{face}"] = _pair(*pair)
        for key, pair in v6_1.COPY[scene].items():
            assets[f"{scene}.{key}"] = _pair(*pair)
    return {"version": v6_1.VERSION, "base": verified_release(v6.VERSION),
            "rules": digest(CONTEXT_MANIFEST.with_name("v6_1.py").read_text(encoding="utf-8")), "assets": assets}


def scene_inventory():
    if v7.MOMENTS.keys() != v2.RULES.keys() or len(v7.IMAGES) != 2 * len(CARDS):
        raise ValueError("incomplete_tarot_scenes")
    assets = {f"image.{face}": _pair(*pair) for face, pair in enumerate(v7.IMAGES)}
    if v7.CUES.keys() != SCENES.keys():
        raise ValueError("incomplete_tarot_positions")
    for scene, entries in v7.CUES.items():
        for pos, pair in zip(range(1, len(SCENES[scene]["positions"]) + 1), entries, strict=True):
            assets[f"cue.{scene}.{pos}"] = _pair(*pair)
    for scene, group in v7.MOMENTS.items():
        for outcome, pair in zip(v2.OUTCOMES, group, strict=True):
            assets[f"moment.{scene}.{outcome}"] = _pair(*pair)
    for (scene, outlook), group in v7.ANSWERS.items():
        for n, pair in zip(range(3), group, strict=True):
            assets[f"answer.{scene}.{outlook}.{n}"] = _pair(*pair)
    for face, (lead, moment) in v7.REUNION.items():
        assets[f"reunion.{face}.lead"] = _pair(*lead)
        assets[f"reunion.{face}.moment"] = _pair(*moment)
    for (scene, face), pair in v7.REASONS.items():
        assets[f"reason.{scene}.{face}"] = _pair(*pair)
    return {"version": v7.VERSION, "base": verified_release(v6.VERSION),
            "rules": digest(V7_MANIFEST.with_name("v7.py").read_text(encoding="utf-8")), "assets": assets}


def topic_inventory():
    if v8.TOPICS.keys() != SCENES.keys():
        raise ValueError("incomplete_tarot_topics")
    assets = {"topic.long_term_fit.without_hermit": _pair(*v8.WITHOUT_HERMIT)}
    for (scene, face), pair in v8.MEASURED_REASONS.items():
        assets[f"topic.{scene}.reason.{face}"] = _pair(*pair)
    for scene, topic in v8.TOPICS.items():
        if len(v7.CUES[scene]) != len(SCENES[scene]["positions"]):
            raise ValueError("incomplete_tarot_positions")
        for pos, pair in zip(range(1, 4), topic.cues, strict=True):
            assets[f"topic.{scene}.cue.{pos}"] = _pair(*pair)
        assets[f"topic.{scene}.headline"] = _pair(*topic.headline)
        assets[f"topic.{scene}.farewell"] = _pair(*topic.farewell)
    return {"version": v8.VERSION, "base": verified_release(v7.VERSION),
            "rules": digest(V8_MANIFEST.with_name("v8.py").read_text(encoding="utf-8")), "assets": assets}


def preview_inventory():
    if v8_1.POSITIONS.keys() != SCENES.keys():
        raise ValueError("incomplete_tarot_topics")
    assets = {}
    for scene, entries in v8_1.POSITIONS.items():
        for pos, (cue, observation) in zip(range(1, len(SCENES[scene]["positions"]) + 1), entries, strict=True):
            assets[f"preview.{scene}.{pos}.cue"] = _pair(*cue)
            assets[f"preview.{scene}.{pos}.observation"] = _pair(*observation)
    return {"version": v8_1.VERSION, "base": verified_release(v8.VERSION),
            "rules": digest(V8_1_MANIFEST.with_name("v8_1.py").read_text(encoding="utf-8")), "assets": assets}


def h5_preview_inventory():
    # Bind the shared draw rules, both languages, face groups and conditional variants.
    names = ("long_term_fit_zh", "long_term_fit_th", "positions", "examples", "headlines")
    return {"version": v9.VERSION, "base": verified_release(v2.VERSION),
            "rules": digest(V9_MANIFEST.with_name("v9.py").read_text(encoding="utf-8")),
            "assets": {name: digest(v9._read(name)) for name in names}}


def editorial_inventory():
    faces, topics = v10.FACES, v10.TOPICS
    if len(faces) != 2 * len(CARDS) or set(topics) != set(SCENES):
        raise ValueError("incomplete_tarot_editorial_library")
    if any(len(pair) != 2 or not all(pair) for pair in (*faces, *topics.values())):
        raise ValueError("incomplete_tarot_translations")
    return {"version": v10.VERSION, "base": verified_release(v8_1.VERSION),
            "rules": digest(V10_MANIFEST.with_name("v10.py").read_text(encoding="utf-8")),
            "faces": digest(faces), "topics": digest(topics)}


def narrative_inventory():
    if len(v11.MOTIVES) != 2 * len(CARDS) or any(len(pair) != 2 or not all(pair) for pair in v11.MOTIVES):
        raise ValueError("incomplete_tarot_motives")
    return {"version": v11.VERSION, "base": verified_release(v10.VERSION),
            "rules": digest(V11_MANIFEST.with_name("v11.py").read_text(encoding="utf-8")),
            "motives": digest(v11.MOTIVES), "lenses": digest(v11.LENSES)}


def forecast_inventory():
    if len(v12.TURNS) != 2 * len(CARDS) or not (v12.ANSWERS.keys() == v12.ACTIONS.keys() == SCENES.keys()):
        raise ValueError("incomplete_tarot_forecast_library")
    for answers in v12.ANSWERS.values():
        if len(answers) != len(v2.OUTCOMES) or any(len(pair) != 2 or not all(pair) for pair in answers):
            raise ValueError("incomplete_tarot_answers")
    for scene, actions in v12.ACTIONS.items():
        if len(actions) != len(SCENES[scene]["positions"]) or any(len(pair) != 2 or not all(pair) for pair in actions):
            raise ValueError("incomplete_tarot_actions")
    if any(len(pair) != 2 or not all(pair) for pair in v12.TURNS):
        raise ValueError("incomplete_tarot_turns")
    return {"version": v12.VERSION, "base": verified_release(v11.VERSION),
            "answers": digest(v12.ANSWERS), "turns": digest(v12.TURNS), "actions": digest(v12.ACTIONS),
            "rules": digest(V12_MANIFEST.with_name("v12.py").read_text(encoding="utf-8"))}


def long_inventory():
    if set(v13.MOMENTS) != set(SCENES) or len(v13.LENSES) != 2 * len(CARDS) or not all(v13.LENSES):
        raise ValueError("incomplete_tarot_long_library")
    for scene, moments in v13.MOMENTS.items():
        if len(moments) != len(SCENES[scene]["positions"]) or any(len(p) != 2 or not all(p) for p in moments):
            raise ValueError("incomplete_tarot_long_position")
    return {"version": v13.VERSION, "base": verified_release(v12.VERSION),
            "positions": verified_release(v9.VERSION), "moments": digest(v13.MOMENTS), "lenses": digest(v13.LENSES),
            "rules": digest(V13_MANIFEST.with_name("v13.py").read_text(encoding="utf-8"))}


@lru_cache(maxsize=14)
def verified_release(version=v2.VERSION):
    try:
        if version == v13.VERSION:
            path, build = V13_MANIFEST, long_inventory
        elif version == v12.VERSION:
            path, build = V12_MANIFEST, forecast_inventory
        elif version == v11.VERSION:
            path, build = V11_MANIFEST, narrative_inventory
        elif version == v10.VERSION:
            path, build = V10_MANIFEST, editorial_inventory
        elif version == v9.VERSION:
            path, build = V9_MANIFEST, h5_preview_inventory
        elif version == v8_1.VERSION:
            path, build = V8_1_MANIFEST, preview_inventory
        elif version == v8.VERSION:
            path, build = V8_MANIFEST, topic_inventory
        elif version == v7.VERSION:
            path, build = V7_MANIFEST, scene_inventory
        elif version == v6_1.VERSION:
            path, build = CONTEXT_MANIFEST, context_inventory
        elif version == v6.VERSION:
            path, build = V6_MANIFEST, mira_inventory
        elif version == v5.VERSION:
            path, build = V5_MANIFEST, story_inventory
        elif version == v4.VERSION:
            path, build = V4_MANIFEST, guidance_inventory
        elif version == v3.VERSION:
            path, build = V3_MANIFEST, opening_inventory
        elif version == v2.VERSION:
            path, build = MANIFEST, inventory
        else:
            raise ValueError("unknown_tarot_library_version")
        manifest = json.loads(path.read_text(encoding="utf-8"))
        if manifest != build():
            raise ValueError("tarot_library_version_mismatch")
        return digest(manifest)
    except (OSError, KeyError, TypeError, IndexError, ValueError) as exc:
        raise ValueError("invalid_tarot_library_release") from exc
