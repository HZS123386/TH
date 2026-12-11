"""Read the Tarot visit funnel from the existing activity, receipts, and payment ledger."""

from datetime import date, datetime, timedelta
from io import BytesIO
from typing import Literal
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from psycopg import sql
from pydantic import Field

from backend.app.schemas import Input
from backend.app.tarot_analytics import TAROT_ACTIONS, TAROT_BUTTONS, TAROT_BUTTON_EVENTS, TAROT_PAGES

TarotMode = Literal["h5_payment", "line_friend"]
SHANGHAI = ZoneInfo("Asia/Shanghai")
PAGE_SIZE = 20
LINE_AD_PLATFORMS = ("facebook", "instagram")
USER_ACTIONS = (
    "measurement_start", "question_submitted", "question_skipped", "draw_start", "draw_complete",
    "preview_visible", "full_visible", "button:payment_open", "button:payment_submit", "button:line_open", "button:line_register",
    "button:draw_card_1", "button:draw_card_2", "button:draw_card_3", "button:draw_card_4",
    "button:draw_card_5", "button:draw_card_6", "button:report_preview_retry",
)

ACTIVITY_COHORT = """
WITH visits AS MATERIALIZED (
    SELECT v.id, v.visitor_hash, v.device_type, v.context, ad.platform AS ad_platform,
        EXTRACT(EPOCH FROM COALESCE(v.occurred_at,v.recorded_at))::double precision AS created
    FROM tarot_activity v
    LEFT JOIN (VALUES ('fb','facebook'),('facebook','facebook'),('ig','instagram'),('instagram','instagram')) ad(tag,platform)
      ON %(mode)s='line_friend' AND v.context->'attribution'->>'entry'='ad'
      AND ad.tag=LOWER(BTRIM(v.context->'attribution'->>'source'))
    WHERE v.event='session_opened' AND v.conversion_mode=%(mode)s
      AND COALESCE(v.occurred_at,v.recorded_at) >= to_timestamp(%(start)s)
      AND COALESCE(v.occurred_at,v.recorded_at) < to_timestamp(%(end)s)
      AND (%(device)s='all' OR v.device_type=%(device)s)
      AND (%(source)s='all' OR ad.platform=%(source)s OR CASE WHEN %(source)s='unknown'
           THEN COALESCE(v.context->'attribution'->>'entry','unknown') IN ('unknown','other')
           ELSE v.context->'attribution'->>'entry'=%(source)s END)
      AND (NOT %(exclude_test)s OR v.context->>'test'='false')
      AND (%(visit)s::uuid IS NULL OR v.id=%(visit)s)
), activity AS MATERIALIZED (
    SELECT e.*, COALESCE(e.occurred_at,e.recorded_at) AS happened,
           to_timestamp((e.context->>'checkpoint_ms')::double precision/1000) AS checkpoint,
           e.event=ANY(%(user_actions)s::text[]) AS user_action
    FROM visits v JOIN tarot_activity e ON e.session_id=v.id AND e.visitor_hash=v.visitor_hash
    WHERE e.event NOT IN ('visit','session_opened')
), dwell AS (
    SELECT session_id, visitor_hash, SUM(visible_ms) AS visible_ms,
           MAX(COALESCE(checkpoint,happened)) FILTER(WHERE user_action OR visible_ms IS NOT NULL) AS last_active,
           (ARRAY_AGG(event ORDER BY checkpoint DESC,id DESC) FILTER(WHERE checkpoint IS NOT NULL))[1] AS last_page,
           (ARRAY_AGG(context->>'active' ORDER BY checkpoint DESC,id DESC) FILTER(WHERE checkpoint IS NOT NULL))[1] AS page_active,
           MAX(checkpoint) AS last_checkpoint,
           (ARRAY_AGG(event ORDER BY happened DESC,id DESC) FILTER(WHERE user_action))[1] AS last_action,
           MAX(happened) FILTER(WHERE user_action) AS last_action_at
    FROM activity GROUP BY session_id, visitor_hash
), trials AS (
    SELECT session_id, visitor_hash, measurement_id,
           MIN(happened) FILTER(WHERE event='measurement_start') AS started,
           MAX(context->>'path') FILTER(WHERE event='measurement_start') AS path,
           MIN(happened) FILTER(WHERE event IN ('question_submitted','question_skipped')) AS question_at,
           (ARRAY_AGG(context->>'question' ORDER BY happened, id)
                FILTER(WHERE event='question_submitted'))[1] AS question,
           (ARRAY_AGG(context->>'topic' ORDER BY happened, id)
                FILTER(WHERE event='question_submitted'))[1] AS topic,
           MIN(happened) FILTER(WHERE event='draw_start') AS draw_start,
           MIN(happened) FILTER(WHERE event='draw_complete') AS drawn,
           (ARRAY_AGG(context->'cards' ORDER BY happened DESC, id DESC)
                FILTER(WHERE event='draw_complete'))[1] AS cards,
           (ARRAY_AGG(report_id ORDER BY happened DESC, id DESC)
                FILTER(WHERE report_id IS NOT NULL AND (event IN ('report_requested','preview_visible',
                    'full_visible','wallet_link_ready') OR (%(mode)s='line_friend' AND event='preview_received'))))[1] AS report_id,
           MIN(happened) FILTER(WHERE event='report_requested') AS requested,
           MAX(happened) FILTER(WHERE event='report_requested') AS latest_request,
           MAX(happened) FILTER(WHERE event='preview_received') AS preview_received,
           MIN(happened) FILTER(WHERE event='preview_visible') AS preview_at,
           MIN(happened) FILTER(WHERE event='full_visible') AS full_at,
           (ARRAY_AGG((context->>'duration_ms')::int ORDER BY happened, id)
                FILTER(WHERE event='preview_visible'))[1] AS waiting_ms,
           BOOL_OR(event='full_visible') AS full_visible,
           MAX(happened) FILTER(WHERE event='report_client_error') AS client_failed_at,
           MAX((context->>'depth')::int) FILTER(WHERE event='report_depth') AS reading_depth,
           SUM(visible_ms) FILTER(WHERE event='report') AS reading_ms,
           COUNT(*) FILTER(WHERE event='button:report_preview_retry' OR event='report_retry') AS retries,
           COUNT(*) FILTER(WHERE event='button:payment_open') AS payment_clicks,
           MIN(happened) FILTER(WHERE event='button:payment_open') AS first_payment,
           ARRAY_AGG(happened) FILTER(WHERE event='button:payment_open') AS payment_times,
           MAX(happened) FILTER(WHERE event='wallet_link_ready') AS last_wallet_link,
           MIN((context->>'duration_ms')::int) FILTER(WHERE event='wallet_link_ready') AS wallet_link_ms,
           MAX(context->>'channel') FILTER(WHERE event='wallet_link_ready') AS wallet_channel,
           BOOL_OR(event='wallet_navigation') AS wallet_navigation,
           BOOL_OR(event='wallet_returned') AS wallet_returned,
           COUNT(*) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS line_clicks,
           MIN(happened) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS first_line,
           MAX(happened) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS last_line
    FROM activity WHERE measurement_id IS NOT NULL GROUP BY session_id,visitor_hash,measurement_id
), preview_displays AS (
    SELECT session_id,visitor_hash,measurement_id,report_id,MAX(happened) AS latest_preview_display
    FROM activity
    WHERE event='preview_visible' AND measurement_id IS NOT NULL AND report_id IS NOT NULL
    GROUP BY session_id,visitor_hash,measurement_id,report_id
), report_ids AS (
    SELECT DISTINCT report_id FROM trials WHERE report_id IS NOT NULL
), generation AS (
        SELECT a.report_id, MIN(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event='generation_started' AND a.context->>'phase'='preview') AS preview_started,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event IN ('generation_succeeded','report_response_succeeded') AND a.context->>'phase'='preview') AS preview_ok,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event IN ('generation_failed','report_response_failed') AND a.context->>'phase'='preview') AS preview_failed,
               MIN((a.context->>'duration_ms')::int) FILTER(
                    WHERE a.event='generation_succeeded' AND a.context->>'phase'='preview') AS generation_ms,
               MIN(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event='generation_started' AND a.context->>'phase'='full') AS full_started,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event='generation_succeeded' AND a.context->>'phase'='full') AS full_ok,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event='generation_failed' AND a.context->>'phase'='full') AS full_failed,
               MIN((a.context->>'duration_ms')::int) FILTER(
                    WHERE a.event='generation_succeeded' AND a.context->>'phase'='full') AS full_ms
        FROM report_ids r JOIN tarot_activity a USING (report_id)
        WHERE a.visitor_hash='server'
        GROUP BY a.report_id
)
"""

