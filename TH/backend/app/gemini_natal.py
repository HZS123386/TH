"""Write one grounded H5 natal reading, retaining sentence boundaries for free access."""
import json
import re
import time
from functools import lru_cache

import httpx

from .astrology import ASPECTS, LANGUAGE_COLUMNS, PLANETS, SIGN_LABELS, SIGNS, RoxyAstrology, house_label
from .bazi_reports import BaziReports, language_matches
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
SYSTEM = """Write a Western natal reading as a thoughtful psychological astrology consultant using symbolic reflection.
Use only the supplied calculated JSON facts. Never calculate, guess or introduce a placement, house, aspect, transit,
date, return or event. The application appends the exact cited chart labels. In the text itself give the human
interpretation only: no planet or zodiac names, house numbers, named transits, angles in degrees or calendar dates.
Use the reader's language and second person throughout. Each layer is a single paragraph of 3–5 distinct sentences.
Its first two sentences must be meaningful on their own. Each item is exactly one sentence, no embedded line breaks,
no abbreviations with periods. Cite 1–3 allowed evidence IDs for every sentence. Cover each required evidence group.
identity: compare your own impulses and needs with other people's first impression using available Sun, Moon and Ascendant.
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


def contract(chart, language, focus):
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
        label = f"{first} × {second} · {ASPECTS[kind][col]} {row['orb']:.1f}°"
        evidence[key] = {**row, "kind": "transit_to_natal" if transit else "natal_aspect", "label": label}
        return key

    ranked = sorted(chart["raw"]["aspects"], key=lambda a: (a["type"] not in ("SQUARE", "OPPOSITION"), a["orb"]))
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
    return {"language": language, "focus": focus, "birth_time_known": chart["time_known"], "house_system": chart["house_system"],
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


def sections(story, bundle):
    language = bundle["language"]
    free, full = [], []
    seen = set()
    if not isinstance(story, dict) or set(story) != set(LAYERS):
        raise ValueError("missing_layers")
    for layer, title in zip(LAYERS, TITLES[language], strict=True):
        rows = story[layer]
        if not isinstance(rows, list) or not 3 <= len(rows) <= 5:
            raise ValueError(f"sentence_count_{layer}")
        sentences, prose, cited = [], [], set()
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("text"), str):
                raise ValueError(f"invalid_sentence_{layer}")
            text = row["text"].strip()
            core = text.rstrip(END).rstrip()
            if not core or len(text) > 650 or any(c in text for c in "\r\n<>") or BREAK.search(core):
                raise ValueError(f"one_sentence_per_item_{layer}")
            if chart_terms(language).search(core):
                raise ValueError(f"put_chart_facts_only_in_refs_{layer}")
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
            cited_text = f"{core}（{label}）" if language == "zh" else f"{core} ({label})"
            sentences.append(cited_text + terminal)
        if not language_matches(" ".join(prose), language):
            raise ValueError(f"incorrect_language_{layer}")
        if any(not cited.intersection(group) for group in bundle["required_groups"][layer]):
            raise ValueError(f"missing_required_citation_{layer}")
        separator = "" if language == "zh" else " "
        for dest, items in ((free, sentences[:2]), (full, sentences)):
            dest.append({"key": layer, "title": title, "paragraphs": [separator.join(items)]})
    return free, full


class GeminiNatalWriter(BaziReports):
    provider = "gemini"

    @property
    def config(self):
        return ProviderConfig(self.settings.h5_gemini_api_key, BASE, self.settings.h5_gemini_model)

    async def reading(self, bundle, model):
        if not self.config.key or not re.fullmatch(r"gemini-[a-z0-9.-]+", model):
            raise ValueError("gemini_unconfigured")
        data = {"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": [{"role": "user", "parts": [
            {"text": json.dumps(bundle, ensure_ascii=False)}]}], "generationConfig": {
            "responseMimeType": "application/json", "responseJsonSchema": schema(bundle), "maxOutputTokens": 6500}}
        async with self.slots, httpx.AsyncClient(timeout=httpx.Timeout(75, connect=10)) as client:
            for attempt in range(2):
                started = time.monotonic()
                result, usage, error = {}, {}, ""
                try:
                    response = await client.post(f"{BASE}/models/{model}:generateContent",
                                                 headers={"x-goog-api-key": self.config.key}, json=data)
                    if response.status_code != 200:
                        raise RuntimeError(f"gemini_http_{response.status_code}")
                    payload = response.json()
                    if not isinstance(payload, dict):
                        raise ValueError("invalid_response")
                    result = payload
                    usage = result.get("usageMetadata") if isinstance(result.get("usageMetadata"), dict) else {}
                    candidates = result.get("candidates") or []
                    if not candidates or candidates[0].get("finishReason") != "STOP":
                        raise ValueError("incomplete_response")
                    parts = candidates[0].get("content", {}).get("parts", [])
                    raw = "".join(part.get("text", "") for part in parts if not part.get("thought"))
                    return sections(json.loads(raw), bundle)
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
                                            result.get("responseId"), not error, error_code=error, model=model,
                                            duration_ms=int((time.monotonic() - started) * 1000))
