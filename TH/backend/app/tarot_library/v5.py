"""One ordered story per draw, with a shared editorial choice for both languages."""

from dataclasses import dataclass

from . import v2, v4
from .v5_content import BEATS, FOCUS, INVITATION, LENSES, NUANCE, POSITIONS, TURN

VERSION = "v5"
LANGUAGES = ("th", "zh")


def focus(scenes):
    return tuple((" " if i == 0 else "").join(FOCUS[scene][0][i] for scene in scenes) for i in range(2))


def _meaning(scene, face):
    if scene == "busy_or_avoidance" and face == 4:
        return ("อาจมีเรื่องที่เขายังไม่พร้อมเล่า", "暗示对方有心事，可能还没想好怎么跟你说")
    custom = v4.CONTEXT.get((scene, face))
    return custom or v4.MEANINGS[face][int(v2.RULES[scene].domain == "daily")]


def paragraph(scene, copy, position, face, language, deck):
    i = LANGUAGES.index(language)
    card, reverse = divmod(face, 2)
    name = deck[card]["name"][language] + v4.ORIENTATIONS[reverse][i]
    reason = _meaning(scene, face)[i]
    detail = name + reason if i else f"ไพ่{name}บอกว่า{reason}"
    template = POSITIONS[scene][position][i] if scene in POSITIONS else copy["cards"][position]
    return template.format(detail=detail)


def preview_paragraph(plan, position, language, deck):
    i = LANGUAGES.index(language)
    scene, face = plan.scene, plan.faces[position]
    role = 0 if not position else 2 if position == len(plan.faces) - 1 else 1
    lens = LENSES[scene][role][i]
    card, reverse = divmod(face, 2)
    name = deck[card]["name"][language] + v4.ORIENTATIONS[reverse][i]
    reason = _meaning(scene, face)[i]
    helpful = v4._helps(scene, face)
    parts = v4.GUIDES[scene]
    example = (parts[0 if helpful else 1], FOCUS[scene][1], parts[3 if helpful else 4])[role][i]
    if i:
        return f"{lens}，{name}{reason}。{example}"
    return f"{lens} ไพ่{name}บอกว่า{reason} {example}"


def _beat(plan, face):
    domain = v2.RULES[plan.scene].domain
    custom = NUANCE.get((plan.scene, face))
    if custom:
        return f"beat.{plan.scene}.{face}", custom
    return f"beat.{domain}.{face}", BEATS[face][int(domain == "daily")]


def _is_choice(plan):
    return v2.RULES[plan.scene].family == "options" and len(plan.faces) == 3


def _story(plan, names, beats, i, *, named, key):
    clauses = [pair[i] for pair in beats]
    if _is_choice(plan):
        a, b = names[1][i], names[2][i]
        if i:
            return f"眼下，{clauses[0]}。主动这边抽到{a}，{clauses[1]}。等待这边是{b}，{clauses[2]}。"
        return f"ตอนนี้{clauses[0]} ถ้าทัก {a} บอกว่า{clauses[1]} ถ้ารอ {b} บอกว่า{clauses[2]}"
    parts = []
    for pos, (name, clause) in enumerate(zip(names, clauses, strict=True)):
        cite = named or pos == key
        if pos == 0:
            prefix = (f"{name[1]}提示，" if i else f"{name[0]}บอกว่า") if cite else ""
        else:
            turn = v4._helps(plan.scene, plan.faces[pos - 1]) != v4._helps(plan.scene, plan.faces[pos])
            if i:
                prefix = ("。不过" if pos == len(clauses) - 1 else "，可") if turn else "。"
                if cite:
                    if pos == len(clauses) - 1:
                        prefix += f"最后的{name[1]}带来了转机，" if turn and v4._helps(plan.scene, plan.faces[pos]) else f"到了{name[1]}，"
                    elif pos == key:
                        prefix += f"关键在{name[1]}，"
                    else:
                        prefix += f"再看{name[1]}，"
                elif not turn and pos % 2:
                    prefix = "，"
            else:
                prefix = " แต่" if turn else " "
                if cite:
                    prefix += f"พอถึง{name[0]} " if pos == len(clauses) - 1 else f"{name[0]}ชี้ว่า"
        parts.append(prefix + clause)
    return "".join(parts) + ("。" if i else "")


