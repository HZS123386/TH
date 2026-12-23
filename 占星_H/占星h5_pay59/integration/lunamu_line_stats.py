"""Read the ZX LINE and direct payment journeys from the same visit and report records."""
from datetime import date, datetime, time, timedelta
from io import BytesIO
from typing import Annotated, Literal
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException, Query, Response
from pydantic import Field
from psycopg import sql

from backend.app.landing_features import VISIT_RETENTION_SECONDS, ZX_ACTIVITY
from backend.app.schemas import Input


BEIJING = ZoneInfo("Asia/Shanghai")
TEST_PATTERN = r"(^|[._~-])(test|qa|internal|smoke|e2e)([._~-]|$)"
PAGE_SIZE = 20
EXPORT_LIMIT = 10000
STEPS = ("entry", "start", "submit", "ready", "view", "line")
PAY_STEPS = (*STEPS[:-1], "pay", "link", "paid", "full", "full_line")
SURVEY_PAGES = ("birth", "time", "origin", "chart", "relationship", "futureGoals", "generating_preview")
SORT = {"recent": "visited_at DESC", "oldest": "visited_at ASC",
        "report_time": "generation_ms DESC NULLS LAST, visited_at DESC",
        "amount": "paid_amount DESC NULLS LAST, visited_at DESC",
        "stay": "visible_ms DESC NULLS LAST, visited_at DESC"}


class LineFilters(Input):
    period: Literal["today", "yesterday", "7", "30", "day", "week", "month", "year", "custom"] = "7"
    anchor: date | None = None
    utm_source: str | None = Field(default=None, max_length=64)
    utm_campaign: str | None = Field(default=None, max_length=64)
    region: str | None = Field(default=None, pattern="^[A-Z]{2}$")
    start_date: date | None = None
    end_date: date | None = None
    path: Literal["all", "complete", "partial", "unsubmitted"] = "all"
    device: Literal["all", "mobile", "desktop", "unknown"] = "all"
    browser: Literal["all","facebook","instagram","line","webview","safari","chrome","other","unknown"] = "all"
    source: Literal["ad", "facebook", "instagram", "other_ad", "all", "unattributed"] = "ad"
    conversion: Literal["all", "clicked", "not_clicked"] = "all"
    exclude_test: bool = True
    sort: Literal["recent", "oldest", "report_time", "stay"] = "recent"
    page: int = Field(default=1, ge=1, le=10000)

    def bounds(self):
        today = datetime.now(BEIJING).date()
        if self.period == "custom":
            a, b = self.start_date, self.end_date
            if not a or not b or a.year < 2000 or not a <= b <= today or (b - a).days >= 366:
                raise HTTPException(422, "admin_visit_range_invalid")
        elif self.period in {"day", "week", "month", "year"}:
            a = b = self.anchor or today
            if a > today or a.year < 2000:
                raise HTTPException(422, "admin_visit_range_invalid")
            if self.period == "week":
                a -= timedelta(days=a.weekday())
                b = a + timedelta(days=6)
            elif self.period == "month":
                a = a.replace(day=1)
                b = (a + timedelta(days=32)).replace(day=1) - timedelta(days=1)
            elif self.period == "year":
                a, b = date(a.year, 1, 1), date(a.year, 12, 31)
            b = min(b, today)
        else:
            b = today - timedelta(days=self.period == "yesterday")
            a = b - timedelta(days=int(self.period)-1 if self.period.isdigit() else 0)
        return tuple(datetime.combine(d, time.min, BEIJING).timestamp() for d in (a, b + timedelta(days=1)))


class PaymentFilters(LineFilters):
    source: Literal["ad", "facebook", "instagram", "other_ad", "all", "unattributed"] = "all"
    conversion: Literal["all", "ordered", "clicked", "not_clicked", "linked", "no_link", "none", "unpaid", "preorder", "prepare_failed",
                        "pending", "paid", "failed", "cancelled", "review", "claim", "full", "full_line",
                        "paid_not_viewed", "offer", "offer_line", "paid_gift", "paid_gift_line", "city_error"] = "all"
    sort: Literal["recent", "oldest", "report_time", "stay", "amount"] = "recent"


# Retain raw visits for diagnostics. A hidden load, prerender or elapsed timer alone isn't a visitor.
VISIBLE_VISIT = """(v.seen_at IS NOT NULL OR EXISTS (
    SELECT 1 FROM landing_visit_activity seen WHERE seen.visit_id=v.id
      AND seen.state='visible' AND seen.kind IN ('action','state')
      AND seen.page<>'unobserved' AND seen.action NOT IN ('browser_prerender','leave_page')
))"""

# For legacy clients a paid gift and its book shared a view ID. Only time
# after the first visible report_ready belongs to the book. New gifts have
# separate page IDs and can be measured even if the book is never opened.
PAGE_DURATION = """
 CASE WHEN page='full_report' THEN
    max(visible_ms) - min(visible_ms) FILTER (
        WHERE state='visible' AND kind IN ('action','state') AND action='report_ready')
 ELSE max(visible_ms) END
"""
PAGE_DISPLAY = """
 bool_or(state='visible' AND kind IN ('action','state') AND action NOT IN ('browser_prerender','leave_page')
         AND (page<>'full_report' OR action='report_ready'))
"""

# Cache cohort/visit facts within one statement. Counting reports and visits separately prevents
# repeat clicks, shared reports and overlapping model calls from multiplying the results.
FACTS = """
WITH RECURSIVE tagged AS (
 SELECT v.id, v.owner, v.visited_at, v.last_activity_at, v.submitted_at, COALESCE(v.device_type,'unknown') device,
        v.source AS utm_source, v.campaign AS utm_campaign, v.region_code, v.traffic,
        """ + VISIBLE_VISIT + """ AS observed, v.dropped_events,
        COALESCE(v.last_activity_at,v.visited_at)<extract(epoch FROM now())-1800 AS inactive,
        CASE WHEN v.source='' OR v.campaign='' THEN 'unattributed'
             WHEN lower(v.source) IN ('fb','facebook') THEN 'facebook'
             WHEN lower(v.source) IN ('ig','instagram') THEN 'instagram'
             ELSE 'other_ad' END AS channel
 FROM landing_visits v
 WHERE v.visited_at>=greatest(%(from)s,extract(epoch FROM now())-%(retention)s) AND v.visited_at<%(until)s
   AND (%(device)s='all' OR COALESCE(v.device_type,'unknown')=%(device)s)
   AND (%(browser)s='all' OR COALESCE(v.traffic->>'browser','unknown')=%(browser)s)
   AND (%(utm_source)s::text IS NULL OR v.source=%(utm_source)s)
   AND (%(utm_campaign)s::text IS NULL OR v.campaign=%(utm_campaign)s)
   AND (%(region)s::text IS NULL OR v.region_code=%(region)s)
   AND (NOT %(exclude_test)s OR NOT (v.source ~* %(test_pattern)s OR v.campaign ~* %(test_pattern)s))
), cohort AS MATERIALIZED (
 SELECT * FROM tagged WHERE %(source)s='all' OR channel=%(source)s OR (%(source)s='ad' AND channel<>'unattributed')
), activity AS MATERIALIZED (
 SELECT a.visit_id,a.sequence,a.page_view_id,a.page,a.kind,a.state,a.action,a.visible_ms,
        least(a.occurred_at,a.received_at) AS at,
        CASE WHEN a.page='full_report' AND (starts_with(a.action,'paid_gift_') OR starts_with(a.action,'btn_paid_gift_'))
             THEN 'paid_gift' ELSE a.page END AS event_page
 FROM landing_visit_activity a JOIN cohort v ON v.id=a.visit_id
 WHERE NOT (a.action IN ('select_birth_time','select_birthplace') AND EXISTS (
    SELECT 1 FROM landing_visit_activity skip
    WHERE skip.visit_id=a.visit_id AND skip.page_view_id=a.page_view_id
      AND skip.action=CASE a.action WHEN 'select_birth_time' THEN 'btn_time_skip' ELSE 'btn_city_skip' END))
), pages AS MATERIALIZED (
 SELECT visit_id,page_view_id,page,""" + PAGE_DURATION + """ AS visible_ms,min(sequence) AS first_seq,
        """ + PAGE_DISPLAY + """ AS displayed
 FROM activity GROUP BY visit_id,page_view_id,page
), stays AS (
 SELECT visit_id,sum(visible_ms) FILTER (WHERE displayed) AS visible_ms,
        sum(visible_ms) FILTER (WHERE page='preview_report' AND displayed) AS reading_ms,
        sum(visible_ms) FILTER (WHERE page='full_report' AND displayed) AS full_ms
 FROM pages GROUP BY visit_id
)
"""

