"""Private LINE edition. The saved Roxy results are the only source of chart evidence."""
import json
from datetime import date, datetime, time, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .astrology import ASPECTS, LANGUAGE_COLUMNS, PLANETS, SIGN_LABELS, RoxyAstrology, house_label
from .bazi import localize
from .bazi_reports import InvalidBaziReport

COPY = json.loads(Path(__file__).with_name("lunamu_book_labels.json").read_text(encoding="utf-8"))
EDITION = "lunamu-relationship-1"
LANGUAGE_NAMES = {"zh": "Simplified Chinese", "th": "Thai"}
QUESTIONS = {
    "love": ["谁容易让你心动，为什么？", "怎样的相处节奏最适合你？", "你可以先改变哪一个习惯？"],
    "pair": ["吸引力出现时，你会发出什么信号？", "分歧从哪里开始，又在哪一步放大？", "拿到对方的盘，最值得核对什么？"],
    "partner": ["心动之后，你凭什么继续选择？", "怎样的承诺会让你信服？", "当两人的未来安排不同时，你想先谈什么？"],
    "future": ["第一阶段，先留意哪种互动？", "第二阶段，什么值得换一种做法？", "怎样分辨心境的变化与关系的实际进展？"],
    "reconnect": ["你想念的是对方，还是那段关系里的某种感觉？", "哪些变化足以支持一次新对话？", "如果没有回应，怎样给这次尝试收尾？"],
    "marriage": ["你心里的共同生活是什么样子？", "忙碌或压力变大时，责任如何分担？", "一次失约之后，什么才算修复？"],
    "boundaries": ["什么是你亲眼看见的，什么是你的推测？", "哪些关于隐私和交往的约定值得谈清？", "当对方的解释未能让你安心时，你可以怎么说？"],
    "journal": ["第一次观察", "下一次交谈", "两周后复盘"],
}
GROUPS = (("love", "pair"), ("partner", "future", "reconnect"), ("marriage", "boundaries", "journal"))
PROMPT = """Write a relationship astrology consultation directly to the reader in write_in.
The chart facts are calculated. Use only supplied facts, with their exact IDs in refs. Interpret, do not calculate.
Return one JSON object with precisely the supplied row IDs. Each row has question, text, refs (1–3 relevant fact IDs).
Translate the question naturally. Answer it in one substantial paragraph, about 95–145 Chinese characters or
55–85 words in a word-spaced language. Use a specific interaction, a tension, and something the reader can observe or try.
For the love chapter, let the reader recognize a moment from their own relationship or dating life before naming
the chart pattern. Use everyday words they might actually say. Leave multi-day exercises for the journal.
Connect the interpretation to its references. Each response must add something new. Do not introduce the birthplace
or chart again. Never infer a partner's intentions, infidelity, marriage date or likelihood of reconciliation.
With a single chart, discuss the reader's side and what partner data would allow checking. If time is unknown,
do not infer angles, houses, Moon, progressed Moon or exact timing. For the future chapter cite dated evidence if present.
For future1/future2 include w1 or w2 respectively in refs if available.
For the journal give three distinct practical exercises across two weeks. If requested, also return title as a short
personalized headline. Do not write a cover letter, preface, salutation, or a section addressed 'to you'."""


def position(longitude, signs):
    minute = round((longitude % 360) * 60) % 21600
    return f"{signs[minute // 1800]} {minute % 1800 // 60:02d}°{minute % 60:02d}′"


def transit_windows(chart, lang):
    forecast = chart.get("forecast") or {}
    if not chart["time_known"] or forecast.get("state") != "ready":
        return [], []
    start, end = (date.fromisoformat(forecast[k]) for k in ("start", "end"))
    middle = start + (end - start) // 2
    col = LANGUAGE_COLUMNS[lang]
    windows = []
    for phase in (1, 2):
        candidates = [e for e in forecast["events"] if
                      (1 if date.fromisoformat(e["datetime"][:10]) <= middle else 2) == phase]
        if not candidates:
            continue
        e = min(candidates, key=lambda v: (-v["significance"], v["orb"], v["datetime"]))
        label = f"{PLANETS[e['body']][col]} × {PLANETS[e['target']][col]} · {ASPECTS[e['aspect'].upper()][col]}"
        windows.append({"phase": phase, "label": label, "date": e["datetime"][:10], "utc": e["datetime"],
                        "orb": round(e["orb"], 2)})
    return [str(start), str(end)], windows