# The synthesis explains how the two positions change each other's significance.
LINKS = {
    "speak": ("เมื่อเทียบกัน {a} ให้เหตุผลที่จะเริ่มคุยมากกว่า {b} ที่อยู่ฝั่งรอ ลองเริ่มสั้น ๆ โดยให้เขาเลือกเวลาตอบ",
              "把主动开口的{a}和等待的{b}放在一起看，这次先递一句话更有利。把什么时候答复留给对方，谈话会轻松些。"),
    "pause": ("เมื่อเทียบ {a} กับ {b} การเว้นระยะช่วยให้เห็นความตั้งใจของเขามากกว่าเริ่มคุยซ้ำตอนนี้",
              "主动这一边是{a}，等待这一边是{b}。这回退一步，更容易看清少了你的主动，对方会不会自己来找你。"),
    "even": ("เมื่อเทียบ {a} กับ {b} ยังไม่มีทางไหนได้เปรียบมาก จึงควรเลือกวิธีที่ไม่ทำให้ต้องนั่งรอคำตอบทั้งวัน",
             "主动这一边是{a}，等待这一边是{b}。两种做法各有得失，选那个能让你放下手机、安心过完今天的做法就好。"),
    "opens": ("หลังจาก {a} ไพ่ {b} เปิดทางให้ลองใหม่อีกครั้ง แม้สิ่งที่ติดอยู่จะยังไม่คลี่คลายทั้งหมด",
              "从{a}到{b}，先前让人犯难的地方有了松动。可以给自己一次小小的尝试，看看接下来有没有变化。"),
    "slows": ("พอ {b} ตามหลัง {a} ช่วงท้ายอาจช้ากว่าที่หวัง ค่อย ๆ ดูสิ่งที่เกิดขึ้นจริงก่อนตัดสินใจเพิ่ม",
              "{a}之后出现{b}，事情到了后面更容易慢下来。先看看眼前这一步能不能走稳，你不用急着做更大的决定。"),
    "steady": ("เมื่ออ่าน {a} คู่กับ {b} สิ่งที่เริ่มได้ดีมีโอกาสดำเนินต่อ ถ้าทำได้อีกครั้งก็ยิ่งน่าเชื่อมั่น",
               "{a}和{b}连着出现，好的一面有机会延续。一次顺利固然让人开心，再有一次相似的进展，你就能更放心些。"),
    "stuck": ("เมื่อ {a} ตามด้วย {b} สิ่งที่ทำให้ชะงักอาจยังไม่หายไป คุณพักได้ ไม่ต้องรีบทำทุกอย่างให้ลงตัวในวันนี้",
              "{a}后面紧跟着{b}，眼下的顾虑还会影响下一步。你可以给自己一点时间，不必今天就把所有事都解决。"),
    "space": ("เมื่อ {a} ตามด้วย {b} เขาอาจยิ่งเงียบเพราะไม่รู้จะเริ่มอธิบายอย่างไร การหลบหน้าตอนนี้ไม่ได้แปลว่าความรู้สึกดี ๆ หายไปหมดแล้ว",
              "{a}里的顾虑到了{b}这里，更容易变成沉默。一个人越不知道怎么解释，就越可能索性先不说。回避这次谈话，不等于心里的感情已经消失了。"),
}


def _link(plan):
    if _is_choice(plan):
        return ("speak", "even", "pause")[v2.OUTCOMES.index(plan.outlook)]
    if plan.scene == "busy_or_avoidance" and plan.faces[-1] == 18 and v2.FACES[plan.faces[-2]][0] in {
        "doubt", "guard", "stall", "pause", "withdraw",
    }:
        return "space"
    before, last = (v4._helps(plan.scene, face) for face in plan.faces[-2:])
    if before != last:
        return "opens" if last else "slows"
    return "steady" if last else "stuck"


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple[v2.Plan, ...]
    readings: tuple[v4.Reading, ...]
    headlines: dict[str, str]
    names: tuple
    included: tuple[str, ...]

    def metadata(self, preview):
        result = []
        for index, (plan, reading) in enumerate(zip(self.plans, self.readings, strict=True)):
            data = plan.metadata(preview=True, detail=False)
            assets = data["assets"]
            assets["lead"] = reading.ids["lead"]
            if index == 0:
                assets["layout"] = list(self.included)
                if "story" in self.included:
                    assets["beats"] = [_beat(plan, face)[0] for face in plan.faces]
                if "turn" in self.included:
                    assets["turn"] = f"turn.{plan.scene}"
                if "card" in self.included or not preview:
                    assets.update(card=reading.ids["card"], meaning=reading.ids["meaning"])
                for key in ("impact", "comfort", "action"):
                    if key in self.included:
                        assets[key] = reading.ids[key]
                data["positions"]["impact"] = [reading.position + 1]
                data["helps"] = reading.helps
            if not preview:
                n = len(plan.faces)
                data["slots"] = [f"{plan.scene}.{p}.{f // 2}.{f % 2}" for p, f in enumerate(plan.faces, 1)]
                data["positions"].update(summary=[n - 1, n], synthesis=list(range(1, n + 1)),
                                         next_step=[reading.position + 1])
                assets.update(summary=f"pair.{_link(plan)}", synthesis=f"signal.{plan.scene}",
                              next_step="invitation" if _invite(plan, reading) else reading.ids["action"])
            elif index == 0 and plan.scene in LENSES:
                data["slots"] = [f"{plan.scene}.preview.{p}.{f}" for p, f in enumerate(plan.faces, 1)]
            result.append(data)
        return result