# Only older, click-initiated transactions can stand in for a missing click.
FIRST_CLICKS = """
SELECT DISTINCT ON (report_id) report_id,visit_id,clicked_at
FROM (
 SELECT report_id,visit_id,clicked_at,0 AS priority FROM lunamu_payment_clicks
 UNION ALL
 SELECT p.report_id,p.landing_visit_id,(p.sunlands_order::jsonb#>>'{lunamuWallet,startedAt}')::double precision,1
 FROM life_card_payments p JOIN life_reports r ON r.id=p.report_id
 WHERE starts_with(p.merchant,'sunlands:') AND jsonb_typeof(r.input::jsonb->'lunamu')='object'
   AND coalesce(p.sunlands_gateway,p.sunlands_order::jsonb->>'gateway')='https://api-prod.sunlands.com'
   AND p.sunlands_order::jsonb#>>'{lunamuWallet,startedAt}' IS NOT NULL
   AND p.sunlands_order::jsonb#>>'{lunamuWallet,prepared}' IS DISTINCT FROM 'true'
   AND (p.landing_visit_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM landing_visits v WHERE v.id=p.landing_visit_id AND v.owner<>r.owner))
) intents ORDER BY report_id,clicked_at,priority
"""

# Keep one Sunlands classification for order details, the revenue cards and visit analytics.
SUNLANDS_STATUS = """
CASE
 WHEN p.sunlands_order::jsonb->>'paymentStatus'='PAID' AND starts_with(p.merchant,'sunlands:')
      AND nullif(p.sunlands_gateway,'') IS NOT NULL AND nullif(p.sunlands_order_number,'') IS NOT NULL
      AND p.provider_order=p.sunlands_gateway||'/'||p.sunlands_order_number THEN 'paid'
 WHEN p.sunlands_order::jsonb->>'paymentStatus'='REVOKED' THEN 'cancelled'
 WHEN intent.report_id IS NULL AND p.sunlands_order::jsonb#>>'{lunamuWallet,prepared}'='true'
      AND p.provider_order IS NULL AND p.sunlands_order::jsonb->>'paymentStatus' IN ('NOT_CHECKED','PENDING')
      THEN 'unpaid'
 WHEN p.sunlands_order::jsonb->>'paymentStatus'='CHECK_FAILED' THEN 'check_failed'
 WHEN p.sunlands_order::jsonb->>'paymentStatus' IN ('PAID','UNKNOWN') THEN 'needs_review'
 WHEN intent.report_id IS NULL AND p.sunlands_order::jsonb->>'delivery'='line' AND p.sunlands_order::jsonb->>'state' IN
      ('UNKNOWN','ACCESS_DENIED','NOT_SENT','REJECTED','FAILED') THEN 'prepare_failed'
 WHEN p.sunlands_order::jsonb->>'state' IN ('ACCESS_DENIED','NOT_SENT','REJECTED','FAILED') THEN 'create_failed'
 WHEN p.sunlands_order::jsonb->>'state'='CREATING' THEN 'unpaid'
 WHEN p.sunlands_order::jsonb->>'state' IS DISTINCT FROM 'CREATED' THEN 'needs_review'
 WHEN p.sunlands_order::jsonb->>'paymentStatus'='CANCELLED'
      OR p.sunlands_order::jsonb#>>'{lunamuWallet,closedBankOrders}' IS NOT NULL THEN 'cancelled'
 WHEN p.sunlands_order::jsonb->>'paymentStatus'='FAILED' THEN 'failed'
 WHEN (p.sunlands_order::jsonb->>'delivery'='line' OR p.sunlands_order::jsonb ? 'lunamuWallet')
      AND nullif(p.sunlands_order::jsonb#>>'{lunamuWallet,redirectUrl}','') IS NULL THEN 'unpaid'
 ELSE 'pending'
END"""

# No payment row is required to count an intent. Keep even expired visits in the
# date range, but only attribute a source to a visit that still exists.
CLICKED_ORDERS = """
, clicked_orders AS (
 SELECT c.report_id,c.clicked_at AS first_click_at,c.visit_id AS landing_visit_id,
        o.id,o.created,o.order_number,o.amount,o.currency,o.environment,o.paid_at,o.code,
        coalesce(o.status,'none') AS status,r.name,r.visitor,r.visitor_number,r.case_status,
        coalesce(v.source,'') AS source,coalesce(v.campaign,'') AS campaign,v.region_code,
        CASE WHEN v.id IS NULL THEN 'unattributed' WHEN v.source='' THEN 'untagged' ELSE 'tagged' END AS attribution,
        r.source AS report_source,r.campaign AS report_campaign,r.region_code AS report_region_code,
        r.attribution AS report_attribution
 FROM first_clicks c
 JOIN reports r ON r.id=c.report_id
 LEFT JOIN orders o ON o.report_id=c.report_id
 LEFT JOIN active_visits v ON v.id=c.visit_id
)
"""

