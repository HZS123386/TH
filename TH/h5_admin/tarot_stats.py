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

from backend.app.config import SUNLANDS_LIVE_GATEWAYS
from backend.app.schemas import Input
from backend.app.tarot_analytics import TAROT_ACTIONS, TAROT_BUTTONS, TAROT_BUTTON_EVENTS, TAROT_PAGES

TarotMode = Literal["h5_payment", "line_friend"]
TarotProduct = Literal["t32", "t59"]
SHANGHAI = ZoneInfo("Asia/Shanghai")
PAGE_SIZE = 20
LIVE_GATEWAYS_SQL = ", ".join(sql.Literal(url).as_string() for url in SUNLANDS_LIVE_GATEWAYS)
LINE_AD_PLATFORMS = ("facebook", "instagram")
USER_ACTIONS = (
    "measurement_start", "question_submitted", "question_skipped", "draw_start", "draw_complete",
    "preview_visible", "full_visible", "button:payment_open", "button:payment_submit", "button:line_open", "button:line_register",
    "button:report_preview_retry",
    *(event for event in TAROT_BUTTON_EVENTS if event.startswith("button:draw_card_")),
)
JOURNEY_EVENTS = (
    "measurement_start", "question_submitted", "question_skipped", "draw_start", "draw_complete",
    "draw_save_error", "report_requested", "preview_received", "preview_visible", "report_client_error", "full_visible",
    "wallet_link_ready", "wallet_navigation", "wallet_returned", "wallet_error",
)

ACTIVITY_COHORT = """
, visits AS MATERIALIZED (
    SELECT v.id, v.visitor_hash, v.device_type, v.context, ad.platform AS ad_platform,
        EXTRACT(EPOCH FROM COALESCE(v.occurred_at,v.recorded_at))::double precision AS created
    FROM openings v
    LEFT JOIN (VALUES ('fb','facebook'),('facebook','facebook'),('ig','instagram'),('instagram','instagram')) ad(tag,platform)
      ON %(mode)s='line_friend' AND v.context->'attribution'->>'entry'='ad'
      AND ad.tag=LOWER(BTRIM(v.context->'attribution'->>'source'))
    WHERE COALESCE(v.occurred_at,v.recorded_at) >= to_timestamp(%(start)s)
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
      AND (%(product)s='all' OR COALESCE(e.context->>'product',%(product)s)=%(product)s)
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
           BOOL_OR(event='full_visible') AS full_visible,
           MAX(happened) FILTER(WHERE event='report_client_error') AS client_failed_at,
           MAX((context->>'depth')::int) FILTER(WHERE event='report_depth') AS reading_depth,
           SUM(visible_ms) FILTER(WHERE event IN ('report','report_full')) AS reading_ms,
           COUNT(*) FILTER(WHERE event='button:report_preview_retry' OR event='report_retry') AS retries,
           COUNT(*) FILTER(WHERE event='button:payment_open') AS payment_clicks,
           MIN(happened) FILTER(WHERE event='button:payment_open') AS visit_first_payment,
           ARRAY_AGG(happened) FILTER(WHERE event='button:payment_open') AS payment_times,
           MAX(happened) FILTER(WHERE event='wallet_link_ready') AS last_wallet_link,
           MIN((context->>'duration_ms')::int) FILTER(WHERE event='wallet_link_ready') AS wallet_link_ms,
           MAX(context->>'channel') FILTER(WHERE event='wallet_link_ready') AS wallet_channel,
           BOOL_OR(event='wallet_navigation') AS wallet_navigation,
           BOOL_OR(event='wallet_returned' AND (report_id IS NULL OR %(mode)s='line_friend')) AS measurement_only_return,
           CASE WHEN COUNT(DISTINCT report_id) FILTER(WHERE event='wallet_returned')=1
                THEN MAX(report_id) FILTER(WHERE event='wallet_returned') END AS wallet_report_id,
           COUNT(*) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS line_clicks,
           MIN(happened) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS first_line,
           MAX(happened) FILTER(WHERE event IN ('button:line_open','button:line_register')) AS last_line
    FROM activity WHERE measurement_id IS NOT NULL AND event<>'payment_click_audit'
    GROUP BY session_id,visitor_hash,measurement_id
), recovery_returns AS (
    -- A return belongs to its report even if the browser retained the measurement ID.
    SELECT session_id,visitor_hash,report_id,MIN(happened) AS returned_at
    FROM activity
    WHERE %(mode)s='h5_payment' AND event='wallet_returned'
      AND (report_id IS NOT NULL OR measurement_id IS NULL)
    GROUP BY session_id,visitor_hash,report_id
), preview_displays AS (
    SELECT session_id,visitor_hash,measurement_id,report_id,MAX(happened) AS latest_preview_display
    FROM activity
    WHERE event='preview_visible' AND measurement_id IS NOT NULL AND report_id IS NOT NULL
    GROUP BY session_id,visitor_hash,measurement_id,report_id
), report_ids AS (
    SELECT DISTINCT report_id FROM trials WHERE report_id IS NOT NULL
), first_previews AS (
    -- Select the original display across visits before applying date, source and path filters.
    SELECT DISTINCT ON (e.report_id,e.visitor_hash)
           e.report_id,e.visitor_hash,e.session_id,e.measurement_id,(e.context->>'duration_ms')::int AS waiting_ms
    FROM report_ids r JOIN tarot_activity e USING (report_id)
    JOIN openings v ON v.id=e.session_id AND v.visitor_hash=e.visitor_hash
    WHERE e.event='preview_visible'
      AND (NOT %(exclude_test)s OR v.context->>'test'='false')
    ORDER BY e.report_id,e.visitor_hash,COALESCE(e.occurred_at,e.recorded_at),e.recorded_at,e.id
), returned_reports AS (
    SELECT e.visitor_hash,e.report_id,MIN(COALESCE(e.occurred_at,e.recorded_at)) AS returned_at
    FROM report_ids r JOIN tarot_activity e USING(report_id)
    JOIN openings v ON v.id=e.session_id AND v.visitor_hash=e.visitor_hash
    WHERE %(mode)s='h5_payment' AND e.event='wallet_returned'
      AND (NOT %(exclude_test)s OR v.context->>'test'='false')
    GROUP BY e.visitor_hash,e.report_id
), generation AS (
        SELECT a.report_id, MIN(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event='generation_started' AND a.context->>'phase'='preview') AS preview_started,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event IN ('generation_succeeded','report_response_succeeded') AND a.context->>'phase'='preview') AS preview_ok,
               MAX(COALESCE(a.occurred_at,a.recorded_at)) FILTER(
                    WHERE a.event IN ('generation_failed','report_response_failed','library_failed') AND a.context->>'phase'='preview') AS preview_failed,
               (ARRAY_AGG((a.context->>'duration_ms')::int ORDER BY a.occurred_at DESC NULLS LAST,a.recorded_at DESC)
                    FILTER(WHERE a.event='generation_succeeded' AND a.context->>'phase'='preview'))[1] AS ai_ms,
               MIN((a.context->>'duration_ms')::int) FILTER(WHERE a.event='library_assembled') AS library_ms,
               (ARRAY_AGG((a.context->>'duration_ms')::int ORDER BY a.occurred_at NULLS LAST,a.recorded_at)
                    FILTER(WHERE a.event='report_response_succeeded' AND a.context->>'phase'='preview'))[1] AS response_ms,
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

CHECKOUT_ORDERS = """
        SELECT receipt.request_hash, receipt.report_id, receipt.staged_draft_hash, receipt.preview_input_hash,
               receipt.paid_reading IS NOT NULL AS stored, receipt.created_at AS receipt_created,
               p.reference, p.amount, p.sunlands_gateway, details,
               COALESCE(details->>'miraChatLimit' IS NOT NULL OR
                        split_part(details->'requestSummary'->>'returnUrl','?',1) ~ '/tarot/mira/$',false) AS mira,
               COALESCE(p.sunlands_gateway<>'' AND p.sunlands_order_number<>''
                        AND p.provider_order=p.sunlands_gateway || '/' || p.sunlands_order_number
                        AND details->>'paymentStatus'='PAID',false) AS verified,
               CASE WHEN jsonb_typeof(details->'paidAt')='number' THEN (details->>'paidAt')::double precision END AS paid_at
        FROM life_card_payments p JOIN tarot_receipts receipt ON receipt.request_hash=p.tarot_receipt_hash
        CROSS JOIN LATERAL (SELECT p.sunlands_order::jsonb AS details) data
        WHERE receipt.checkout_requested
