"""Offline checks. Synthetic paragraphs only test field boundaries, not writing quality."""
from types import SimpleNamespace

import pytest

from backend.app.tarot_library import catalog, v11


def sample_tail(data):
    names = data["library_notes"].get("local_names") or [
        f"[[card_{i + 1}]]" for i in range(len(data["cards"]))]
    zh = data["language"] == "zh"
    parts = ("回头再看 午后阳光 出发之前 当时的你 多等一会 那条小路 青色的伞 喝完杯茶 写好信封 窗边的人 轻轻点头 收好画纸 放下手机 关上房门 沿河散步 彼此微笑 留住照片 说声谢谢 再度相逢"
             if zh else "กลับมาดู แดดยามบ่าย ก่อนไป ตอนนั้น รอหน่อย ทางเดิน ร่มสีฟ้า ดื่มชา เขียนจดหมาย ริมหน้าต่าง พยักหน้า เก็บกระดาษ วางโทรศัพท์ ปิดประตู เดินริมคลอง ยิ้มให้กัน ถ่ายรูป ขอบคุณ พบกันใหม่").split()

    def paragraph(i, size=100):
        if data.get("library_version") in ("v12", "v13"):
            # V12 rejects repeated passages, including the single-word filler used by earlier fixtures.
            labels = "甲乙丙丁戊己庚辛壬癸" if zh else "กขคงจฉชซญด"
            words = (parts[i] + a + parts[i] + b for a in labels for b in labels)
            return "".join(words)[:size] + ("。" if zh else "")
        return (parts[i] * size)[:size] + ("。" if zh else "")

    return dict(summary=paragraph(0, 205), synthesis=[" ".join(names) + paragraph(1, 125),
                paragraph(2, 125), paragraph(3, 125)], next_step=paragraph(4, 140),
                guidance=dict(stages=[paragraph(i) for i in range(5, 8)], week=[paragraph(i) for i in range(8, 12)],
                              farewell="\n".join([paragraph(i, 29) for i in range(12, 18)] + [paragraph(18, 99)])))


def test_inventory():
    assert catalog.verified_release("v11") == catalog.digest(catalog.narrative_inventory())
    for column in (0, 1):
        assert len({pair[column] for pair in v11.MOTIVES}) == 44


@pytest.mark.parametrize("lang,question,expected", [
    ("zh", "第一次带插画摆摊要报名吗", 2), ("zh", "我要不要搬去另一座城市", 1),
    ("zh", "怎么和妹妹商量照顾爸爸", 1), ("zh", "奶奶的遗物该如何处理", 1),
    ("th", "ควรย้ายบ้านไหม", 1), ("th", "เลิกฝึกดีไหม", 1), ("zh", "如何邀请同事去爬山", 0),
])
def test_open_questions(lang, question, expected):
    notes = {}
    v11.enrich(notes, dict(question=question, language=lang, cards=[dict(id=17, reversed=True)]))
    assert notes["inner_tension"] == [v11.MOTIVES[35][int(lang == "th")]]
    assert len(notes.get("distinctions", [])) == expected


def test_continuation_moves_past_the_opening():
    opening = "也可能只是喜欢清静。区别在于，你愿不愿意被认出来。"
    assert v11.card_language_issue("另一种可能，你只是珍惜不被打扰的空间。", "zh", opening)
    assert v11.card_language_issue("这张是这个尺寸，价格是这些，您可以慢慢看。", "zh")
    assert not v11.card_language_issue("这张的价格写在背面，您可以翻过来看。", "zh", opening)
    assert v11.card_language_issue("อีกคำอธิบายคือเขาอยากพัก", "th", "อีกความเป็นไปได้คือเขาเหนื่อย")


def test_repair_targets():
    bundle = dict(language="zh", frozen_preview=dict(headline="", cards=[]))
    payload = sample_tail(dict(library_notes={}, language="zh", cards=[]))
    payload["guidance"] = SimpleNamespace(**payload["guidance"])
    story = SimpleNamespace(**payload, cards=[])
    errors = set()

    def check():
        v11.review(story, bundle, lambda key, *_: errors.add(key))

    check()
    assert not errors
    story.guidance.week[0] = "确认主办方公布的场地费用和入场规则。" + story.guidance.week[0]
    story.guidance.week[1] = "核对主办方公布的场地花费和入场规定。" + story.guidance.week[1]
    story.summary = "很有希望。"
    story.guidance.farewell = "你可以的。"
    story.synthesis[1] += "逐步建立反馈机制。"
    story.next_step = "耐心等待。"
    story.guidance.stages[0] = "先看情况。"
    check()
    assert errors == {"summary", "synthesis", "guidance_week", "guidance_stages", "guidance_farewell", "next_step"}