# Revenue follows verified receipts, independently of when a click was recorded.
ORDERS = """
, first_clicks AS (""" + FIRST_CLICKS + """), clicked_reports AS MATERIALIZED (
 SELECT c.report_id,c.visit_id,c.clicked_at FROM first_clicks c JOIN cohort v ON v.id=c.visit_id
 JOIN life_reports r ON r.id=c.report_id AND r.owner=v.owner
), click_totals AS (
 SELECT visit_id,count(*) AS order_count,min(clicked_at) AS first_click_at FROM clicked_reports GROUP BY visit_id
), live_orders AS MATERIALIZED (
 SELECT v.id AS visit_id,p.report_id,p.amount,r.owner,r.line_contact_at,r.line_confirmed_at,r.full_state,
        p.sunlands_order::jsonb AS receipt, intent.clicked_at AS intent_at, """ + SUNLANDS_STATUS + """ AS order_state
 FROM cohort v JOIN life_card_payments p ON p.landing_visit_id=v.id
 JOIN life_reports r ON r.id=p.report_id AND r.owner=v.owner
 LEFT JOIN first_clicks intent ON intent.report_id=p.report_id
 WHERE starts_with(p.merchant,'sunlands:') AND jsonb_typeof(r.input::jsonb->'lunamu')='object'
   AND coalesce(p.sunlands_gateway,p.sunlands_order::jsonb->>'gateway')='https://api-prod.sunlands.com'
), full_impressions AS MATERIALIZED (
 -- Read later visits independently of the original payment visit's channel/date filters.
 SELECT v.id AS visit_id,v.owner,a.report_id,a.received_at
 FROM landing_visit_activity a JOIN landing_visits v ON v.id=a.visit_id
 WHERE a.page='full_report' AND a.state='visible' AND a.action='report_ready' AND a.kind IN ('action','state')
   AND v.visited_at>=extract(epoch FROM now())-%(retention)s
   AND v.owner IN (SELECT owner FROM live_orders WHERE order_state='paid')
), legacy_visits AS (
 SELECT DISTINCT visit_id,owner FROM full_impressions WHERE report_id IS NULL
), legacy_links AS (
 -- Old clients did not identify the book. Only use an unambiguous visit/report association.
 SELECT v.visit_id,coalesce(min(r.id) FILTER (WHERE r.full_state='ready'), min(r.id)) AS report_id
 FROM legacy_visits v JOIN (
    SELECT visit_id,report_id FROM landing_visit_reports
    UNION ALL SELECT landing_visit_id,report_id FROM life_card_payments
    UNION ALL SELECT visit_id,report_id FROM lunamu_payment_clicks
 ) l ON l.visit_id=v.visit_id
 JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner AND jsonb_typeof(r.input::jsonb->'lunamu')='object'
 GROUP BY v.visit_id HAVING count(DISTINCT r.id)=1 OR count(DISTINCT r.id) FILTER (WHERE r.full_state='ready')=1
), viewed_books AS (
 SELECT i.owner,coalesce(i.report_id,l.report_id) AS report_id,max(i.received_at) AS viewed_at
 FROM full_impressions i LEFT JOIN legacy_links l ON i.visit_id=l.visit_id AND i.report_id IS NULL
 GROUP BY i.owner,coalesce(i.report_id,l.report_id)
), order_stats AS (
 SELECT visit_id,count(*) AS prepared_count,
   count(*) FILTER (WHERE order_state='paid') AS paid_orders,sum(amount) FILTER (WHERE order_state='paid') AS paid_amount,
   count(DISTINCT report_id) FILTER (WHERE order_state='paid' AND full_state='ready') AS ready_paid,
   bool_or(order_state='paid' AND viewed_at>=coalesce((receipt->>'paidAt')::double precision,0)) AS paid_viewed,
   count(*) FILTER (WHERE order_state='prepare_failed') AS prepare_issues,
   -- A manual QR confirmation fills both timestamps with the same value without any button click.
   bool_or(order_state='paid' AND line_contact_at IS DISTINCT FROM line_confirmed_at
           AND line_contact_at>=(receipt->>'paidAt')::double precision) AS claim_clicked,
   min((receipt#>>'{lunamuWallet,startedAt}')::double precision) AS wallet_at,
   bool_or((receipt#>>'{lunamuWallet,prepared}' IS DISTINCT FROM 'true' OR intent_at IS NOT NULL)
           AND (nullif(receipt#>>'{lunamuWallet,redirectUrl}','') IS NOT NULL
                OR receipt#>>'{lunamuWallet,readyAt}' IS NOT NULL)) AS wallet_link,
   bool_or(order_state IN ('needs_review','check_failed')) AS review,
   bool_or(order_state='cancelled') AS cancelled,
   bool_or(order_state IN ('failed','create_failed')) AS failed,
   bool_or(order_state='pending') AS pending
 FROM live_orders LEFT JOIN viewed_books USING (owner,report_id) GROUP BY visit_id
)
"""