"""

OPENINGS = """
WITH openings AS NOT MATERIALIZED (
    SELECT * FROM tarot_activity WHERE event='session_opened' AND conversion_mode=%(mode)s
      AND (%(product)s='all' OR COALESCE(context->>'product',%(database_product)s)=%(product)s)
)
"""

# Only the local wallet database needs to resolve old, unlabelled orders by product number.
LOCAL_PRODUCT = """
    CASE WHEN details->>'productNo'='1932612160015' THEN 't59'
         WHEN details->>'productNo' IN ('1932612160016','1932611120001') THEN 't32'
         ELSE 'unknown' END
"""

PRODUCT_OPENINGS = """
WITH local_orders AS (
    SELECT report_id, COALESCE(details->>'tarotProduct',""" + LOCAL_PRODUCT + """) AS product
    FROM (""" + CHECKOUT_ORDERS + """) orders WHERE NOT mira
), historical AS (
    SELECT e.session_id,e.visitor_hash,
           CASE WHEN MIN(o.product)=MAX(o.product) THEN MIN(o.product) END AS product
    FROM local_orders o
    JOIN tarot_activity e ON e.report_id=o.report_id
    JOIN tarot_activity v ON v.id=e.session_id AND v.visitor_hash=e.visitor_hash
    WHERE v.event='session_opened' AND v.conversion_mode='h5_payment'
      AND v.context->>'product' IS NULL
    GROUP BY e.session_id,e.visitor_hash
), openings AS MATERIALIZED (
    SELECT v.id,v.visitor_hash,v.device_type,v.context,v.occurred_at,v.recorded_at
    FROM tarot_activity v LEFT JOIN historical h ON h.session_id=v.id AND h.visitor_hash=v.visitor_hash
    WHERE v.event='session_opened' AND v.conversion_mode='h5_payment'
      AND COALESCE(v.context->>'product',h.product,'unknown')=%(product)s
)
"""

PAYMENT_SETTLEMENT = """
, checkout_orders AS NOT MATERIALIZED (
    SELECT * FROM (""" + CHECKOUT_ORDERS + """) orders WHERE NOT mira
      AND (%(product)s='all' OR COALESCE(details->>'tarotProduct',%(database_product)s,
                                         """ + LOCAL_PRODUCT + """)=%(product)s)
), period_payments AS (
        -- Only the unsegmented dashboard can reconcile orders without a visit.
        SELECT report_id, reference, amount, paid_at
        FROM checkout_orders
        WHERE verified AND %(visit)s::uuid IS NULL AND %(source)s='all' AND %(device)s='all'
          AND %(path)s='all' AND %(conversion)s IN ('all','paid')
          AND COALESCE(paid_at,receipt_created) >= %(start)s AND COALESCE(paid_at,receipt_created) < %(end)s
), checkout_candidates AS (
        -- A returning visitor may get a new measurement ID for the same report.
        SELECT DISTINCT ON (a.report_id,a.visitor_hash)
               a.report_id,a.visitor_hash,a.measurement_id,a.session_id,
               BOOL_OR(a.event='report_requested') OVER (PARTITION BY a.report_id,a.visitor_hash) AS requested
        FROM (SELECT report_id FROM report_ids UNION SELECT report_id FROM period_payments) r
        JOIN tarot_activity a USING (report_id)
        JOIN openings v ON v.id=a.session_id AND v.visitor_hash=a.visitor_hash
        WHERE a.event IN ('report_requested','preview_visible','full_visible','wallet_link_ready')
          AND a.measurement_id IS NOT NULL
          AND (NOT %(exclude_test)s OR v.context->>'test'='false')
        ORDER BY a.report_id,a.visitor_hash,COALESCE(a.occurred_at,a.recorded_at),a.id
), checkout_owners AS (
        SELECT c.report_id,c.session_id,c.visitor_hash,c.measurement_id
        FROM checkout_candidates c
        JOIN (
            SELECT report_id, COUNT(*) FILTER(WHERE requested) AS requests, COUNT(*) AS candidates
            FROM checkout_candidates GROUP BY report_id
        ) matching USING (report_id)
        WHERE ((c.requested AND matching.requests=1)
               OR (matching.requests=0 AND matching.candidates=1 AND EXISTS (
                   SELECT 1 FROM checkout_orders p WHERE p.report_id=c.report_id AND p.verified
               )))
          -- One trial row cannot safely carry orders for two different reports.
          AND NOT EXISTS (
              SELECT 1 FROM tarot_activity other
              WHERE other.session_id=c.session_id AND other.visitor_hash=c.visitor_hash
                AND other.measurement_id=c.measurement_id AND other.report_id<>c.report_id
                AND other.event IN ('report_requested','preview_visible','full_visible','wallet_link_ready')
          )
), unattributed AS (
        SELECT p.* FROM period_payments p
        WHERE NOT EXISTS (SELECT 1 FROM checkout_owners owner WHERE owner.report_id=p.report_id)
          AND (NOT %(exclude_test)s OR NOT EXISTS (
              SELECT 1 FROM tarot_activity a JOIN tarot_activity v ON v.id=a.session_id AND v.visitor_hash=a.visitor_hash
              WHERE a.report_id=p.report_id AND v.event='session_opened' AND v.conversion_mode='h5_payment'
                AND v.context->>'test'='true'
          ))
), first_checkout_click AS (
        -- Attribute returning visits to the original report, using the first click's browser.
        SELECT DISTINCT ON (owner.report_id) owner.*,
               COALESCE(click.occurred_at,click.recorded_at) AS clicked_at,
               COALESCE(click.context->>'browser','历史未区分') AS payment_browser
        FROM checkout_owners owner
        JOIN tarot_activity click ON click.report_id=owner.report_id AND click.visitor_hash=owner.visitor_hash
        JOIN openings visit ON visit.id=click.session_id AND visit.visitor_hash=click.visitor_hash
        WHERE click.event='button:payment_open'
        ORDER BY owner.report_id, clicked_at, click.id
), settlement AS (
        SELECT owner.*, p.reference, p.amount, CASE WHEN verified THEN p.amount END AS paid_amount,
               CASE WHEN verified THEN 'paid'
                    WHEN details->'tarotWallet'->>'prefetched'='true' AND NOT interaction.clicked THEN 'prepared'
                    WHEN details->>'state' IN ('ACCESS_DENIED','NOT_SENT') OR details->>'paymentStatus'='CHECK_FAILED' THEN 'failed'
                    WHEN details->'tarotWallet'->'closedBankOrders' IS NOT NULL THEN 'cancelled'
                    WHEN details->>'tarotPreparationOnly'='true' AND NOT interaction.clicked THEN 'prepared'
                    ELSE 'pending' END AS payment_state,
               interaction.clicked AS payment_clicked,
               CASE WHEN jsonb_typeof(details->'createdAt')='number' THEN (details->>'createdAt')::double precision END AS order_created,
               CASE WHEN verified THEN p.paid_at END AS paid_at,
               CASE WHEN NOT verified THEN COALESCE(details->'paymentChecks'->-1->>'errorCode',details->>'errorCode') END AS payment_error,
               p.stored OR draft.staged_reading IS NOT NULL AS full_stored,
               CASE WHEN formal.reading IS NULL THEN COALESCE(formal.failure_code,
                    CASE WHEN draft.staged_failed THEN 'staged_generation_failed' END) END AS full_error,
               EXISTS (SELECT 1 FROM tarot_activity seen JOIN openings visit
                       ON visit.id=seen.session_id AND visit.visitor_hash=seen.visitor_hash
                       WHERE seen.event='full_visible' AND seen.report_id=owner.report_id
                         AND seen.visitor_hash=owner.visitor_hash) AS full_seen
        FROM checkout_orders p JOIN checkout_owners owner ON owner.report_id=p.report_id
        LEFT JOIN tarot_draw_drafts draft ON draft.draft_hash=p.staged_draft_hash
        LEFT JOIN tarot_report_previews formal ON formal.report_id=p.report_id AND formal.input_hash=p.preview_input_hash
        LEFT JOIN trials trial ON trial.session_id=owner.session_id AND trial.visitor_hash=owner.visitor_hash
            AND trial.measurement_id=owner.measurement_id
        LEFT JOIN first_checkout_click click ON click.report_id=owner.report_id
        CROSS JOIN LATERAL (
            SELECT COALESCE(trial.payment_clicks,0)>0 OR click.report_id IS NOT NULL AS clicked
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
           NULL::double precision AS paid_at, NULL::text AS payment_error, NULL::boolean AS full_stored,
           NULL::text AS full_error, NULL::boolean AS full_seen
    WHERE FALSE
), first_checkout_click AS (
    SELECT report_id, session_id, visitor_hash, measurement_id,
           NULL::timestamptz AS clicked_at, NULL::text AS payment_browser FROM settlement
)
"""

REPORT_COHORT = """
, report_facts AS (
    SELECT t.*, d.visible_ms, COALESCE(d.last_active,to_timestamp(v.created)) AS last_active,
           w.report_id AS recovery_report_id,
           w.session_id IS NOT NULL AND t.report_id IS NULL AS return_only,
           COALESCE(w.returned_at,CASE WHEN NOT t.measurement_only_return THEN rr.returned_at END) AS recovery_at,
           NOT t.measurement_only_return AND w.session_id IS NULL AND rr.report_id IS NOT NULL AS returned_elsewhere,
           CASE WHEN rr.report_id IS NOT NULL OR w.report_id IS NOT NULL THEN TRUE
                ELSE t.measurement_only_return END AS wallet_returned,
           (SELECT MIN(click_at) FROM unnest(t.payment_times) AS clicks(click_at)
              WHERE click_at >= LEAST(t.preview_at,t.full_at)) AS payment_after_view,
           COALESCE(d.last_action,'session_opened') AS last_action,
           COALESCE(d.last_action_at,to_timestamp(v.created)) AS last_action_at,
           d.last_page,d.page_active,d.last_checkpoint,
           v.created,v.id AS visit_id,v.device_type,v.context AS visit_info,v.visitor_hash AS visitor,v.ad_platform,
           generation.preview_started,
           CASE WHEN %(mode)s='line_friend' THEN GREATEST(generation.preview_ok,t.preview_received)
                ELSE generation.preview_ok END AS preview_ok,
           display.latest_preview_display,first_view.waiting_ms,
           generation.preview_failed,generation.library_ms,generation.ai_ms,generation.response_ms,
           COALESCE(generation.library_ms,generation.ai_ms) AS generation_ms,
           generation.full_started,generation.full_ok,generation.full_failed,generation.full_ms,
           settlement.reference,settlement.amount,settlement.paid_amount,settlement.payment_state,
           click.payment_browser, COALESCE(click.clicked_at,t.visit_first_payment) AS first_payment,
           COALESCE(t.payment_clicks,0)>0 OR COALESCE(settlement.payment_clicked,false) AS payment_clicked,
           settlement.order_created,settlement.paid_at,settlement.payment_error,settlement.full_stored,
           settlement.full_error,settlement.full_seen
    FROM visits v
    -- Keep unmatched returns separate and never join them to orders or generation records.
    LEFT JOIN (trials t FULL JOIN recovery_returns w
               ON t.session_id=w.session_id AND t.visitor_hash=w.visitor_hash
              AND COALESCE(t.report_id,t.wallet_report_id)=w.report_id)
        ON COALESCE(t.session_id,w.session_id)=v.id AND COALESCE(t.visitor_hash,w.visitor_hash)=v.visitor_hash
    LEFT JOIN returned_reports rr ON rr.report_id=t.report_id AND rr.visitor_hash=t.visitor_hash
    LEFT JOIN dwell d ON d.session_id=v.id AND d.visitor_hash=v.visitor_hash
    LEFT JOIN preview_displays display ON display.session_id=t.session_id AND display.visitor_hash=t.visitor_hash
        AND display.measurement_id=t.measurement_id AND display.report_id=t.report_id
    LEFT JOIN first_previews first_view ON first_view.session_id=t.session_id AND first_view.visitor_hash=t.visitor_hash
        AND first_view.measurement_id=t.measurement_id AND first_view.report_id=t.report_id
    LEFT JOIN generation ON generation.report_id=t.report_id
    LEFT JOIN first_checkout_click click ON click.report_id=t.report_id AND click.session_id=t.session_id
        AND click.visitor_hash=t.visitor_hash AND click.measurement_id=t.measurement_id
    LEFT JOIN settlement ON settlement.report_id=t.report_id AND settlement.session_id=t.session_id
        AND settlement.visitor_hash=t.visitor_hash AND settlement.measurement_id=t.measurement_id
), states AS (
    SELECT r.*,
           CASE WHEN payment_state='paid' OR line_clicks>0 THEN 'converted'
                WHEN last_active < CURRENT_TIMESTAMP - INTERVAL '30 minutes' THEN 'lost'
                WHEN last_page IN ('report','report_full') AND page_active='true'
                     AND last_checkpoint >= CURRENT_TIMESTAMP - INTERVAL '60 seconds' THEN 'reading'
                WHEN page_active='false' THEN 'away' ELSE 'unconverted' END AS visit_state,
           -- A matching browser display can confirm completion despite browser and server clock differences.
           CASE WHEN latest_preview_display >= GREATEST(latest_request,client_failed_at)
                    AND preview_ok >= GREATEST(preview_ok,preview_started,preview_failed) THEN 'ready'
             WHEN GREATEST(latest_request,preview_started) > GREATEST(preview_ok,preview_failed,client_failed_at) THEN 'generating'
             WHEN preview_ok IS NOT NULL AND preview_ok>=GREATEST(preview_ok,preview_failed,client_failed_at) THEN 'ready'
             WHEN preview_failed IS NOT NULL OR client_failed_at IS NOT NULL THEN 'failed'
             WHEN requested IS NOT NULL OR preview_started IS NOT NULL THEN 'generating' ELSE 'none' END AS report_state,
           CASE WHEN full_stored THEN 'ready' WHEN full_error IS NOT NULL THEN 'failed'
             WHEN full_ok IS NOT NULL AND (full_failed IS NULL OR full_ok>=full_failed) THEN 'ready'
             WHEN full_failed IS NOT NULL THEN 'failed' WHEN full_started IS NOT NULL THEN 'generating' ELSE 'none' END AS full_state
    FROM report_facts r
), filtered AS MATERIALIZED (
    SELECT * FROM states
    WHERE (%(path)s='all' OR path=%(path)s)
      AND (%(conversion)s='all'
        OR (%(mode)s='h5_payment' AND NOT return_only AND COALESCE(payment_state,'none')=%(conversion)s)
        OR (%(mode)s='line_friend' AND CASE WHEN line_clicks>0 THEN 'clicked' ELSE 'not_clicked' END=%(conversion)s))
)
"""

METRICS = """
    WITH base AS (
    SELECT path, GROUPING(path) AS overall,
      COUNT(DISTINCT visitor) AS visitors, COUNT(DISTINCT visit_id) AS visits,
      -- A draw still counts if its start event was lost. A report view or wallet return alone does not.
      COUNT(DISTINCT (visitor,measurement_id))
          FILTER(WHERE COALESCE(started,question_at,draw_start,drawn) IS NOT NULL) AS measurements,
      COUNT(DISTINCT visitor) FILTER(WHERE started IS NOT NULL) AS started,
      COUNT(DISTINCT visitor) FILTER(WHERE drawn IS NOT NULL) AS drawn,
      COUNT(DISTINCT visitor) FILTER(WHERE report_state='ready') AS generated,
      COUNT(DISTINCT visitor) FILTER(WHERE preview_at IS NOT NULL OR full_at IS NOT NULL) AS viewed,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_clicked) AS pay_clicked,
      COUNT(DISTINCT visitor) FILTER(WHERE last_wallet_link IS NOT NULL) AS linked,
      COUNT(DISTINCT visitor) FILTER(WHERE wallet_navigation) AS navigated,
      COUNT(DISTINCT visitor) FILTER(WHERE wallet_returned) AS returned,
      COUNT(DISTINCT reference) FILTER(WHERE payment_state='paid') AS paid_orders,
      COUNT(DISTINCT reference) FILTER(WHERE payment_state='paid' AND full_stored) AS delivered_orders,
      COUNT(DISTINCT reference) FILTER(WHERE payment_state='paid' AND full_seen) AS seen_orders,
      COUNT(DISTINCT reference) FILTER(WHERE payment_state='paid' AND full_state='failed') AS failed_orders,
      COUNT(DISTINCT visit_id) FILTER(WHERE visible_ms IS NULL) AS missing_dwell,
      COUNT(DISTINCT visit_id) FILTER(WHERE visible_ms=0) AS zero_dwell,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_clicked AND payment_state='paid') AS pay_clicked_paid,
      COUNT(DISTINCT visitor) FILTER(WHERE payment_state='paid') AS paid,
      COALESCE(SUM(paid_amount),0) AS paid_amount,
      COUNT(DISTINCT visitor) FILTER(WHERE line_clicks>0) AS line_clicked,
      ROUND(AVG(waiting_ms)) AS waiting_ms,
      ROUND(AVG(reading_ms)) AS reading_ms
    FROM filtered f GROUP BY GROUPING SETS ((path),())
    )
    SELECT base.*, timings.* FROM base CROSS JOIN LATERAL (
        SELECT COUNT(*) AS ready_reports, COUNT(generation_ms) AS timed_reports,
               ROUND(AVG(generation_ms)) AS average_ms,
               ROUND(PERCENTILE_CONT(.5) WITHIN GROUP (ORDER BY generation_ms)::numeric) AS p50_ms,
               ROUND(PERCENTILE_CONT(.95) WITHIN GROUP (ORDER BY generation_ms)::numeric) AS p95_ms,
               ROUND(AVG(library_ms)) AS library_ms, ROUND(AVG(ai_ms)) AS ai_ms,
               COUNT(library_ms) AS library_reports, COUNT(ai_ms) AS ai_reports
        FROM (
            SELECT DISTINCT report_id,generation_ms,library_ms,ai_ms FROM filtered f
            WHERE report_state='ready' AND report_id IS NOT NULL AND (base.overall=1 OR f.path=base.path)
        ) samples
    ) timings
