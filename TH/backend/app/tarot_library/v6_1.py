"""Context-aware public openings. Existing Roxy continuations retain the exact published sentences."""

import re
from dataclasses import dataclass
from unicodedata import normalize

from . import v2
from .v6_1_content import COPY, FRIEND, SPEECH

VERSION = "v6.1"
LANGUAGES = ("th", "zh")
FRIENDSHIP = "friendship_repair"
SPEAKING = "public_speaking"
MOTIFS = {FRIENDSHIP: FRIEND, SPEAKING: SPEECH}

# Restrict interpolation to editorial translations and a number tied to an explicit silence.
WINDOWS = (
    ("สัปดาห์หน้า", "下周"), ("อาทิตย์หน้า", "下星期"), ("พรุ่งนี้", "明天"),
    ("เดือนหน้า", "下个月"), ("ปีหน้า", "明年"),
)
NUMBERS = ("", "一", "两", "三", "四", "五", "六", "七", "八", "九", "十")
TH_NUMBERS = ("", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า", "สิบ")
UNITS = (("วัน", "天"), ("สัปดาห์", "周"), ("เดือน", "个月"), ("ปี", "年"))
DURATION_ZH = r"([1-9][0-9]?|[一二两三四五六七八九十])(天|周|星期|个月|年)"
GAP_ZH = re.compile(rf"(?<![0-9一二两三四五六七八九十]){DURATION_ZH}(?:都|一直|已经)?(?:没|不|未)(?:有)?(?:再)?(?:说过?话|聊过?天|联系|联络)"
                    rf"|(?:断联|冷战|没说话|没联系|不联系)(?:已经|了)?{DURATION_ZH}")
GAP_TH = re.compile(r"(?:ไม่ได้คุย|ไม่ได้พูด|ไม่คุย|ไม่พูด|ไม่ได้ติดต่อ)(?:กัน)?(?:มา)?"
                    r"([1-9][0-9]?|" + "|".join(TH_NUMBERS[1:]) + r")(วัน|สัปดาห์|อาทิตย์|เดือน|ปี)")


def silence(text):
    if match := GAP_ZH.search(text):
        number, unit = match.groups()[:2] if match[1] else match.groups()[2:]
        n = int(number) if number.isdigit() else NUMBERS.index(number.replace("二", "两"))
        zh_unit = "周" if unit == "星期" else unit
        th_unit = next(th for th, zh in UNITS if zh == zh_unit)
    elif match := GAP_TH.search(text):
        number, unit = match.groups()
        n = int(number) if number.isdigit() else TH_NUMBERS.index(number)
        th_unit = "สัปดาห์" if unit == "อาทิตย์" else unit
        zh_unit = dict(UNITS)[th_unit]
    else:
        return None
    return f"{n} {th_unit}", (NUMBERS[n] if n < len(NUMBERS) else str(n)) + zh_unit


@dataclass(frozen=True, slots=True)
class Context:
    scene: str
    pronoun: str = "对方"
    gap: tuple | None = None
    misunderstanding: bool = False
    meeting: bool = False
    gathering: bool = False
    message: bool = False
    first_time: bool = False

    @property
    def focus(self):
        return COPY[self.scene]["focus"]


def detect(question):
    text = re.sub(r"\s+", "", normalize("NFKC", question).translate(
        str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")))
    # No guesses about a third party's intentions, a refusal of contact or mixed questions.
    if re.search(r"男朋友|女朋友|男友|女友|前任|复合|暧昧|恋爱|绝交|拉黑|骚扰|别再联系|不要联系|拒绝|"
                 r"别.{0,3}联系|不要.{0,4}联系|不再.{0,2}联系|别.{0,3}打扰|不想见|不是.{0,4}误会|"
                 r"แฟน|คนรัก|คนคุย|บล็อก|ไม่ต้องติดต่อ|ห้ามติดต่อ|ไม่อยากคุย|อย่าติดต่อ|[？?].+|"
                 r"帮.{0,4}问|代.{0,3}问|他们|她们|他俩|她俩|替.{0,3}问|ถามแทน|พวกเขา", text):
        return None
    speaking = re.search(r"演讲|上台(?:发言|讲话|致辞|分享)|当众发言|ขึ้น(?:เวที)?พูด|พูดบนเวที|กล่าวสุนทรพจน์", text)
    friend = re.search(r"朋友|闺蜜|好友|友情|友谊|死党|เพื่อน", text)
    if speaking and re.search(r"孩子|儿子|女儿|同事|对象|[他她]|ลูก|น้อง|เขา|พี่|不是第一次|ไม่ใช่ครั้งแรก", text):
        return None
    if speaking and not friend and re.search(
            r"顺利|发挥|紧张|忘词|讲好|讲完|说好|ราบรื่น|ไปได้ดี|ตื่นเต้น|ลืมบท|พูดได้ดี", text):
        return Context(SPEAKING, first_time=bool(re.search(r"第一次|首次|ครั้งแรก", text)))
    if not friend or speaking:
        return None
    repair = re.search(r"和好|修复|破冰|重归于好|回到(?:以前|从前|过去)|重[新拾].{0,6}(?:联系|聊天|说话|亲近|亲密)|"
                       r"像(?:以前|从前)|亲近|解开误会|化解误会|คืนดี|กลับมา(?:คุย|สนิท)|เหมือนเดิม|ปรับความเข้าใจ", text)
    gap = silence(text)
    misunderstanding = bool(re.search(r"误会|เข้าใจผิด", text))
    if not repair or not (gap or misunderstanding or re.search(
            r"闹翻|吵架|闹别扭|冷战|疏远|断联|没说话|没联系|ทะเลาะ|ห่างกัน|ไม่คุยกัน|ไม่ได้คุย", text)):
        return None
    if re.search(r"不想和好|不想.{0,4}联系|不要再|不要和好|不愿见|不希望.{0,4}联系|明说.{0,4}别|"
                 r"(?:朋友|闺蜜|他|她).{0,4}会(?:不会)?.{0,2}(?:先|主动)|ไม่อยากคืนดี|อย่าทัก|เขาจะทัก", text):
        return None
    gathering = bool(re.search(r"同学聚会|同學聚會|งานเลี้ยงรุ่น|งานรวมรุ่น|งานรุ่น", text))
    meeting = gathering or bool(re.search(r"见面|碰面|当面|聚会|遇到|重逢|เจอกัน|พบกัน", text))
    message = not meeting and bool(re.search(r"发消息|发信息|发微信|发短信|ส่งข้อความ|ทักแชต|ทักไลน์", text))
    pronoun = "她" if "她" in text and "他" not in text else "他" if "他" in text and "她" not in text else "对方"
    return Context(FRIENDSHIP, pronoun=pronoun, gap=gap, misunderstanding=misunderstanding, meeting=meeting,
                   gathering=gathering, message=message)


@dataclass(frozen=True, slots=True)
class Draw:
    scene: str
    faces: tuple
    outlook: str
    keys: tuple
    headlines: dict
    passages: dict

    def metadata(self, preview):
        if not preview:
            raise ValueError("context_preview_only")
        return [{"scene": self.scene, "rule": "context", "outlook": self.outlook,
                 "positions": {"headline": [1, 2, 3], "opening": [1, 2, 3]},
                 "slots": [f"{self.scene}.{i}.{f // 2}.{f % 2}" for i, f in enumerate(self.faces, 1)],
                 "assets": {"lead": self.keys[0], "details": list(self.keys[1:])}}]


def choices(context, faces):
    past, present, future = (v2.FACES[f][0] for f in faces)
    # A supportive final card can reopen a conversation. It cannot erase a difficult middle card.
    if future in v2.FRICTION or (future in v2.UNSETTLED and present in v2.FRICTION):
        outlook = "slow"
    elif future in v2.SUPPORT and (present in v2.SUPPORT or (past in v2.SUPPORT and present == "pause")):
        outlook = "warm"
    else:
        outlook = "gentle"
    ending = {"warm": "finish", "gentle": "middle", "slow": "space"}[outlook]
    if context.scene == SPEAKING:
        lead = "first" if context.first_time and outlook == "warm" else outlook
        return outlook, (lead, "start" if context.first_time else "prep",
                         "reset" if present in v2.FRICTION else "practice", ending)

    lead = outlook
    if context.message:
        lead = "send_slow" if outlook == "slow" else "send"
    elif outlook == "warm" and (past in v2.SUPPORT or not (context.gap or context.misunderstanding)):
        lead = "again"
    if context.gap:
        opening = "hurt_gap" if context.misunderstanding else "gap"
    else:
        opening = "hurt" if context.misunderstanding else "distance"
    action = "message" if context.message else "meet" if context.meeting else "hello"
    if present in v2.FRICTION:
        action = "pause"
    if outlook == "warm":
        ending = "return" if context.gathering else "follow"
    return outlook, (lead, opening, action, ending)


def select(question, cards, timeframes, limit):
    context = detect(question)
    faces = v2.face_ids(cards)
    if not context or len(faces) != 3:
        raise ValueError("invalid_context_draw")
    outlook, keys = choices(context, faces)
    headlines, passages = {}, {}
    for i, lang in enumerate(LANGUAGES):
        separator = "" if i else " "

        window = timeframes.get(lang)
        if not window:
            other = timeframes.get(LANGUAGES[1 - i])
            window = next((pair[i] for pair in WINDOWS if pair[1 - i] == other), "")
        where = ("在同学聚会上" if i else "ที่งานเลี้ยงรุ่น") if context.gathering else ""
        prefix = separator.join(filter(None, (window, where)))
        when = prefix + ("，" if i else " ") if prefix else ""
        values = {"p": context.pronoun if i else "เพื่อน", "gap": context.gap[i] if context.gap else "", "when": when}
        title, before, now, later = (COPY[context.scene][k][i] for k in keys)
        headline = ("" if "{when}" in title else when) + title.format(**values)
        if len(headline) > limit:
            raise ValueError("tarot_headline_limit")
        headlines[lang] = headline
        first, second, last = (MOTIFS[context.scene][face][i].format(p=context.pronoun) for face in faces)
        passages[lang] = (before.format(**values) + separator + first, second + separator + now.format(**values),
                          last + separator + later.format(**values))
    return Draw(context.scene, faces, outlook, keys, headlines, passages)