REPORT_LINKS = """
, report_links AS (
 SELECT l.visit_id,l.report_id FROM landing_visit_reports l JOIN cohort v ON v.id=l.visit_id
"""
REPORTS = """
), linked AS MATERIALIZED (
 SELECT v.id AS visit_id,r.id,r.owner,r.created,r.preview_state,
        -- Older orders can lack a submission link. Only recover an owned
        -- report created within the same visit, with a matching generate tap.
        CASE WHEN EXISTS (SELECT 1 FROM landing_visit_reports h WHERE h.visit_id=v.id AND h.report_id=r.id) THEN true
             WHEN r.created BETWEEN v.visited_at AND COALESCE(v.last_activity_at,v.visited_at)
                  AND NOT EXISTS (SELECT 1 FROM landing_visit_reports h WHERE h.report_id=r.id)
             THEN EXISTS (SELECT 1 FROM landing_visit_activity a WHERE a.visit_id=v.id
                          AND a.action='click_generate_report' AND a.kind='action' AND a.page IN ('futureGoals','sky','birth_form')
                          AND least(a.occurred_at,a.received_at)<=r.created)
             ELSE false END AS accepted,
        r.preview IS NOT NULL AND r.preview_state='ready' AS ready,
        r.line_confirmed_at IS NOT NULL AS confirmed,
        CASE WHEN NULLIF(r.input::jsonb#>>'{profile,birth_time}','') IS NOT NULL
                  AND NULLIF(r.input::jsonb#>>'{profile,birthplace}','') IS NOT NULL THEN 'complete' ELSE 'partial' END AS path,
        r.input::jsonb#>'{lunamu,goals}' AS goals
 FROM cohort v JOIN report_links l ON l.visit_id=v.id JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner
 WHERE jsonb_typeof(r.input::jsonb->'lunamu')='object'
), timings AS MATERIALIZED (
 SELECT u.report_id, round(((max(u.created) FILTER (WHERE u.validated=1) -
           min(u.created-u.duration_ms/1000.0))*1000)::numeric)::bigint AS generation_ms
 FROM report_model_usage u JOIN (SELECT DISTINCT id FROM linked WHERE ready) r ON r.id=u.report_id
 WHERE u.phase='preview' AND u.reading='lunamu' AND u.duration_ms>=0
   AND u.stage IN ('preview','opening')
 GROUP BY u.report_id
), reports AS (
 SELECT l.visit_id, (array_agg(l.path ORDER BY l.created,l.id))[1] AS path,
        (array_agg(l.goals ORDER BY l.created,l.id))[1] AS goals,
        count(*) FILTER (WHERE l.accepted) AS accepted_count,
        count(*) FILTER (WHERE l.ready) AS ready_reports, bool_or(l.confirmed) AS confirmed,
        CASE WHEN bool_or(l.ready) THEN 'ready' WHEN bool_or(l.preview_state IN ('queued','generating')) THEN 'generating'
             WHEN bool_or(l.preview_state IN ('unavailable','unconfigured','limited')) THEN 'failed' ELSE 'none' END AS report_state,
        round(avg(t.generation_ms))::bigint AS generation_ms
 FROM linked l LEFT JOIN timings t ON t.report_id=l.id GROUP BY l.visit_id
), book_displays AS (
 SELECT visit_id,page_view_id,min(sequence) AS shown_seq FROM activity
 WHERE page='full_report' AND state='visible' AND action='report_ready' AND kind IN ('action','state')
 GROUP BY visit_id,page_view_id
), dialog_events AS (
 -- Only actual visible actions can open a dialog. Each new opening starts a
 -- separate group, even if the visitor stays on the same preview page.
 SELECT visit_id,page_view_id,event_page,action,
        lag(action) OVER w AS previous_action,
        count(*) FILTER (WHERE action IN ('offer_seen','offer_manual_seen','paid_gift_seen')) OVER w AS opening
 FROM activity
 WHERE kind='action' AND state='visible' AND (
    (event_page='preview_report' AND action IN ('btn_offer_manual','offer_seen','offer_manual_seen','btn_offer_line','btn_offer_qr'))
    OR (event_page='paid_gift' AND action IN ('paid_gift_seen','btn_paid_gift_line','btn_paid_gift_qr')))
 WINDOW w AS (PARTITION BY visit_id,page_view_id,event_page ORDER BY sequence)
), dialog_opens AS (
 -- Older builds reported offer_seen for both paths. A manual QR button
 -- immediately preceding it identifies the manual path on those builds.
 SELECT visit_id,page_view_id,event_page,opening,
        bool_or(action='offer_manual_seen' OR (action='offer_seen' AND previous_action='btn_offer_manual')) IS TRUE AS manual,
        count(*) FILTER (WHERE action IN ('btn_offer_line','btn_offer_qr','btn_paid_gift_line','btn_paid_gift_qr')) AS taps
 FROM dialog_events WHERE opening>0
 GROUP BY visit_id,page_view_id,event_page,opening
), dialog_totals AS (
 SELECT visit_id,
        count(*) FILTER (WHERE event_page='preview_report' AND NOT manual) AS offers,
        sum(taps) FILTER (WHERE event_page='preview_report' AND NOT manual) AS offer_clicks,
        count(*) FILTER (WHERE manual) AS manual_offers,
        count(*) FILTER (WHERE event_page='paid_gift') AS paid_gifts,
        sum(taps) FILTER (WHERE event_page='paid_gift') AS paid_gift_clicks
 FROM dialog_opens GROUP BY visit_id
), signals AS (
 SELECT visit_id,
   min(sequence) FILTER (WHERE state='visible' AND page IN ('welcome','birth_form','birth') AND action='view' AND kind IN ('state','action')) AS entry_seq,
   min(sequence) FILTER (WHERE state='visible' AND ((page='welcome' AND action='click_welcome_start' AND kind='action')
             OR (page IN ('birth_form','birth') AND action='view'))) AS start_seq,
   array_agg(sequence ORDER BY sequence) FILTER (WHERE page IN ('futureGoals','sky','birth_form') AND action='click_generate_report' AND kind='action') AS submissions,
   array_agg(sequence) FILTER (WHERE page='generating_preview' AND kind='action' AND action IN ('generate','retry_generation')) AS requests,
   array_agg(sequence ORDER BY sequence) FILTER (WHERE page='preview_report' AND action='report_ready' AND state='visible' AND kind IN ('action','state')) AS views,
   count(DISTINCT page_view_id) FILTER (WHERE page='preview_report' AND action='report_ready' AND state='visible' AND kind IN ('action','state')) AS view_count,
   count(DISTINCT shown_seq) AS full_views,min(shown_seq) AS full_seq,
   count(*) FILTER (WHERE page='full_report' AND action='click_line' AND kind='action' AND sequence>shown_seq) AS full_clicks,
   max(sequence) FILTER (WHERE page='full_report' AND action='click_line' AND kind='action' AND sequence>shown_seq) AS full_click_seq,
   count(*) FILTER (WHERE page='origin' AND action='city_error' AND kind='action') AS city_errors,
   count(*) FILTER (WHERE page IN ('preview_report','generating_full','paid_gift','full_report') AND action='click_line' AND kind='action') AS clicks,
   max(sequence) FILTER (WHERE page IN ('preview_report','generating_full','paid_gift','full_report') AND action='click_line' AND kind='action') AS last_click_seq,
   min(at) FILTER (WHERE page IN ('preview_report','generating_full','paid_gift','full_report') AND action='click_line' AND kind='action') AS first_line_at,
   max(at) FILTER (WHERE page IN ('preview_report','generating_full','paid_gift','full_report') AND action='click_line' AND kind='action') AS last_line_at
 FROM activity LEFT JOIN book_displays USING(visit_id,page_view_id) GROUP BY visit_id
), ordered AS (
 SELECT e.*,submitted.seq AS submit_seq,opened.seq AS view_seq,generated.seq AS request_seq
 FROM signals e
 LEFT JOIN LATERAL (SELECT min(s) AS seq FROM unnest(e.submissions) x(s) WHERE e.start_seq>=e.entry_seq AND s>=e.start_seq) submitted ON true
 LEFT JOIN LATERAL (SELECT min(s) AS seq FROM unnest(e.views) x(s) WHERE s>submitted.seq) opened ON true
 LEFT JOIN LATERAL (SELECT max(s) AS seq FROM unnest(e.requests) x(s) WHERE s>submitted.seq AND s<opened.seq) generated ON true
), facts AS (
 SELECT v.*, coalesce(r.path,'unsubmitted') AS path,r.goals,coalesce(r.report_state,'none') AS report_state,
        coalesce(r.ready_reports,0) AS ready_reports,coalesce(r.confirmed,false) AS confirmed, r.generation_ms,
        d.visible_ms,d.reading_ms,d.full_ms,coalesce(cardinality(e.submissions),0) AS generate_clicks,
        greatest(coalesce(r.accepted_count,0), (v.submitted_at IS NOT NULL)::int) AS submissions,
        coalesce(e.full_views,0) AS full_views,coalesce(e.full_clicks,0) AS full_clicks,e.full_seq,e.full_click_seq,
        coalesce(g.offers,0) AS offers,coalesce(g.offer_clicks,0) AS offer_clicks,coalesce(g.manual_offers,0) AS manual_offers,
        coalesce(g.paid_gifts,0) AS paid_gifts,coalesce(g.paid_gift_clicks,0) AS paid_gift_clicks,
        coalesce(e.city_errors,0) AS city_errors,
        coalesce(e.view_count,0) AS view_count,coalesce(e.clicks,0) AS clicks,e.first_line_at,e.last_line_at,
        e.entry_seq IS NOT NULL AS entry,e.start_seq IS NOT NULL AS started,e.view_seq,read_view.at AS view_at,
        e.start_seq>=e.entry_seq AS ordered_start, e.submit_seq IS NOT NULL AND (v.submitted_at IS NOT NULL OR r.accepted_count>0) AS ordered_submit,
        (e.submit_seq IS NOT NULL AND (v.submitted_at IS NOT NULL OR r.accepted_count>0) AND coalesce(r.ready_reports,0)>0) AS ordered_ready,
        (e.view_seq IS NOT NULL AND (v.submitted_at IS NOT NULL OR r.accepted_count>0) AND coalesce(r.ready_reports,0)>0) AS ordered_view,
        (e.view_seq IS NOT NULL AND (v.submitted_at IS NOT NULL OR r.accepted_count>0) AND coalesce(r.ready_reports,0)>0 AND e.last_click_seq>e.view_seq) AS ordered_line,
        CASE WHEN read_view.at>=request.at THEN round(((read_view.at-request.at)*1000)::numeric)::bigint END AS wait_ms
 FROM cohort v LEFT JOIN ordered e ON e.visit_id=v.id LEFT JOIN stays d ON d.visit_id=v.id LEFT JOIN reports r ON r.visit_id=v.id
 LEFT JOIN dialog_totals g ON g.visit_id=v.id
 LEFT JOIN activity read_view ON read_view.visit_id=v.id AND read_view.sequence=e.view_seq
 LEFT JOIN activity request ON request.visit_id=v.id AND request.sequence=e.request_seq
)
"""