"""

DISPLAY_COLUMNS = """
    visit_id, measurement_id, created, device_type, visit_info, path, question, topic, cards,
    COALESCE(report_id,recovery_report_id) AS report_id,return_only,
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
    payment_clicked, payment_browser, payment_clicks, EXTRACT(EPOCH FROM first_payment)::double precision AS first_payment,
    reference,amount,paid_amount,payment_state,order_created,paid_at,payment_error,wallet_link_ms,wallet_channel,
    wallet_navigation,wallet_returned,returned_elsewhere,EXTRACT(EPOCH FROM recovery_at)::double precision AS recovery_at,
    full_state,full_ms,full_visible,line_clicks,full_stored,full_seen,full_error,
    library_ms,ai_ms,response_ms,
    EXTRACT(EPOCH FROM first_line)::double precision AS first_line,
    EXTRACT(EPOCH FROM last_line)::double precision AS last_line
"""


class TarotDateFilters(Input):
    period: Literal["today", "yesterday", "7", "30", "custom"] = "7"
    start_date: date | None = None
    end_date: date | None = None
    exclude_test: bool = True

    def date_params(self):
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
        return {**self.model_dump(),
                "start": datetime.combine(start, datetime.min.time(), SHANGHAI).timestamp(),
                "end": datetime.combine(end + timedelta(days=1), datetime.min.time(), SHANGHAI).timestamp()}


class TarotJourneyFilters(TarotDateFilters):
    mode: TarotMode
    product: TarotProduct | None = None
    path: Literal["all", "draw_first", "question_first"] = "all"
    device: Literal["all", "mobile", "desktop", "tablet", "unknown"] = "all"
    source: Literal["all", "ad", "organic", "direct", "unknown", "other", "facebook", "instagram"] = "all"
    conversion: Literal["all", "none", "prepared", "pending", "paid", "failed", "cancelled", "clicked", "not_clicked"] = "all"
    sort: Literal["recent", "oldest", "report_time", "stay", "amount"] = "recent"
    page: int = Field(default=1, ge=1, le=100000)

    def params(self, visit=None):
        if self.mode != "h5_payment" and self.product is not None:
            raise HTTPException(422, "admin_tarot_product_invalid")
        if self.mode != "line_friend" and self.source in LINE_AD_PLATFORMS:
            raise HTTPException(422, "admin_tarot_source_invalid")
        return {**self.date_params(), "user_actions": list(USER_ACTIONS), "visit": visit}


# Visit metrics follow the opening day. Cash follows the verification day even without browser events.
MIRA_DASHBOARD = """
WITH visits AS MATERIALIZED (
    SELECT v.id, v.visitor_hash, (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
           CASE WHEN attr->>'entry'='ad' AND lower(btrim(attr->>'source')) IN ('fb','facebook') THEN 'facebook'
                WHEN attr->>'entry'='ad' AND lower(btrim(attr->>'source')) IN ('ig','instagram') THEN 'instagram'
                WHEN attr->>'entry' IN ('ad','direct','organic') THEN attr->>'entry' ELSE 'unknown' END AS source
    FROM tarot_activity v CROSS JOIN LATERAL (SELECT v.context->'attribution' AS attr) a
    WHERE v.event='mira:visit' AND v.recorded_at >= to_timestamp(%(start)s) - interval '1 minute'
      AND v.occurred_at >= to_timestamp(%(start)s)
      AND v.occurred_at < to_timestamp(%(end)s)
      AND (NOT %(exclude_test)s OR v.context->>'test'='false')
), actions AS MATERIALIZED (
    SELECT v.id, v.visitor_hash, substring(e.event FROM 6) AS action, e.report_id, e.recorded_at,
           e.recorded_at-e.occurred_at AS lag, e.context->>'page' AS page,
           (e.context->>'seq')::int AS seq, e.context->>'clock_corrected'='true' AS corrected,
           e.context->>'button' AS button, e.context->>'reason' AS reason
    FROM visits v JOIN tarot_activity e ON e.session_id=v.id AND e.visitor_hash=v.visitor_hash
    WHERE starts_with(e.event,'mira:') AND e.event<>'mira:visit'
), orders AS MATERIALIZED (
    SELECT o.reference, o.report_id, o.amount, o.paid_at, o.verified, o.receipt_created, v.id AS visit_id,
           o.stored OR d.staged_reading IS NOT NULL OR f.reading IS NOT NULL AS ready,
           COALESCE(jsonb_array_length(c.turns),0) AS turns
    FROM (""" + CHECKOUT_ORDERS + """) o
    LEFT JOIN tarot_activity v ON v.id=(o.details->'miraVisit'->>'id')::uuid
        AND v.visitor_hash=o.details->'miraVisit'->>'visitor' AND v.event='mira:visit'
    LEFT JOIN mira_chats c ON c.request_hash=o.request_hash
    LEFT JOIN tarot_draw_drafts d ON d.draft_hash=o.staged_draft_hash
    LEFT JOIN tarot_report_previews f ON f.report_id=o.report_id AND f.input_hash=o.preview_input_hash
    WHERE o.mira AND (NOT %(exclude_test)s OR (
        COALESCE(o.details->'miraVisit'->>'test','false')='false'
        AND COALESCE(v.context->>'test','false')='false'
        AND COALESCE(o.sunlands_gateway,o.details->>'gateway') IN (""" + LIVE_GATEWAYS_SQL + """)))
), sales AS (
    SELECT visit_id, COUNT(*) AS orders,
           COUNT(*) FILTER (WHERE verified) AS paid,
           SUM(amount) FILTER (WHERE verified) AS amount,
           COUNT(*) FILTER (WHERE verified AND ready) AS ready,
           SUM(turns) FILTER (WHERE verified) AS turns,
           COUNT(*) FILTER (WHERE click.report_id IS NULL) AS no_click
    FROM orders o
    LEFT JOIN (SELECT DISTINCT id,report_id FROM actions WHERE action='payment_submit') click
           ON click.id=o.visit_id AND click.report_id=o.report_id
    WHERE visit_id IS NOT NULL GROUP BY visit_id
), per_visit AS (
    SELECT id, BOOL_OR(action='preview_visible') AS preview, BOOL_OR(action='payment_submit') AS submitted
    FROM actions GROUP BY id
), segments AS (
    SELECT day,source,COUNT(*) AS visits,COUNT(DISTINCT visitor_hash) AS visitors,
           COUNT(DISTINCT visitor_hash) FILTER(WHERE preview) AS preview,
           COUNT(DISTINCT visitor_hash) FILTER(WHERE submitted) AS submitted,
           COUNT(DISTINCT visitor_hash) FILTER(WHERE orders>0) AS buyers_started,
           COUNT(DISTINCT visitor_hash) FILTER(WHERE paid>0) AS buyers,
           COUNT(DISTINCT visitor_hash) FILTER(WHERE turns>0) AS chatters,
           COALESCE(SUM(orders),0) AS orders, COALESCE(SUM(paid),0) AS paid, COALESCE(SUM(amount),0) AS amount,
           COALESCE(SUM(ready),0) AS ready, COALESCE(SUM(turns),0) AS turns, COALESCE(SUM(no_click),0) AS no_click
    FROM visits v LEFT JOIN per_visit USING(id) LEFT JOIN sales ON sales.visit_id=v.id
    GROUP BY GROUPING SETS ((),(day),(source))
), ledger AS (
    SELECT COUNT(*) FILTER(WHERE paid_at IS NOT NULL) AS paid,
           COALESCE(SUM(amount) FILTER(WHERE paid_at IS NOT NULL),0) AS amount,
           COUNT(*) FILTER(WHERE paid_at IS NOT NULL AND visit_id IS NULL) AS unmatched,
           COUNT(*) FILTER(WHERE paid_at IS NULL) AS undated,
           array_agg(reference ORDER BY reference) FILTER(WHERE visit_id IS NULL OR paid_at IS NULL) AS review
    FROM orders WHERE verified AND COALESCE(paid_at,receipt_created)>=%(start)s
      AND COALESCE(paid_at,receipt_created)<%(end)s
), receipts AS (
    SELECT action, COUNT(DISTINCT visitor_hash) AS people, COUNT(*) AS times FROM actions GROUP BY action
), sequences AS (
    SELECT id, page, MAX(seq)-COUNT(DISTINCT seq) AS gaps, COUNT(*)-COUNT(DISTINCT seq) AS repeated
    FROM actions GROUP BY id,page
)
SELECT EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)::double precision AS as_of,
       (SELECT to_jsonb(s) FROM segments s WHERE day IS NULL AND source IS NULL) AS summary,
       (SELECT jsonb_agg(s ORDER BY day DESC) FROM segments s WHERE day IS NOT NULL) AS daily,
       (SELECT jsonb_agg(s ORDER BY visitors DESC,source) FROM segments s WHERE source IS NOT NULL) AS sources,
       (SELECT to_jsonb(ledger) FROM ledger) AS ledger,
       (SELECT jsonb_object_agg(action,to_jsonb(r)) FROM receipts r) AS events,
       (SELECT jsonb_object_agg(reason, occurrences) FROM (
           SELECT COALESCE(reason, 'unknown') AS reason, COUNT(*) AS occurrences
           FROM actions WHERE action='preview_error' GROUP BY COALESCE(reason, 'unknown')
       ) errors) AS preview_failures,
       COUNT(*) FILTER(WHERE action='line_link' AND button='line-support') AS support_clicks,
       (SELECT jsonb_object_agg(button, occurrences) FROM (
           SELECT button, COUNT(*) AS occurrences FROM actions
           WHERE action='button_missing' AND button IS NOT NULL GROUP BY button
       ) missing) AS missing_buttons,
       (SELECT COALESCE(SUM(gaps),0) FROM sequences) AS gaps,
       (SELECT COALESCE(SUM(repeated),0) FROM sequences) AS repeated,
       EXTRACT(EPOCH FROM MAX(recorded_at))::double precision AS received,
       COUNT(*) FILTER(WHERE lag>interval '60 seconds') AS delayed,
       COUNT(*) FILTER(WHERE corrected) AS corrected
