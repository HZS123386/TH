"""Write one grounded H5 natal reading, retaining sentence boundaries for free access."""
import json
import re
import time
from functools import lru_cache

import httpx
from pydantic_core import from_json

from .astrology import ASPECTS, LANGUAGE_COLUMNS, NATAL_READING, PLANETS, SIGN_LABELS, SIGNS, RoxyAstrology, house_label
from .bazi_reports import BaziReports, language_matches, publish_report_progress, report_progress_context
from .config import ProviderConfig

BASE = "https://generativelanguage.googleapis.com/v1beta"
LAYERS = ("identity", "tensions", "life_scene", "timing")
UNKNOWN_TIME = {"zh": "出生时间待确认", "en": "Unconfirmed birth time", "th": "ยังไม่ยืนยันเวลาเกิด",
                "vi": "Chưa xác nhận giờ sinh", "my": "မွေးချိန် မသေချာ", "km": "ពេលកើតមិនច្បាស់",
                "lo": "ເວລາເກີດຍັງບໍ່ແນ່ນອນ", "ms": "Waktu lahir belum disahkan", "id": "Waktu lahir belum pasti"}
TRANSIT_LABELS = {"zh": ("行运", "本命"), "en": ("Transiting", "Natal"), "th": ("ดาวจร", "ดวงกำเนิด"),
                  "vi": ("Quá cảnh", "Bản mệnh"), "my": ("လက်ရှိ", "မွေးဇာတာ"), "km": ("បច្ចុប្បន្ន", "កំណើត"),
                  "lo": ("ດາວຈອນ", "ດວງກຳເນີດ"), "ms": ("Transit", "Kelahiran"), "id": ("Transit", "Kelahiran")}