LINE_FILTER = """
, filtered AS MATERIALIZED (
 SELECT * FROM facts WHERE (%(path)s='all' OR path=%(path)s)
   AND (%(conversion)s='all' OR (clicks>0)=(%(conversion)s='clicked'))
)
"""

PAY_FILTER = """
, pay_events AS (
 SELECT a.visit_id,count(*) FILTER (WHERE a.action='open_payment') AS pay_clicks,
        count(*) FILTER (WHERE a.action='open_cashier') AS links,
        min(a.sequence) FILTER (WHERE a.action='open_payment' AND a.sequence>f.view_seq) AS first_click,
        max(a.sequence) FILTER (WHERE a.action='open_cashier') AS last_link,
        max(a.sequence) FILTER (WHERE a.action='cashier_failed') AS last_failure,
        max(a.sequence) FILTER (WHERE a.action='open_payment') AS last_click
 FROM activity a JOIN facts f ON f.id=a.visit_id
 WHERE a.page='preview_report' AND a.kind='action' AND a.action IN ('open_payment','open_cashier','cashier_failed')
 GROUP BY a.visit_id
), payments AS (
 SELECT f.*,coalesce(c.order_count,0) AS order_count,c.first_click_at,coalesce(o.paid_orders,0) AS paid_orders,o.paid_amount,
        coalesce(o.claim_clicked,false) AS claim_clicked,coalesce(o.ready_paid,0) AS ready_paid,
        coalesce(o.paid_viewed,false) AS paid_viewed,coalesce(o.prepare_issues,0) AS prepare_issues,
        f.full_seq > coalesce(e.first_click, f.view_seq) AS ordered_full,
        f.full_click_seq > f.full_seq AS ordered_full_line,
        coalesce(e.pay_clicks,0)>0 OR c.visit_id IS NOT NULL AS pay_clicked,
        coalesce(e.links,0)>0 OR coalesce(o.wallet_link,false) AS linked_wallet,
        f.ordered_view AND (e.first_click IS NOT NULL OR (coalesce(e.pay_clicks,0)=0 AND c.first_click_at>=f.view_at)) AS ordered_pay,
        (e.last_link>e.first_click OR (o.wallet_link AND o.wallet_at IS NOT NULL)) AS ordered_link,
        CASE WHEN o.paid_orders>0 THEN 'paid'
             WHEN o.review THEN 'review'
             WHEN o.pending THEN 'pending'
             WHEN o.cancelled THEN 'cancelled'
             WHEN o.failed THEN 'failed'
             WHEN e.last_failure>greatest(coalesce(e.last_link,0),coalesce(e.last_click,0)) THEN 'failed'
             WHEN coalesce(e.links,0)>0 THEN 'pending'
             WHEN o.prepare_issues>0 THEN 'prepare_failed'
             WHEN o.prepared_count>0 THEN 'unpaid' ELSE 'none' END AS pay_state
 FROM facts f LEFT JOIN pay_events e ON e.visit_id=f.id LEFT JOIN order_stats o ON o.visit_id=f.id
 LEFT JOIN click_totals c ON c.visit_id=f.id
), scoped_payments AS (
 SELECT *,bool_or(pay_clicked) OVER (PARTITION BY owner) AS owner_clicked
 FROM payments WHERE (%(path)s='all' OR path=%(path)s)
), filtered AS MATERIALIZED (
 SELECT * FROM scoped_payments
 WHERE (%(conversion)s='all' OR pay_state=%(conversion)s OR (%(conversion)s='ordered' AND order_count>0)
     OR (%(conversion)s='clicked' AND pay_clicked) OR (%(conversion)s='not_clicked' AND observed AND NOT owner_clicked)
     OR (%(conversion)s='linked' AND linked_wallet) OR (%(conversion)s='no_link' AND pay_clicked AND NOT linked_wallet)
     OR (%(conversion)s='claim' AND claim_clicked)
     OR (%(conversion)s='full' AND full_views>0) OR (%(conversion)s='full_line' AND full_clicks>0)
     OR (%(conversion)s='paid_not_viewed' AND paid_orders>0 AND NOT paid_viewed)
     OR (%(conversion)s='offer' AND offers>0) OR (%(conversion)s='offer_line' AND offer_clicks>0)
     OR (%(conversion)s='paid_gift' AND paid_gifts>0) OR (%(conversion)s='paid_gift_line' AND paid_gift_clicks>0)
     OR (%(conversion)s='city_error' AND city_errors>0))
)
"""

PAY_COUNTS = """
   ,count(DISTINCT owner) FILTER (WHERE pay_clicked) AS pay_people,
   count(DISTINCT owner) FILTER (WHERE observed AND NOT owner_clicked) AS no_pay_click_people,
   count(DISTINCT owner) FILTER (WHERE linked_wallet) AS link_people,
   count(DISTINCT owner) FILTER (WHERE paid_orders>0) AS paid_people,
   count(DISTINCT owner) FILTER (WHERE paid_orders>0 AND pay_clicked) AS clicked_paid_people,
   count(DISTINCT owner) FILTER (WHERE claim_clicked) AS claim_people,
   coalesce(sum(ready_paid),0) AS ready_paid,
   count(DISTINCT owner) FILTER (WHERE paid_viewed) AS paid_full_people,
   coalesce(sum(prepare_issues),0) AS prepare_issues,
   coalesce(sum(order_count),0) AS orders,coalesce(sum(paid_orders),0) AS paid_orders,
   coalesce(sum(paid_amount),0) AS paid_amount
"""
PAY_ITEMS = ",order_count,first_click_at,pay_clicked,linked_wallet,pay_state,paid_orders,paid_amount,claim_clicked,ready_paid,paid_viewed,prepare_issues"
PAY_STAGES = """
   WHEN ordered_pay AND ordered_link AND paid_orders>0 AND ordered_full AND ordered_full_line THEN 10
   WHEN ordered_pay AND ordered_link AND paid_orders>0 AND ordered_full THEN 9
   WHEN ordered_pay AND ordered_link AND paid_orders>0 THEN 8
   WHEN ordered_pay AND ordered_link THEN 7 WHEN ordered_pay THEN 6
"""

JOURNEY_COLUMNS = """
   coalesce((SELECT jsonb_agg(m ORDER BY channel) FROM metrics m WHERE no_channel=0),'[]'::jsonb) AS channels,
   coalesce((SELECT jsonb_agg(m ORDER BY path) FROM metrics m WHERE no_path=0),'[]'::jsonb) AS paths,
   coalesce((SELECT jsonb_agg(i ORDER BY page,action) FROM interactions i),'[]'::jsonb) AS interactions,
   coalesce((SELECT jsonb_agg(b ORDER BY people DESC,browser) FROM browsers b),'[]'::jsonb) AS browsers,
   coalesce((SELECT jsonb_agg(t ORDER BY step) FROM wallet_timings t),'[]'::jsonb) AS wallet_timings,
   coalesce((SELECT jsonb_agg(l ORDER BY kind DESC,key) FROM logs l),'[]'::jsonb) AS logs,
"""
FUNNEL_COLUMNS = """
   coalesce((SELECT jsonb_agg(s) FROM steps s),'[]'::jsonb) AS steps,
   coalesce((SELECT jsonb_agg(s) FROM survey_steps s),'[]'::jsonb) AS survey_steps,
"""

