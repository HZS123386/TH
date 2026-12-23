"""Pay59 ad reports. The Meta token stays on the server in a private, persistent volume."""
import asyncio
from datetime import date, datetime, time as midnight, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import json
import os
from pathlib import Path
import re
import tempfile
from time import monotonic, time
from typing import Annotated
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, HTTPException
import httpx
from pydantic import Field, SecretStr

from backend.app.schemas import Input
from .lunamu_line_stats import BEIJING


Tag = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[\p{L}\p{M}\p{N}_.~ -]+$")]
Count = Annotated[int, Field(strict=True, ge=0, le=10**11)]
API = "https://graph.facebook.com/v25.0"
HOURLY = "hourly_stats_aggregated_by_advertiser_time_zone"
MAX_PAGES = 100


class Mapping(Input):
    campaign_id: str = Field(pattern=r"^[0-9]{4,30}$")
    source: Tag
    campaign: Tag


class Connect(Input):
    account: str = Field(pattern=r"^[0-9]{4,30}$")
    token: SecretStr = Field(min_length=12, max_length=4096)
    campaigns: list[Mapping] = Field(min_length=1, max_length=50)


class DailyMedia(Input):
    day: date
    source: Tag
    campaign: Tag
    impressions: Count
    clicks: Count
    spend_minor: Count


class MediaUpdate(Input):
    rows: list[DailyMedia] = Field(min_length=1, max_length=150)


def validate_rows(rows):
    keys = set()
    today = datetime.now(BEIJING).date()
    for row in rows:
        key = row.day, row.source, row.campaign
        if (key in keys or row.day > today or row.day < date(2000, 1, 1) or
                any(not tag.strip() or tag.strip() != tag for tag in key[1:])):
            raise HTTPException(422, "pay59_media_invalid")
        keys.add(key)


def audit(db, actor, action, note):
    db.execute("""INSERT INTO admin_audit(id,report_id,created,actor,action,status,note)
                  VALUES(%s,'',%s,%s,%s,'succeeded',%s)""", (str(uuid4()), time(), actor, action, note))


def save_rows(db, rows, actor, provider="manual"):
    validate_rows(rows)
    # Serialize edits for correct before-values even for previously absent rows.
    db.execute("SELECT pg_advisory_xact_lock(590621)")
    edited = skipped = 0
    for row in rows:
        key = row.day, row.source, row.campaign
        old = db.execute("""SELECT impressions,clicks,spend_minor,provider FROM pay59_media_daily
                            WHERE day=%s AND source=%s AND campaign=%s""", key).fetchone()
        if old and provider == "meta" and old["provider"] != "meta":
            skipped += 1
            continue
        after = dict(impressions=row.impressions,clicks=row.clicks,spend_minor=row.spend_minor,provider=provider)
        if old == after:
            continue
        db.execute("""INSERT INTO pay59_media_daily(day,source,campaign,impressions,clicks,spend_minor,provider,actor)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT(day,source,campaign) DO UPDATE SET
                impressions=excluded.impressions, clicks=excluded.clicks, spend_minor=excluded.spend_minor,
                provider=excluded.provider,actor=excluded.actor,updated_at=now()
        """, (*key, row.impressions, row.clicks, row.spend_minor, provider, actor))
        db.execute("""INSERT INTO pay59_media_history(day,source,campaign,actor,before_values,after_values)
                      VALUES(%s,%s,%s,%s,%s::jsonb,%s::jsonb)""",
                   (*key, actor, json.dumps(old) if old else None, json.dumps(after)))
        def label(obj):
            if not obj:
                return "未录入"
            return f"{obj['impressions']} 展示 / {obj['clicks']} 点击 / ฿{obj['spend_minor']/100:.2f}"
        audit(db, actor, "media_sync" if provider=="meta" else "media_edit",
              f"{row.day} · {row.source} / {row.campaign}　{label(old)} → {label(after)}")
        edited += 1
    return {"updated":edited,"skipped":skipped}


def private_path():
    root = os.getenv("PAY59_META_DIR")
    return Path(root) / "ads.json" if root else None


def read_config():
    path = private_path()
    if not path or not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf8"))