TITLES = {
    "zh": ("人格底色", "核心张力", "你的现实处境", "当前的时间主题"),
    "en": ("How you come across", "Inner tensions", "Your everyday situation", "Why now"),
    "th": ("ตัวตนและภาพที่คนอื่นเห็น", "แรงดึงภายในใจ", "สถานการณ์ในชีวิตคุณ", "จังหวะในช่วงนี้"),
    "vi": ("Bạn trong mắt người khác", "Giằng co bên trong", "Tình huống đời sống", "Nhịp điệu hiện tại"),
    "my": ("ကိုယ်ရည်ကိုယ်သွေး", "အတွင်းစိတ်ပဋိပက္ခ", "လက်တွေ့ဘဝ", "ယခုကာလ"),
    "km": ("អត្តចរិតរបស់អ្នក", "ភាពតានតឹងក្នុងចិត្ត", "ស្ថានភាពជាក់ស្តែង", "ចង្វាក់ពេលនេះ"),
    "lo": ("ຕົວຕົນຂອງເຈົ້າ", "ຄວາມຂັດແຍ້ງໃນໃຈ", "ສະຖານະການຊີວິດ", "ຈັງຫວະໃນຕອນນີ້"),
    "ms": ("Diri dan tanggapan orang", "Tarikan dalaman", "Situasi harian anda", "Mengapa sekarang"),
    "id": ("Diri dan kesan pertama", "Ketegangan batin", "Situasi sehari-hari", "Mengapa sekarang"),
}
# Birth details are inserted locally after the interpretive phrases and their chart references are validated.
OPENING = {
    "zh": ("从这张星盘看，你是一个{trait}的人", "结合你的出生资料（{birth}），{pattern}，尤其在{area}上，{emphasis}"),
    "en": ("Your chart suggests a personality that is {trait}", "Based on your birth details ({birth}), {pattern}, especially in {area}, where {emphasis}"),
    "th": ("พื้นดวงนี้สะท้อนบุคลิกที่{trait}", "จากข้อมูลเกิดของคุณ ({birth}) {pattern} โดยเฉพาะเรื่อง{area} คุณมักจะ{emphasis}"),
    "vi": ("Lá số này cho thấy bạn là người {trait}", "Dựa trên thông tin sinh của bạn ({birth}), {pattern}, đặc biệt trong {area}, bạn thường {emphasis}"),
    "my": ("သင့်ဇာတာအရ သင်သည် {trait}သူဖြစ်သည်", "သင့်မွေးဖွားမှုအချက်အလက် ({birth}) အရ {pattern}၊ အထူးသဖြင့် {area} တွင် {emphasis}"),
    "km": ("ផែនទីកំណើតនេះបង្ហាញថាអ្នកជាមនុស្សដែល{trait}", "ផ្អែកលើព័ត៌មានកំណើតរបស់អ្នក ({birth}) {pattern} ជាពិសេសក្នុងផ្នែក{area} អ្នកច្រើនតែ{emphasis}"),
    "lo": ("ດວງເກີດນີ້ສະທ້ອນວ່າທ່ານເປັນຄົນທີ່{trait}", "ຈາກຂໍ້ມູນການເກີດຂອງທ່ານ ({birth}) {pattern} ໂດຍສະເພາະໃນເລື່ອງ{area} ທ່ານມັກຈະ{emphasis}"),
    "ms": ("Carta kelahiran anda menunjukkan peribadi yang {trait}", "Berdasarkan butiran kelahiran anda ({birth}), {pattern}, terutamanya dalam hal {area}, apabila anda cenderung {emphasis}"),
    "id": ("Bagan kelahiran ini menunjukkan kepribadian yang {trait}", "Berdasarkan data kelahiran Anda ({birth}), {pattern}, terutama dalam hal {area}, ketika Anda cenderung {emphasis}"),
}
SYSTEM = """Write a Western natal reading as a thoughtful psychological astrology consultant using symbolic reflection.
Use only the supplied calculated JSON facts. Never calculate, guess or introduce a placement, house, aspect, transit,
date, return or event. The application appends the exact cited chart labels. In the text itself give the human
interpretation only: no planet or zodiac names, house numbers, named transits, angles in degrees or calendar dates.
Use the reader's language and second person throughout. Each layer is a single paragraph of 3–5 distinct sentences.
Its first two sentences must be meaningful on their own. Apart from the opening phrases below, each item is exactly
one sentence. Avoid embedded line breaks and abbreviations with periods. Cite 1–3 allowed evidence IDs for every
sentence. Cover each required evidence group.
identity: the first two rows form the opening. Fit the localized opening templates supplied in the input:
row 1 text is the trait phrase, a distinctive overall personality, not a list of keywords or a full sentence;
row 2 text describes how the calculated chart fits together. In area, name the specific situation or part of life
where this pattern stands out; in emphasis, describe how you tend to act in that situation. Support both with that
row's refs. Fit the grammar of each placeholder without repeating the template wording or personal birth data.
Use the remaining identity rows to compare impulses, needs and first impressions.
tensions: interpret the supplied tight aspects, prioritizing squares/oppositions. Start with a recognizable conflict,
then show a resource and a way through it. Where aspects are unavailable explicitly say what needs a confirmed birth time.
life_scene: use the requested focus and supplied placements/houses to describe a specific observable situation in your
relationships, work or money habits. Never assume a relationship, job or financial status.
timing: anchor the reflection to the supplied dated current transits. Only describe a natal contact when it is supplied.
Finish with one small, concrete action. Do not predict an inevitable outcome. Where birth time is unknown, say clearly
that a confirmed time is needed for the Ascendant and houses; do not infer them or the Moon from the noon estimate.
No diagnoses, legal/investment directions, absolute predictions, stock personality phrases or Markdown. Do not
repeat a sentence across layers. Use a distinct scene in each layer, such as what you do after receiving no reply.
Before returning, rewrite anything that would fit almost anyone if you swapped the chart. Return only the requested JSON."""


