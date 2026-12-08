"""The seven-topic full edition. All positions and citations originate in the calculated chart."""
import json
import os
from calendar import monthrange
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import swisseph as swe

from .astrology import ASPECT_ANGLES, ASPECTS, LANGUAGE_COLUMNS, PLANETS, SIGN_LABELS, RoxyAstrology, house_label
from .bazi import localize
from .bazi_reports import InvalidBaziReport
from .report_languages import LANGUAGE_NAMES
from .swiss_natal import BODIES, julian_day

CONTENT = Path(__file__).resolve().parents[1] / "content"
COPY = json.loads((CONTENT / "relationship-book.json").read_text(encoding="utf-8"))
EDITION = "relationship-book-1"
QUESTIONS = {
    "love": ["你在喜欢一个人时，会怎么表达？", "你真正需要怎样的伴侣？", "哪种反应最容易把你困在原地？",
             "谁容易让你心动，为什么？", "怎样的相处节奏最适合你？", "你可以先改变哪一个习惯？"],
    "pair": ["吸引力出现时，你会发出什么信号？", "分歧从哪里开始，又在哪一步放大？", "拿到对方的盘，最值得核对什么？"],
    "partner": ["心动之后，你凭什么继续选择？", "怎样的承诺会让你信服？", "当两人的未来安排不同时，你想先谈什么？"],
    "future": ["第一阶段，先留意哪种互动？", "第二阶段，什么值得换一种做法？", "怎样分辨心境的变化与关系的实际进展？"],
    "reconnect": ["你想念的是对方，还是那段关系里的某种感觉？", "哪些变化足以支持一次新对话？", "如果没有回应，怎样给这次尝试收尾？"],
    "marriage": ["你心里的共同生活是什么样子？", "忙碌或压力变大时，责任如何分担？", "一次失约之后，什么才算修复？"],
    "boundaries": ["什么是你亲眼看见的，什么是你的推测？", "哪些关于隐私和交往的约定值得谈清？", "当对方的解释未能让你安心时，你可以怎么说？"],
    "journal": ["第一次观察", "下一次交谈", "两周后复盘"],
}
GROUPS = (("love", "pair"), ("partner", "future", "reconnect"), ("marriage", "boundaries", "journal"))
# The reference edition assigns a different piece of chart evidence to each question.
QUESTION_REFS = {
    "love1": ("venus", "mars"), "love2": ("moon", "h7"), "love3": ("mars", "mars_aspect"),
    "love4": ("h5", "venus_aspect", "venus"), "love5": ("h5", "h7", "mercury"), "love6": ("venus", "moon", "moon_venus"),
    "pair1": ("venus", "venus_aspect"), "pair2": ("mercury", "mercury_aspect", "mars"), "pair3": ("moon", "venus", "h7"),
    "partner1": ("h7", "venus"), "partner2": ("juno", "saturn"), "partner3": ("juno", "h7", "venus_aspect"),
    "future1": ("w1", "p1"), "future2": ("w2", "p2"), "future3": ("p1", "p2", "moon"),
    "reconnect1": ("moon", "moon_aspect"), "reconnect2": ("w1", "mercury", "mercury_aspect"), "reconnect3": ("saturn", "mars"),
    "marriage1": ("h7", "moon"), "marriage2": ("saturn", "saturn_aspect", "moon"), "marriage3": ("juno", "mercury", "h7"),
    "boundaries1": ("moon", "mercury_aspect"), "boundaries2": ("venus", "saturn"), "boundaries3": ("mercury", "mars", "mars_aspect"),
    "journal1": ("mars", "mars_aspect"), "journal2": ("venus", "moon"), "journal3": ("juno", "h7"),
}
PROMPT = """Write a relationship astrology consultation directly to the reader in write_in.
The chart facts are calculated. For each row select refs from that row's evidence_by_question. Interpret, do not calculate.
Return one JSON object with precisely the supplied row IDs. Each row has question, text, refs (1–3 relevant fact IDs).
Translate the question naturally. Answer it in one substantial paragraph, about 95–145 Chinese characters or
55–85 words in a word-spaced language. Use a specific interaction, a tension, and something the reader can observe or try.
Connect the interpretation to its references. Each response must add something new. Do not introduce the birthplace
or chart again. Never infer a partner's intentions, infidelity, marriage date or likelihood of reconciliation.
With a single chart, discuss the reader's side and what partner data would allow checking. If time is unknown,
do not infer angles, houses, Moon, progressed Moon or exact timing. For the future chapter cite dated evidence if present.
For future1/future2 include w1/p1 or w2/p2 respectively in refs if available. With no dated evidence offer an
observation exercise and say that there is no substantiated date.
For the journal give three distinct practical exercises across two weeks. If requested, also return title as a short
personalized headline. Do not write a cover letter, preface, salutation, or a section addressed 'to you'."""


