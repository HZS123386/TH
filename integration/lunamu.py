"""LUNAMU questionnaire and its reading of an already calculated Roxy natal chart."""
import json
from pathlib import Path
import subprocess
from typing import Literal

from pydantic import Field, field_validator

from .schemas import Input


Goal = Literal["family", "career", "health", "marriage", "travel", "education", "friends", "children"]


class LunamuPreferences(Input):
    gender: Literal["female", "male", "nonbinary"]
    relationship: Literal["partnered", "recentlySeparated", "engaged", "married", "seeking", "single", "complicated"]
    goals: list[Goal] = Field(min_length=1, max_length=3)
    color: Literal["red", "yellow", "blue", "orange", "green", "violet"]
    element: Literal["earth", "water", "fire", "air"]

    @field_validator("goals")
    @classmethod
    def distinct_goals(cls, goals):
        if len(set(goals)) != len(goals):
            raise ValueError("duplicate_goal")
        return goals


# The first two columns are the labels in the original Chinese and Thai questionnaires.
# The last column selects the relevant reading from the person's actual Roxy chart.
RELATIONSHIPS = {
    "partnered": ("恋爱中", "กำลังคบกัน", "venus"),
    "recentlySeparated": ("刚分手", "เพิ่งเลิกรา", "moon"),
    "engaged": ("已订婚", "หมั้นแล้ว", "saturn"),
    "married": ("已婚", "แต่งงานแล้ว", "saturn"),
    "seeking": ("寻找灵魂伴侣", "กำลังมองหาคู่ใจ", "jupiter"),
    "single": ("单身", "โสด", "venus"),
    "complicated": ("关系有点复杂", "ความสัมพันธ์ซับซ้อน", "mercury"),
}
GOALS = {
    "family": ("家庭和睦", "ครอบครัวอบอุ่น", "moon"),
    "career": ("事业发展", "เติบโตในงาน", "saturn"),
    "health": ("身体健康", "ดูแลสุขภาพ", "mars"),
    "marriage": ("步入婚姻", "แต่งงาน", "venus"),
    "travel": ("环游世界", "เที่ยวรอบโลก", "jupiter"),
    "education": ("继续深造", "เรียนต่อ", "mercury"),
    "friends": ("结交新朋友", "พบเพื่อนใหม่", "venus"),
    "children": ("养育孩子", "เลี้ยงลูก", "moon"),
}
COLORS = {
    "red": ("红色", "สีแดง", "mars"), "yellow": ("黄色", "สีเหลือง", "saturn"),
    "blue": ("蓝色", "สีน้ำเงิน", "moon"), "orange": ("橙色", "สีส้ม", "mars"),
    "green": ("绿色", "สีเขียว", "saturn"), "violet": ("紫色", "สีม่วง", "moon"),
}
ELEMENTS = {
    "earth": ("大地", "ดิน", "saturn"), "water": ("水", "น้ำ", "moon"),
    "fire": ("火", "ไฟ", "mars"), "air": ("风", "ลม", "mercury"),
}
LENSES = {"female": ("moon", "venus"), "male": ("sun", "mars"), "nonbinary": ("sun", "moon")}