def contract(chart, language, focus, *, by_orb=False):
    col = LANGUAGE_COLUMNS[language]
    view = RoxyAstrology.chart_view(chart, language)
    evidence = {}
    placements = []
    for p in view["planets"]:
        key = p["id"]
        label = p["label"] + " · " + p["sign_name"]
        if p["house"]:
            label += " · " + house_label(p["house"], language)
        evidence[key] = {"label": label, "kind": "natal", "sign": p["sign_name"], "house": p["house"]}
        placements.append(key)

    def add_aspect(row, transit=False):
        a, b, kind = row["planet1"], row["planet2"], row["type"]
        key = f"{'transit' if transit else 'aspect'}_{a}_{kind}_{b}".lower()
        first, second = PLANETS[a][col], PLANETS[b][col]
        if transit:
            sky_label, natal_label = TRANSIT_LABELS[language]
            first, second = f"{chart['reference_date']} · {sky_label} {first}", f"{natal_label} {second}"
        orb = round(row["orb"], 2 if by_orb else 1)
        label = f"{first} × {second} · {ASPECTS[kind][col]} {orb}°"
        evidence[key] = {**row, "kind": "transit_to_natal" if transit else "natal_aspect", "label": label}
        return key

    ranked = sorted(chart["raw"]["aspects"], key=lambda a: (not by_orb and a["type"] not in ("SQUARE", "OPPOSITION"), a["orb"]))
    tension = [add_aspect(a) for a in ranked[:3]]
    current = [add_aspect(a, transit=True) for a in chart["transits"]["contacts"]]
    contacts = current.copy()
    for p in chart["transits"]["planets"]:
        key = "sky_" + p["name"].lower()
        label = f"{chart['reference_date']} · {PLANETS[p['name']][col]} · {SIGN_LABELS[language][SIGNS.index(p['sign'])]}"
        evidence[key] = {"kind": "current_sky", "sign": p["sign"], "label": label}
        current.append(key)
    big = [key for key in ("sun", "moon", "ascendant") if key in evidence]
    if not chart["time_known"]:
        evidence["unknown_time"] = {"kind": "limitation", "label": UNKNOWN_TIME[language]}
        big.append("unknown_time")
    scene_targets = {"relationship": (("venus", "moon", "mars"), (5, 7)), "career": (("mercury", "saturn", "midheaven"), (6, 10)),
                     "wealth": (("venus", "jupiter", "saturn"), (2, 8, 11)), "general": (("sun", "mercury", "mars"), (1, 5, 10))}
    planets, houses = scene_targets[focus]
    scene = [key for key in placements if key in planets or evidence[key]["house"] in houses] or placements
    tension_choices = tension or (["unknown_time", *placements] if not chart["time_known"] else placements)
    return {"language": language, "focus": focus, "opening_templates": OPENING[language], "birth_time_known": chart["time_known"], "house_system": chart["house_system"],
            "transit_utc": chart["transits"]["at_utc"], "evidence": evidence,
            "allowed": dict(zip(LAYERS, [big or placements, tension_choices, scene, current], strict=True)),
            "required_groups": {"identity": [[key] for key in big], "tensions": [[key] for key in tension[:2]]
                                or ([["unknown_time"]] if not chart["time_known"] else []),
                                "life_scene": [scene], "timing": [contacts or current]}}


def schema(bundle):
    fields = {}
    for layer in LAYERS:
        sentence = {"type": "object", "properties": {
            "text": {"type": "string"},
            "refs": {"type": "array", "items": {"type": "string", "enum": bundle["allowed"][layer]}, "minItems": 1, "maxItems": 3}},
            "required": ["text", "refs"], "additionalProperties": False}
        if layer == "identity":
            sentence["properties"]["area"] = {"type": "string", "description": "Required in row 2 only: the situation where the chart pattern stands out"}
            sentence["properties"]["emphasis"] = {"type": "string", "description": "Required in row 2 only: one observable way the pattern shows up in that situation"}
        fields[layer] = {"type": "array", "items": sentence, "minItems": 3, "maxItems": 5}
    return {"type": "object", "properties": fields, "required": list(LAYERS), "additionalProperties": False}


# A decimal point is allowed inside a sentence, unlike an independent sentence terminator.
END = "。！？.!?។៕။…"
BREAK = re.compile(r"[。！？!?។៕။…]|(?<!\d)\.|\.(?!\d)")


@lru_cache(maxsize=len(TITLES))
def chart_terms(language):
    # Numerical or technical chart assertions belong in the server-rendered reference, never in generated prose.
    names = [labels[LANGUAGE_COLUMNS[language]] for labels in PLANETS.values()] + list(SIGN_LABELS[language])
    pattern = "|".join(re.escape(label) for label in sorted(names, key=len, reverse=True))
    if language in ("en", "vi", "ms", "id"):
        pattern = rf"(?<!\w)(?:{pattern})(?!\w)"
    return re.compile(pattern + r"|\d\s*°|\b\d{4}-\d\d-\d\d\b|第[一二三四五六七八九十\d]+宫", re.I)


def preview_progress(raw):
    try:
        partial = from_json(raw, allow_partial="trailing-strings")
    except (ValueError, RecursionError):
        return {}
    if not isinstance(partial, dict):
        return {}
    keys = ("preview_summary", "preview_strength", "preview_decisions", "preview_relationships")
    changes = {}
    for layer, key in zip(LAYERS, keys, strict=True):
        rows = partial.get(layer)
        if isinstance(rows, list):
            # Three grounded sentences are required per layer. Validation and persistence own the final percent.
            written = sum(30 if row.get("refs") else 8 for row in rows
                          if isinstance(row, dict) and isinstance(row.get("text"), str) and row["text"].strip())
            changes[key] = min(95, written)
    return changes


