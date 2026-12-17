"""The conversational edition uses the same position and orientation decisions as v5."""

from dataclasses import dataclass

from . import v2, v3, v4, v5
from .v1 import CARDS
from .v1_topics import GENERAL_DETAILS
from .v6_content import REFLECTIONS, VOICES
from .v6_love import LIGHT, PASSAGES, SUNNY

VERSION = "v6"
LOVE = "love_next_3_months"
HERMIT, MOON_REVERSED, SUN = 18, 37, 38

# Prompts for the reader, indexed by the movement toward the last position.
REVIEW = {
    "opens": ("ทบทวนสิ่งที่ทำได้ง่ายขึ้น ถ้ายังทำได้อีกครั้ง ค่อยเลือกก้าวถัดไปที่คุณอยากลอง",
              "想想这周哪一步比想象中容易。下周再试一次，如果依然顺利，就选一件你愿意继续的事。"),
    "slows": ("ดูว่าเรื่องไหนยังต้องฝืน เลือกพักส่วนนั้นไว้ก่อนแล้วคืนเวลาให้ตัวเอง",
              "回头看一眼哪一步特别费力，把那件事先放慢一点，给自己留出能喘口气的时间。"),
    "steady": ("เลือกช่วงที่คุณรู้สึกดีจริง ๆ แล้วดูว่ามีอะไรที่ทำให้เกิดขึ้นอีกได้ในสัปดาห์หน้า",
               "选出这周让你最踏实的一次进展。想想下周怎样才能让它再发生一次，再决定要往前走多远。"),
    "stuck": ("แยกสิ่งที่ยังรอคำตอบออกจากสิ่งที่คุณทำได้เอง ถ้ายังไม่มีข้อมูลใหม่ให้พักการตัดสินใจไว้ก่อน",
              "分清哪些事还在等答复，哪些事自己就能做。如果依然没有新信息，先暂停那个最让你为难的决定。"),
    "speak": ("กลับไปดูว่าหลังเริ่มคุยเขาฟังคุณจนจบไหม แล้วเลือกว่าจะนัดคุยต่อหรือพักไว้",
              "回看开口后对方有没有听你说完，再决定要不要约个时间继续聊。"),
    "pause": ("ดูว่าในช่วงที่คุณเว้นระยะ เขาเริ่มเข้ามาหาเองไหม แล้วตัดสินใจว่าจะให้เวลาอีกเท่าไร",
              "这周你留出空白的时候，他有没有主动走过来？根据这份回应，决定自己还愿意等多久。"),
    "even": ("ลองเทียบวันที่ได้คุยกับวันที่เว้นระยะ เลือกจังหวะที่ยังมีเวลาของตัวเอง",
             "对比主动聊和留点空白时自己的心情，选一个还能安心做自己事情的节奏。"),
    "space": ("ถ้ายังไม่มีเวลานัดที่ชัดเจน ให้จัดวันหยุดตามที่คุณอยากทำก่อน", "如果还没约定时间，先按自己喜欢的方式安排下一个假期。"),
}

TURN = {
    "positive": ("ถ้าความคืบหน้านี้เกิดขึ้นอีก คุณจะรู้ว่าเรื่องไหนควรให้เวลาต่อ", "等这份进展再出现一次，你心里就会更有底，知道接下来值得把时间留给什么。"),
    "conditional": ("จุดเปลี่ยนอยู่ที่สิ่งที่ทำต่อจากนั้น ลองรอดูอีกครั้งก่อนตัดสินใจ", "最能改变判断的，是第一次有了眉目之后还能不能接得上。再看一次，你会更清楚值得投入多少。"),
    "cautious": ("ถ้ายังติดที่เดิม ให้หยุดตรงนั้นก่อน คุณยังมีเวลาเลือกวิธีที่เหนื่อยน้อยลง", "如果几次都停在同一个地方，先在这里歇一歇。你有时间重新选一个让自己少受累的做法。"),
}


def join(index, *parts):
    return ("" if index else " ").join(p for p in parts if p)


def passage(scene, position, face, language, deck, copy):
    i = v5.LANGUAGES.index(language)
    if scene == LOVE and (position, face) in PASSAGES:
        return PASSAGES[position, face][i]
    card, reverse = divmod(face, 2)
    base = v5.paragraph(scene, copy, position, face, language, deck)
    # Daily questions need the practical side of the card, not a relationship metaphor.
    daily = v2.RULES[scene].domain == "daily"
    if daily:
        detail = join(i, GENERAL_DETAILS[card][reverse][1 - i] + ("。" if i else ""), v2.FACES[face][2][i])
    else:
        detail = CARDS[card][reverse][2 + i][1] + ("。" if i else "")
    title = v5.NUANCE.get((scene, face), v5.BEATS[face][int(daily)])[i]
    return title, f"{base}\n\n{REFLECTIONS[card][i]}\n\n{detail}"


@dataclass(frozen=True, slots=True)
class Draw:
    plans: tuple[v2.Plan, ...]
    readings: tuple[v4.Reading, ...]
    headlines: dict[str, str]
    names: tuple

    def metadata(self, preview):
        plan, = self.plans
        reading, = self.readings
        item = plan.metadata(preview=preview, detail=False)
        n = len(plan.faces)
        item["positions"].update(summary=[n - 1, n], synthesis=list(range(1, n + 1)),
                                 next_step=[reading.position + 1], guidance=list(range(1, n + 1)))
        item["assets"].update(lead=reading.ids["lead"], voice=plan.scene, link=v5._link(plan),
                              action=reading.ids["action"], sign=plan.observation[0])
        return [item]


