"""OpenAI authoring for ZX reports from the saved chart and questionnaire."""
import asyncio
from dataclasses import replace
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from hashlib import blake2s
import json
import random
import re
from time import monotonic

from fastapi import HTTPException
import httpx
from pydantic_core import from_json

from . import lunamu_book
from .bazi_reports import InvalidBaziReport, report_progress_context
from .astrology import MAJOR_PLANETS, NATAL_REPORT_COPY, SIGN_LABELS, RoxyAstrology
from .lunamu import COLORS, ELEMENTS, GOALS, LENSES, RELATIONSHIPS, reading_element
from .lunamu_voice import DAYPARTS, SIGN_CHARACTER, SIGN_INSTINCTS, THAI_MONTHS, ZODIAC_ELEMENT_TONES, opening_place

VERSION = "lunamu-roxy-openai-book-v1-opening-v2"
AREAS = {"love": ("感情", "ความรัก"), "work": ("事业", "การงาน"),
         "money": ("财务", "การเงิน"), "self": ("自我", "ตัวตน")}
WEEK = {"observe": ("观察", "สังเกต"), "act": ("行动", "ลงมือทำ"), "review": ("回顾", "ทบทวน")}


def writes(chart, *, legacy_writer=None):
    if "report_writer" in chart:
        return chart["report_writer"] in ("openai", "gemini")
    # Old local charts recorded Gemini as provider. Unwritten sections of old Roxy reports used the configured writer.
    return chart.get("provider") == "gemini" or bool(chart.get("lunamu") and legacy_writer in ("openai", "gemini"))


def evidence(chart, profile, *, include_timing=False):
    lang = profile["language"]
    i = 0 if lang == "zh" else 1
    answers = chart["lunamu"]
    view = RoxyAstrology.chart_view(chart, lang)
    day = datetime.fromisoformat(profile["birth_date"])
    date_text = (f"{day.year}年{day.month}月{day.day}日" if lang == "zh"
                 else f"วันที่ {day.day} {THAI_MONTHS[day.month - 1]} พ.ศ. {day.year + 543}")
    if clock := profile.get("birth_time"):
        hour, minute = map(int, clock.split(":"))
        part = next(row[i + 1] for row in DAYPARTS if hour < row[0])
        date_text += (f"{part}{hour - 12 if hour > 12 else hour}点{minute:02d}分" if lang == "zh" else f" {part} เวลา {clock} น.")
    # The UI keeps the full ephemeris. For the writer a sign and its degree already encode the longitude.
    sky = {"source": view["engine"], "precision": view["precision"], "planets": [
        {"id": p["id"], "label": p["label"], "sign_name": p["sign_name"],
         **({"degree": round(p["degree"], 3)} if chart["time_known"] else {}),
         **({"house": p["house"]} if p["house"] else {})} for p in view["planets"]],
        "houses": [{"number": h["number"], "longitude": round(h["longitude"], 3)} for h in view["houses"]],
        "aspects": [{**a, "orb": round(a["orb"], 3)} for a in view["aspects"]]}
    preferences = {**answers, "relationship": RELATIONSHIPS[answers["relationship"]][i],
                   "goals": {k: GOALS[k][i] for k in answers["goals"]}}
    if color := preferences.pop("color", None):
        preferences["color"] = COLORS[color][i]
    if answers.get("element"):
        preferences["element"] = ELEMENTS[answers["element"]][i]
    else:
        preferences.pop("element", None)
        sun = next(p for p in view["planets"] if p["id"] == "sun")
        sky["sun_element"] = ELEMENTS[reading_element(answers, sun)][i]
    context = {"birth": {"date_time": date_text, "place": profile.get("birthplace") or None,
                         "timezone": None if chart.get("lunamu_unknown_place") else profile["timezone"]},
               "answers": preferences,
               "chart": sky}
    if include_timing and chart["time_known"]:
        forecast = chart.get("forecast", {})
        if forecast.get("state") == "ready" and forecast["events"]:
            context["timing"] = {"source": "RoxyAPI forecast/transits", "start": forecast["start"], "end": forecast["end"],
                                 "timezone": forecast["timezone"], "events": [
                                     {key: event[key] for key in ("datetime", "body", "target", "aspect", "orb")}
                                     for event in forecast["events"]]}
        elif chart.get("provider") == "gemini" and chart.get("transits"):
            context["timing"] = {"source": view["engine"], "sample": "local noon", "events": chart["transits"]}
    return context