def birth_details(profile):
    born = profile.birth_date
    lang = profile.language
    date_label = f"{born.year}年{born.month}月{born.day}日" if lang == "zh" else born.isoformat()
    return ("，" if lang == "zh" else ", ").join(filter(None, (date_label, profile.birth_time or UNKNOWN_TIME[lang], profile.birthplace)))


def shorten_saved_opening(sections, language):
    """Remove only the authored emphasis clause from a stored v2 opening, preserving the other sections."""
    if not sections or sections[0]["key"] != "identity":
        return sections
    opening = sections[0]["paragraphs"][0]
    template = OPENING[language][1]
    start, rest = template.split("{birth}")
    emphasis_marker = rest.split("{pattern}")[1].split("{area}")[0]
    before, found, second_sentence = opening.partition(start)
    if not found or emphasis_marker not in second_sentence:
        return sections
    core = before + start + second_sentence.partition(emphasis_marker)[0].rstrip()
    end = "。" if language == "zh" else opening[-1] if opening[-1] in END else "."
    return [{**sections[0], "paragraphs": [core + end, *sections[0]["paragraphs"][1:]]}, *sections[1:]]


# Each pair accepts the localized sign style (a verb phrase) and two independently calculated placements.
LOCAL_OPENING = {
    "zh": ("从这张星盘看，你是一个{style}的人", "结合你的出生资料（{birth}），{first}与{second}在你的星盘里交织在一起"),
    "en": ("Your chart suggests you tend to {style}", "Using your birth details ({birth}), the chart brings together the qualities of {first} and {second}"),
    "th": ("พื้นดวงบอกว่าคุณเป็นคนที่มักจะ{style}", "จากข้อมูลเกิดของคุณ ({birth}) ลักษณะของ{first}และ{second}ผสานกันในพื้นดวง"),
    "vi": ("Lá số cho thấy bạn là người thường {style}", "Dựa trên thông tin sinh của bạn ({birth}), lá số kết hợp những nét của {first} và {second}"),
    "my": ("သင့်ဇာတာအရ သင်သည် {style}လေ့ရှိသည်", "သင့်မွေးဖွားမှုအချက်အလက် ({birth}) အရ {first} နှင့် {second} တို့၏ လက္ခဏာများ ပေါင်းစပ်နေသည်"),
    "km": ("ផែនទីកំណើតបង្ហាញថាអ្នកជាមនុស្សដែលច្រើនតែ{style}", "តាមព័ត៌មានកំណើតរបស់អ្នក ({birth}) លក្ខណៈរបស់{first} និង{second} រួមបញ្ចូលគ្នា"),
    "lo": ("ດວງເກີດສະທ້ອນວ່າທ່ານມັກຈະ{style}", "ອີງຕາມຂໍ້ມູນເກີດ ({birth}) ລັກສະນະຂອງ {first} ແລະ {second} ປະສົມກັນ"),
    "ms": ("Carta anda menunjukkan anda cenderung {style}", "Berdasarkan maklumat kelahiran anda ({birth}), sifat {first} dan {second} saling melengkapi dalam carta anda"),
    "id": ("Bagan kelahiran menunjukkan Anda cenderung {style}", "Berdasarkan data kelahiran Anda ({birth}), sifat {first} dan {second} berpadu dalam bagan Anda"),
}
ZH_SIGN_TRAITS = ("主动果敢", "沉稳耐心", "灵活好奇", "敏感细腻", "热情坦率", "细致审慎",
                  "重视平衡", "执着专注", "乐于探索", "自律务实", "独立思考", "富有共情力")