PAYMENT_SETTLEMENT = """
, checkout_owners AS (
        SELECT DISTINCT ON (a.report_id) a.report_id, a.session_id, a.visitor_hash, a.measurement_id
        FROM report_ids r JOIN tarot_activity a USING (report_id)
        JOIN tarot_activity v ON v.id=a.session_id AND v.visitor_hash=a.visitor_hash
        WHERE %(mode)s='h5_payment' AND a.event='report_requested' AND a.measurement_id IS NOT NULL
          AND v.event='session_opened' AND v.conversion_mode='h5_payment'
        ORDER BY a.report_id, COALESCE(a.occurred_at,a.recorded_at), a.id
), settlement AS (
        SELECT owner.*, p.reference, p.amount, CASE WHEN verified THEN p.amount END AS paid_amount,
               CASE WHEN verified THEN 'paid'
                    WHEN details->>'state' IN ('ACCESS_DENIED','NOT_SENT') OR details->>'paymentStatus'='CHECK_FAILED' THEN 'failed'
                    WHEN details->'tarotWallet'->'closedBankOrders' IS NOT NULL THEN 'cancelled'
                    WHEN details->>'tarotPreparationOnly'='true' AND NOT interaction.clicked THEN 'prepared'
                    ELSE 'pending' END AS payment_state,
               interaction.clicked AS payment_clicked,
               CASE WHEN jsonb_typeof(details->'createdAt')='number' THEN (details->>'createdAt')::double precision END AS order_created,
               CASE WHEN verified AND jsonb_typeof(details->'paidAt')='number' THEN (details->>'paidAt')::double precision END AS paid_at,
               CASE WHEN NOT verified THEN COALESCE(details->'paymentChecks'->-1->>'errorCode',details->>'errorCode') END AS payment_error,
               receipt.paid_reading IS NOT NULL OR draft.staged_reading IS NOT NULL AS full_stored
        FROM checkout_owners owner
        JOIN tarot_receipts receipt ON receipt.report_id=owner.report_id AND receipt.checkout_requested
        JOIN life_card_payments p ON p.tarot_receipt_hash=receipt.request_hash
        LEFT JOIN tarot_draw_drafts draft ON draft.draft_hash=receipt.staged_draft_hash
        LEFT JOIN trials trial ON trial.session_id=owner.session_id AND trial.visitor_hash=owner.visitor_hash
            AND trial.measurement_id=owner.measurement_id
        CROSS JOIN LATERAL (SELECT p.sunlands_order::jsonb AS details) data
        CROSS JOIN LATERAL (
            SELECT COALESCE(p.provider_order=p.sunlands_gateway || '/' || p.sunlands_order_number
                            AND details->>'paymentStatus'='PAID',false) AS verified
        ) result
        CROSS JOIN LATERAL (
            -- A returning visit can start payment for the original report.
            SELECT COALESCE(trial.payment_clicks,0)>0 OR EXISTS (
                SELECT 1 FROM tarot_activity click
                JOIN tarot_activity visit ON visit.id=click.session_id AND visit.visitor_hash=click.visitor_hash
                WHERE click.report_id=owner.report_id AND click.visitor_hash=owner.visitor_hash
                  AND click.event='button:payment_open' AND visit.event='session_opened'
                  AND visit.conversion_mode='h5_payment'
            ) AS clicked
        ) interaction
)
"""