FROM actions
"""


def paid_report_alerts(store, site, database_product=None):
    """Current verified orders without a completed report, independent of the visit date filter."""
    with store.connect() as db:
        db.execute("SET TRANSACTION READ ONLY")
        db.execute("SET LOCAL statement_timeout = '5s'")
        return db.execute("""
            SELECT right(o.reference, 6) AS suffix, o.paid_at,
                   (f.failure_code IS NOT NULL OR COALESCE(d.staged_failed, false)) AS manual
            FROM (""" + CHECKOUT_ORDERS + """) o
            LEFT JOIN tarot_report_previews f ON f.report_id=o.report_id AND f.input_hash=o.preview_input_hash
            LEFT JOIN tarot_draw_drafts d ON d.draft_hash=o.staged_draft_hash
            WHERE o.verified AND NOT o.stored AND f.reading IS NULL AND d.staged_reading IS NULL
              AND o.sunlands_gateway IN (""" + LIVE_GATEWAYS_SQL + """)
              AND COALESCE(o.details#>>'{miraVisit,test}','false') <> 'true'
              AND o.mira=(%(site)s='mira')
              AND (o.mira OR COALESCE(o.details->>'tarotProduct', %(product)s,
                  """ + LOCAL_PRODUCT + """)=%(site)s)
              AND (f.failure_code IS NOT NULL OR d.staged_failed OR
                   COALESCE(o.paid_at,o.receipt_created) <= EXTRACT(EPOCH FROM now())-600)
            ORDER BY manual DESC, o.paid_at, o.reference
        """, {"site": site, "product": database_product}).fetchall()


def query_mira(store, filters: TarotDateFilters):
    params = filters.date_params()
    with store.connect() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        db.execute("SET LOCAL statement_timeout = '12s'")
        result = db.execute(MIRA_DASHBOARD, params).fetchone()
    return {**result, "start": params["start"], "end": params["end"], "exclude_test": filters.exclude_test}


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
        WHERE a.event=ANY(%(events)s::text[]) AND (%(mode)s<>'h5_payment' OR a.event<>'wallet_returned') AND (
            (a.measurement_id IS NULL AND (a.session_id,a.visitor_hash) IN (SELECT f.visit_id,f.visitor FROM filtered f))
            OR (a.measurement_id IS NOT NULL AND (a.session_id,a.visitor_hash,a.measurement_id) IN (
                SELECT f.visit_id,f.visitor,f.measurement_id FROM filtered f
            ))
        )
        GROUP BY a.event
        UNION ALL
        SELECT 'wallet_returned',COUNT(DISTINCT visitor),
               COUNT(DISTINCT (visitor,COALESCE(report_id,recovery_report_id),
                   CASE WHEN report_id IS NULL AND recovery_report_id IS NULL THEN measurement_id END)),
               NULL,NULL
        FROM filtered WHERE %(mode)s='h5_payment' AND wallet_returned
        HAVING COUNT(*)>0
    ) AS event_stats), '[]'::jsonb) AS existing_stats,
    (SELECT COUNT(*) FROM tarot_activity
      WHERE %(product)s='all' AND (event='session_opened' AND conversion_mode IS NULL OR event='visit' AND session_id IS NULL)
        AND COALESCE(occurred_at,recorded_at)>=to_timestamp(%(start)s)
        AND COALESCE(occurred_at,recorded_at)<to_timestamp(%(end)s)) AS unknown_visits
    {breakdown}
FROM pagination
"""

PAYMENT_BROWSER_SUMMARY = """
    , (SELECT jsonb_build_object(
          'count', COUNT(*), 'amount', COALESCE(SUM(amount),0),
          'missing_paid_at', COUNT(*) FILTER (WHERE paid_at IS NULL),
          'references', COALESCE(jsonb_agg(reference ORDER BY paid_at DESC NULLS LAST,reference), '[]'::jsonb)
       ) FROM unattributed) AS unattributed_payments
    , (SELECT jsonb_build_object(
          'clicks',COUNT(*), 'received',COUNT(*) FILTER (WHERE received),
          'browser_clicks',COUNT(*) FILTER (WHERE click_trigger='browser'),
          'script_clicks',COUNT(*) FILTER (WHERE click_trigger='script'),
          'meta_linked',COUNT(*) FILTER (WHERE meta_ids>0),
          'meta_multiple',COUNT(*) FILTER (WHERE meta_ids>1),
          'unconfirmed',COUNT(*) FILTER (WHERE NOT received),
          'unlinked',COUNT(*) FILTER (WHERE unlinked),
          'audited',COUNT(*) FILTER (WHERE attempts IS NOT NULL),
          'failures',COALESCE(SUM(failures),0),
          'retries',COALESCE(SUM(attempts-1),0),
          'recovered',COUNT(*) FILTER (WHERE received AND attempts>1))
       FROM (
          SELECT a.session_id, a.visitor_hash,
                 CASE WHEN a.event='payment_click_audit' THEN (a.context->>'click_id')::uuid ELSE a.id END AS click_id,
                 BOOL_OR(a.event='button:payment_open') AS received,
                 COALESCE(MAX(a.context->>'click_trigger') FILTER (WHERE a.event='button:payment_open'),
                          MAX(a.context->>'click_trigger')) AS click_trigger,
                 BOOL_OR(a.unlinked) AS unlinked,
                 MAX(jsonb_array_length(a.context->'meta_event_ids')) AS meta_ids,
                 MAX((a.context->>'attempts')::int) AS attempts,
                 MAX((a.context->>'failures')::int) AS failures
          FROM (
              SELECT a.session_id,a.visitor_hash,a.id,a.event,a.context,false AS unlinked
              FROM activity a
              WHERE a.event IN ('button:payment_open','payment_click_audit') AND (
                  (%(path)s='all' AND %(conversion)s='all')
                  OR (a.measurement_id IS NULL AND (a.session_id,a.visitor_hash) IN (SELECT f.visit_id,f.visitor FROM filtered f))
                  OR (a.session_id,a.visitor_hash,a.measurement_id) IN (
                      SELECT f.visit_id,f.visitor,f.measurement_id FROM filtered f
                  ))
              UNION ALL
              -- Missing visits have no trusted source. A visit outside the filters is not missing.
              SELECT e.session_id,e.visitor_hash,e.id,e.event,e.context,true
              FROM tarot_activity e
              WHERE e.event IN ('button:payment_open','payment_click_audit') AND e.conversion_mode='h5_payment'
                AND (%(product)s='all' OR COALESCE(e.context->>'product',%(database_product)s)=%(product)s)
                AND %(source)s IN ('all','unknown') AND %(path)s='all' AND %(conversion)s='all'
                AND (%(device)s='all' OR e.device_type=%(device)s)
                AND (NOT %(exclude_test)s OR e.context->>'test'='false')
                AND COALESCE(e.occurred_at,e.recorded_at)>=to_timestamp(%(start)s)
                AND COALESCE(e.occurred_at,e.recorded_at)<to_timestamp(%(end)s)
                AND NOT EXISTS (SELECT 1 FROM tarot_activity v WHERE v.id=e.session_id
                                AND v.visitor_hash=e.visitor_hash AND v.event='session_opened')
          ) a
          GROUP BY 1,2,3
       ) deliveries) AS payment_delivery
    , COALESCE((SELECT jsonb_agg(b ORDER BY clicked DESC, payment_browser) FROM (
        SELECT payment_browser, COUNT(*) AS clicked, COUNT(*) FILTER(WHERE payment_state='paid') AS paid
        FROM filtered WHERE payment_browser IS NOT NULL GROUP BY payment_browser
    ) b), '[]'::jsonb) AS payment_browsers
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


def paid_model_attempts(db, reports):
    """Join pre-instrumentation usage and current diagnostics without exposing provider request data."""
    if not reports:
        return []
    return db.execute("""
        SELECT u.report_id,u.created AS at,u.phase,u.stage,u.duration_ms,u.validated=1 AS validated,
               NULLIF(u.error_code,'') AS code,a.context->'issues' AS issues
        FROM report_model_usage u LEFT JOIN tarot_activity a
          ON a.report_id=u.report_id AND a.visitor_hash='server' AND a.event='model_attempt'
         AND a.context->>'usage_id'=u.id::text
        WHERE u.reading='tarot' AND u.report_id=ANY(%s::text[])
        ORDER BY u.created,u.id LIMIT 2000
    """, (reports,)).fetchall()


def query_journeys(store, filters: TarotJourneyFilters, *, visit=None, export=False, include_line_history=False,
                   database_product: TarotProduct | None = None):
    params = filters.params(visit)
    params.update(product=filters.product or "all", database_product=database_product)
    order = ORDERS[filters.sort] + ",visit_id,measurement_id,report_id"
    settlement = PAYMENT_SETTLEMENT if filters.mode == "h5_payment" else LINE_SETTLEMENT
    openings = PRODUCT_OPENINGS if filters.product and not database_product else OPENINGS
    cohort = openings + ACTIVITY_COHORT + settlement + REPORT_COHORT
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
            reports = list({r["report_id"] for r in rows if r["report_id"] and not r["return_only"]})
            timeline = db.execute("""
                WITH owner AS (
                  SELECT session_id,visitor_hash FROM tarot_activity
                  WHERE id=%s AND event='session_opened' AND conversion_mode=%s
                ), events AS (
                  SELECT e.* FROM owner o JOIN tarot_activity e USING(session_id,visitor_hash)
                  WHERE e.event<>'visit'
                    AND (%s='all' OR COALESCE(e.context->>'product',%s)=%s)
                  UNION ALL
                  SELECT e.* FROM tarot_activity e
                  WHERE e.visitor_hash='server' AND e.report_id=ANY(%s::text[])
                )
                SELECT event, measurement_id, report_id, visible_ms, context,
                  CASE WHEN event='button:payment_open' THEN id END AS click_id,
                  EXTRACT(EPOCH FROM COALESCE(occurred_at,recorded_at))::double precision AS at
                FROM events ORDER BY COALESCE(occurred_at,recorded_at),id LIMIT 2000
            """, (visit, filters.mode, params["product"], params["product"], params["product"], reports)).fetchall()
            if filters.mode == "h5_payment":
                # Keep only the first local return per selected report. Other visits have their own timeline.
                local_returns = {r["report_id"]: r["measurement_id"] for r in rows
                                 if r["recovery_at"] is not None and not r["returned_elsewhere"]}
                measurements = {r["measurement_id"] for r in rows
                                if r["measurement_id"] is not None and r["wallet_returned"] and r["recovery_at"] is None}
                events, timeline = timeline, []
                for event in events:
                    if event["event"] == "model_attempt":
                        continue
                    if event["event"] == "wallet_returned":
                        mid, rid = event["measurement_id"], event["report_id"]
                        if rid is not None or mid is None:
                            if rid not in local_returns:
                                continue
                            if mid != local_returns.pop(rid):
                                event["measurement_id"] = None
                        elif mid in measurements:
                            measurements.remove(mid)
                        else:
                            continue
                    timeline.append(event)
                for attempt in paid_model_attempts(db, reports):
                    timeline.append({"event": "model_attempt", "at": attempt.pop("at"), "measurement_id": None,
                                     "report_id": attempt.pop("report_id"), "visible_ms": None, "context": attempt})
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
        if filters.mode == "h5_payment":
            # Compiling the full settlement and funnel query can exhaust the 12s timeout before it scans a visit.
            db.execute("SET LOCAL jit = off")
        dashboard = db.execute(sql.SQL(cohort + DASHBOARD).format(order=sql.SQL(order), columns=sql.SQL(DISPLAY_COLUMNS),
                               metrics=sql.SQL(METRICS), funnel=sql.SQL(query),
                               breakdown=sql.SQL(LINE_AD_SUMMARY if filters.mode == "line_friend" else PAYMENT_BROWSER_SUMMARY)),
                               {**params, "limit": PAGE_SIZE,
                                "events": [*TAROT_PAGES, *TAROT_ACTIONS, *JOURNEY_EVENTS, *sorted(TAROT_BUTTON_EVENTS)]}).fetchone()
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
    fields.extend([("支付点击次数", "payment_clicks"), ("首次点击支付的浏览器", "payment_browser"),
                   ("支付状态", "payment_state"), ("到账泰铢", "paid_amount")]
                  if mode == "h5_payment" else [("LINE 点击次数", "line_clicks")])
    fields.extend([("报告编号", "report_id"), ("静态库组装毫秒", "library_ms"),
                   ("AI 生成毫秒", "ai_ms"), ("首次成功响应毫秒", "response_ms")])
    if mode == "h5_payment":
        fields.extend([("订单号", "reference"), ("取链接毫秒", "wallet_link_ms"), ("发起跳转", "wallet_navigation"),
                       ("返回", "wallet_returned"), ("完整报告状态", "full_state"), ("完整报告已保存", "full_stored"),
                       ("同访客已展示完整版", "full_seen"), ("完整报告失败原因", "full_error"),
                       ("钱包返回来源", "return_source")])
    workbook_rows = [[label for label, _ in fields]]
    for row in rows:
        values = []
        for _, key in fields:
            value = row.get(key)
            if key == "return_source" and row.get("wallet_returned"):
                value = "同访客其他访问" if row.get("returned_elsewhere") else "本次访问"
            if row.get("return_only"):
                if key == "path":
                    value = "钱包返回" if row["report_id"] else "钱包返回（未关联报告）"
                elif key in ("report_state", "full_state"):
                    value = None
            if value is not None and key == "created":
                value = datetime.fromtimestamp(value, SHANGHAI).strftime("%Y-%m-%d %H:%M:%S")
            if value is not None and key == "paid_amount":
                value /= 100
            values.append(value)
        workbook_rows.append(values)

    def cell(value):
        if isinstance(value, bool):
            value = "是" if value else "否"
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