def store_config(config):
    path = private_path()
    if not path:
        raise HTTPException(503,"pay59_meta_disabled")
    # NamedTemporaryFile uses 0600. Never embed secrets in bundles or DB backups.
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf8", delete=False) as tmp:
        json.dump(config,tmp,ensure_ascii=False)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def fetch_rows(config, days=7, *, transport=None, today=None):
    today = today or datetime.now(BEIJING).date()
    since = today-timedelta(days=days-1)
    account = config["account"]
    mapping = {entry["campaign_id"]:entry for entry in config["campaigns"]}
    if not re.fullmatch("[0-9]{4,30}",account):
        raise ValueError("invalid account")
    started = monotonic()
    with httpx.Client(headers={"Authorization":"Bearer "+config["token"]}, timeout=10,
                      transport=transport,follow_redirects=False,trust_env=False) as client:
        def get(path,params):
            if monotonic() - started > 42:
                raise HTTPException(504,"pay59_meta_timeout")
            r=client.get(f"{API}/act_{account}"+path,params=params)
            if r.status_code!=200:
                raise HTTPException(502, "pay59_meta_denied" if r.status_code in (400,401,403) else "pay59_meta_error")
            return r.json()
        info=get("",{"fields":"account_id,currency,timezone_name"})
        if str(info["account_id"])!=account or info["currency"]!="THB":
            raise HTTPException(422,"pay59_meta_currency")
        zone=ZoneInfo(info["timezone_name"])
        # Request hourly rows for the adjoining advertiser dates. The calendar
        # key is the hour converted to Beijing time, including near midnight.
        local_start=datetime.combine(since,midnight.min,BEIJING).astimezone(zone)
        local_end=datetime.combine(today,midnight.max,BEIJING).astimezone(zone)
        if local_start.minute or local_end.minute!=59:
            raise HTTPException(422,"pay59_meta_timezone")
        params={
            "fields":"campaign_id,date_start,impressions,inline_link_clicks,spend",
            "level":"campaign","breakdowns":HOURLY,"time_increment":"1","limit":"500",
            "filtering":json.dumps([{"field":"campaign.id","operator":"IN","value":list(mapping)}]),
            "time_range":json.dumps({"since":str(local_start.date()),"until":str(local_end.date())})
        }
        totals={}
        visited=set()
        for _ in range(MAX_PAGES):
            response=get("/insights",params)
            for data in response["data"]:
                entry=mapping.get(str(data["campaign_id"]))
                if not entry:
                    continue
                local=datetime.fromisoformat(data["date_start"]+"T"+data[HOURLY].split(" - ")[0]).replace(tzinfo=zone)
                day=local.astimezone(BEIJING).date()
                if not since<=day<=today:
                    continue
                key=(day,entry["source"],entry["campaign"])
                counter=totals.setdefault(key,[0,0,Decimal(0)])
                counter[0]+=int(data["impressions"])
                counter[1]+=int(data.get("inline_link_clicks",0))
                counter[2]+=Decimal(str(data["spend"]))
            paging=response.get("paging") or {}
            if not paging.get("next"):
                break
            # The returned URL can contain a token. Rebuild the fixed endpoint using only the cursor.
            cursor=paging["cursors"]["after"]
            if not cursor or cursor in visited:
                raise HTTPException(502,"pay59_meta_error")
            params["after"]=cursor
            visited.add(cursor)
        else:
            raise HTTPException(502,"pay59_meta_error")
    config["timezone"]=zone.key
    return [DailyMedia(day=d,source=s,campaign=c,impressions=i,clicks=n,
                       spend_minor=int((cost*100).quantize(Decimal("1"),rounding=ROUND_HALF_UP)))
            for (d,s,c),(i,n,cost) in totals.items()]


