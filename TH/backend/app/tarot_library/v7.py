"""V7. Select the answer, evidence and everyday example once for both languages."""

from dataclasses import dataclass

from . import v2, v3, v4, v5
from .v7_content import ANSWERS, CUES, IMAGES, MOMENTS, REASONS, REUNION

VERSION = "v7"


def join(i, *parts):
    return ("" if i else " ").join(p for p in parts if p)


def _detail(scene, face, language, deck):
    i = v5.LANGUAGES.index(language)
    card, reverse = divmod(face, 2)
    title = deck[card]["name"][language] + v4.ORIENTATIONS[reverse][i]
    reason = v5._meaning(scene, face)[i]
    return f"{title}{reason}。" if i else f"ไพ่{title}บอกว่า{reason}"


def passage(scene, position, face, language, deck, copy):
    i = v5.LANGUAGES.index(language)
    template = v5.POSITIONS[scene][position][i] if scene in v5.POSITIONS else copy["cards"][position]
    after = template.split("{detail}")[1]
    opening = join(i, CUES[scene][position][i], _detail(scene, face, language, deck))
    rest = join(i, IMAGES[face][i], after.removeprefix("。").strip())
    daily = v2.RULES[scene].domain == "daily"
    keyword = v5.NUANCE.get((scene, face), v5.BEATS[face][int(daily)])[i]
    return keyword, f"{opening}\n\n{rest}"


@dataclass(frozen=True, slots=True)
class Answer:
    lead_id: str
    lead: tuple
    moment_id: str
    moment: tuple
    evidence_id: str
    evidence: tuple


def clue(plan, face):
    key = plan.scene, face
    if key in v4.CONTEXT and key not in v5.NUANCE:
        th, zh = v4.CONTEXT[key]
        for prefix in ("代表", "提醒你", "提示", "指向", "暗示", "表示", "象征"):
            if zh.startswith(prefix):
                zh = zh.removeprefix(prefix)
                break
        return f"why.{plan.scene}.{face}", (th, zh)
    return v5._beat(plan, face)


