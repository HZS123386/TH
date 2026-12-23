"""Offline constraints for the forecast edition, independent of a particular reader."""
from types import SimpleNamespace

import pytest

from backend.app.tarot_library import catalog, v12


def add_forecast(draft, language):
    zh = language == "zh"
    draft["guidance"]["stages"][0] = (
        "第一次谈起这件事，两个人也许都有些生疏。起初你们会谈几句近况，等到说起上回一起去过的地方，原本匆匆的脚步才会慢下来，话也比刚才多了一点。很可能有人先问起当时还有谁在场，听到熟悉的名字，两个人都笑了。"
        if zh else "ครั้งแรกคุณทั้งสองอาจยังไม่ค่อยคุ้นกัน จนมีคนหยิบเรื่องที่เคยทำด้วยกันมาพูด บทสนทนาก็น่าจะยาวขึ้น")
    draft["guidance"]["stages"][1] = (
        "你讲完手边的一件事，我更看好对方顺着你刚说过的细节问一句后来呢。下一回周围的人转去说别的，你们或许还能把没来得及说完的话接上，这一刻才让你觉得熟悉。"
        if zh else "ระหว่างคุยเขาน่าจะถามถึงเรื่องที่คุณเล่า แม้เพื่อนจะเปลี่ยนเรื่องไปแล้ว เขาอาจหันมาถามว่าสุดท้ายเกิดอะไรขึ้น")
    draft["guidance"]["stages"][-1] = (
        "下一回遇到同一件事，对方也许会先把上次没谈完的部分说完。你会有点意外，原来对方还记得你提过的细节。若仍要你一个人从头说到尾，先前那一回的耐心就还不能算两个人已经能自在地交谈了。"
        if zh else "ครั้งต่อไปเขาอาจหยิบเรื่องเดิมมาถามต่อ แต่ถ้าคุณต้องเป็นฝ่ายเริ่มทุกครั้งก็ยังบอกไม่ได้ว่าคุยได้สบายใจแล้ว")
    if len(draft["cards"]) == 3:
        card = draft["cards"][2]
        turn = "等下次见面，若他仍然没有接话，就还得慢一点。" if zh else " ถ้าพบกันอีกแต่ยังเงียบก็คงต้องรอ"
        card["interpretation"] = card["interpretation"].replace("\n\n", turn + "\n\n")


def test_edition():
    assert catalog.verified_release("v12") == catalog.digest(catalog.forecast_inventory())
    for lang in ("zh", "th"):
        for refs in (True, False):
            prompt = v12.prompt(lang, "continuation", references=refs, headline_limit=160)
            assert v12.FOLLOW_THROUGH[lang] in prompt
            assert ("[[card_1]]" in prompt) is refs


def test_style_is_not_a_rewrite_trigger():
    assert not v12.speech_issue("从牌面来看，机会不大。", "zh")
    assert v12.speech_issue("可以直接问某某先生。", "zh")


def test_future_requires_an_event_but_no_counterexample():
    advice = "\n\n如果她点头，就说声好。如果没有，就改天再问。"
    assert v12.future_issue("你们的关系会变好。" + advice, "zh")
    assert v12.future_issue("后来你们的关系可能会改善，但局势未必会明朗。" + advice, "zh")
    assert not v12.future_issue("散场后，她也许会折回来问你刚才那件事的下文。若只在别人问起才回答，就还谈不上恢复亲近。" + advice, "zh")
    assert v12.future_issue("ความสัมพันธ์น่าจะดีขึ้น", "th")
    assert not v12.future_issue("เขาอาจหยิบเรื่องที่คุยกันมาถามอีก แต่ถ้าตอบแค่ตอนที่คุณถามคงต้องรอ", "th")


def test_forecast_language_keeps_context():
    for sentence in ("你想问问他后来怎样了。", "如果他回去以后还有话想说，就听他讲。", "她还记得你提过的那件小事。"):
        assert not v12.speech_issue(sentence, "zh")
    preview = v12.prompt("zh", "preview", references=False, headline_limit=140)
    assert "140" in preview and "required_timeframe" in preview and "id、reversed" in preview
    assert "farewell" not in preview


def test_stages_have_their_own_repair_target():
    story = SimpleNamespace(cards=[], summary="", synthesis=[], next_step="", guidance=SimpleNamespace(
        stages=["信心会改善。", "关系会好转。", "一切都会更好。"], week=[], farewell=""))
    errors = []
    v12.review(story, {"language": "zh"}, lambda key, path, message: errors.append(path))
    assert errors == [("guidance", "stages")]


def test_advice_cannot_stand_in_for_forecast():
    assert v12.stages_issue(["先问他再说。", "也许他会回答，你可以试着继续。", "若他不答，不必追问。"], "zh")
    assert not v12.stages_issue(["一开始你也许会有些紧张。", "他大概会把手上的事放下来。", "若还是匆匆道别，就还说不上亲近。"], "zh")
    assert v12.stages_issue(["คุณควรเริ่มก่อน", "ให้ลองอีกครั้ง", "ถ้ายังไม่พร้อมก็อย่าเพิ่งถาม"], "th")
    assert not v12.stages_issue(["他会给你发消息。", "你们会约在周末碰面。", "他会提起上次聊到的事。"], "zh")
    assert not v12.stages_issue(["เขาทักมา", "เขาชวนไปกินข้าว", "เขานัดเจอคุณอีกครั้ง"], "th")