def sync(store, actor="Meta", setup=None):
    error=None
    with store.connect() as db:
        if not db.execute("SELECT pg_try_advisory_xact_lock(590622) AS ok").fetchone()["ok"]:
            raise HTTPException(409,"pay59_meta_busy")
        config=setup or read_config()
        if not config:
            raise HTTPException(409,"pay59_meta_disabled")
        try:
            rows=fetch_rows(config,28 if setup else 7)
        except HTTPException as exc:
            error=exc.detail
        except (httpx.HTTPError,KeyError,TypeError,ValueError,InvalidOperation,OverflowError,ZoneInfoNotFoundError):
            error="pay59_meta_error"
        counts={"updated":0,"skipped":0}
        if not error:
            counts=save_rows(db,rows,actor,"meta")
            if setup:
                store_config(config)
                audit(db,actor,"meta_connect",f"连接 Meta · THB · {len(config['campaigns'])} 个广告系列")
        elif setup:
            raise HTTPException(422,error)
        db.execute("""INSERT INTO pay59_meta_status(id,attempted_at,succeeded_at,message,updated,skipped)
                      VALUES(1,now(),CASE WHEN %s THEN now() END,%s,%s,%s)
                      ON CONFLICT(id) DO UPDATE SET attempted_at=now(),
                      succeeded_at=coalesce(excluded.succeeded_at,pay59_meta_status.succeeded_at),
                      message=excluded.message,updated=excluded.updated,skipped=excluded.skipped""",
                   (not error,error or "ok",counts["updated"],counts["skipped"]))
    if error:
        raise HTTPException(502,error)
    return counts


async def sync_scheduler(store,stop):
    if not private_path():
        return
    def run_if_due():
        if not private_path().is_file():
            return
        with store.connect() as db:
            recent=db.execute("SELECT 1 FROM pay59_meta_status WHERE attempted_at>now()-interval '1 hour'").fetchone()
        if not recent:
            sync(store)
    while not stop.is_set():
        try:
            await asyncio.to_thread(run_if_due)
        except Exception:
            # Never log Graph responses, authorization data or provider URLs.
            import logging
            logging.getLogger(__name__).warning("Meta reporting sync did not complete")
        try:
            await asyncio.wait_for(stop.wait(),timeout=300)
        except asyncio.TimeoutError:
            pass


def add_media_routes(router, store, only_admin, auth):
    protected=[Depends(only_admin)]

    @router.post("/monitor/media",dependencies=protected)
    def save_media(body: MediaUpdate, current=Depends(auth.write_session)):
        with store.connect() as db:
            return save_rows(db, body.rows, current["username"])

    @router.get("/monitor/meta",dependencies=protected)
    def status():
        config=read_config()
        with store.connect() as db:
            last=db.execute("""SELECT extract(epoch from attempted_at)::bigint attempted_at,
                               extract(epoch from succeeded_at)::bigint succeeded_at,message,updated,skipped
                               FROM pay59_meta_status WHERE id=1""").fetchone()
        return {"available":bool(private_path()),"connected":bool(config),
                "account":config["account"] if config else None,"timezone":config.get("timezone") if config else None,
                "campaigns":config["campaigns"] if config else [],"last":last}

    @router.post("/monitor/meta",dependencies=protected)
    def connect(body: Connect,current=Depends(auth.write_session)):
        if not private_path():
            raise HTTPException(503,"pay59_meta_disabled")
        keys={(e.source,e.campaign) for e in body.campaigns}
        token=body.token.get_secret_value().strip()
        if (not re.fullmatch(r"[!-~]{12,4096}",token)
                or len({e.campaign_id for e in body.campaigns})!=len(body.campaigns)
                or any(not t.strip() or t.strip()!=t for pair in keys for t in pair)):
            raise HTTPException(422,"pay59_meta_mapping")
        config={"account":body.account,"token":token,"campaigns":[m.model_dump() for m in body.campaigns]}
        return sync(store,current["username"],config)

    @router.post("/monitor/meta/sync",dependencies=protected)
    def manual(current=Depends(auth.write_session)):
        return sync(store,current["username"])

    @router.post("/monitor/meta/disconnect",dependencies=protected)
    def disconnect(current=Depends(auth.write_session)):
        path=private_path()
        if not path:
            raise HTTPException(503,"pay59_meta_disabled")
        with store.connect() as db:
            if not db.execute("SELECT pg_try_advisory_xact_lock(590622) AS ok").fetchone()["ok"]:
                raise HTTPException(409,"pay59_meta_busy")
            path.unlink(missing_ok=True)
            db.execute("DELETE FROM pay59_meta_status WHERE id=1")
            audit(db,current["username"],"meta_disconnect","断开 Meta，同步已停止，已有日报保留")
        return {"ok":True}
