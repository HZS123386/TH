"""LINE button analytics for the free astrology landing and its paid Meta visits."""

from datetime import date
from typing import Literal

from psycopg import sql
from pydantic import Field

from backend.app.landing_features import VISIT_RETENTION_SECONDS
from backend.app.schemas import Input


class NatalLineFilters(Input):
    start_date: date | None = None
    end_date: date | None = None
    device: Literal["all", "mobile", "desktop", "unknown"] = "all"
    source: Literal["all", "facebook", "instagram"] = "all"
    conversion: Literal["all", "clicked", "not_clicked"] = "all"
    sort: Literal["recent", "oldest", "wait", "stay"] = "recent"
    page: int = Field(default=1, ge=1, le=10000)


PAGE_SIZE = 20
STEPS = ("form", "generate", "preview", "line")
ORDERS = {
    "recent": "visited_at DESC", "oldest": "visited_at ASC",
    "wait": "wait_ms DESC NULLS LAST, visited_at DESC",
    "stay": "visible_ms DESC NULLS LAST, visited_at DESC",
}

DASHBOARD = """
WITH cohort AS MATERIALIZED (
    SELECT v.id, v.owner, v.visited_at, v.last_activity_at,
           COALESCE(v.device_type,'unknown') AS device,
           CASE WHEN lower(v.source) IN ('fb','facebook') THEN 'facebook' ELSE 'instagram' END AS source
    FROM landing_visits v
    WHERE v.visited_at>=GREATEST(%(start)s, EXTRACT(EPOCH FROM now())-%(retention)s)
      AND v.visited_at<%(end)s
      AND lower(v.source) IN ('fb','ig','facebook','instagram') AND v.campaign ~ '^[1-9][0-9]*$'
      AND (%(device)s='all' OR COALESCE(v.device_type,'unknown')=%(device)s)
), visits AS MATERIALIZED (
    SELECT * FROM cohort WHERE %(source)s='all' OR source=%(source)s
), activity AS MATERIALIZED (
    SELECT a.visit_id,a.sequence,a.page_view_id,a.page,a.action,a.kind,a.state,a.visible_ms,
           LEAST(a.occurred_at,a.received_at) AS at
    FROM visits v JOIN landing_visit_activity a ON a.visit_id=v.id
), events AS (
    SELECT visit_id,
        MIN(sequence) FILTER (WHERE page='birth_form' AND state='visible'
            AND (action='view' OR (kind='state' AND action<>'leave_page'))) AS form_step,
        COUNT(DISTINCT page_view_id) FILTER (WHERE page='birth_form' AND state='visible'
            AND (action='view' OR (kind='state' AND action<>'leave_page'))) AS form_views,
        ARRAY_AGG(sequence) FILTER (WHERE page='birth_form' AND kind='action' AND action='click_generate_report') AS generate,
        ARRAY_AGG(sequence ORDER BY sequence) FILTER (WHERE page='preview_report' AND kind='action' AND state='visible'
            AND action='report_ready') AS preview,
        ARRAY_AGG(at ORDER BY sequence) FILTER (WHERE page='preview_report' AND kind='action' AND state='visible'
            AND action='report_ready') AS preview_times,
        ARRAY_AGG(sequence ORDER BY sequence) FILTER (WHERE page='birth_form' AND kind='action' AND action='generate') AS requests,
        ARRAY_AGG(at ORDER BY sequence) FILTER (WHERE page='birth_form' AND kind='action' AND action='generate') AS request_times,
        COUNT(DISTINCT page_view_id) FILTER (WHERE page='preview_report' AND kind='action' AND state='visible'
            AND action='report_ready') AS preview_views,
        COUNT(*) FILTER (WHERE page='preview_report' AND kind='action' AND action='click_line') AS line_clicks,
        MAX(sequence) FILTER (WHERE page='preview_report' AND kind='action' AND action='click_line') AS last_line,
        MAX(at) FILTER (WHERE page='preview_report' AND kind='action' AND action='click_line') AS line_at
    FROM activity GROUP BY visit_id
), stays AS (
    SELECT visit_id,SUM(visible_ms) AS visible_ms,
           SUM(visible_ms) FILTER (WHERE page='preview_report') AS reading_ms
    FROM (SELECT visit_id,page_view_id,page,MAX(visible_ms) AS visible_ms
          FROM activity GROUP BY visit_id,page_view_id,page) AS pages
    GROUP BY visit_id
), reports AS (
    SELECT l.visit_id, COUNT(*) FILTER (WHERE r.preview_state='ready' AND r.preview IS NOT NULL) AS ready_reports,
           BOOL_OR(r.preview_state IN ('queued','generating')) AS generating,
           BOOL_OR(r.preview_state IN ('unavailable','unconfigured','limited')) AS failed
    FROM visits v JOIN landing_visit_reports l ON l.visit_id=v.id
    JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner
    GROUP BY l.visit_id
), filtered AS MATERIALIZED (
    SELECT v.id AS visit_id,v.owner,v.visited_at,v.source,v.device,
        COALESCE(v.last_activity_at,v.visited_at)<EXTRACT(EPOCH FROM now())-1800 AS inactive,
        COALESCE(e.form_views,0) AS form_views,COALESCE(cardinality(e.generate),0) AS generate_clicks,
        COALESCE(e.preview_views,0) AS preview_views,COALESCE(e.line_clicks,0) AS line_clicks,e.line_at,
        COALESCE(r.ready_reports,0) AS ready_reports,
        CASE WHEN r.ready_reports>0 THEN 'ready' WHEN r.generating THEN 'generating'
             WHEN r.failed THEN 'failed' ELSE 'none' END AS report_state,
        s.visible_ms,s.reading_ms,
        CASE WHEN opened.at>=requested.at THEN ROUND(((opened.at-requested.at)*1000)::numeric)::bigint END AS wait_ms,
        e.form_step IS NOT NULL AS form, clicked.step IS NOT NULL AS generate,
        opened.step IS NOT NULL AS preview, COALESCE(e.last_line>opened.step,false) AS line
    FROM visits v LEFT JOIN events e ON e.visit_id=v.id
    LEFT JOIN stays s ON s.visit_id=v.id LEFT JOIN reports r ON r.visit_id=v.id
    LEFT JOIN LATERAL (SELECT MIN(step) AS step FROM unnest(e.generate) AS steps(step) WHERE step>e.form_step) clicked ON true
    LEFT JOIN LATERAL (
        SELECT step,at FROM unnest(e.preview,e.preview_times) AS steps(step,at)
        WHERE step>clicked.step ORDER BY step LIMIT 1
    ) opened ON true
    LEFT JOIN LATERAL (
        SELECT at FROM unnest(e.requests,e.request_times) AS steps(step,at)
        WHERE step>clicked.step AND step<opened.step ORDER BY step DESC LIMIT 1
    ) requested ON true
    WHERE %(conversion)s='all' OR (COALESCE(e.line_clicks,0)>0)=(%(conversion)s='clicked')
), metrics AS (
    SELECT source,COUNT(*) AS visits,COUNT(DISTINCT owner) AS visitors,
        COUNT(DISTINCT owner) FILTER (WHERE form_views>0) AS form_people,COALESCE(SUM(form_views),0) AS form_views,
        COUNT(DISTINCT owner) FILTER (WHERE generate_clicks>0) AS generate_people,COALESCE(SUM(generate_clicks),0) AS generate_clicks,
        COUNT(DISTINCT owner) FILTER (WHERE ready_reports>0) AS ready_people,
        COUNT(DISTINCT owner) FILTER (WHERE preview_views>0) AS preview_people,COALESCE(SUM(preview_views),0) AS preview_views,
        COUNT(DISTINCT owner) FILTER (WHERE line_clicks>0) AS line_people,COALESCE(SUM(line_clicks),0) AS line_clicks,
        ROUND(AVG(wait_ms)) AS wait_ms, ROUND(AVG(reading_ms)) AS reading_ms,
        ROUND(PERCENTILE_CONT(.5) WITHIN GROUP (ORDER BY wait_ms)::numeric) AS p50_ms,
        ROUND(PERCENTILE_CONT(.95) WITHIN GROUP (ORDER BY wait_ms)::numeric) AS p95_ms
    FROM filtered GROUP BY GROUPING SETS ((source),())
), people AS (
    SELECT owner,BOOL_AND(inactive) AS inactive,BOOL_OR(form) AS form,BOOL_OR(generate) AS generate,
           BOOL_OR(preview) AS preview,BOOL_OR(line) AS line
    FROM filtered GROUP BY owner
), funnel AS (
    SELECT COUNT(*) FILTER (WHERE form) AS form,COUNT(*) FILTER (WHERE form AND NOT generate AND inactive) AS form_lost,
           COUNT(*) FILTER (WHERE generate) AS generate,COUNT(*) FILTER (WHERE generate AND NOT preview AND inactive) AS generate_lost,
           COUNT(*) FILTER (WHERE preview) AS preview,COUNT(*) FILTER (WHERE preview AND NOT line AND inactive) AS preview_lost,
           COUNT(*) FILTER (WHERE line) AS line
    FROM people
), totals AS (
    SELECT COUNT(*) AS total,GREATEST(1,(COUNT(*)+%(limit)s-1)/%(limit)s) AS last_page FROM filtered
), pagination AS (
    SELECT *,LEAST(last_page,%(page)s) AS page FROM totals
)
SELECT pagination.*,
    (SELECT to_jsonb(metrics) - 'source' FROM metrics WHERE source IS NULL) AS summary,
    COALESCE((SELECT jsonb_agg(metrics ORDER BY source) FROM metrics WHERE source IS NOT NULL),'[]'::jsonb) AS sources,
    (SELECT to_jsonb(funnel) FROM funnel) AS funnel,
    COALESCE((SELECT jsonb_agg(page_row ORDER BY {order}) FROM (
        SELECT visit_id,visited_at,source,device,report_state,wait_ms,visible_ms,line_clicks,line_at
        FROM filtered ORDER BY {order} LIMIT %(limit)s OFFSET (SELECT (page-1)*%(limit)s FROM pagination)
    ) AS page_row),'[]'::jsonb) AS items
FROM pagination
"""


def query_natal_line(store, filters: NatalLineFilters, date_range):
    start, end = date_range
    order = sql.SQL(ORDERS[filters.sort] + ",visit_id")
    params = {**filters.model_dump(), "start": start, "end": end, "limit": PAGE_SIZE,
              "retention": VISIT_RETENTION_SECONDS}
    with store.connect() as db:
        db.execute("SET TRANSACTION READ ONLY")
        db.execute("SET LOCAL statement_timeout = '10s'")
        result = db.execute(sql.SQL(DASHBOARD).format(order=order), params).fetchone()
    counts = result["funnel"]
    flow = []
    for index, step in enumerate(STEPS):
        reached = counts[step]
        previous = counts[STEPS[index - 1]] if index else None
        flow.append({"step": step, "reached": reached, "lost": counts.get(step + "_lost"),
                     "rate": reached / previous if previous else None,
                     "overall_rate": reached / counts["form"] if counts["form"] else None})
    return {**result, "funnel": flow}
