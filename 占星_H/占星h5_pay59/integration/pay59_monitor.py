"""Pay59 reporting. Use exactly the same visit, click and receipt rules as the journey."""
from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import Depends, HTTPException, Query
from pydantic import Field, SecretStr

from backend.app.accounts import password_hash, password_matches
from backend.app.schemas import Input
from .lunamu_line_stats import BEIJING, DIALOG_COUNTS, PaymentFilters, read_journey
from .pay59_media import add_media_routes


class MonitorFilters(PaymentFilters):
    grain: Literal["hour", "day", "week", "month", "year"] = "day"
    dimension: Literal["campaign", "source", "medium", "content", "term", "id",
                       "adset_id", "ad_id", "referrer", "region", "device", "browser", "entry", "basis"] = "campaign"


# Per-view counters are cumulative. Use the largest visible_ms sample for each page
# (computed in pages), then collapse to visits before joining to orders and traffic.
MONITOR_CTES = """
, view_stats AS (
  SELECT visit_id,count(*) AS views,sum(visible_ms) AS duration FROM visible_pages GROUP BY visit_id
), analytic AS MATERIALIZED (
  SELECT f.*,coalesce(p.views,0) AS views,coalesce(p.duration,0) AS duration,
         date_trunc(%(grain)s::text,to_timestamp(f.visited_at) AT TIME ZONE 'Asia/Shanghai') AS bucket,
         CASE %(dimension)s::text WHEN 'source' THEN f.utm_source WHEN 'campaign' THEN f.utm_campaign
              WHEN 'device' THEN f.device WHEN 'region' THEN coalesce(f.region_code,'')
              ELSE coalesce(f.traffic->>%(dimension)s::text,'') END AS tag,
         CASE WHEN %(dimension)s='campaign' THEN f.utm_source ELSE '' END AS origin
  FROM filtered f LEFT JOIN view_stats p ON p.visit_id=f.id
), totals AS (
  SELECT bucket,tag,origin,grouping(bucket) AS no_time,grouping(tag) AS no_tag,
         count(*) AS visits,count(DISTINCT owner) FILTER (WHERE observed) AS visitors,
         coalesce(sum(views),0) AS views,coalesce(sum(duration),0) AS duration,
         count(DISTINCT owner) FILTER (WHERE generate_clicks>0) AS intents,
         count(DISTINCT owner) FILTER (WHERE ready_reports>0) AS generated,
         count(DISTINCT owner) FILTER (WHERE submissions>0) AS submitted,
         count(DISTINCT owner) FILTER (WHERE view_count>0) AS viewed,
         count(DISTINCT owner) FILTER (WHERE pay_clicked) AS clicked,
         count(DISTINCT owner) FILTER (WHERE paid_orders>0) AS buyers,
         coalesce(sum(paid_orders),0) AS paid,coalesce(sum(paid_amount),0) AS amount,
         count(DISTINCT owner) FILTER (WHERE clicks>0) AS line,
         """ + DIALOG_COUNTS + """,
         count(*) FILTER (WHERE channel<>'unattributed') AS tagged_visits
  FROM analytic GROUP BY GROUPING SETS ((),(bucket),(tag,origin))
), event_stats AS (
  SELECT a.event_page AS page,a.action,count(*) AS events,count(DISTINCT v.owner) AS people,
         count(DISTINCT a.visit_id) AS visits,max(a.at) AS last_at
  FROM activity a JOIN filtered v ON a.visit_id=v.id
  WHERE a.kind='action' GROUP BY a.event_page,a.action
), page_stats AS (
  SELECT p.page,count(*) AS views,count(DISTINCT visit_id) AS visits,count(DISTINCT owner) AS people,
         sum(visible_ms) AS total_ms, round(avg(visible_ms)) AS avg_ms,
         round(percentile_cont(0.5) WITHIN GROUP (ORDER BY visible_ms)) AS median_ms,
         round(percentile_cont(0.9) WITHIN GROUP (ORDER BY visible_ms)) AS p90_ms,
         count(*) FILTER (WHERE recency=1 AND inactive) AS exits
  FROM visible_pages p GROUP BY p.page
), media AS (
  SELECT day,source,campaign,impressions,clicks,spend_minor,provider FROM pay59_media_daily
  WHERE day >= %(first)s AND day <= %(last)s
    AND (%(utm_source)s::text IS NULL OR source=%(utm_source)s)
    AND (%(utm_campaign)s::text IS NULL OR campaign=%(utm_campaign)s)
    AND (%(source)s IN ('all','ad') OR
         CASE WHEN lower(source) IN ('fb','facebook') THEN 'facebook'
              WHEN lower(source) IN ('ig','instagram') THEN 'instagram' ELSE 'other_ad' END=%(source)s)
    AND (NOT %(exclude_test)s OR NOT (source ~* %(test_pattern)s OR campaign ~* %(test_pattern)s))
    AND %(device)s='all' AND %(browser)s='all' AND %(region)s::text IS NULL AND %(path)s='all' AND %(conversion)s='all'
), daily_sales AS (
  SELECT (to_timestamp(visited_at) AT TIME ZONE 'Asia/Shanghai')::date AS day,
         utm_source AS source,utm_campaign AS campaign,sum(paid_amount) AS receipts
  FROM filtered WHERE paid_orders>0 GROUP BY 1,2,3
), media_summary AS (
  SELECT source,campaign,sum(impressions) AS impressions,sum(clicks) AS clicks,
         sum(spend_minor) AS spend,count(*) AS days,coalesce(sum(receipts),0) AS receipts
  FROM media LEFT JOIN daily_sales USING(day,source,campaign) GROUP BY source,campaign
)
"""

