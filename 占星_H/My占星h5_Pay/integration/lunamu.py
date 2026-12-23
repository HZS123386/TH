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
    # Preserve the original payload of older reports, without inventing preferences for new ones.
    color: Literal["red", "yellow", "blue", "orange", "green", "violet"] | None = Field(default=None, exclude_if=lambda value: value is None)
    element: Literal["earth", "water", "fire", "air"] | None = Field(default=None, exclude_if=lambda value: value is None)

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
    "career": ("事业发展", "ก้าวหน้าในงาน", "saturn"),
    "health": ("身体健康", "สุขภาพแข็งแรง", "mars"),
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


def reading_element(answers, sun):
    # The chart numbers the signs from Aries (0) through Pisces (11).
    return answers.get("element") or ("fire", "earth", "air", "water")[sun["sign_index"] % 4]


GOAL_ACTIONS = {
    "family": ("邀请家人一起决定这周留给彼此的半个小时怎么过。", "ชวนคนในบ้านเลือกว่าจะใช้เวลาครึ่งชั่วโมงด้วยกันแบบไหนในสัปดาห์นี้"),
    "career": ("从下一次工作交流中挑一个你希望对方记住的成果。", "เลือกผลงานหนึ่งชิ้นที่อยากให้อีกฝ่ายจดจำในการคุยเรื่องงานครั้งถัดไป"),
    "health": ("在一周里留意哪些日常节奏让你更容易休息。", "สังเกตดูว่าจังหวะชีวิตแบบไหนช่วยให้คุณพักผ่อนได้ง่ายขึ้นในสัปดาห์นี้"),
    "marriage": ("想象婚后普通的一天，和对方聊聊你最希望一起做的事。", "ลองจินตนาการถึงวันธรรมดาหลังแต่งงาน แล้วคุยกันว่าอยากทำอะไรด้วยกันที่สุด"),
    "travel": ("选一个你真正好奇的目的地，找出一个值得为它出发的理由。", "เลือกจุดหมายที่คุณสนใจจริง ๆ แล้วหาเหตุผลหนึ่งข้อที่อยากออกเดินทางไปที่นั่น"),
    "education": ("挑一个你愿意连续研究三天的问题，作为下一门课的起点。", "เลือกคำถามที่คุณอยากค้นคว้าติดต่อกันสามวัน เพื่อใช้เป็นจุดเริ่มต้นของวิชาที่จะเรียน"),
    "friends": ("从一个共同爱好出发，向新认识的人发出一次具体的邀请。", "ชวนคนที่เพิ่งรู้จักไปทำกิจกรรมที่คุณสองคนสนใจเหมือนกัน"),
    "children": ("记下一件你希望和孩子一起做的小事，再写下要为它腾出的时间或需要的支持。", "จดเรื่องเล็ก ๆ ที่คุณอยากทำกับเด็ก แล้วเขียนว่าจะต้องเผื่อเวลาและขอความช่วยเหลือเรื่องไหนบ้าง"),
}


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