def select(scene, cards, timeframes, limit, deck):
    plan = v2.make_plan(scene, v2.face_ids(cards))
    reading = v4.explain(plan, deck)
    names = tuple(tuple(deck[f // 2]["name"][lang] for lang in v5.LANGUAGES) for f in plan.faces)
    texts = {}
    for i, lang in enumerate(v5.LANGUAGES):
        window = timeframes.get(lang) if scene != LOVE else None
        lead = join(i, (window + ("，" if i else "")) if window else "", reading.lead[i] + ("。" if i else ""))
        if scene == LOVE and plan.faces[-1] == SUN and plan.outlook == "positive":
            lead = SUNNY[0][i]
        else:
            candidate = join(i, lead, VOICES[scene].feeling[i])
            if len(candidate) <= limit:
                lead = candidate
        if len(lead) > limit:
            raise ValueError("tarot_headline_limit")
        texts[lang] = lead
    return Draw((plan,), (reading,), texts, names)


def compose(draw, cards, materials, language):
    i = v5.LANGUAGES.index(language)
    plan, = draw.plans
    reading, = draw.readings
    scene = plan.scene
    voice = VOICES[scene]
    link = v5._link(plan)
    angles = v3.OPENINGS[scene][3]
    summary, _, action = v5.closing(draw, language)
    focus = v5.FOCUS[scene][1][i]
    sign = plan.observation[1][i]
    explanation = join(i, sign, TURN[plan.outlook][i])
    stages = [angles[0][i], angles[1][i], reading.impact[i]]
    week = [join(i, angles[2][i], ("记下你最在意的一个细节。" if i else "จดสิ่งหนึ่งที่คุณใส่ใจที่สุดไว้")),
            action, voice.sign[i], REVIEW[link][i]]
    practice = voice.rehearsal[i]
    if scene == LOVE and plan.faces[-2:] == (MOON_REVERSED, SUN):
        summary = LIGHT[int(plan.faces[0] == HERMIT)][i]
        explanation = SUNNY[1][i]
        stages[0] = ("慢慢放下顾虑，开始期待认识一个人，或者和在意的人多聊一会儿。" if i else
                     "เริ่มวางความกังวลลง อยากรู้จักคนใหม่หรือคุยกับคนที่คุณชอบให้นานขึ้น")
        stages[1] = ("从分享日常到商量下一次见面，两个人都更愿意让对方知道自己的心意。" if i else
                     "จากเล่าเรื่องในแต่ละวันไปถึงชวนกันเจออีกครั้ง ทั้งคู่เริ่มแสดงความรู้สึกให้เห็น")
        stages[2] = SUNNY[2][i]
        practice = join(i, practice, ("如果那天没空，看看他会不会主动提起另一个时间。你可以先往前走一步，然后停下来，看看他愿不愿意也朝你走来。" if i else
                        "ถ้าเขาไม่ว่าง ลองดูว่าเขาเสนอวันอื่นเองไหม คุณเดินไปก้าวหนึ่งแล้วรอดูได้ว่าเขาจะเดินมาหาคุณบ้างหรือเปล่า"))
        week[0] = ("写下三件相处时会让你安心的小事，比如记得约定、主动分享日常、愿意一起安排周末。" if i else
                   "จดสามสิ่งที่ทำให้คุณสบายใจเมื่ออยู่กับใครสักคน เช่น รักษานัด เล่าเรื่องประจำวัน หรือวางแผนวันหยุดด้วยกัน")
        week[1] = ("有喜欢的人就分享一件今天的趣事。还没遇见的话，选个自己喜欢的活动，或者接受一次朋友的邀约。" if i else
                   "ถ้ามีคนในใจ ลองเล่าเรื่องสนุกของวันนี้ให้เขาฟัง ถ้ายังไม่มี ลองไปทำกิจกรรมที่ชอบหรือตอบรับคำชวนของเพื่อน")
        week[3] = ("问问自己，和这个人待在一起，我能不能自在地做自己？如果能，就给彼此多一点相处的时间。" if i else
                   "ลองถามตัวเองว่าอยู่กับคนนี้แล้วเป็นตัวเองได้ไหม ถ้าสบายใจ ลองให้เวลาทำความรู้จักกันอีกหน่อย")
    # A pause is a valid choice. Keep the example as a draft when contact isn't advised.
    if v2.RULES[scene].domain == "love" and (not reading.helps or link == "pause"):
        practice = join(i, ("ถ้ายังไม่พร้อม ลองเขียนไว้ก่อน ยังไม่ต้องส่ง" if not i else
                            "如果还没准备好，就先在心里练习，不急着发出去。"), practice)
    return {
        "headline": draw.headlines[language],
        "cards": [{"id": card.id, "reversed": card.reversed, "keyword": entry.keyword, "interpretation": entry.detail}
                  for card, entry in zip(cards, materials, strict=True)],
        "summary": summary,
        "synthesis": [focus, explanation],
        "next_step": join(i, practice, reading.comfort[i] if not reading.helps else ""),
        "guidance": {
            "stages": stages,
            "week": week,
            "farewell": voice.farewell[i],
        },
    }