def _invite(plan, reading):
    return plan.scene == "busy_or_avoidance" and not reading.helps


def closing(draw, language):
    plan, = draw.plans
    reading, = draw.readings
    i = LANGUAGES.index(language)
    a, b = (name[i] for name in draw.names[-2:])
    summary = LINKS[_link(plan)][i].format(a=a, b=b)
    step = INVITATION if _invite(plan, reading) else reading.action
    return summary, [FOCUS[plan.scene][1][i]], step[i]


def _layouts(preview, dual):
    # Preserve complete clauses in both languages. Shorten the story before losing a question.
    if dual:
        return (("card", "impact", "care", "action"), ("card", "care", "action"),
                ("care", "action"), ())
    if preview:
        return (("story", "named", "impact", "care", "action"), ("story", "impact", "care", "action"),
                ("card", "impact", "care", "action"), ("card", "care", "action"), ("care", "action"))
    return (("story", "named", "impact", "care"), ("story", "impact", "care"),
            ("card", "impact", "care"), ("card", "care"))


def select(scenes, cards, timeframes, limit, deck, *, preview):
    faces = v2.face_ids(cards)
    plans = tuple(v2.make_plan(scene, faces) for scene in scenes)
    readings = tuple(v4.explain(plan, deck) for plan in plans)
    names = tuple(tuple(deck[f // 2]["name"][lang] for lang in LANGUAGES) for f in faces)
    beats = tuple(_beat(plans[0], f)[1] for f in faces)
    prefixes = {}
    for lang in LANGUAGES:
        prefix = "" if "love_next_3_months" in scenes else timeframes.get(lang)
        prefixes[lang] = " ".join(prefix.split()) + ("，" if lang == "zh" else " ") if prefix else ""
    for layout in _layouts(preview, len(plans) > 1):
        choices = readings
        for attempt in range(2):
            primary = choices[0]
            fields = tuple(k for k in layout if k != "care")
            if not preview and not primary.helps and plans[0].scene in TURN and "impact" in fields:
                fields = tuple(k for k in fields if k != "impact") + ("turn",)
            elif "care" in layout and not primary.helps:
                fields += ("comfort",)
            texts = {}
            for i, lang in enumerate(LANGUAGES):
                parts = [primary.lead[i] + ("。" if i else "")]
                if "story" in fields:
                    parts.append(_story(plans[0], names, beats, i, named="named" in fields, key=primary.position))
                if "card" in fields:
                    parts.append(primary.card[i] + ("" if i else " ") + primary.meaning[i] + ("。" if i else ""))
                if "turn" in fields:
                    parts.append(TURN[plans[0].scene][i])
                parts.extend(getattr(primary, key)[i] for key in ("impact", "comfort", "action") if key in fields)
                lead = ("" if i else " ").join(parts)
                if len(choices) == 2:
                    lead += ("" if i else "\n") + choices[1].lead[i] + ("。" if i else "")
                texts[lang] = prefixes[lang] + lead
            if max(map(len, texts.values())) <= limit:
                return Draw(plans, choices, texts, names, fields)
            if attempt == 0:
                locale = int(len(texts["zh"]) > len(texts["th"]))
                choices = tuple(v4._shorter(p, r, locale) for p, r in zip(plans, readings, strict=True))
                if choices == readings:
                    break
    raise ValueError("library_lead_too_long")