# LINE reporting can use a login with access to the activity table alone.
LINE_SETTLEMENT = """
, settlement AS (
    SELECT NULL::text AS report_id, NULL::uuid AS session_id, NULL::text AS visitor_hash,
           NULL::uuid AS measurement_id, NULL::text AS reference, NULL::bigint AS amount,
           NULL::bigint AS paid_amount, NULL::text AS payment_state, FALSE AS payment_clicked,
           NULL::double precision AS order_created,
           NULL::double precision AS paid_at, NULL::text AS payment_error, NULL::boolean AS full_stored
    WHERE FALSE
)
"""

REPORT_COHORT = """
, report_facts AS (
    SELECT t.*, d.visible_ms, COALESCE(d.last_active,to_timestamp(v.created)) AS last_active,
           (SELECT MIN(click_at) FROM unnest(t.payment_times) AS clicks(click_at)
              WHERE click_at >= LEAST(t.preview_at,t.full_at)) AS payment_after_view,
           COALESCE(d.last_action,'session_opened') AS last_action,
           COALESCE(d.last_action_at,to_timestamp(v.created)) AS last_action_at,
           d.last_page,d.page_active,d.last_checkpoint,
           v.created,v.id AS visit_id,v.device_type,v.context AS visit_info,v.visitor_hash AS visitor,v.ad_platform,
           generation.preview_started,
           CASE WHEN %(mode)s='line_friend' THEN GREATEST(generation.preview_ok,t.preview_received)
                ELSE generation.preview_ok END AS preview_ok,
           display.latest_preview_display,
           generation.preview_failed,generation.generation_ms,
           generation.full_started,generation.full_ok,generation.full_failed,generation.full_ms,
           settlement.reference,settlement.amount,settlement.paid_amount,settlement.payment_state,
           COALESCE(t.payment_clicks,0)>0 OR COALESCE(settlement.payment_clicked,false) AS payment_clicked,
           settlement.order_created,settlement.paid_at,settlement.payment_error,settlement.full_stored
    FROM visits v
    LEFT JOIN trials t ON t.session_id=v.id AND t.visitor_hash=v.visitor_hash
    LEFT JOIN dwell d ON d.session_id=v.id AND d.visitor_hash=v.visitor_hash
    LEFT JOIN preview_displays display ON display.session_id=t.session_id AND display.visitor_hash=t.visitor_hash
        AND display.measurement_id=t.measurement_id AND display.report_id=t.report_id
    LEFT JOIN generation ON generation.report_id=t.report_id
    LEFT JOIN settlement ON settlement.report_id=t.report_id AND settlement.session_id=t.session_id
        AND settlement.visitor_hash=t.visitor_hash AND settlement.measurement_id=t.measurement_id
), states AS (
    SELECT r.*,
           CASE WHEN payment_state='paid' OR line_clicks>0 THEN 'converted'
                WHEN last_active < CURRENT_TIMESTAMP - INTERVAL '30 minutes' THEN 'lost'
                WHEN last_page='report' AND page_active='true'
                     AND last_checkpoint >= CURRENT_TIMESTAMP - INTERVAL '60 seconds' THEN 'reading'
                WHEN page_active='false' THEN 'away' ELSE 'unconverted' END AS visit_state,
           -- A matching browser display can confirm completion despite browser and server clock differences.
           CASE WHEN latest_preview_display >= GREATEST(latest_request,client_failed_at)
                    AND preview_ok >= GREATEST(preview_ok,preview_started,preview_failed) THEN 'ready'
             WHEN GREATEST(latest_request,preview_started) > GREATEST(preview_ok,preview_failed,client_failed_at) THEN 'generating'
             WHEN preview_ok IS NOT NULL AND preview_ok>=GREATEST(preview_ok,preview_failed,client_failed_at) THEN 'ready'
             WHEN preview_failed IS NOT NULL OR client_failed_at IS NOT NULL THEN 'failed'
             WHEN requested IS NOT NULL OR preview_started IS NOT NULL THEN 'generating' ELSE 'none' END AS report_state,
           CASE WHEN full_stored OR (full_ok IS NOT NULL AND (full_failed IS NULL OR full_ok>=full_failed)) THEN 'ready'
             WHEN full_failed IS NOT NULL THEN 'failed' WHEN full_started IS NOT NULL THEN 'generating' ELSE 'none' END AS full_state
    FROM report_facts r
), filtered AS MATERIALIZED (
    SELECT * FROM states
    WHERE (%(path)s='all' OR path=%(path)s)
      AND (%(conversion)s='all'
        OR (%(mode)s='h5_payment' AND COALESCE(payment_state,'none')=%(conversion)s)
        OR (%(mode)s='line_friend' AND CASE WHEN line_clicks>0 THEN 'clicked' ELSE 'not_clicked' END=%(conversion)s))
)
"""