def answer(plan, reading, deck, *, brief=False):
    scene, outlook = plan.scene, plan.outlook
    face = plan.faces[reading.position]
    branch = v2.OUTCOMES.index(outlook)
    moment_id, moment = f"moment.{scene}.{outlook}", MOMENTS[scene][branch]
    if scene == "reunion_chance" and outlook == "conditional" and plan.faces[-1] in REUNION and not brief:
        lead, moment = REUNION[face]
        lead_id, moment_id = f"reunion.{face}.lead", f"reunion.{face}.moment"
    else:
        if (scene, outlook) in ANSWERS and not (scene == "busy_or_avoidance" and reading.helps):
            group, variants = f"answer.{scene}.{outlook}", ANSWERS[scene, outlook]
        elif scene == "reunion_chance":
            group, variants = f"{scene}.{outlook}", v3.OPENINGS[scene][branch]
        else:
            group, variants = v4._variants(plan, reading.helps)
        index = min(range(3), key=lambda n: len(variants[n][0])) if brief else v3.wording(plan)[0]
        lead_id, lead = f"{group}.{index}", variants[index]
    name = deck[face // 2]["name"]
    evidence_id, beat = clue(plan, face)
    if (scene, face) in REASONS:
        evidence_id, evidence = f"reason.{scene}.{face}", REASONS[scene, face]
    else:
        label = name['zh'] + v4.ORIENTATIONS[face % 2][1]
        phrase = ("抽到{card}，", "{card}提醒你，", "从{card}来看，")[v3.angle(face)]
        evidence = (f"ไพ่{name['th']}{v4.ORIENTATIONS[face % 2][0]}ชี้ว่า{beat[0]}",
                    phrase.format(card=label) + beat[1] + "。")
    return Answer(lead_id, lead, moment_id, moment, evidence_id, evidence)


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple
    readings: tuple
    names: tuple
    answers: tuple
    headlines: dict
    layout: tuple

    def metadata(self, preview):
        rows = []
        for j, (plan, reading, item) in enumerate(zip(self.plans, self.readings, self.answers, strict=True)):
            row = plan.metadata(preview=True, detail=False)
            row["assets"]["lead"] = item.lead_id
            if not preview or j == len(self.plans) - 1:
                row["assets"]["action"] = action(plan, reading)[0]
            if j == 0 and "moment" in self.layout:
                row["assets"]["moment"] = item.moment_id
            if j == 0 and "evidence" in self.layout:
                row["positions"]["evidence"] = [reading.position + 1]
                row["assets"]["evidence"] = item.evidence_id
            row["slots"] = [f"{plan.scene}.{p}.{f // 2}.{f % 2}" for p, f in enumerate(plan.faces, 1)
                            if not preview or _subject(p - 1, len(plan.faces), len(self.plans)) == j]
            if not preview:
                positions = list(range(1, len(plan.faces) + 1))
                row["positions"].update(summary=positions, synthesis=positions, next_step=[reading.position + 1])
                row["assets"].update(beats=[clue(plan, f)[0] for f in plan.faces],
                                     signal=f"signal.{plan.scene}",
                                     impact=reading.ids["impact"])
            rows.append(row)
        return rows


def action(plan, reading):
    # In a comparison, a supportive card on the waiting side is a reason to wait.
    if plan.scene in {"initiate", "speak_or_wait", "pursue_or_pause"}:
        act = plan.outlook == "positive" or (plan.outlook == "conditional" and plan.scene != "pursue_or_pause")
        return (f"{plan.scene}.act" if act else f"{plan.scene}.ease", v4.GUIDES[plan.scene][3 if act else 4])
    return reading.ids["action"], reading.action


def select(scenes, cards, timeframes, limit, deck):
    faces = v2.face_ids(cards)
    plans = tuple(v2.make_plan(k, faces) for k in scenes)
    readings = tuple(v4.explain(p, deck) for p in plans)
    names = tuple(tuple(deck[f // 2]["name"][lang] for lang in v5.LANGUAGES) for f in faces)
    dual = len(scenes) == 2
    layouts = (("evidence",), ()) if dual else (("evidence", "moment"), ("moment",), ("evidence",), ())
    # Never cut a Thai sentence or give up the second answer to fit an example.
    for brief in (False, True):
        choices = tuple(answer(p, r, deck, brief=brief) for p, r in zip(plans, readings, strict=True))
        for layout in layouts:
            if choices[0].lead_id.startswith("reunion.") and "evidence" in layout:
                continue
            if not dual and not layout and not brief:
                continue
            headlines = {}
            for i, lang in enumerate(v5.LANGUAGES):
                window = "" if "love_next_3_months" in scenes else timeframes.get(lang)
                prefix = " ".join(window.split()) + ("，" if i else " ") if window else ""
                first = choices[0]
                lead = first.lead[i] + ("。" if i else "")
                line = join(i, lead, *(getattr(first, k)[i] for k in layout))
                if dual:
                    line += ("\n" if not i else "") + choices[1].lead[i] + ("。" if i else "")
                headlines[lang] = prefix + line
            if max(map(len, headlines.values())) <= limit:
                return Draw(plans, readings, names, choices, headlines, layout)
    raise ValueError("tarot_headline_limit")


def _subject(position, count, subjects):
    return int(subjects == 2 and position >= (count + 1) // 2)


def opening(draw, cards, language, deck):
    i = v5.LANGUAGES.index(language)
    results = []
    for pos, card in enumerate(cards):
        index = _subject(pos, len(cards), len(draw.plans))
        plan, reading = draw.plans[index], draw.readings[index]
        face, scene = plan.faces[pos], plan.scene
        role = 0 if pos == 0 else 2 if pos == len(cards) - 1 else 1
        detail = _detail(scene, face, language, deck)
        if scene in v5.LENSES:
            lens = v5.LENSES[scene][role][i]
            if not i and scene == "initiate" and role == 2:
                lens = "ถ้าคุณเลือกทักไป"
            detail = join(i, lens + ("，" if i else ""), detail)
        if role == 0:
            example = v4.GUIDES[scene][0 if v4._helps(scene, face) else 1][i]
        elif role == 2:
            example = join(i, reading.comfort[i] if not reading.helps else "", action(plan, reading)[1][i])
        elif pos == 1:
            example = v5.FOCUS[scene][1][i]
        else:
            example = v3.OPENINGS[scene][3][v3.angle(face)][i]
        results.append({"id": card.id, "reversed": card.reversed, "interpretation": join(i, detail, example)})
    return {"headline": draw.headlines[language], "cards": results}


def compose(draw, cards, materials, language, *, guidance=None):
    i = v5.LANGUAGES.index(language)
    plan, = draw.plans
    reading, = draw.readings
    scene = plan.scene
    beats = tuple(clue(plan, f)[1] for f in plan.faces)
    story = v5._story(plan, draw.names, beats, i, named=False, key=reading.position)
    cautious = not reading.helps or plan.outlook == "cautious"
    signal = v5.FOCUS[scene][1][i]
    result = {
        "headline": draw.headlines[language],
        "cards": [{"id": c.id, "reversed": c.reversed, "keyword": m.keyword, "interpretation": m.detail}
                  for c, m in zip(cards, materials, strict=True)],
        "summary": story,
        "synthesis": [signal if guidance is not None else join(i, reading.impact[i], signal)],
        "next_step": join(i, reading.comfort[i] if cautious else "", action(plan, reading)[1][i]),
    }
    if guidance is not None:
        if scene == guidance.LOVE and plan.faces[-2:] == (guidance.MOON_REVERSED, guidance.SUN):
            result["summary"] = guidance.LIGHT[int(plan.faces[0] == guidance.HERMIT)][i]
            result["synthesis"].append(guidance.SUNNY[1][i])
        voice = guidance.VOICES[scene]
        angles = v3.OPENINGS[scene][3]
        rehearsal = voice.rehearsal[i]
        if cautious and v2.RULES[scene].domain == "love" and scene not in {"reunion_chance", "speak_or_wait"}:
            rehearsal = join(i, "先把想说的话留给自己，等双方都愿意聊了再开口。" if i else
                             "ลองเก็บคำพูดนี้ไว้ก่อน ค่อยพูดเมื่อทั้งสองฝ่ายพร้อมฟัง", rehearsal)
        prompt = "记下这件事发生时你最先注意到的细节。" if i else "จดรายละเอียดแรกที่คุณสังเกตเห็นในตอนนั้น"
        result["guidance"] = {
            "stages": [angles[0][i], angles[1][i], reading.impact[i]],
            "week": [join(i, angles[2][i], prompt), rehearsal, voice.sign[i], guidance.REVIEW[v5._link(plan)][i]],
            "farewell": voice.farewell[i],
        }
    return result