DIALOG_COUNTS = """
   coalesce(sum(offers),0) AS offers, count(DISTINCT owner) FILTER (WHERE offers>0) AS offer_people,
   coalesce(sum(offer_clicks),0) AS offer_clicks, count(DISTINCT owner) FILTER (WHERE offer_clicks>0) AS offer_line_people,
   coalesce(sum(manual_offers),0) AS manual_offers,
   coalesce(sum(paid_gifts),0) AS paid_gifts, count(DISTINCT owner) FILTER (WHERE paid_gifts>0) AS paid_gift_people,
   coalesce(sum(paid_gift_clicks),0) AS paid_gift_clicks, count(DISTINCT owner) FILTER (WHERE paid_gift_clicks>0) AS paid_gift_line_people
"""

AGGREGATES = """
, counts AS (
 SELECT channel,path,grouping(channel) AS no_channel,grouping(path) AS no_path,
   count(*) AS visits,count(DISTINCT owner) FILTER (WHERE observed) AS visitors,
   count(*) FILTER (WHERE NOT observed) AS unseen_visits,coalesce(sum(dropped_events),0) AS dropped_events,
   count(DISTINCT owner) FILTER (WHERE started) AS started,
   count(DISTINCT owner) FILTER (WHERE generate_clicks>0) AS generate_people,
   coalesce(sum(generate_clicks),0) AS generate_clicks,
   count(DISTINCT owner) FILTER (WHERE submissions>0) AS submitted,coalesce(sum(submissions),0) AS submit_count,
   count(DISTINCT owner) FILTER (WHERE ready_reports>0) AS generated,
   count(DISTINCT owner) FILTER (WHERE view_count>0) AS viewed,coalesce(sum(view_count),0) AS view_count,
   count(DISTINCT owner) FILTER (WHERE clicks>0) AS line_people,coalesce(sum(clicks),0) AS clicks,
   count(DISTINCT owner) FILTER (WHERE full_views>0) AS full_people,coalesce(sum(full_views),0) AS full_views,
   count(DISTINCT owner) FILTER (WHERE full_clicks>0) AS full_line_people,
   coalesce(sum(full_clicks),0) AS full_clicks,
   """ + DIALOG_COUNTS + """,
   count(DISTINCT owner) FILTER (WHERE confirmed) AS confirmed,
   round(avg(wait_ms)) AS wait_ms,round(avg(reading_ms)) AS reading_ms {extra_counts}
 FROM filtered GROUP BY GROUPING SETS ((),(channel),(path))
), scoped_reports AS (
 SELECT DISTINCT f.channel,f.path,r.id,t.generation_ms FROM filtered f JOIN linked r ON r.visit_id=f.id AND r.ready
 LEFT JOIN timings t ON t.report_id=r.id
), report_stats AS (
 SELECT channel,path,count(*) AS reports,count(generation_ms) AS timed_reports,round(avg(generation_ms)) AS generation_ms,
   round(percentile_cont(.5) within group (ORDER BY generation_ms)::numeric) AS p50_ms,
   round(percentile_cont(.95) within group (ORDER BY generation_ms)::numeric) AS p95_ms
 FROM (SELECT NULL::text channel,NULL::text path,id,generation_ms FROM scoped_reports GROUP BY id,generation_ms
       UNION ALL SELECT channel,NULL,id,generation_ms FROM scoped_reports GROUP BY channel,id,generation_ms
       UNION ALL SELECT NULL,path,id,generation_ms FROM scoped_reports GROUP BY path,id,generation_ms) s GROUP BY channel,path
), metrics AS (
 SELECT c.*,coalesce(r.reports,0) AS reports,coalesce(r.timed_reports,0) AS timed_reports,r.generation_ms,r.p50_ms,r.p95_ms
 FROM counts c LEFT JOIN report_stats r ON c.channel IS NOT DISTINCT FROM r.channel AND c.path IS NOT DISTINCT FROM r.path
), people AS (
 SELECT owner,bool_and(inactive) AS idle,
   max(CASE {stages} WHEN ordered_view THEN 5 WHEN ordered_ready THEN 4 WHEN ordered_submit THEN 3
            WHEN ordered_start THEN 2 WHEN entry THEN 1 ELSE 0 END) AS stage
 FROM filtered {scope} GROUP BY owner
), steps AS (
 SELECT stage,count(*) AS people,count(*) FILTER (WHERE idle) AS lost FROM people GROUP BY stage
), visible_pages AS MATERIALIZED (
 SELECT v.owner,v.inactive,p.*,row_number() OVER (PARTITION BY p.visit_id ORDER BY p.first_seq DESC) AS recency
 FROM filtered v JOIN pages p ON p.visit_id=v.id WHERE p.displayed
), survey_paths AS (
 SELECT visit_id,owner,inactive,array_agg(page ORDER BY first_seq) AS path
 FROM visible_pages WHERE page=ANY(%(survey)s) GROUP BY visit_id,owner,inactive
), survey_progress AS (
 SELECT owner,inactive,path,1 AS step,array_position(path,(%(survey)s::text[])[1]) AS pos FROM survey_paths
 UNION ALL
 SELECT owner,inactive,path,step+1,array_position(path,(%(survey)s::text[])[step+1],pos+1)
 FROM survey_progress WHERE pos IS NOT NULL AND step<cardinality(%(survey)s::text[])
), survey_people AS (
 SELECT owner,max(step) AS stage,bool_and(inactive) AS idle
 FROM survey_progress WHERE pos IS NOT NULL GROUP BY owner
), survey_steps AS (
 SELECT stage,count(*) AS people,count(*) FILTER (WHERE idle) AS lost FROM survey_people GROUP BY stage
), logs AS (
 SELECT 'page' AS kind,page AS key,count(DISTINCT owner) AS people,count(*) AS events,
        sum(visible_ms) AS total_ms,round(avg(visible_ms)) AS average_ms,
        count(DISTINCT owner) FILTER (WHERE recency=1 AND inactive) AS exits
 FROM visible_pages GROUP BY page
 UNION ALL
 SELECT 'action',a.action,count(DISTINCT v.owner),count(*),NULL,NULL,NULL
 FROM filtered v JOIN activity a ON a.visit_id=v.id WHERE a.kind='action' AND a.action NOT IN ('view','browser_prerender')
   AND NOT starts_with(a.action,'btn_') GROUP BY a.action
), interactions AS (
 SELECT a.event_page AS page,a.action,count(DISTINCT v.owner) AS people,count(*) AS events
 FROM filtered v JOIN activity a ON a.visit_id=v.id
 LEFT JOIN visible_pages p USING(visit_id,page_view_id,page)
 LEFT JOIN book_displays b USING(visit_id,page_view_id)
 WHERE a.kind='action' AND a.action NOT IN ('view','browser_prerender')
   AND (p.displayed OR (a.event_page='paid_gift' AND a.state='visible'))
   AND (a.page<>'full_report' OR a.action<>'click_line' OR a.sequence>b.shown_seq)
 GROUP BY a.event_page,a.action
), timed_events AS (
 -- Pair only consecutive start/end events of the same step on the same page.
 -- A repeated click replaces an unfinished start and cannot inherit its wait.
 SELECT t.step, a.action=t.begin_action AS started, a.at, lead(a.at) OVER w AS finished_at,
        lead(a.action) OVER w=t.end_action AS finished
 FROM filtered v JOIN activity a ON a.visit_id=v.id
 JOIN (VALUES ('prepare','wallet_prepare','wallet_prepared'),
              ('request','wallet_request','wallet_link_ready'),
              ('link','open_payment','wallet_link_ready'),
              ('launch','open_payment','open_cashier'),
              ('hidden','open_cashier','wallet_launch_hidden')) AS t(step,begin_action,end_action)
 ON a.action IN (t.begin_action,t.end_action)
 WHERE {timings} AND a.kind='action' AND a.page='preview_report'
 WINDOW w AS (PARTITION BY a.visit_id,a.page_view_id,t.step ORDER BY a.sequence)
), wallet_timings AS (
 SELECT step,count(*) AS samples,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY finished_at-at))*1000) AS p50_ms,
        round((percentile_cont(0.9) WITHIN GROUP (ORDER BY finished_at-at))*1000) AS p90_ms,
        round(max(finished_at-at)*1000) AS max_ms,
        count(*) FILTER (WHERE finished_at-at >= 3) AS slow
 FROM timed_events WHERE started AND finished AND finished_at>=at GROUP BY step
), browser_visits AS (
 SELECT a.visit_id,
   (array_agg(a.action ORDER BY a.sequence) FILTER (WHERE starts_with(a.action,'pay_browser_')))[1] AS browser,
   min(a.sequence) FILTER (WHERE a.action='open_cashier') AS launch,
   max(a.sequence) FILTER (WHERE a.action='wallet_return') AS back,
   bool_or(a.action='external_opened') AS continued
 FROM activity a WHERE a.kind='action' AND a.page IN ('preview_report','report_loading')
 GROUP BY a.visit_id
), browser_people AS (
 SELECT v.owner,(array_agg(coalesce(b.browser,'pay_browser_unknown') ORDER BY v.visited_at,v.id))[1] AS browser,
        bool_or(b.continued) AS continued,bool_or(b.launch IS NOT NULL) AS launched,
        bool_or(b.back>b.launch) AS returned,bool_or({paid}) AS paid
 FROM filtered v LEFT JOIN browser_visits b ON v.id=b.visit_id
 WHERE {pay_clicked} GROUP BY v.owner
), browsers AS (
 SELECT browser,count(*) AS people,count(*) FILTER (WHERE continued) AS continued,
        count(*) FILTER (WHERE launched) AS launches,count(*) FILTER (WHERE returned) AS returned,
        count(*) FILTER (WHERE paid) AS paid
 FROM browser_people GROUP BY browser
){monitor_ctes}, pagination AS (
 SELECT count(*) AS total,greatest(1,(count(*)+%(limit)s-1)/%(limit)s) AS last_page FROM filtered
), paging AS (SELECT *,least(last_page,%(page)s) AS page FROM pagination)
SELECT paging.*,{monitor_columns}{summary_column}
   {journey_columns}
   coalesce((SELECT jsonb_agg(j ORDER BY {order}) FROM (
     SELECT id,visited_at,device,channel,generate_clicks,submissions,utm_source,utm_campaign,region_code,traffic,path,goals,report_state,generation_ms,wait_ms,visible_ms,reading_ms,clicks,confirmed,
             first_line_at,last_line_at,full_views,full_ms,full_clicks,offers,offer_clicks,manual_offers,paid_gifts,paid_gift_clicks,
             city_errors,observed,dropped_events {extra_items}
     FROM filtered ORDER BY {order} LIMIT %(limit)s OFFSET (SELECT (page-1)*%(limit)s FROM paging)) j),'[]'::jsonb) AS items
FROM paging
"""