METRICS = """
    SELECT path, GROUPING(path) AS overall,
      COUNT(DISTINCT visitor) AS visitors, COUNT(DISTINCT visit_id) AS visits,
      COUNT(measurement_id) AS measurements,
      COUNT(DISTINCT visitor) FILTER(WHERE started IS NOT NULL) AS started,
      COUNT(DISTINCT visitor) FILTER(WHERE drawn IS NOT NULL) AS drawn,
      COUNT(DISTINCT visitor) FILTER(WHERE report_state='ready') AS generated,
      COUNT(DISTINCT visitor) FILTER(WHERE preview_at IS NOT NULL OR full_at IS NOT NULL) AS viewed,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_clicked) AS pay_clicked,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_clicked AND payment_state='paid') AS pay_clicked_paid,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_state='paid') AS paid,
      COALESCE(SUM(paid_amount),0) AS paid_amount,
      COUNT(DISTINCT visitor) FILTER(WHERE line_clicks>0) AS line_clicked,
      ROUND(AVG(generation_ms)) AS average_ms,
      ROUND(PERCENTILE_CONT(.5) WITHIN GROUP (ORDER BY generation_ms)::numeric) AS p50_ms,
      ROUND(PERCENTILE_CONT(.95) WITHIN GROUP (ORDER BY generation_ms)::numeric) AS p95_ms,
      ROUND(AVG(waiting_ms)) AS waiting_ms,
      ROUND(AVG(reading_ms)) AS reading_ms
    FROM filtered f GROUP BY GROUPING SETS ((path),())
"""