def position(longitude, signs):
    minute = round((longitude % 360) * 60) % 21600
    return f"{signs[minute // 1800]} {minute % 1800 // 60:02d}°{minute % 60:02d}′"


def home(longitude, houses):
    return next(h["number"] for i, h in enumerate(houses)
                if (longitude - h["longitude"]) % 360 < (houses[(i + 1) % 12]["longitude"] - h["longitude"]) % 360)


def orb(first, second, angle):
    return abs(abs((first - second + 180) % 360 - 180) - angle)


def sky_windows(chart, birth_jd, language):
    """Closest daily approaches in each half of the next three months, with their actual 15-day curves."""
    start = date.fromisoformat(chart["reference_date"])
    after = start.month + 2
    year, month = start.year + after // 12, after % 12 + 1
    end = date(year, month, min(start.day, monthrange(year, month)[1]))
    duration = (end - start).days
    days = [start + timedelta(days=i) for i in range(-7, duration + 8)]
    dates_jd = [julian_day(datetime.combine(day, time.min, timezone.utc)) for day in days]
    targets = {p["name"]: p["longitude"] for p in chart["raw"]["planets"] if p["name"] in ("Venus", "Moon", "Mars", "Sun", "Mercury", "Saturn")}
    col = LANGUAGE_COLUMNS[language]
    signs = SIGN_LABELS[language]
    bodies = ("Jupiter", "Saturn", "Uranus", "Neptune", "Pluto", "Venus", "Mars")
    tracks = {b: [swe.calc_ut(jd, BODIES[b], swe.FLG_MOSEPH)[0][0] for jd in dates_jd] for b in bodies}
    halves = [[], []]
    for body, track in tracks.items():
        for name, natal in targets.items():
            for kind, angle in ASPECT_ANGLES.items():
                series = [orb(lon, natal, angle) for lon in track]
                for i in range(7, len(days) - 7):
                    if series[i] <= 1 and series[i] <= series[i - 1] and series[i] < series[i + 1]:
                        priority = (body in ("Venus", "Mars"), name not in ("Venus", "Moon", "Mars"), series[i])
                        halves[int(i - 7 > duration // 2)].append((priority, i, body, name, kind, series))
    windows = []
    used = set()
    for phase, options in enumerate(halves):
        if not options:
            continue
        _, i, body, name, kind, series = min(options, key=lambda a: ((a[2], a[3]) in used, a[0]))
        used.add((body, name))
        label = f"{PLANETS[body][col]} × {PLANETS[name][col]} · {ASPECTS[kind][col]}"
        progress_date = end if phase else start
        progress_jd = julian_day(datetime.combine(progress_date, time.min, timezone.utc))
        progressed = swe.calc_ut(birth_jd + (progress_jd - birth_jd) / 365.2422, swe.MOON, swe.FLG_MOSEPH)[0][0]
        house = home(progressed, chart["raw"]["houses"])
        windows.append({"phase": phase + 1, "label": label, "date": days[i].isoformat(), "orb": round(series[i], 2),
                        "samples": [{"date": days[j].isoformat(), "orb": round(series[j], 3)} for j in range(i - 7, i + 8)],
                        "progressedDate": str(progress_date), "progressed": f"{position(progressed, signs)} · {house_label(house, language)}"})
    return [str(start), str(end)], windows


def roxy_windows(chart, language):
    forecast = chart.get("forecast") or {}
    if forecast.get("state") != "ready":
        return [], []
    column = LANGUAGE_COLUMNS[language]
    # A Roxy event supplies a dated orb, not a daily curve or a progressed Moon.
    chosen = {}
    for event in forecast["events"]:
        chosen.setdefault(event["date"], event)
        if len(chosen) == 2:
            break
    windows = [{"phase": i, "date": event["date"], "orb": event["orb"], "samples": [],
                "label": f"{PLANETS[event['body']][column]} × {PLANETS[event['target']][column]} · "
                         f"{ASPECTS[event['aspect'].upper()][column]}"}
               for i, (_, event) in enumerate(sorted(chosen.items()), 1)]
    return [forecast["start"], forecast["end"]], windows


def material(chart, profile):
    lang = profile.language
    copy, signs = COPY[lang], SIGN_LABELS[lang]
    view = RoxyAstrology.chart_view(chart, lang)
    known = chart["time_known"]
    points = []
    for p in view["planets"]:
        points.append({"id": p["id"], "name": p["label"], "longitude": p["longitude"] if known else None,
                       "position": position(p["longitude"], signs) if known else p["sign_name"],
                       "house": house_label(p["house"], lang) if p["house"] else ""})
    houses = [{**h, "name": house_label(h["number"], lang), "position": position(h["longitude"], signs)} for h in view["houses"]]
    windows, period, utc, sensitivity = [], [], "", ""
    if known:
        born = localize(datetime.combine(profile.birth_date, time.fromisoformat(profile.birth_time)), ZoneInfo(profile.timezone))
        utc = born.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    if known and chart.get("provider") == "roxy":
        period, windows = roxy_windows(chart, lang)
    elif known:
        birth_jd = julian_day(born)
        period, windows = sky_windows(chart, birth_jd, lang)
        sys_code = b"P" if chart["house_system"] == "placidus" else b"E"
        coord = chart["location"]
        try:
            nearby = [swe.houses_ex(birth_jd + d / 1440, coord["latitude"], coord["longitude"], sys_code)[1][0] for d in (-1, 1)]
            sensitivity = "ASC (±1 min)   " + " — ".join(position(lon, signs) for lon in nearby)
        except swe.Error:
            sensitivity = ""
        # The asteroid file covers 1800–2399. Moshier supplies the planetary correction.
        if 1800 <= born.year < 2400:
            ephe_dir = CONTENT / "ephe"
            if os.name == "nt" and not str(ephe_dir).isascii() and ephe_dir.drive.casefold() == Path.cwd().drive.casefold():
                relative = os.path.relpath(ephe_dir)
                # Swiss Ephemeris on Windows opens files through native narrow paths.
                if relative.isascii():
                    ephe_dir = relative
            swe.set_ephe_path(str(ephe_dir))
            lon = swe.calc_ut(birth_jd, swe.JUNO, swe.FLG_MOSEPH)[0][0]
            points.append({"id": "juno", "name": copy["juno"], "longitude": lon, "position": position(lon, signs),
                           "house": house_label(home(lon, houses), lang)})
    names = {p["id"]: p["name"] for p in points}
    all_aspects = []
    for a in sorted(view["aspects"], key=lambda a: a["orb"]):
        label = f"{names[a['planet1']]} × {names[a['planet2']]} · {ASPECTS[a['type'].upper()][LANGUAGE_COLUMNS[lang]]} {a['orb']:.2f}°"
        all_aspects.append({"a": a["planet1"], "b": a["planet2"], "kind": a["type"], "label": label})
    facts = {p["id"]: " · ".join(filter(None, (p["name"], p["position"], p["house"]))) for p in points}
    facts.update({f"h{h['number']}": f"{h['name']} · {h['position']}" for h in houses})
    for planet in ("venus", "mars", "mercury", "moon", "saturn"):
        candidates = [a for a in all_aspects if planet in (a["a"], a["b"])]
        if candidates:
            tense = [a for a in candidates if planet in ("mars", "mercury", "moon") and a["kind"] in ("square", "opposition")]
            facts[f"{planet}_aspect"] = (tense or candidates)[0]["label"]
    if known:
        longitudes = {p["id"]: p["longitude"] for p in points}
        distance = orb(longitudes["moon"], longitudes["venus"], 0)
        facts["moon_venus"] = f"{names['moon']} × {names['venus']} · {distance:.2f}°"
        nearest = min(ASPECT_ANGLES, key=lambda kind: abs(distance - ASPECT_ANGLES[kind]))
        delta = abs(distance - ASPECT_ANGLES[nearest])
        if delta <= 6:
            facts["moon_venus"] += f" · {ASPECTS[nearest][LANGUAGE_COLUMNS[lang]]} ±{delta:.2f}°"
    for w in windows:
        i = w["phase"]
        facts[f"w{i}"] = f"{w['date']} · {w['label']} · {w['orb']:.2f}°"
        if w.get("progressed"):
            facts[f"p{i}"] = f"{w['progressedDate']} · {copy['progressed']} · {w['progressed']}"
    if not known:
        facts["unknown_time"] = copy["unknown"]
    place = chart["location"]
    sky = {"known": known, "signs": list(signs), "points": points, "houses": houses, "aspects": all_aspects[:5],
           "period": period, "windows": windows, "utc": utc, "zone": profile.timezone,
           "coordinates": f"{place['latitude']:.4f}°, {place['longitude']:.4f}°", "houseSystem": chart.get("house_system") or "",
           "engine": chart["engine"], "version": chart.get("engine_version", ""), "sensitivity": sensitivity}
    return sky, facts


def batch(groups, facts, language):
    rows = {f"{key}{i}": question for key in groups for i, question in enumerate(QUESTIONS[key], 1)}
    alternatives = [ref for ref in ("unknown_time", "venus", "mercury", "saturn", "sun") if ref in facts]
    evidence = {}
    for key in rows:
        available = [ref for ref in QUESTION_REFS[key] if ref in facts]
        if "unknown_time" in facts and len(available) < len(QUESTION_REFS[key]):
            available.append("unknown_time")
        evidence[key] = available or alternatives[:2]
    needed = {ref for refs in evidence.values() for ref in refs}
    return {"stage": "relationship_book", "reading": "relationships", "language": language, "write_in": LANGUAGE_NAMES[language],
            "rows": rows, "needs_title": groups[0] == "love", "evidence_by_question": evidence,
            "facts": {ref: value for ref, value in facts.items() if ref in needed}}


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
        result["title"] = string(data["title"], 3, 130)
    for key in bundle["rows"]:
        row = data[key]
        if not isinstance(row, dict):
            raise InvalidBaziReport("book_row")
        text = string(row.get("text"), 45, 850)
        refs = row.get("refs")
        if text in used or not isinstance(refs, list) or not 1 <= len(refs) <= 3 or any(
                not isinstance(r, str) or r not in bundle["evidence_by_question"][key] for r in refs):
            raise InvalidBaziReport("book_evidence_or_duplicate")
        if key in ("future1", "future2") and key.replace("future", "w") in bundle["facts"]:
            i = key[-1]
            if not {f"w{i}", f"p{i}"}.intersection(refs):
                raise InvalidBaziReport("book_future_needs_dated_reference")
        question = bundle["rows"][key] if bundle["language"] == "zh" else string(row.get("question"), 2, 180)
        result[key] = {"question": question, "text": text, "evidence": [bundle["facts"][r] for r in dict.fromkeys(refs)]}
        used.add(text)
    return result


def assemble(sky, pages, language, model, writer="DeepSeek"):
    copy = COPY[language]
    sections = [{"key": k, "title": copy["sections"][k], "items": [pages[f"{k}{i}"] for i in range(1, len(q) + 1)]}
                for k, q in QUESTIONS.items()]
    return {"edition": EDITION, "title": pages["title"], "writer": writer, "model": model,
            "labels": copy, "sky": sky, "sections": sections}