PROMPTS = {
    "partnered": ("下次和伴侣聊天时，具体说说哪件小事让你感到被支持。", "ลองเล่าให้คนรักฟังว่าเรื่องเล็ก ๆ เรื่องใดทำให้คุณรู้สึกว่าเขาอยู่ข้างคุณ"),
    "recentlySeparated": ("留意分开后让你觉得自在的一个时刻，给它留一点空间。", "ลองสังเกตช่วงเวลาที่คุณรู้สึกสบายใจหลังเลิกรา แล้วเผื่อเวลาให้ตัวเองได้สัมผัสมันอีก"),
    "engaged": ("筹备婚礼时，各自写下一件最看重的事，再一起安排优先顺序。", "ระหว่างเตรียมงานแต่ง ลองเขียนสิ่งที่สำคัญที่สุดของแต่ละคนแล้วจัดลำดับด้วยกัน"),
    "married": ("从一件反复落在同一个人身上的家务谈起，商量一个双方都舒服的分工。", "ลองคุยกันถึงงานบ้านหนึ่งอย่างที่มักตกอยู่กับคนเดิม แล้วหาวิธีแบ่งที่ทั้งคู่สบายใจ"),
    "seeking": ("回想一次自在的初次见面，当时对方做了什么让你愿意继续聊？", "นึกถึงการพบใครครั้งแรกที่เป็นธรรมชาติ อะไรทำให้คุณอยากคุยต่อ?"),
    "single": ("想想最近一个人也享受的时刻，哪些习惯是你希望为自己保留的？", "นึกถึงช่วงเวลาที่มีความสุขตามลำพัง มีกิจวัตรใดที่คุณอยากเก็บไว้ให้ตัวเอง?"),
    "complicated": ("把你已经听到的话和仍想向对方确认的事分开写，再挑一个问题开口。", "ลองแยกสิ่งที่อีกฝ่ายพูดจริงออกจากสิ่งที่คุณยังอยากถาม แล้วเลือกหนึ่งข้อมาเริ่มคุย"),
    "family": ("邀请家人一起决定这周留给彼此的半个小时怎么过。", "ชวนคนในบ้านเลือกว่าจะใช้เวลาครึ่งชั่วโมงด้วยกันแบบไหนในสัปดาห์นี้"),
    "career": ("从下一次工作交流中挑一个你希望对方记住的成果。", "เลือกผลงานหนึ่งชิ้นที่อยากให้อีกฝ่ายจดจำในการคุยเรื่องงานครั้งถัดไป"),
    "health": ("在一周里留意哪些日常节奏让你更容易休息。", "สังเกตดูว่าจังหวะชีวิตแบบไหนช่วยให้คุณพักผ่อนได้ง่ายขึ้นในสัปดาห์นี้"),
    "marriage": ("想象婚后普通的一天，和对方聊聊你最希望一起做的事。", "ลองจินตนาการถึงวันธรรมดาหลังแต่งงาน แล้วคุยกันว่าอยากทำอะไรด้วยกันที่สุด"),
    "travel": ("选一个你真正好奇的目的地，找出一个值得为它出发的理由。", "เลือกจุดหมายที่คุณสนใจจริง ๆ แล้วหาเหตุผลหนึ่งข้อที่อยากออกเดินทางไปที่นั่น"),
    "education": ("挑一个你愿意连续研究三天的问题，作为下一门课的起点。", "เลือกคำถามที่คุณอยากค้นคว้าติดต่อกันสามวัน เพื่อใช้เป็นจุดเริ่มต้นของวิชาที่จะเรียน"),
    "friends": ("从一个共同爱好出发，向新认识的人发出一次具体的邀请。", "ชวนคนที่เพิ่งรู้จักไปทำกิจกรรมที่คุณสองคนสนใจเหมือนกัน"),
    "children": ("留出一小段由孩子选择活动的时间，观察什么最能吸引他们。", "ลองให้เด็กเป็นคนเลือกกิจกรรมช่วงสั้น ๆ แล้วสังเกตว่าอะไรดึงดูดความสนใจของเขา"),
    "red": ("把一个迟迟未动的想法缩小到今天能开始的一步。", "ย่อสิ่งที่คุณผัดไว้ให้เหลือก้าวเล็ก ๆ ที่เริ่มได้วันนี้"),
    "yellow": ("在日历上为本周最重要的一件事圈出时间。", "วงเวลาในปฏิทินให้เรื่องที่สำคัญที่สุดของสัปดาห์นี้"),
    "blue": ("答应下一件事前，给自己一次停下来感受的机会。", "ก่อนจะรับปากเรื่องถัดไป ลองหยุดฟังความรู้สึกตัวเองสักครู่"),
    "orange": ("用一个小样试试你的新点子，再听听别人的反馈。", "ลองทำตัวอย่างเล็ก ๆ จากไอเดียใหม่แล้วฟังความเห็นของคนอื่น"),
    "green": ("选一个你愿意重复一周的小习惯，观察它带来的变化。", "เลือกกิจวัตรเล็ก ๆ ที่อยากทำซ้ำหนึ่งสัปดาห์ แล้วสังเกตสิ่งที่เปลี่ยนไป"),
    "violet": ("给自己几分钟记录一个梦或念头，看看它让你想起什么。", "ให้เวลาตัวเองสักครู่จดความฝันหรือความคิด แล้วดูว่ามันทำให้นึกถึงอะไร"),
    "earth": ("用一件摸得到、做得到的小事让计划落地。", "ลองเริ่มแผนด้วยสิ่งเล็ก ๆ ที่จับต้องได้และทำได้จริง"),
    "water": ("留意情绪改变的瞬间，当时你最需要的是什么？", "สังเกตขณะที่อารมณ์เปลี่ยน ตอนนั้นคุณต้องการอะไรที่สุด?"),
    "fire": ("趁热情还在，给新想法一次短小的尝试。", "ขณะที่ยังมีไฟ ลองให้โอกาสไอเดียใหม่ด้วยการทดลองสั้น ๆ"),
    "air": ("把问题换一种说法，看看会不会出现新的理解。", "ลองใช้ถ้อยคำใหม่กับคำถามเดิม แล้วสังเกตว่ามุมมองเปลี่ยนไปไหม"),
}


def personalized_passages(answers, language, points, placement, planet_reading):
    """Use the same translated placements and provider prose as the shared LINE report."""
    column = 0 if language == "zh" else 1

    cited = set()

    def passage(key, label, body, option=None):
        # The shared calculator omits the Moon when birth time/place is uncertain.
        body = body if body in points else "sun"
        parts = [placement(points[body])]
        if body not in cited:
            parts.append(planet_reading(body))
            cited.add(body)
        if option:
            parts.append(PROMPTS[option][column])
        return {"key": key, "title": label, "text": " · ".join(parts)}

    readings = []
    for body in LENSES[answers["gender"]]:
        if body in points:
            readings.append(passage("lens_" + body, points[body]["label"], body))
    for key, catalog in (("relationship", RELATIONSHIPS), ("element", ELEMENTS), ("color", COLORS)):
        option = catalog[answers[key]]
        readings.append(passage(key, option[column], option[2], answers[key]))
    for goal in answers["goals"]:
        item = GOALS[goal]
        readings.append(passage("goal_" + goal, item[column], item[2], goal))
    return readings


def full_questionnaire_sections(chart, profile):
    planets = {p["name"]: p for p in chart["raw"]["planets"]}
    sun, moon = planets["Sun"]["longitude"], planets["Moon"]["longitude"]
    payload = {"language": "zh-CN" if profile.language == "zh" else "th", "date": profile.birth_date.isoformat(),
               "sunSign": int(sun % 360 // 30), "phaseIndex": int((moon - sun) % 360 / 45 + .5) % 8,
               "approximate": not chart["time_known"], "answers": chart["lunamu"]}
    result = subprocess.run(["node", str(Path(__file__).with_name("lunamu-line.mjs"))],
                            input=json.dumps(payload), capture_output=True, check=True, text=True,
                            encoding="utf-8", timeout=10)
    return json.loads(result.stdout)