DISPLAY_COLUMNS = """
    visit_id, measurement_id, created, device_type, visit_info, path, question, topic, cards, report_id,
    report_state, generation_ms, waiting_ms, visible_ms, reading_ms, reading_depth, retries,visit_state,last_action,
    EXTRACT(EPOCH FROM started)::double precision AS started,
    EXTRACT(EPOCH FROM question_at)::double precision AS question_at,
    EXTRACT(EPOCH FROM draw_start)::double precision AS draw_start,
    EXTRACT(EPOCH FROM drawn)::double precision AS drawn,
    EXTRACT(EPOCH FROM preview_started)::double precision AS preview_started,
    EXTRACT(EPOCH FROM preview_ok)::double precision AS preview_ok,
    EXTRACT(EPOCH FROM preview_at)::double precision AS preview_at,
    EXTRACT(EPOCH FROM last_active)::double precision AS last_active,
    EXTRACT(EPOCH FROM last_action_at)::double precision AS last_action_at,
    payment_clicked, payment_clicks, EXTRACT(EPOCH FROM first_payment)::double precision AS first_payment,
    reference,amount,paid_amount,payment_state,order_created,paid_at,payment_error,wallet_link_ms,wallet_channel,
    wallet_navigation,wallet_returned,full_state,full_ms,full_visible,line_clicks,
    EXTRACT(EPOCH FROM first_line)::double precision AS first_line,
    EXTRACT(EPOCH FROM last_line)::double precision AS last_line
"""


class TarotJourneyFilters(Input):
    mode: TarotMode
    period: Literal["today", "yesterday", "7", "30", "custom"] = "7"
    start_date: date | None = None
    end_date: date | None = None
    path: Literal["all", "draw_first", "question_first"] = "all"
    device: Literal["all", "mobile", "desktop", "tablet", "unknown"] = "all"
    source: Literal["all", "ad", "organic", "direct", "unknown", "other", "facebook", "instagram"] = "all"
    conversion: Literal["all", "none", "prepared", "pending", "paid", "failed", "cancelled", "clicked", "not_clicked"] = "all"
    exclude_test: bool = True
    sort: Literal["recent", "oldest", "report_time", "stay", "amount"] = "recent"
    page: int = Field(default=1, ge=1, le=100000)

    def params(self, visit=None):
        if self.mode != "line_friend" and self.source in LINE_AD_PLATFORMS:
            raise HTTPException(422, "admin_tarot_source_invalid")
        today = datetime.now(SHANGHAI).date()
        if self.period == "custom":
            start, end = self.start_date, self.end_date
            if not start or not end or not start <= end <= today or (end - start).days > 365:
                raise HTTPException(422, "admin_visit_range_invalid")
        elif self.period == "yesterday":
            start = end = today - timedelta(days=1)
        else:
            end = today
            start = end - timedelta(days={"today": 0, "7": 6, "30": 29}[self.period])
        return {**self.model_dump(), "user_actions": list(USER_ACTIONS),
                "start": datetime.combine(start, datetime.min.time(), SHANGHAI).timestamp(),
                "end": datetime.combine(end + timedelta(days=1), datetime.min.time(), SHANGHAI).timestamp(), "visit": visit}


ORDERS = {
    "recent": "created DESC", "oldest": "created ASC", "report_time": "generation_ms DESC NULLS LAST",
    "stay": "visible_ms DESC NULLS LAST", "amount": "paid_amount DESC NULLS LAST",
}

STAGES = {
    "visit": "TRUE",
    "start": "started IS NOT NULL",
    "question": "question_at IS NOT NULL",
    "draw": "drawn IS NOT NULL",
    "ready": "report_state='ready'",
    "view": "LEAST(preview_at,full_at) IS NOT NULL",
    "payment_click": "payment_after_view IS NOT NULL",
    "wallet": "last_wallet_link >= payment_after_view",
    "paid": "payment_state='paid'",
    "line": "last_line >= LEAST(preview_at,full_at)",
}