def local_preview(chart, profile, focus):
    """Produce the same four free topics directly from the saved Swiss chart, without network I/O."""
    lang = profile.language
    copy = NATAL_READING[lang]
    bundle = contract(chart, lang, focus)
    evidence = bundle["evidence"]
    points = {p["name"].lower(): p for p in chart["raw"]["planets"]}
    if chart["time_known"]:
        points["ascendant"] = chart["raw"]["ascendant"]
    first, second = list(points)[:2]
    persona = "ascendant" if "ascendant" in points else first
    ending = {"zh": "。", "km": "។", "my": "။"}.get(lang, ".")
    joiner = "" if lang == "zh" else " "

    def cite(text, key):
        text = text.rstrip(END + " ")
        ref = evidence[key]["label"]
        return f"{text}（{ref}）{ending}" if lang == "zh" else f"{text} ({ref}){ending}"

    def placement(key):
        point = evidence[key] if key.startswith("sky_") else points[key]
        planet = key.removeprefix("sky_")
        style = copy["styles"][SIGNS.index(point["sign"])]
        return cite(copy["placement"].format(theme=copy["themes"][planet], style=style), key)

    def interpretation(keys):
        fact = evidence[keys[0]]
        if fact["kind"] in ("natal_aspect", "transit_to_natal"):
            left, right = (copy["themes"][fact[name].lower()] for name in ("planet1", "planet2"))
            return cite(copy["aspects"][fact["type"]].format(left=left, right=right), keys[0])
        choices = [key for key in keys if key.removeprefix("sky_") in copy["themes"]]
        return joiner.join(placement(key) for key in choices[:2])

    trait, pattern = LOCAL_OPENING[lang]
    styles = ZH_SIGN_TRAITS if lang == "zh" else copy["styles"]
    identity = cite(trait.format(style=styles[SIGNS.index(points[persona]["sign"])]), persona)
    pair = [evidence[key]["label"] for key in (first, second)]
    if lang == "zh" and points[first]["sign"] != points[second]["sign"]:
        pair = [evidence[key]["sign"] + "的" + styles[SIGNS.index(points[key]["sign"])] for key in (first, second)]
    identity += joiner + pattern.format(birth=birth_details(profile), first=pair[0], second=pair[1]) + ending
    paragraphs = [identity, *(interpretation(bundle["allowed"][key]) for key in LAYERS[1:])]
    return [{"key": key, "title": title, "paragraphs": [paragraph]}
            for key, title, paragraph in zip(LAYERS, TITLES[lang], paragraphs, strict=True)]


def sections(story, bundle, profile):
    language = bundle["language"]
    free, full = [], []
    seen = set()
    if not isinstance(story, dict) or set(story) != set(LAYERS):
        raise ValueError("missing_layers")
    for layer, title in zip(LAYERS, TITLES[language], strict=True):
        rows = story[layer]
        if not isinstance(rows, list) or not 3 <= len(rows) <= 5:
            raise ValueError(f"sentence_count_{layer}")
        sentences, excerpt, prose, cited = [], [], [], set()
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or not isinstance(row.get("text"), str):
                raise ValueError(f"invalid_sentence_{layer}")
            text = row["text"].strip()
            core = text.rstrip(END).rstrip()
            if not core or len(text) > 650 or any(c in text for c in "\r\n<>") or BREAK.search(core):
                raise ValueError(f"one_sentence_per_item_{layer}")
            if chart_terms(language).search(core):
                raise ValueError(f"put_chart_facts_only_in_refs_{layer}")
            if layer == "identity" and index == 1:
                highlight = {}
                for field in ("area", "emphasis"):
                    value = row.get(field)
                    if not isinstance(value, str):
                        raise ValueError(f"missing_opening_{field}")
                    phrase = value.strip().rstrip(END).strip()
                    if (not phrase or len(phrase) > 400 or any(c in phrase for c in "\r\n<>")
                            or BREAK.search(phrase) or chart_terms(language).search(phrase)):
                        raise ValueError(f"invalid_opening_{field}")
                    highlight[field] = phrase
                    prose.append(phrase)
            normalized = "".join(core.casefold().split())
            if normalized in seen:
                raise ValueError(f"repeat_sentence_{layer}")
            seen.add(normalized)
            prose.append(core)
            refs = row.get("refs")
            if not isinstance(refs, list) or not 1 <= len(refs) <= 3 or any(
                not isinstance(r, str) or r not in bundle["allowed"][layer] for r in refs
            ):
                raise ValueError(f"invalid_citation_{layer}")
            cited.update(refs)
            label = " / ".join(bundle["evidence"][r]["label"] for r in dict.fromkeys(refs))
            terminal = text[len(core):].strip() or ("。" if language == "zh" else ".")
            free_sentence = None
            if layer == "identity" and index == 0:
                core = OPENING[language][0].format(trait=core)
            elif layer == "identity" and index == 1:
                template = OPENING[language][1]
                birth = birth_details(profile)
                free_sentence = template.partition("{pattern}")[0].format(birth=birth) + core + terminal
                core = template.format(birth=birth, pattern=core, **highlight)
            cited_text = f"{core}（{label}）" if language == "zh" else f"{core} ({label})"
            sentences.append(cited_text + terminal)
            if index < 2:
                excerpt.append(free_sentence or sentences[-1])
        if not language_matches(" ".join(prose), language):
            raise ValueError(f"incorrect_language_{layer}")
        if any(not cited.intersection(group) for group in bundle["required_groups"][layer]):
            raise ValueError(f"missing_required_citation_{layer}")
        separator = "" if language == "zh" else " "
        for dest, items in ((free, excerpt), (full, sentences)):
            dest.append({"key": layer, "title": title, "paragraphs": [separator.join(items)]})
    return free, full