def read_journey(store, filters, *, export=False, monitor=False):
    start, end = filters.bounds()
    params = {**filters.model_dump(), "from": start, "until": end, "retention": VISIT_RETENTION_SECONDS,
              "limit": EXPORT_LIMIT if export else PAGE_SIZE, "page": 1 if export else filters.page, "survey": list(SURVEY_PAGES),
              "test_pattern": TEST_PATTERN}
    payment = isinstance(filters, PaymentFilters)
    extra_ctes = extra_columns = ""
    if monitor:
        from .pay59_monitor import MONITOR_CTES, MONITOR_COLUMNS
        extra_ctes, extra_columns = MONITOR_CTES, MONITOR_COLUMNS
        params.update(first=datetime.fromtimestamp(start, BEIJING).date(),
                      last=datetime.fromtimestamp(end, BEIJING).date()-timedelta(days=1))
    if payment and params["conversion"] == "preorder":
        params["conversion"] = "unpaid"  # Previous admin filter links.
    links = REPORT_LINKS + (" UNION SELECT visit_id,report_id FROM live_orders UNION SELECT visit_id,report_id FROM clicked_reports" if payment else "")
    facts = FACTS + (ORDERS if payment else "") + links + REPORTS + (PAY_FILTER if payment else LINE_FILTER)
    # All fragments are constants. Keep receipt JSON paths out of SQL.format().
    stmt = sql.SQL(facts) + sql.SQL(AGGREGATES).format(
        summary_column=sql.SQL("" if export else "(SELECT to_jsonb(m) FROM metrics m WHERE no_channel=1 AND no_path=1) AS summary,"),
        journey_columns=sql.SQL("" if export else FUNNEL_COLUMNS + ("" if monitor else JOURNEY_COLUMNS)),
        monitor_ctes=sql.SQL(extra_ctes), monitor_columns=sql.SQL(extra_columns),
        order=sql.SQL(SORT[filters.sort] + ",id"),
        paid=sql.SQL("v.paid_orders>0" if payment else "false"),
        pay_clicked=sql.SQL("v.pay_clicked" if payment else "false"),
        timings=sql.SQL("true" if payment and not export else "false"),
        extra_counts=sql.SQL(PAY_COUNTS if payment else ""),
        extra_items=sql.SQL(PAY_ITEMS if payment else ""),
        stages=sql.SQL(PAY_STAGES if payment else "WHEN ordered_line THEN 6"),
        scope=sql.SQL("" if payment else "WHERE channel<>'unattributed'"))
    with store.connect() as db:
        db.execute("SET TRANSACTION READ ONLY")
        # The large CTE plan can spend the entire timeout compiling expressions.
        db.execute("SET LOCAL jit = off")
        db.execute("SET LOCAL statement_timeout = '12s'")
        result = db.execute(stmt, params).fetchone()
    if export and result["total"] > EXPORT_LIMIT:
        raise HTTPException(422, "narrow_date_range_for_export")
    if export:
        return result
    # Each browser contributes its furthest ordered visit. Only its last reached stage can lose it.
    result["funnel"] = funnel(PAY_STEPS if payment else STEPS, result.pop("steps"))
    result["survey"] = funnel(SURVEY_PAGES, result.pop("survey_steps"))
    result["activity_labels"] = ZX_ACTIVITY
    return result


def funnel(stages, rows):
    steps = {s["stage"]: s for s in rows}
    reached = [sum(s["people"] for n, s in steps.items() if n > i) for i in range(len(stages))]
    return [{"step": key, "reached": reached[i],
                         "lost": steps.get(i+1, {}).get("lost", 0) if i+1 < len(stages) else None,
                         "rate": reached[i]/reached[i-1] if i and reached[i-1] else None,
                         "overall": reached[i]/reached[0] if reached[0] else None} for i,key in enumerate(stages)]