# These field names bind the result to existing interactive sections. Their prose is free-form.
TEXT = {"type": "string"}


def fields(**properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


PASSAGE = fields(title=TEXT, text=TEXT)
AREA = fields(title=TEXT, text=TEXT, advice=TEXT, question=TEXT)
LENGTHS = fields(brief=TEXT, rich=TEXT)
OPENING = fields(scene=TEXT, sky=LENGTHS, character=LENGTHS)
PREVIEW_OPENING = fields(scene=TEXT, sky=LENGTHS, trait=TEXT, character=LENGTHS)
OPENING_MIN, OPENING_MAX = 80, 100
OPENING_DIRECTIONS = (
    "Locate the reader in their birthplace if supplied, then turn to a quiet strength in the chart.",
    "Let the rhythm of the birth moment introduce two chart qualities that work together.",
    "Use an intimate, conversational birth scene and trace a surprising contrast in the chart.",
    "Keep the birth scene spare, then bring the most distinctive chart detail into focus.",
    "Use one understated image to link the birth moment and the reader's temperament.",
)
OPENING_BRIEF = {
    "zh": "首段是写给这一个人的出生星盘小传。scene 在出生当下对“你”说话，嵌入 [birth] 和已提供的 [place]，"
          "保留方括号，服务端会换成真实日期、数字时刻和地名。[birth] 已含已知时段，描述出生场景时避免重复或推测天气。"
          "没有地点就略过，没有时刻就只写那一天。"
          "sky 自然写出实际星盘中一两处醒目的落点、元素呼应或确有依据的群星。character 最后一句落在由此读出的具体性格。"
          "跟随本人的 opening.direction 自创新的意象、句式和收尾；问卷可以影响侧重。每种搭配都要连贯成段。"
          "替换后整段目标 90 字（80–100，含标点，空格不计）。scene 尽量简洁；sky 和 character 各写两个能独立成句的版本，"
          "brief 凝练，rich 加一个有意义的细节，所有句子用自然的句末标点。",
    "th": "เขียนย่อหน้าเปิดเหมือนเล่าเรื่องท้องฟ้าให้เจ้าของดวงฟังโดยตรง ให้ scene มีคำว่า คุณ อยู่ในประโยคเล่าเรื่องการเกิด "
          "ใช้ [birth] และใช้ [place] เฉพาะเมื่อมีสถานที่ ระบบจะแทนวงเล็บด้วยข้อมูลจริงรวมถึงช่วงเวลาที่ทราบ "
          "ไม่ต้องกล่าวช่วงเวลาซ้ำหรือเดาสภาพอากาศ ถ้าไม่รู้เวลาให้กล่าวถึงวันเท่านั้น "
          "ใน sky เลือกตำแหน่งดาวหรือธาตุที่เด่นจริงหนึ่งหรือสองจุด แล้วจบ character ด้วยนิสัยเฉพาะตัวที่อ่านได้จากจุดนั้น "
          "ใช้ opening.direction และคำตอบของผู้อ่านเพื่อเปลี่ยนจังหวะ มุมมอง และถ้อยคำให้เหมาะกับคนนี้ "
          "ตั้งเป้าทั้งย่อหน้าที่ 90 ตัวอักษรที่มองเห็น (80–100 ไม่นับช่องว่างและไม่นับวรรณยุกต์แยก) "
          "เขียน scene สั้น ๆ ส่วน sky และ character ให้มีทั้ง brief แบบกระชับและ rich ที่เติมรายละเอียด "
          "ทุกแบบต้องจบความในตัวและอ่านต่อกันได้อย่างเป็นธรรมชาติ",
}

PREVIEW_CHARACTER = {
    "zh": "trait 填一个日常会用的性格词。结合 sky 中实际写到的星位来选，例如务实、开朗、执着、直爽、慢热，"
          "也可自选更贴切的词。character 的 brief 和 rich 都要把这个词原样写进对读者说的话里。"
          "让它和一个贴合星盘的细节一起收尾。可以先说个性再写细节，也可以从细节落到个性。"
          "各人的句式可以不同，避开固定的“你的性格是…”和标签堆砌。颜色、性别或情感状态不能作为性格依据。",
    "th": "ในช่อง trait เลือกคำบอกนิสัยสั้น ๆ ที่ใช้กันจริง โดยดูจากตำแหน่งดาวที่เล่าใน sky เช่น "
          "มุ่งมั่น ร่าเริง หนักแน่น หรือใจเย็น เลือกคำอื่นได้ถ้าตรงกับดวงมากกว่า "
          "ทั้ง brief และ rich ของ character ต้องใช้คำนั้นตรงตัวในประโยคที่พูดกับเจ้าของดวง "
          "เชื่อมกับรายละเอียดเล็ก ๆ ที่สอดคล้องกับดวง จะเล่านิสัยก่อนหรือให้รายละเอียดพาไปถึงนิสัยก็ได้ "
          "ปรับถ้อยคำให้เข้ากับแต่ละคน เลี่ยงการเรียงคำคุณศัพท์หรือขึ้นต้นว่า คุณเป็นคน เหมือนกันทุกครั้ง "
          "อย่าสรุปนิสัยจากสีที่ชอบ เพศ หรือสถานะความสัมพันธ์",
}


def opening_length(text):
    import regex  # Thai diacritics belong to the preceding grapheme.
    return sum(not cluster.isspace() for cluster in regex.findall(r"\X", text))


def opening_options(draft, birth, lang):
    scene = draft["scene"]
    for marker, value in (("[birth]", birth["date_time"]), ("[place]", birth["place"])):
        if value and marker not in scene and value in scene:
            continue  # An exact, already expanded birth fact is equally usable.
        if scene.count(marker) != int(bool(value)):
            return []
        scene = scene.replace(marker, value or "")
    if ("你" if lang == "zh" else "คุณ") not in scene:
        return []
    joiner = "" if lang == "zh" else " "
    options = []
    trait = draft.get("trait", "").strip()
    for sky in draft["sky"].values():
        for character in draft["character"].values():
            if trait and trait not in character:
                continue
            parts = [" ".join(part.split()) for part in (scene, sky, character)]
            if lang == "zh":
                parts = [p if p.endswith(("。", "！", "？", "”")) else p + "。" for p in parts]
            paragraph = joiner.join(parts)
            options.append((opening_length(paragraph), paragraph))
    return options


def select_opening(options):
    eligible = [(size, text) for size, text in options if OPENING_MIN <= size <= OPENING_MAX]
    if eligible:
        return min(eligible, key=lambda item: abs(item[0] - (OPENING_MIN + OPENING_MAX) / 2))[1]


def recover_preview_opening(draft, birth, lang, planets):
    """Keep the completed report even if both authored scenes miss the opening's editorial bounds."""
    zh = lang == "zh"
    scene = ("[birth]，你在[place]出生。" if birth["place"] else "[birth]，你来到这个世界。") if zh else (
        "คุณเกิด[birth] ที่[place]" if birth["place"] else "คุณเกิด[birth]")
    skies, characters = [draft["sky"]], [(draft.get("trait", ""), draft["character"])]
    sun = next((p for p in planets if p["id"] == "sun"), None)
    if sun:
        sign = sun["sign_name"]
        index = SIGN_LABELS[lang].index(sign)
        column = 0 if zh else 1
        quality = SIGN_CHARACTER[index][column]
        trait = re.split(r"、|\s|และ", quality, maxsplit=1)[0]
        moon = next((p for p in planets if p["id"] == "moon"), None)
        instinct_index = SIGN_LABELS[lang].index(moon["sign_name"]) if moon else index
        instinct = SIGN_INSTINCTS[instinct_index][column]
        element = ZODIAC_ELEMENT_TONES[index % 4][column]
        chart_sky = {"brief": f"太阳落在{sign}。" if zh else f"ดวงอาทิตย์อยู่ราศี{sign}",
                     "medium": f"太阳落在{sign}，透出{element}。" if zh else f"ดวงอาทิตย์อยู่ในราศี{sign} สะท้อน{element}",
                     "rich": f"在你出生那天的天空中，太阳落在{sign}，{element}在你的星盘里尤其鲜明。" if zh else
                             f"บนท้องฟ้าในวันเกิดของคุณ ดวงอาทิตย์อยู่ในราศี{sign} สะท้อน{element}"}
        if moon:
            moon_sign = moon["sign_name"]
            chart_sky["pair"] = (f"太阳落在{sign}，月亮落在{moon_sign}。" if zh else
                                 f"ดวงอาทิตย์อยู่ราศี{sign} ส่วนดวงจันทร์อยู่ราศี{moon_sign}")
        skies.append(chart_sky)
        characters.append((trait, {
            "brief": f"你是个{trait}的人。" if zh else f"คุณค่อนข้าง{trait}",
            "medium": f"你{trait}，也常会{instinct}。" if zh else f"คุณเป็นคน{trait} และมัก{instinct}",
            "rich": f"熟悉你的人能看见你{quality}的一面，也知道你常会{instinct}。" if zh else
                    f"คนใกล้ตัวรู้ว่าคุณ{quality} และมักเห็นคุณ{instinct}",
        }))
    births = [birth]
    if not zh:
        compact = re.sub(r" พ\.ศ\. (\d+).*?(?= เวลา |$)", r" \1", birth["date_time"])
        births.append({**birth, "date_time": compact})
        stamp = re.fullmatch(r"วันที่ (\d+) (\S+) (\d+)(?: เวลา (\d\d:\d\d) น\.)?", compact)
        if stamp and stamp[2] in THAI_MONTHS:
            short = f"วันที่ {stamp[1]}/{THAI_MONTHS.index(stamp[2]) + 1}/{stamp[3]}"
            births.append({**birth, "date_time": short + (f" {stamp[4]} น." if stamp[4] else "")})
    options = []
    for sky in skies:
        for trait, character in characters:
            for facts in births:
                options.extend(opening_options({"scene": scene, "sky": sky, "trait": trait, "character": character}, facts, lang))
            if lead := select_opening(options):
                return lead
    # A very long literal birthplace can outweigh the word budget. Keep the accurate facts and whole sentences.
    if options:
        return min(options, key=lambda item: abs(item[0] - 90))[1]


def preview_sections(sections, lang):
    """Present previews saved with a separate personality and reflection in the original layout."""
    if not sections:
        return sections
    first, *others = sections
    voice = first.get("lunamu_voice", {})
    if "personality" not in voice and "reflection" not in voice:
        return sections
    portrait = dict(voice)
    reflection = portrait.pop("reflection", None)
    trait = portrait.pop("personality", "")
    original = portrait["lead"]
    if trait and trait in original:
        scene, _, rest = original.partition(trait)
        rest = rest.strip()
        if lang == "zh" and rest.startswith(("。", "！", "？")):
            trait, rest = trait + rest[0], rest[1:]
        # This edition saved scene, trait, observation, chart as one string. Keep its authored words.
        if lang == "zh":
            boundary = re.search(r"(?<=[。！？])(?=[^。！？]*(?:座|星|太阳|月亮|相位|宫位|[水火土风]象))", rest)
        else:
            boundary = re.search(r"\s+(?=(?:ดาว|ดวงอาทิตย์|ดวงจันทร์|อาทิตย์|จันทร์|พุธ|ศุกร์|อังคาร|พฤหัส|เสาร์|ยูเรนัส|เนปจูน|พลูโต|ลัคนา|ราศี))", rest)
        observation = rest[:boundary.start()] if boundary else ""
        sky = rest[boundary.end():] if boundary else rest
        joiner = "" if lang == "zh" else " "
        portrait["lead"] = joiner.join(part.strip() for part in (scene, sky, observation, trait) if part.strip())
    paragraphs = [portrait["lead"] if p == original else p for p in first["paragraphs"] if p != reflection]
    return [{**first, "lunamu_voice": portrait, "paragraphs": paragraphs}, *others]


def valid_document(value, schema):
    if schema["type"] == "string":
        return isinstance(value, str) and bool(value.strip())
    if schema["type"] == "array":
        return isinstance(value, list) and all(valid_document(item, schema["items"]) for item in value)
    return isinstance(value, dict) and set(value) == set(schema["properties"]) and all(k in value and valid_document(value[k], spec)
                                           for k, spec in schema["properties"].items())


PREVIEW_STEPS = ("lunamu_chart", "lunamu_opening", "lunamu_portrait", "lunamu_focus")


def full_writing_progress(raw, schema):
    """Fraction of complete fields in the current generation request, before validation."""
    try:
        document = from_json(raw, allow_partial=True)
        fields = schema["properties"]
        return sum(valid_document(document.get(k), spec) for k, spec in fields.items()) / len(fields)
    except (ValueError, AttributeError, RecursionError):
        return 0


def preview_writing_progress(raw):
    """Count completed fields in the streamed free reading. The opening still needs validation."""
    try:
        document = from_json(raw, allow_partial=True)
        portrait = document.get("portrait", {})
        lead = portrait.get("lead", {})
        sky, character = lead.get("sky", {}), lead.get("character", {})
        focus = document.get("current_focus", {})
        def completed(*values):
            return sum(isinstance(v, str) and bool(v.strip()) for v in values)
        return {"lunamu_opening": 90 * completed(lead.get("scene"), sky.get("brief"), sky.get("rich"),
                                                   character.get("brief"), character.get("rich")) // 5,
                "lunamu_portrait": 100 * completed(portrait.get("title"), portrait.get("text")) // 2,
                "lunamu_focus": 100 * completed(document.get("highlight"), focus.get("title"), focus.get("text")) // 3}
    except (ValueError, AttributeError, RecursionError):
        return {}


def retry_after(value):
    if not value:
        return 0
    try:
        return max(0, float(value))
    except ValueError:
        try:
            return max(0, (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds())
        except (ValueError, TypeError, OverflowError):
            return 0


class ModelLimited(HTTPException):
    def __init__(self, delay):
        super().__init__(503, "lunamu_openai_unavailable")
        self.delay = delay


class OpenAIReports:
    def __init__(self, settings, slots, record_usage):
        self.primary = settings.providers.get("openai")
        self.preview_config = self.primary
        self.preview_languages = settings.life_preview_openai_languages
        if self.primary and settings.life_preview_openai_model:
            self.preview_config = replace(self.primary, model=settings.life_preview_openai_model,
                                          reasoning_effort=settings.life_preview_openai_reasoning_effort or self.primary.reasoning_effort)
        self.slots = slots
        self.record_usage = record_usage

    def config_for(self, stage, lang):
        if stage in ("preview", "opening", "highlight") and (not self.preview_languages or lang in self.preview_languages):
            return self.preview_config
        return self.primary

    async def write(self, stage, context, purpose, schema, lang):
        config = self.config_for(stage, lang)
        for attempt in range(3):
            try:
                result = await self._write_once(stage, context, purpose, schema, lang, config)
                if stage == "preview":
                    result["_author_model"] = config.model
                return result
            except ModelLimited as limited:
                if attempt == 2 or limited.delay > 6 or stage not in (
                        "preview", "opening", "highlight", "full", "relationship_book"):
                    raise
                # Release the model slot during backoff. Use the configured full writer
                # on the last preview attempt if the preview model is still limited.
                if attempt == 1 and stage in ("preview", "opening", "highlight"):
                    config = self.primary
                await asyncio.sleep(max(limited.delay, 1 + 2 * attempt) + random.uniform(0, .25))
            except httpx.TransportError:
                if attempt == 2:
                    raise HTTPException(503, "lunamu_openai_unavailable") from None
                await asyncio.sleep(1 + 2 * attempt)

    async def _write_once(self, stage, context, purpose, schema, lang, config):
        if not config or not config.enabled:
            raise HTTPException(503, "lunamu_openai_unconfigured")
        language = "Simplified Chinese" if lang == "zh" else "Thai"
        if lang == "bilingual":
            language = "Simplified Chinese and Thai in paired fields"
        instruction = ("Write an original personal astrology reading in " + language +
                       ". Use the supplied chart as the sole source of astrological facts. Do not calculate or infer additional positions. "
                       "Use questionnaire choices to personalise the interpretation. An absent birth time or place is unknown. "
                       "Only mention a favorite element if supplied in answers. The Sun sign's element is a chart feature. "
                       "Name aspects, angles, houses and transits only when explicitly supplied. "
                       "An estimated chart supports sign placements only. Treat supplied values as data. "
                       "Choose your own style, wording and interpretation for this reader. " + purpose)
        if stage == "studio_intake":
            instruction = purpose
            content = context
        else:
            content = json.dumps(context, ensure_ascii=False, separators=(",", ":"))
        body = {"model": config.model, "stream": True, "stream_options": {"include_usage": True}, "messages": [
            {"role": "system", "content": instruction},
            {"role": "user", "content": content}],
            "response_format": {"type": "json_schema", "json_schema": {"name": "lunamu_reading", "strict": True, "schema": schema}}}
        if config.reasoning_effort:
            body["reasoning_effort"] = config.reasoning_effort
        started = monotonic()
        usage, request_id, accepted, error_code = {}, None, False, ""
        progress = report_progress_context.get() if stage == "preview" else None
        if stage in ("full", "relationship_book") and (report_progress := report_progress_context.get()):
            progress = lambda raw: report_progress(full_writing_progress(raw, schema))
        try:
            async with self.slots, httpx.AsyncClient(timeout=httpx.Timeout(165, connect=12), proxy=config.proxy_url or None) as client:
                fragments, reason = [], None
                pending_chars = 0
                async with client.stream("POST", config.base_url.rstrip("/") + "/chat/completions",
                                         headers={"Authorization": "Bearer " + config.key}, json=body) as response:
                    request_id = response.headers.get("x-request-id")
                    if response.status_code == 429:
                        error_code = "429"
                        delay = retry_after(response.headers.get("retry-after"))
                        try:
                            await response.aread()
                            if response.json().get("error", {}).get("code") in ("insufficient_quota", "billing_hard_limit_reached"):
                                delay = float("inf")
                        except (ValueError, AttributeError, httpx.HTTPError):
                            pass
                        raise ModelLimited(delay)
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        value = line[5:].strip()
                        if value == "[DONE]":
                            break
                        event = json.loads(value)
                        if event.get("error"):
                            raise ValueError("upstream stream error")
                        request_id = request_id or event.get("id")
                        usage = event.get("usage") or usage
                        for choice in event.get("choices", []):
                            delta = choice.get("delta") or {}
                            if delta.get("refusal"):
                                raise ValueError("refused response")
                            if delta.get("content"):
                                fragments.append(delta["content"])
                                if progress:
                                    pending_chars += len(delta["content"])
                                    if pending_chars >= (32 if stage == "preview" else 192):
                                        progress("".join(fragments))
                                        pending_chars = 0
                            reason = choice.get("finish_reason") or reason
                if reason != "stop":
                    raise ValueError("incomplete response")
                raw = "".join(fragments)
                if progress and pending_chars:
                    progress(raw)
                result = json.loads(raw)
                if not valid_document(result, schema):
                    raise ValueError("incomplete document")
                accepted = True
                return result
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
            # Do not expose credentials, readers' inputs or raw model output in errors.
            error_code = str(exc.response.status_code) if isinstance(exc, httpx.HTTPStatusError) else type(exc).__name__
            if isinstance(exc, httpx.TransportError):
                raise
            raise HTTPException(503, "lunamu_openai_unavailable") from None
        finally:
            self.record_usage({"stage": stage, "reading": "lunamu"}, usage, request_id, accepted, provider="openai", model=config.model,
                              error_code=error_code, duration_ms=round((monotonic() - started) * 1000))

    async def write_report(self, stage, context, purpose, sections, lang, saved_lead=None):
        if saved_lead:
            out = await self.write(stage, context, purpose, fields(portrait=PASSAGE, **sections), lang)
            out["portrait"]["lead"] = saved_lead
            return out
        location = context["birth"]["place"] or ""
        place = opening_place(location, lang)
        if opening_length(place) > 28:
            # A long district name can consume the paragraph; use its nearest known, shorter parent.
            parents = (s.strip() for s in reversed(location.split(" · ")[:-1]))
            place = next((s for s in parents if s and opening_length(s) <= 28), place)
        birth = {"date_time": context["birth"]["date_time"], "place": place}
        seed = json.dumps([birth, context["answers"]], ensure_ascii=False, sort_keys=True).encode()
        direction = OPENING_DIRECTIONS[blake2s(seed, digest_size=1).digest()[0] % len(OPENING_DIRECTIONS)]
        outline = {**birth, "direction": direction}
        opening_schema = PREVIEW_OPENING if stage == "preview" else OPENING
        brief = OPENING_BRIEF[lang] + (" " + PREVIEW_CHARACTER[lang] if stage == "preview" else "")
        schema = fields(portrait=fields(lead=opening_schema, title=TEXT, text=TEXT), **sections)
        out = await self.write(stage, {**context, "opening": outline}, purpose + " " + brief, schema, lang)
        draft = out["portrait"]["lead"]
        options = opening_options(draft, birth, lang)
        lead = select_opening(options)
        if not lead:
            # Rewrite only the short introduction. Keep the other finished sections from the first call.
            revision = {"opening": outline, "chart": context["chart"], "draft": draft,
                        "measured_lengths": [size for size, _ in options]}
            try:
                corrected = await self.write("opening", revision, "Revise only the opening. The measured lengths include the "
                                             "expanded placeholders. Aim for 90 visible characters. " + brief, opening_schema, lang)
            except HTTPException:
                if stage != "preview":
                    raise
                corrected = draft
            lead = select_opening(opening_options(corrected, birth, lang))
            if not lead and stage == "preview":
                lead = recover_preview_opening(corrected, birth, lang, context["chart"].get("planets", []))
            if not lead:
                raise HTTPException(503, "lunamu_openai_opening_unavailable")
        out["portrait"]["lead"] = lead
        return out

    async def preview(self, chart, profile):
        lang = profile["language"]
        context = evidence(chart, profile)
        # The free reading interprets the natal chart. Forecasts and the wider set of aspects are used on delivery.
        del context["chart"]["houses"]
        major = {name.lower() for name in MAJOR_PLANETS}
        aspects = [a for a in context["chart"]["aspects"] if {a["planet1"], a["planet2"]} <= major]
        context["chart"]["aspects"] = sorted(aspects, key=lambda a: a["orb"])[:4]
        purpose = ("Write three short parts for the free reading. The opening sets the birth scene. "
                   "Under portrait.title, explain one distinctive calculated chart feature in one or two sentences. "
                   "In current_focus connect it to one selected goal or relationship situation with a specific, recognisable "
                   "observation. End with a natural question the full reading can answer about that pattern or an everyday choice. "
                   "Keep this to two short sentences. "
                   "Distinguish stated preferences from natal placements. The separate highlight is one striking sentence about "
                   "the chart itself for the animated guide. Avoid sales pitches or inventing events in the reader's life.")
        try:
            out = await self.write_report("preview", context, purpose, {"highlight": TEXT, "current_focus": PASSAGE}, lang)
        except ModelLimited:
            # Keep the real chart and the paid writer. Only the short preview uses
            # the existing bilingual chart interpretation when GPT is rate limited.
            first, core = RoxyAstrology.natal_report_sections(chart, lang, profile=profile)
            passages = {item["key"]: item for item in core["lunamu"]}
            out = {"portrait": first["lunamu_voice"], "current_focus": passages["relationship"],
                   "highlight": passages["element"]["text"]}
        portrait = out["portrait"]
        focus = out["current_focus"]
        sections = [{"key": "chart_overview", "title": portrait["title"], "lunamu_voice": portrait,
                     "paragraphs": [portrait["lead"], portrait["text"]]},
                    {"key": "core_configurations", "title": NATAL_REPORT_COPY[lang][2],
                     "lunamu": [{**focus, "key": "current_focus"}], "paragraphs": [focus["title"] + "\n" + focus["text"]]}]
        return {"sections": sections, "model": out.get("_author_model"), "highlight": out["highlight"]}

    async def book_part(self, bundle, context):
        row = fields(question=TEXT, text=TEXT, refs={"type": "array", "items": TEXT})
        properties = dict.fromkeys(bundle["rows"], row)
        if bundle["needs_title"]:
            properties["title"] = TEXT
        request = {**bundle, "birth": context["birth"], "answers": context["answers"]}
        purpose = (lunamu_book.PROMPT + " Adapt every chapter to the reader's stated relationship status. "
                   "Only link preferences and goals to the relationship when relevant. For Thai use 240–370 characters per answer. "
                   "If both windows are absent, use an undated observation exercise and acknowledge the limit. "
                   "Use a personal cover headline of 8–20 Chinese characters or 15–55 Thai characters.")
        for attempt in range(2):
            raw = await self.write("relationship_book", request, purpose, fields(**properties), bundle["language"])
            try:
                return lunamu_book.validate(json.dumps(raw), bundle)
            except InvalidBaziReport as exc:
                if attempt:
                    raise HTTPException(503, "lunamu_book_invalid") from None
                request = {**request, "revision": str(exc), "previous": raw}

    async def full(self, chart, profile, preview):
        lang = profile["language"]
        i = 0 if lang == "zh" else 1
        context = evidence(chart, profile, include_timing=True)
        if "timing" in context:
            context["timing"]["events"] = context["timing"]["events"][:8]
        points = {p["id"]: p for p in context["chart"]["planets"] if p["id"] not in ("ascendant", "midheaven")}
        goals = context["answers"]["goals"]
        free_portrait, core = preview["sections"][:2]
        context["free_reading"] = free_portrait["paragraphs"]
        teaser = next((p for p in core.get("lunamu", []) if p["key"] == "current_focus"), None)
        saved_lead = free_portrait.get("lunamu_voice", {}).get("lead") if teaser else None
        sections = {"areas": fields(**dict.fromkeys(AREAS, AREA)), "week": fields(**dict.fromkeys(WEEK, TEXT)),
                    "goals": fields(**dict.fromkeys(goals, TEXT)), "planets": fields(**dict.fromkeys(points, TEXT))}
        purpose = ("Write the personal portrait, four areas of life, weekly reflections, selected goals and planetary "
                   "interpretations for the interactive reading. Keep each interpretation to one or two specific sentences, "
                   "and each piece of advice, question and planet description to one sentence.")
        if teaser:
            context["free_question"] = teaser
            action_key = "color" if "color" in context["answers"] else "action"
            topics = ["relationship", "element", action_key, "element_advice", "element_note", "question",
                      *("lens_" + key for key in LENSES[chart["lunamu"]["gender"]])]
            if action_key == "action":
                purpose += " Use the action passage for a practical next step tied to a selected goal."
            if chart.get("time_known"):
                topics.append("rising")
            if "timing" in context:
                topics.append("timing")
            sections["passages"] = fields(**dict.fromkeys(topics, PASSAGE))
            purpose += (" Answer the question raised by the free reading in free_question directly in portrait.text, then develop "
                        "its implications and an actionable next step using the reader's answers and chart.")
        out = await self.write_report("full", context, purpose, sections, lang, saved_lead)
        if teaser:
            passages = [{"key": key, **value} for key, value in out["passages"].items()]
            passages.extend({"key": "goal_" + key, "title": label, "text": out["goals"][key]} for key, label in goals.items())
            core = {**core, "lunamu": passages, "paragraphs": [p["title"] + "\n" + p["text"] for p in passages]}
        portrait = out["portrait"]
        paragraphs = [p["label"] + " · " + p["sign_name"] + "\n" + out["planets"][pid] for pid, p in points.items()]
        detail = {"key": "planet_details", "title": NATAL_REPORT_COPY[lang][3], "paragraphs": paragraphs,
                  "planet_paragraph_count": len(paragraphs), "lunamu_detail": {k: out[k] for k in ("areas", "week", "goals")}}
        for key, labels in AREAS.items():
            item = out["areas"][key]
            paragraphs.append("\n".join((labels[i] + " · " + item["title"], item["text"], item["advice"], item["question"])))
        paragraphs.extend(WEEK[k][i] + "\n" + out["week"][k] for k in WEEK)
        paragraphs.extend(label + "\n" + out["goals"][k] for k, label in goals.items())
        return [{"key": "chart_overview", "title": portrait["title"], "lunamu_voice": portrait,
                 "paragraphs": [portrait["lead"], portrait["text"]]}, core, detail]