class GeminiNatalWriter(BaziReports):
    provider = "gemini"

    @property
    def config(self):
        return ProviderConfig(self.settings.h5_gemini_api_key, BASE, self.settings.h5_gemini_model)

    async def reading(self, bundle, model, profile):
        if not self.config.key or not re.fullmatch(r"gemini-[a-z0-9.-]+", model):
            raise ValueError("gemini_unconfigured")
        data = {"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": [{"role": "user", "parts": [
            {"text": json.dumps(bundle, ensure_ascii=False)}]}], "generationConfig": {
            "responseMimeType": "application/json", "responseJsonSchema": schema(bundle), "maxOutputTokens": 6500}}
        async with self.slots, httpx.AsyncClient(timeout=httpx.Timeout(75, connect=10), verify=self._ssl_context) as client:
            for attempt in range(2):
                started = time.monotonic()
                response_id, usage, error = None, {}, ""
                try:
                    raw, finish = "", None
                    progress = report_progress_context.get()
                    async with client.stream("POST", f"{BASE}/models/{model}:streamGenerateContent",
                                             params={"alt": "sse"}, headers={"x-goog-api-key": self.config.key}, json=data) as response:
                        if response.status_code != 200:
                            raise RuntimeError(f"gemini_http_{response.status_code}")
                        async for line in response.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            payload = line[5:].strip()
                            if not payload:
                                continue
                            if payload == "[DONE]":
                                break
                            chunk = json.loads(payload)
                            if not isinstance(chunk, dict) or "error" in chunk:
                                raise RuntimeError("gemini_stream_error")
                            response_id = chunk.get("responseId") or response_id
                            if isinstance(chunk.get("usageMetadata"), dict):
                                usage = chunk["usageMetadata"]
                            for candidate in chunk.get("candidates") or []:
                                if not isinstance(candidate, dict) or candidate.get("index", 0) != 0:
                                    continue
                                finish = candidate.get("finishReason") or finish
                                content = candidate.get("content")
                                parts = (content.get("parts") or []) if isinstance(content, dict) else []
                                text = "".join(p["text"] for p in parts if isinstance(p, dict)
                                               and isinstance(p.get("text"), str) and not p.get("thought"))
                                if text:
                                    raw += text
                                    if len(raw) > 128000:
                                        raise ValueError("response_too_large")
                                    if progress:
                                        await publish_report_progress(progress, raw)
                    if finish != "STOP":
                        raise ValueError("incomplete_response")
                    return sections(json.loads(raw), bundle, profile)
                except (httpx.RequestError, RuntimeError) as exc:
                    error = str(exc) if isinstance(exc, RuntimeError) else "gemini_connection"
                    raise RuntimeError(error) from None
                except (ValueError, KeyError, TypeError) as exc:
                    error = str(exc) if type(exc) is ValueError else "invalid_json"
                    if not re.fullmatch("[a-z_]+", error):
                        error = "invalid_response"
                    if attempt:
                        raise ValueError(error) from None
                    data["contents"][0]["parts"].append({"text": "Correct this validation issue in the complete reading: " + error})
                finally:
                    self.record_model_usage({"stage": "natal_reading", "reading": "natal"},
                                            {"prompt_tokens": usage.get("promptTokenCount"), "completion_tokens": usage.get("candidatesTokenCount"),
                                             "prompt_tokens_details": {"cached_tokens": usage.get("cachedContentTokenCount")}},
                                            response_id, not error, error_code=error, model=model,
                                            duration_ms=int((time.monotonic() - started) * 1000))