CHANNELS = {"facebook": "Facebook 广告", "instagram": "Instagram 广告", "other_ad": "其他投放", "unattributed": "未归因"}
PATHS = {"complete": "出生资料完整", "partial": "出生时刻或地点已跳过", "unsubmitted": "未关联提交"}
DEVICES = {"mobile": "移动端（含平板）", "desktop": "电脑", "unknown": "未识别"}
ENTRY_LABELS = {
    "browser": {"facebook":"Facebook 内置", "instagram":"Instagram 内置", "line":"LINE 内置",
                "webview":"其他内置", "chrome":"Chrome", "safari":"Safari", "other":"其他浏览器"},
    "entry": {"facebook":"Facebook", "instagram":"Instagram", "meta":"Meta 链接（平台未知）",
              "other":"其他", "unknown":"未知"},
    "basis": {"utm":"UTM 标签", "referrer":"引荐域名", "browser":"内置浏览器推断",
              "meta_link":"Meta 链接标识", "unknown":"无来源线索"},
}
STATUS = {"none": "未生成", "ready": "成功", "generating": "生成中", "failed": "失败"}
PAY_STATUS = {"none": "未下单", "unpaid": "未支付", "pending": "待支付", "paid": "支付成功",
              "prepare_failed": "预建异常（未点击）",
              "failed": "支付失败", "cancelled": "已关闭", "review": "待核实"}
GOALS = {"family": "家庭和睦", "career": "事业发展", "health": "身体健康", "marriage": "步入婚姻", "travel": "环游世界",
         "education": "继续深造", "friends": "结交新朋友", "children": "养育孩子"}


def visit_workbook(items, *, payment=False):
    def stamp(at):
        return datetime.fromtimestamp(at, BEIJING).strftime("%Y-%m-%d %H:%M:%S") if at is not None else None

    headers = ["访问编号", "访问时间（北京时间）", "来源", "设备", "资料路径", "未来目标", "报告状态", "报告写作用时（毫秒）",
               "到查看报告用时（毫秒）", "页面可见停留（毫秒）", "报告阅读（毫秒）", "LINE 点击次数",
               "首次点击 LINE（北京时间）", "最后点击 LINE（北京时间）", "客服已确认好友"]
    rows = [headers] + [[r["id"], stamp(r["visited_at"]), CHANNELS[r["channel"]], DEVICES.get(r["device"], "未识别"),
                         PATHS[r["path"]], "、".join(GOALS[g] for g in (r["goals"] or []) if g in GOALS), STATUS[r["report_state"]],
                         r["generation_ms"], r["wait_ms"], r["visible_ms"], r["reading_ms"], r["clicks"],
                         stamp(r["first_line_at"]), stamp(r["last_line_at"]), "是" if r["confirmed"] else "未确认"] for r in items]
    if payment:
        headers.extend(["点击支付", "获得支付链接", "支付状态", "建单数（按报告首次点击支付）", "已支付订单数", "到账金额（泰铢）", "支付后点击 LINE 领取", "首次点击支付时间（北京时间）"])
        for row, r in zip(rows[1:], items):
            row.extend(["是" if r["pay_clicked"] else "否", "是" if r["linked_wallet"] else "否",
                        PAY_STATUS[r["pay_state"]], r["order_count"], r["paid_orders"],
                        r["paid_amount"]/100 if r["paid_amount"] is not None else None,
                        "是" if r["claim_clicked"] else "否", stamp(r["first_click_at"])])
    headers.extend(["完整报告查看次数", "完整报告可见停留（毫秒）", "完整报告 LINE 点击次数",
                    "返回挽留弹窗展示次数", "返回挽留弹窗 LINE 点击次数", "支付成功弹窗展示次数",
                    "支付成功弹窗 LINE 点击次数", "手动打开 LINE 二维码弹窗次数", "城市加载失败次数"])
    if payment:
        headers.append("已付款完整报告生成份数")
    for row, r in zip(rows[1:], items):
        row.extend([r["full_views"], r["full_ms"], r["full_clicks"], r["offers"], r["offer_clicks"],
                    r["paid_gifts"], r["paid_gift_clicks"], r["manual_offers"], r["city_errors"]])
        if payment:
            row.append(r["ready_paid"])
    headers.extend(["有页面可见记录", "未保留事件数"])
    if payment:
        headers.extend(["付款后已查看同一报告（含跨访问）", "未点击预建异常数"])
    headers.extend(["UTM 来源","UTM 活动","投放地区","媒介","素材","关键词","广告系列 ID","广告组 ID","广告 ID","引荐域名"])
    for row, r in zip(rows[1:], items):
        row.extend(["是" if r["observed"] else "否", r["dropped_events"]])
        if payment:
            row.extend([("是" if r["paid_viewed"] else "否") if r["paid_orders"] else None, r["prepare_issues"]])
        row.extend([r["utm_source"], r["utm_campaign"], r["region_code"]])
        row.extend(r["traffic"].get(key) for key in ("medium","content","term","id","adset_id","ad_id","referrer"))
    headers.extend(["进站浏览器","入口来源（含推断）","识别依据","点击生成次数","提交成功次数"])
    for row, r in zip(rows[1:], items):
        row.extend(labels.get(r["traffic"].get(key), "未记录") for key, labels in ENTRY_LABELS.items())
        row.extend([r["generate_clicks"],r["submissions"]])
    sheet_name = "占星2.0 H5直接支付" if payment else "占星2.0 LINE访问"
    ns = "http://schemas.openxmlformats.org"
    sheet_ns = ns + "/spreadsheetml/2006/main"
    rel_ns = ns + "/officeDocument/2006/relationships"
    rel_tag = f'<Relationships xmlns="{ns}/package/2006/relationships">'
    def column(n):
        name = ""
        while n:
            n, index = divmod(n - 1, 26)
            name = chr(65 + index) + name
        return name

    def cell(val, ref):
        if val is None:
            return f'<c r="{ref}"/>'
        if isinstance(val, (int,float)):
            return f'<c r="{ref}"><v>{val}</v></c>'
        return f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(val))}</t></is></c>'
    sheet = "".join(f'<row r="{i}">'+''.join(cell(v,column(j+1)+str(i)) for j,v in enumerate(row))+'</row>'
                    for i,row in enumerate(rows,1))
    buf = BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", f'<Types xmlns="{ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        z.writestr("_rels/.rels", rel_tag+f'<Relationship Id="rId1" Type="{rel_ns}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{sheet_ns}" xmlns:r="{rel_ns}"><sheets><sheet name="{sheet_name}" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", rel_tag+f'<Relationship Id="rId1" Type="{rel_ns}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{sheet_ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="38" customWidth="1"/><col min="2" max="{len(headers)}" width="24" customWidth="1"/></cols><sheetData>{sheet}</sheetData><autoFilter ref="A1:{column(len(headers))}{len(rows)}"/></worksheet>')
    return buf.getvalue()


def add_line_routes(router, store, only_admin):
    @router.get("/h5-payment", dependencies=[Depends(only_admin)])
    def payment_dashboard(filters: Annotated[PaymentFilters, Query()]):
        return read_journey(store, filters)

    @router.get("/h5-payment/export", dependencies=[Depends(only_admin)])
    def export_payments(filters: Annotated[PaymentFilters, Query()]):
        data = read_journey(store, filters, export=True)
        return Response(visit_workbook(data["items"], payment=True),
                        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": 'attachment; filename="zxpay-h5-payment.xlsx"', "Cache-Control": "no-store"})

    @router.get("/line-friends", dependencies=[Depends(only_admin)])
    def dashboard(filters: Annotated[LineFilters, Query()]):
        return read_journey(store, filters)

    @router.get("/line-friends/export", dependencies=[Depends(only_admin)])
    def export(filters: Annotated[LineFilters, Query()]):
        data = read_journey(store, filters, export=True)
        return Response(visit_workbook(data["items"]), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": 'attachment; filename="zxpay-line-friends.xlsx"', "Cache-Control": "no-store"})