@pytest.mark.parametrize("language", ["zh", "th"])
@pytest.mark.parametrize("phase", ["preview", "continuation"])
def test_open_question_guidance_is_scoped(language, phase):
    from backend.app import tarot_library as library, tarot_readings as readings

    bundle = dict(language=language, include_synthesis=True, library_version="v12", tarot_phase=phase)
    for scene in (library.ROXY_SCENE, "exam_readiness"):
        prompt = readings.TarotWriter.prompt(None, dict(bundle, library_scene=scene))
        assert (v12.OPEN_QUESTION[language] in prompt) == (scene == library.ROXY_SCENE)


@pytest.mark.parametrize("language", ["zh", "th"])
def test_direct_continuation_and_card_notes(language):
    from backend.app import tarot_readings as readings

    if language == "zh":
        text = ("平时练过的题这次会换个问法，前面几步仍然用得上。最费时间的是读题，尤其是两句话里换了一个数字的地方。"
                "刚开始你会觉得眼熟，写到一半才发现问的方向变了。等你把最后一句重新读完，就知道该从哪一步重新算了。")
        action = ("今天找一份没见过的题，给自己计一次时。做完先别对答案，把你花时间最多的那道题圈出来，"
                  "再看看究竟是读题太急，还是有一步需要重新练。")
    else:
        text = ("ข้อสอบจะเปลี่ยนวิธีถามแต่ขั้นตอนที่ฝึกมายังช่วยได้ ตอนแรกคุณน่าจะคุ้นโจทย์ "
                "พอเขียนไปสักพักจะเห็นว่าเขาถามอีกอย่าง อ่านประโยคท้ายอีกทีแล้วจะรู้ว่าควรเริ่มคิดตรงไหน")
        action = "วันนี้ลองจับเวลาทำข้อสอบชุดใหม่สักครั้ง วงข้อที่ใช้เวลานานที่สุดแล้วดูว่าติดตรงไหนก่อนเปิดเฉลย"
    bundle = dict(language=language, cards=[dict(id=i, reversed=False) for i in range(3)],
                  library_scene="exam_readiness", library_version="v12", spread="exam",
                  frozen_preview={"cards": [{"interpretation": "x" * 60}]})
    notes = {}
    v12.enrich(notes, bundle)
    assert notes["answer_focus"] and len(notes["turning_points"]) == 3
    bundle["tarot_phase"] = "continuation"
    assert "position_actions" not in notes
    v12.enrich(notes, bundle)
    assert len(notes["position_actions"]) == 3
    bundle["library_scene"] = "roxy_general"
    bundle["cards"][0]["reversed"] = True
    other = {}
    v12.enrich(other, bundle)
    assert "answer_focus" not in other and "position_actions" not in other
    assert other["turning_points"][0] != notes["turning_points"][0]
    assert other["turning_points"][1:] == notes["turning_points"][1:]
    valid = text + "\n\n" + action
    assert not readings.continuation_paragraph_issue(valid, bundle, 0)
    assert readings.continuation_paragraph_issue(text, bundle, 0)
    bundle["library_version"] = "v11"
    assert "conditions" in readings.continuation_paragraph_issue(valid, bundle, 0)
    prompt = v12.prompt(language, "continuation", references=True, headline_limit=160)
    assert all(word not in prompt for word in ("two explicit conditions", "两个明确条件词", "สองเงื่อนไข"))


def test_thai_capacity_only_for_merged_v12_cards():
    from backend.app import tarot_readings as readings

    style = readings.MIRA_THREE
    bundle = dict(language="th", library_version="v12", report_style=style)
    for lang, version, expected in (("th", "v12", 400), ("zh", "v12", 260), ("th", "v11", 260)):
        request = dict(bundle, language=lang, library_version=version)
        assert readings.continuation_capacity("ก" * 158, lang, style, bundle=request) == expected
    assert readings.continuation_capacity("ก" * 60, "th", style, bundle=bundle) == 420


def test_one_prediction_cannot_fill_several_stages():
    for lang, sentence in (("zh", "若等到回信，也许会约你谈谈"), ("th", "ถ้าเขาตอบเขาอาจนัดคุยอีก")):
        assert v12.stages_issue([sentence, sentence + "…", sentence + "！"], lang)


def test_reject_copied_directions_and_local_draft_loops():
    assert v12.speech_issue("中段写一件出乎预料的小事，比如编辑突然回信。", "zh")
    assert v12.speech_issue("สามช่วงต้องเดินหน้า", "th")
    line = "ความหวังในหนึ่งเดือนข้างหน้าอาจกลับมาในรูปแบบของข่าวดีเล็ก ๆ"
    assert not v12.speech_issue(line, "th")
    assert v12.speech_issue(line + " " + line, "th")