MONITOR_COLUMNS = """
  (SELECT to_jsonb(t) FROM totals t WHERE no_time=1 AND no_tag=1) AS total_metrics,
  coalesce((SELECT jsonb_agg(t ORDER BY bucket) FROM totals t WHERE no_time=0),'[]'::jsonb) AS trend,
  coalesce((SELECT jsonb_agg(t ORDER BY visitors DESC,visits DESC,origin,tag)
            FROM totals t WHERE no_tag=0),'[]'::jsonb) AS breakdown,
  coalesce((SELECT jsonb_agg(e ORDER BY events DESC,page,action) FROM event_stats e),'[]'::jsonb) AS events,
  coalesce((SELECT jsonb_agg(p ORDER BY views DESC,page) FROM page_stats p),'[]'::jsonb) AS page_metrics,
  coalesce((SELECT jsonb_agg(m ORDER BY spend DESC,source,campaign) FROM media_summary m),'[]'::jsonb) AS media,
  coalesce((SELECT jsonb_agg(h ORDER BY id DESC) FROM (
      SELECT x.id,x.day,x.source,x.campaign,x.actor,extract(epoch FROM x.changed_at)::bigint AS changed,
             x.before_values,x.after_values
      FROM pay59_media_history x JOIN media m USING(day,source,campaign)
      ORDER BY x.id DESC LIMIT 200) h),'[]'::jsonb) AS media_history,
  coalesce((SELECT jsonb_agg(m ORDER BY day DESC,source,campaign)
            FROM (SELECT * FROM media ORDER BY day DESC,source,campaign LIMIT 200) m),'[]'::jsonb) AS recent_media,
"""

class PasswordUpdate(Input):
    current: SecretStr = Field(min_length=1, max_length=256)
    replacement: SecretStr = Field(min_length=12, max_length=128)


def add_monitor_routes(router, store, only_admin, auth):
    @router.get("/monitor", dependencies=[Depends(only_admin)])
    def monitor(filters: Annotated[MonitorFilters, Query()]):
        start, end = filters.bounds()
        if filters.grain == "hour" and end-start > 7*86400:
            filters = filters.model_copy(update={"grain":"day"})
        data = read_journey(store, filters, monitor=True)
        data["start"] = datetime.fromtimestamp(start, BEIJING).date()
        data["end"] = datetime.fromtimestamp(end, BEIJING).date()-timedelta(days=1)
        data["grain"] = filters.grain
        return data

    add_media_routes(router, store, only_admin, auth)

    @router.post("/monitor/password", dependencies=[Depends(only_admin)])
    def change_password(body: PasswordUpdate, current=Depends(auth.write_session)):
        # Only the independent Pay59 administrator can rotate its own credentials.
        user = current["username"]
        with store.connect() as db:
            row = db.execute("SELECT password_hash FROM pay59_operators WHERE username=%s FOR UPDATE", (user,)).fetchone()
            if not row or not password_matches(body.current.get_secret_value(), row["password_hash"]):
                raise HTTPException(403, "pay59_password_invalid")
            new = body.replacement.get_secret_value()
            if new == body.current.get_secret_value() or not new.strip():
                raise HTTPException(422, "pay59_password_reused")
            db.execute("UPDATE pay59_operators SET password_hash=%s, updated_at=now() WHERE username=%s",
                       (password_hash(new), user))
            db.execute("DELETE FROM admin_sessions WHERE actor=%s", (user,))
        return {"ok": True}