def funnel_steps(filters):
    middle = ["draw", "question"] if filters.path == "draw_first" else ["question", "draw"]
    if filters.path == "all":
        middle = ["draw_question"]
    end = ["payment_click", "wallet", "paid"] if filters.mode == "h5_payment" else ["line"]
    sequence = ["visit", "start", *middle, "ready", "view", *end]
    previous = []
    for step in sequence:
        if step == "draw_question":
            previous.append("((path='draw_first' AND drawn<=question_at) OR (path='question_first' AND question_at<=drawn))")
        elif step == "question" and filters.path == "draw_first":
            previous.append("question_at>=drawn")
        elif step == "draw" and filters.path == "question_first":
            previous.append("drawn>=question_at")
        else:
            previous.append(STAGES[step])
        yield step, " AND ".join(previous)


def funnel_sql(filters):
    steps = list(funnel_steps(filters))
    sequence = [step for step, _ in steps]
    columns = [f"BOOL_OR({test}) AS {step}" for step, test in steps]
    counts = [f"COUNT(*) FILTER(WHERE {step}) AS {step}" for step in sequence]
    for step, next_step in zip(sequence, sequence[1:]):
        counts.append(f"COUNT(*) FILTER(WHERE {step} AND NOT COALESCE({next_step},false) "
                      f"AND inactive) AS {step}_lost")
    query = ("SELECT " + ", ".join(counts) + " FROM (SELECT BOOL_AND(visit_state='lost') AS inactive, "
             + ", ".join(columns) + " FROM filtered GROUP BY visitor) AS visitor_steps")
    return sequence, query


DASHBOARD = """
, totals AS (
    SELECT COUNT(*) AS total, GREATEST(1,(COUNT(*)+%(limit)s-1)/%(limit)s) AS last_page FROM filtered
), pagination AS (
    SELECT total,last_page,LEAST(last_page,%(page)s) AS page FROM totals
)
SELECT pagination.*,
    COALESCE((SELECT jsonb_agg(page_row ORDER BY {order}) FROM (
        SELECT {columns} FROM filtered ORDER BY {order} LIMIT %(limit)s
        OFFSET (SELECT (page-1)*%(limit)s FROM pagination)
    ) AS page_row), '[]'::jsonb) AS items,
    (SELECT jsonb_agg(metric) FROM ({metrics}) AS metric) AS summary,
    (SELECT to_jsonb(funnel) FROM ({funnel}) AS funnel) AS funnel,
    COALESCE((SELECT jsonb_agg(event_stats ORDER BY event) FROM (
        SELECT a.event, COUNT(DISTINCT a.visitor_hash) AS people, COUNT(*) AS times,
               SUM(a.visible_ms) AS total_ms, ROUND(AVG(a.visible_ms))::bigint AS average_ms
        FROM activity a
        WHERE a.event=ANY(%(events)s::text[]) AND (
            (a.measurement_id IS NULL AND (a.session_id,a.visitor_hash) IN (SELECT f.visit_id,f.visitor FROM filtered f))
            OR (a.measurement_id IS NOT NULL AND (a.session_id,a.visitor_hash,a.measurement_id) IN (
                SELECT f.visit_id,f.visitor,f.measurement_id FROM filtered f
            ))
        )
        GROUP BY a.event
    ) AS event_stats), '[]'::jsonb) AS existing_stats,
    (SELECT COUNT(*) FROM tarot_activity
      WHERE (event='session_opened' AND conversion_mode IS NULL OR event='visit' AND session_id IS NULL)
        AND COALESCE(occurred_at,recorded_at)>=to_timestamp(%(start)s)
        AND COALESCE(occurred_at,recorded_at)<to_timestamp(%(end)s)) AS unknown_visits
    {ad_platforms}
FROM pagination
"""

LINE_AD_SUMMARY = """
    , COALESCE((SELECT jsonb_agg(ad ORDER BY platform) FROM (
        SELECT ad_platform AS platform,
               COUNT(DISTINCT visit_id) AS visits, COUNT(DISTINCT visitor) AS visitors,
               COUNT(*) FILTER(WHERE drawn IS NOT NULL) AS draws,
               COUNT(DISTINCT visitor) FILTER(WHERE drawn IS NOT NULL) AS drawn_visitors,
               COUNT(DISTINCT report_id) FILTER(WHERE report_state='ready') AS reports,
               COUNT(DISTINCT visitor) FILTER(WHERE report_id IS NOT NULL AND report_state='ready') AS report_visitors,
               COALESCE(SUM(line_clicks),0) AS line_clicks,
               COUNT(DISTINCT visitor) FILTER(WHERE line_clicks>0) AS line_visitors
        FROM filtered WHERE ad_platform IS NOT NULL GROUP BY ad_platform
    ) ad), '[]'::jsonb) AS ad_platforms
"""