def material(chart, profile):
    lang = profile.language
    copy, signs = COPY[lang], SIGN_LABELS[lang]
    view = RoxyAstrology.chart_view(chart, lang)
    known = chart["time_known"]
    points = []
    for p in view["planets"]:
        points.append({"id": p["id"], "signIndex": p["sign_index"], "name": p["label"], "longitude": p["longitude"] if known else None,
                       "position": position(p["longitude"], signs) if known else p["sign_name"],
                       "house": house_label(p["house"], lang) if p["house"] else ""})
    houses = [{**h, "name": house_label(h["number"], lang), "position": position(h["longitude"], signs)} for h in view["houses"]]
    period, windows = transit_windows(chart, lang)
    utc = ""
    if known:
        born = localize(datetime.combine(profile.birth_date, time.fromisoformat(profile.birth_time)), ZoneInfo(profile.timezone))
        utc = born.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    names = {p["id"]: p["name"] for p in points}
    aspects = []
    for a in sorted(view["aspects"], key=lambda a: a["orb"])[:5]:
        label = f"{names[a['planet1']]} × {names[a['planet2']]} · {ASPECTS[a['type'].upper()][LANGUAGE_COLUMNS[lang]]} {a['orb']:.2f}°"
        aspects.append({"a": a["planet1"], "b": a["planet2"], "kind": a["type"], "label": label})
    facts = {p["id"]: " · ".join(filter(None, (p["name"], p["position"], p["house"]))) for p in points}
    facts.update({f"h{h['number']}": f"{h['name']} · {h['position']}" for h in houses})
    facts.update({f"a{i}": a["label"] for i, a in enumerate(aspects, 1)})
    for w in windows:
        facts[f"w{w['phase']}"] = f"{w['utc']} · {w['label']} · {w['orb']:.2f}°"
    if not known:
        facts["unknown_time"] = copy["unknown"]
    place = chart["location"]
    sky = {"known": known, "signs": list(signs), "points": points, "houses": houses, "aspects": aspects,
           "period": period, "windows": windows, "utc": utc, "zone": profile.timezone if not chart.get("lunamu_unknown_place") else "",
           "coordinates": f"{place['latitude']:.4f}°, {place['longitude']:.4f}°" if place and not chart.get("lunamu_unknown_place") else "",
           "houseSystem": (chart["raw"].get("houseSystem") or chart.get("house_system") or "") if known else "",
           "engine": view["engine"], "version": chart.get("engine_version", "")}
    return sky, facts


def section_rows(key):
    # The retained love questions also have IDs love4–love6 in saved, resumable drafts.
    start = 4 if key == "love" else 1
    return {f"{key}{i}": question for i, question in enumerate(QUESTIONS[key], start)}


def batch(groups, facts, language):
    rows = {row_id: question for key in groups for row_id, question in section_rows(key).items()}
    return {"stage": "relationship_book", "reading": "relationships", "language": language, "write_in": LANGUAGE_NAMES[language],
            "rows": rows, "needs_title": groups[0] == "love", "facts": facts}


def validate(raw, bundle):
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        raise InvalidBaziReport("book_json") from None
    expected = set(bundle["rows"]) | ({"title"} if bundle["needs_title"] else set())
    if not isinstance(data, dict) or set(data) != expected:
        raise InvalidBaziReport("book_missing_rows")
    def string(value, lo, hi):
        if not isinstance(value, str) or not lo <= len(value.strip()) <= hi:
            raise InvalidBaziReport("book_text_length")
        return value.strip()
    result, used = {}, set()
    if "title" in expected:
        result["title"] = string(data["title"], 3, 85)
    for key in bundle["rows"]:
        row = data[key]
        if not isinstance(row, dict):
            raise InvalidBaziReport("book_row")
        text = string(row.get("text"), 45, 850)
        refs = row.get("refs")
        if text in used or not isinstance(refs, list) or not 1 <= len(refs) <= 3 or any(
                not isinstance(r, str) or r not in bundle["facts"] for r in refs):
            raise InvalidBaziReport("book_evidence_or_duplicate")
        if key in ("future1", "future2") and key.replace("future", "w") in bundle["facts"]:
            i = key[-1]
            if f"w{i}" not in refs:
                raise InvalidBaziReport("book_future_needs_dated_reference")
        question = bundle["rows"][key] if bundle["language"] == "zh" else string(row.get("question"), 2, 180)
        result[key] = {"question": question, "text": text, "evidence": [bundle["facts"][r] for r in dict.fromkeys(refs)]}
        used.add(text)
    return result


def assemble(sky, pages, language, model, writer="ChatGPT"):
    copy = COPY[language]
    sections = [{"key": k, "title": copy["sections"][k], "items": [pages[row_id] for row_id in section_rows(k)]}
                for k in QUESTIONS]
    return {"edition": EDITION, "title": pages["title"], "writer": writer, "model": model,
            "labels": copy, "sky": sky, "sections": sections}