def query_journeys(store, filters: TarotJourneyFilters, *, visit=None, export=False, include_line_history=False):
    params = filters.params(visit)
    order = ORDERS[filters.sort] + ",visit_id,measurement_id"
    settlement = PAYMENT_SETTLEMENT if filters.mode == "h5_payment" else LINE_SETTLEMENT
    cohort = ACTIVITY_COHORT + settlement + REPORT_COHORT
    with store.connect() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        db.execute("SET LOCAL statement_timeout = '12s'")
        if visit is None:
            # JSON filters can underestimate cohort size and make nested loops quadratic over grouped events.
            db.execute("SET LOCAL enable_nestloop = off")
        if export or visit:
            extra = ""
            if visit:
                steps = list(funnel_steps(filters))
                lost = " ".join(f"WHEN NOT COALESCE({test},false) THEN '{previous}'"
                                for (previous, _), (_, test) in zip(steps, steps[1:]))
                extra = f", CASE WHEN visit_state='lost' THEN CASE {lost} END END AS lost_after"
            query = sql.SQL(cohort + " SELECT " + DISPLAY_COLUMNS + extra + " FROM filtered ORDER BY {} LIMIT %(limit)s")
            rows = db.execute(query.format(sql.SQL(order)), {**params, "limit": 10001 if export else 200}).fetchall()
            if export:
                if len(rows) > 10000:
                    raise HTTPException(422, "admin_tarot_export_too_large")
                return rows
            if not rows:
                raise HTTPException(404, "admin_tarot_visit_not_found")
            timeline = db.execute("""
                WITH owner AS (
                  SELECT session_id,visitor_hash FROM tarot_activity
                  WHERE id=%s AND event='session_opened' AND conversion_mode=%s
                ), events AS (
                  SELECT e.* FROM owner o JOIN tarot_activity e USING(session_id,visitor_hash)
                  WHERE e.event<>'visit'
                  UNION ALL
                  SELECT e.* FROM tarot_activity e
                  WHERE e.visitor_hash='server' AND e.report_id=ANY(%s::text[])
                )
                SELECT event, measurement_id, report_id, visible_ms, context,
                  EXTRACT(EPOCH FROM COALESCE(occurred_at,recorded_at))::double precision AS at
                FROM events ORDER BY COALESCE(occurred_at,recorded_at),id LIMIT 2000
            """, (visit, filters.mode, [r["report_id"] for r in rows if r["report_id"]])).fetchall()
            if filters.mode == "h5_payment":
                reference_rows = {row["reference"]: row for row in rows if row["reference"]}
                if reference_rows:
                    checks = db.execute("""
                        SELECT p.reference,(item->>'checkedAt')::double precision AS at,
                               item->>'source' AS source,item->>'status' AS status,item->>'errorCode' AS code
                        FROM life_card_payments p
                        CROSS JOIN LATERAL jsonb_array_elements(
                          CASE WHEN jsonb_typeof(p.sunlands_order::jsonb->'paymentChecks')='array'
                               THEN p.sunlands_order::jsonb->'paymentChecks' ELSE '[]'::jsonb END
                        ) AS item
                        WHERE p.reference=ANY(%s::text[]) AND jsonb_typeof(item->'checkedAt')='number'
                    """, (list(reference_rows),)).fetchall()
                    for check in checks:
                        row = reference_rows[check["reference"]]
                        timeline.append({"event": "payment_check", "at": check["at"], "measurement_id": row["measurement_id"],
                                         "report_id": row["report_id"], "visible_ms": None,
                                         "context": {key: check[key] for key in ("source", "status", "code")}})
                for row in rows:
                    for key, event in (("order_created", "order_created"), ("paid_at", "payment_verified")):
                        if row[key] is not None:
                            timeline.append({"event": event, "at": row[key], "measurement_id": row["measurement_id"],
                                             "report_id": row["report_id"], "visible_ms": None, "context": None})
                timeline.sort(key=lambda e: e["at"])
            return {"visits": rows, "timeline": timeline}
        sequence, query = funnel_sql(filters)
        dashboard = db.execute(sql.SQL(cohort + DASHBOARD).format(order=sql.SQL(order), columns=sql.SQL(DISPLAY_COLUMNS),
                               metrics=sql.SQL(METRICS), funnel=sql.SQL(query),
                               ad_platforms=sql.SQL(LINE_AD_SUMMARY if filters.mode == "line_friend" else "")),
                               {**params, "limit": PAGE_SIZE,
                                "events": [*TAROT_PAGES, *TAROT_ACTIONS, *sorted(TAROT_BUTTON_EVENTS)]}).fetchone()
        if include_line_history and filters.source not in LINE_AD_PLATFORMS:
            # Older events have no visit ID, so only the date range applies to these totals.
            dashboard["line_history"] = db.execute("""
                SELECT event, COUNT(*) AS times, COUNT(DISTINCT visitor_hash) AS people
                FROM tarot_activity
                WHERE session_id IS NULL AND event IN ('visit','reveal','line_open_clicked')
                  AND recorded_at >= to_timestamp(%(start)s) AND recorded_at < to_timestamp(%(end)s)
                GROUP BY event
            """, params).fetchall()
    summary, funnel = dashboard["summary"], dashboard["funnel"]
    flow = []
    for i, step in enumerate(sequence):
        reached = funnel[step]
        flow.append({"step": step, "reached": reached,
                     "lost": funnel.get(step + "_lost"),
                     "rate": reached / funnel[sequence[i - 1]] if i and funnel[sequence[i - 1]] else None,
                     "overall_rate": reached / funnel["visit"] if funnel["visit"] else None})
    labels = {f"button:{row['id']}": row["label"] for row in TAROT_BUTTONS}
    for row in dashboard["existing_stats"]:
        row["label"] = labels.get(row["event"], row["event"])
    return {**dashboard, "summary": next(r for r in summary if r["overall"]),
            "paths": [r for r in summary if r["path"]], "funnel": flow}


def journey_excel(rows, mode):
    fields = [("访问时间", "created"), ("设备", "device_type"), ("测算路径", "path"), ("测算问题", "question"),
              ("报告状态", "report_state"), ("报告生成毫秒", "generation_ms"), ("用户等待毫秒", "waiting_ms"),
              ("停留毫秒", "visible_ms")]
    fields.extend([("支付点击次数", "payment_clicks"), ("支付状态", "payment_state"), ("到账泰铢", "paid_amount")]
                  if mode == "h5_payment" else [("LINE 点击次数", "line_clicks")])
    workbook_rows = [[label for label, _ in fields]]
    for row in rows:
        values = []
        for _, key in fields:
            value = row.get(key)
            if value is not None and key == "created":
                value = datetime.fromtimestamp(value, SHANGHAI).strftime("%Y-%m-%d %H:%M:%S")
            if value is not None and key == "paid_amount":
                value /= 100
            values.append(value)
        workbook_rows.append(values)

    def cell(value):
        if isinstance(value, (int, float)):
            return f'<c><v>{value}</v></c>'
        clean = "".join(c for c in str(value if value is not None else "—")
                        if c in "\t\n\r" or 32 <= ord(c) < 0xD800 or 0xE000 <= ord(c) < 0xFFFE or ord(c) >= 0x10000)
        return f'<c t="inlineStr"><is><t xml:space="preserve">{escape(clean)}</t></is></c>'

    sheet = "".join("<row>" + "".join(cell(value) for value in row) + "</row>" for row in workbook_rows)
    data = BytesIO()
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package = "http://schemas.openxmlformats.org/package/2006"
    spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    with ZipFile(data, "w", compression=ZIP_DEFLATED) as book:
        book.writestr("[Content_Types].xml", f"""<Types xmlns="{package}/content-types">
            <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
            <Default Extension="xml" ContentType="application/xml"/>
            <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
            <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        </Types>""")
        book.writestr("_rels/.rels", f'<Relationships xmlns="{package}/relationships"><Relationship Id="rId1" Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        book.writestr("xl/workbook.xml", f'<workbook xmlns="{spreadsheet}" xmlns:r="{office}"><sheets><sheet name="塔罗访问" sheetId="1" r:id="rId1"/></sheets></workbook>')
        book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="{package}/relationships"><Relationship Id="rId1" Type="{office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        book.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{spreadsheet}"><sheetData>{sheet}</sheetData></worksheet>')
    return data.getvalue()
