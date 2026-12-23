"""Authenticated operations on the existing H5 records and services."""
from datetime import date, datetime, timedelta
import hashlib
import hmac
import json
import logging
from pathlib import Path
import re
import secrets
import time
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from pydantic import Field

from backend.app.accounts import DUMMY_PASSWORD_HASH, password_matches
from backend.app.i18n import MESSAGES
from backend.app.landing_features import ALL_ASTRO_BUTTONS, VISIT_RETENTION_SECONDS, owner_for
from backend.app.life_reports import LifeInput
from backend.app.schemas import H5AppLoginInput, Input
from backend.app.storage import Storage
from backend.app.tarot_analytics import TAROT_ACTIONS, TAROT_BUTTONS, TAROT_PAGES
from backend.app.tarot_receipts import TarotReceiptAction, TarotReceiptLookup
from backend.app.tarot_readings import TAROT_REFUND_REVIEW, TAROT_REPLACEMENT_CONSENT, TAROT_REPLACEMENT_SAVED
from h5_admin.natal_line_stats import NatalLineFilters, query_natal_line
from h5_admin.tarot_stats import (
    JOURNEY_EVENTS, LIVE_GATEWAYS_SQL, OPENINGS, PRODUCT_OPENINGS, TarotDateFilters, TarotJourneyFilters, TarotProduct, journey_excel,
    paid_model_attempts, paid_report_alerts, query_journeys, query_mira,
)

COOKIE = "fate_admin"
ASSETS = Path(__file__).resolve().parent / "web"
logger = logging.getLogger(__name__)
FAILURES = "('unavailable','unconfigured','limited')"
VERIFIED_LIVE = "environment='live' AND status='paid'"
LINE_SENT_REPORTS = "preview IS NOT NULL AND line_sent_at >= %s"
LINE_PAGE_SIZE = 25
BEIJING = ZoneInfo("Asia/Shanghai")
VISIT_FUNNEL_START = datetime(2026, 11, 20, 17, 5, tzinfo=BEIJING)
# Report attribution comes from the snapshot stored at creation.
BASE = f"""WITH active_visits AS (
 SELECT * FROM landing_visits
 WHERE visited_at>=EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)::double precision-{VISIT_RETENTION_SECONDS}
), active_visitors AS (
 SELECT owner,visitor_number,region_code,first_visit_date FROM landing_visitors
 WHERE last_visited_at>=EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)::double precision-{VISIT_RETENTION_SECONDS}
), first_reports AS (
 SELECT DISTINCT ON (owner) id,created FROM life_reports ORDER BY owner,created,id
), reports AS (
 SELECT r.id,r.id report_id,r.created,r.preview_state,
 CASE WHEN r.full_state='pending' THEN 'queued' ELSE r.full_state END full_state,r.unlocked,r.lease_until,
 substr(r.owner,6,12) visitor,COALESCE(r.landing_visitor_number,n.visitor_number) visitor_number,
 COALESCE(r.input::jsonb #>> '{{profile,display_name}}','') name,
 COALESCE(r.input::jsonb #>> '{{profile,language}}','') language,
 COALESCE(r.input::jsonb ->> 'report_kind','life') report_kind,
 COALESCE(r.landing_source,'') source,COALESCE(r.landing_campaign,'') campaign,r.landing_region region_code,
 COALESCE(c.status,'untracked') case_status,
 CASE WHEN r.landing_source IS NULL THEN 'unattributed' WHEN r.landing_source='' THEN 'untagged' ELSE 'tagged' END attribution,
 CASE WHEN (r.preview_state='generating' OR r.full_state='generating') AND r.lease_until<EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) THEN 'stalled'
 WHEN r.preview_state IN {FAILURES} OR ((r.unlocked=1 OR r.line_confirmed_at IS NOT NULL) AND r.full_state IN {FAILURES}) THEN 'failed'
 WHEN r.preview_state='generating' OR r.full_state='generating' THEN 'generating'
 WHEN r.preview_state='queued' OR ((r.unlocked=1 OR r.line_confirmed_at IS NOT NULL) AND r.full_state IN ('queued','pending')) THEN 'queued'
 WHEN r.full_state='ready' THEN 'ready' WHEN r.preview_state='ready' THEN 'preview' ELSE 'pending' END status,
 CASE WHEN r.preview_state IN {FAILURES} THEN 'preview:'||r.preview_state
 WHEN r.full_state IN {FAILURES} THEN 'full:'||r.full_state
 WHEN (r.preview_state='generating' OR r.full_state='generating') AND r.lease_until<EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) THEN 'lease_expired'
 ELSE '' END code
 FROM life_reports r LEFT JOIN active_visitors n ON n.owner=r.owner LEFT JOIN admin_cases c ON c.report_id=r.id
), orders AS (
 SELECT p.reference id,p.report_id,COALESCE((p.sunlands_order::jsonb ->> 'createdAt')::double precision,r.created) created,
 r.name,r.visitor,r.visitor_number,p.landing_visit_id,
 COALESCE(p.landing_source,'') source,COALESCE(p.landing_campaign,'') campaign,p.landing_region region_code,
 CASE WHEN p.landing_source IS NULL THEN 'unattributed' WHEN p.landing_source='' THEN 'untagged' ELSE 'tagged' END attribution,
 r.source report_source,r.campaign report_campaign,r.region_code report_region_code,r.attribution report_attribution,
 r.case_status,p.amount,'THB' currency,
 p.sunlands_order_number order_number,
 CASE WHEN p.merchant='local_demo' THEN 'simulation'
 WHEN NOT starts_with(lower(p.merchant),'sunlands:') THEN 'sandbox'
 WHEN p.sunlands_gateway IN ({LIVE_GATEWAYS_SQL}) THEN 'live'
 WHEN p.sunlands_order::jsonb ->> 'gateway' IN ({LIVE_GATEWAYS_SQL}) THEN 'live'
 ELSE 'sandbox' END environment,
 CASE WHEN p.merchant='local_demo' THEN 'simulated'
 WHEN NOT starts_with(lower(p.merchant),'sunlands:') THEN CASE WHEN p.provider_order IS NOT NULL THEN 'sandbox_paid' ELSE 'pending' END
 WHEN p.sunlands_order::jsonb ->> 'paymentStatus'='PAID'
 AND p.provider_order=p.sunlands_gateway||'/'||p.sunlands_order_number THEN 'paid'
 WHEN p.sunlands_order::jsonb ->> 'paymentStatus'='PAID' THEN 'needs_review'
 WHEN p.sunlands_order::jsonb ->> 'paymentStatus'='EXPIRED' AND p.provider_order IS NULL THEN 'expired'
 WHEN p.sunlands_order::jsonb ->> 'checkRetry'='true'
 AND (p.sunlands_order::jsonb->>'createdAt')::double precision >= EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) - 259200
 THEN 'check_retrying'
 WHEN p.sunlands_order::jsonb ->> 'checkRetry'='true' THEN 'check_failed'
 WHEN p.sunlands_order::jsonb ->> 'paymentStatus'='CHECK_FAILED' THEN 'check_failed'
 WHEN p.sunlands_order::jsonb ->> 'state' IN ('ACCESS_DENIED','NOT_SENT') THEN 'create_failed'
 WHEN COALESCE(p.sunlands_order::jsonb ->> 'state','')<>'CREATED' THEN 'needs_review'
 WHEN p.sunlands_order::jsonb @> '{{"tarotPreparationOnly":true,"tarotWallet":null}}'::jsonb
 AND NOT (p.sunlands_order::jsonb ? 'checkoutStartedAt') THEN 'unpaid'
 ELSE 'pending' END status,
 CASE WHEN p.sunlands_order::jsonb ->> 'checkRetry'='true' THEN 'transport'
 ELSE COALESCE(p.sunlands_order::jsonb ->> 'failureStage',p.sunlands_order::jsonb ->> 'paymentStatus','') END code,
 (p.sunlands_order::jsonb ->> 'paidAt')::double precision paid_at
 FROM life_card_payments p JOIN reports r ON r.id=p.report_id
), calls AS (
 SELECT CAST(u.id AS TEXT) id,u.report_id,u.created,r.name,r.visitor_number,r.source,r.campaign,
 u.phase,u.stage,u.reading,u.provider,u.model,u.request_id,u.prompt_tokens,u.completion_tokens,
 u.cached_tokens,u.usage_received,u.duration_ms,
 CASE WHEN u.validated=1 THEN 'ready' ELSE 'failed' END status,
 CASE WHEN u.validated=0 THEN COALESCE(NULLIF(u.error_code,''),'historical_unknown') ELSE '' END code,
 r.status report_status,r.case_status,r.attribution
 FROM report_model_usage u JOIN reports r ON r.id=u.report_id
), page_stays AS NOT MATERIALIZED (
 SELECT visit_id,page_view_id,page,MAX(visible_ms) visible_ms FROM landing_visit_activity
 WHERE action<>'button_click'
 GROUP BY visit_id,page_view_id,page
), visits AS (
 SELECT v.id,v.visited_at created,substr(v.owner,6,12) visitor,v.source,v.campaign,v.region_code entry_region,
 v.device_type,n.visitor_number,n.region_code,n.first_visit_date,
 v.submitted_at,v.seen_at,links.reports,links.report_ids,form.action form_progress,
 v.last_page,v.last_action,v.last_activity_at,v.last_state,v.dropped_events,dwell.visible_ms,
 CASE WHEN v.seen_at IS NOT NULL THEN 'seen' WHEN v.submitted_at IS NOT NULL THEN 'submitted' ELSE 'visited' END status
 FROM active_visits v LEFT JOIN active_visitors n ON n.owner=v.owner
 LEFT JOIN LATERAL (
   SELECT a.action FROM landing_visit_activity a
   WHERE a.visit_id=v.id AND a.page='birth_form' AND a.kind='action' AND starts_with(a.action,'form_progress_')
   ORDER BY a.sequence DESC LIMIT 1
 ) form ON TRUE
 LEFT JOIN LATERAL (
   SELECT COUNT(*) reports,COALESCE(json_agg(l.report_id ORDER BY l.report_id),'[]'::json)::text report_ids
   FROM landing_visit_reports l JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner
   WHERE l.visit_id=v.id
 ) links ON TRUE
 LEFT JOIN LATERAL (
   SELECT SUM(t.visible_ms) visible_ms FROM page_stays t WHERE t.visit_id=v.id
 ) dwell ON TRUE
), issues AS (
 SELECT 'report:'||id id,report_id,created,name,source,campaign,'report' category,status,code,case_status,'' path,NULL::bigint http_status,NULL::bigint duration_ms,attribution,visitor_number,NULL::text visit_id
 FROM reports WHERE status IN ('failed','stalled')
 UNION ALL SELECT 'order:'||id,report_id,created,name,source,campaign,'payment',status,code,case_status,'',NULL,NULL,attribution,visitor_number,NULL FROM orders WHERE status IN ('check_failed','create_failed','needs_review')
 UNION ALL SELECT 'call:'||id,report_id,created,name,source,campaign,'model','failed',code,case_status,'',NULL,duration_ms,attribution,visitor_number,NULL FROM calls WHERE status='failed'
 UNION ALL SELECT 'request:'||f.id,r.id,f.created,COALESCE(r.name,''),COALESCE(v.source,r.source,''),COALESCE(v.campaign,r.campaign,''),
 'request','failed',f.code,COALESCE(r.case_status,''),f.method||' '||f.path,f.http_status,f.duration_ms,
 CASE WHEN v.id IS NOT NULL THEN CASE WHEN v.source='' THEN 'untagged' ELSE 'tagged' END ELSE COALESCE(r.attribution,'unattributed') END,
 COALESCE(n.visitor_number,r.visitor_number),v.id
 FROM h5_request_failures f LEFT JOIN reports r ON r.id=f.report_id
 LEFT JOIN active_visits v ON v.id=f.visit_id AND v.owner=f.owner
 LEFT JOIN active_visitors n ON n.owner=f.owner
 WHERE f.recovery_key IS NULL OR f.report_id IS NULL
 UNION ALL SELECT 'runtime:'||v.id||':'||a.sequence,NULL,a.received_at,'',v.source,v.campaign,
 'runtime','failed',a.action,'',a.page,NULL,NULL,CASE WHEN v.source='' THEN 'untagged' ELSE 'tagged' END,
 n.visitor_number,v.id
 FROM landing_visit_activity a JOIN active_visits v ON v.id=a.visit_id
 LEFT JOIN active_visitors n ON n.owner=v.owner
 WHERE a.kind='action' AND starts_with(a.action,'runtime_')
), audit AS (
 SELECT a.id,a.report_id,a.created,a.actor,a.action,a.status,a.code,a.note,'' source,'' campaign,
 r.visitor_number,r.id IS NOT NULL report_exists
 FROM admin_audit a LEFT JOIN reports r ON r.id=a.report_id
) """

SOURCES = [
    {"name": "塔罗访问统计", "table": "tarot_activity", "origin": "塔罗 H5 页面可见记录、操作事件和停留时长上报",
     "rule": "按服务器首次收到记录的时间筛选。每行人数按匿名浏览器去重，次数按每次进入或操作累计。"
             "同一次进入只累计前台可见时长，重复上报不累加。旧数据没有回填。"},
    {"name": "访问与渠道", "table": "landing_visits / landing_visitors / landing_visit_reports", "origin": "H5 资料填写页访问埋点及提交、查看预览事件",
     "rule": "进入填写页时开始上报。重新打开入口按本次链接标签记为新访问，刷新和返回恢复原访问。访客按匿名浏览器去重，首次日期按北京时间。访问记录保留最近 30 天，编号在 30 天未访问后过期。"},
    {"name": "H5 访问漏斗", "table": "landing_visits / landing_visit_activity", "origin": "欢迎页、资料填写页及报告按钮的 H5 事件",
     "rule": "仅统计同时带有来源和活动标签的投放访问。从欢迎页或填写页可见的访问开始，按北京时间的访问开始日期筛选，包含起止当天，最多保留 30 天。"
             "本漏斗统计起点为北京时间 2026 年 11 月 20 日 17:05。报告生成页按可见的打开记录计次，免费报告按页面记录的就绪事件计次。"
             "每一步的人数按匿名浏览器去重，人次按访问编号去重，次数按页面打开或按钮点击累计。"
             "进入 H5 按访问编号计次，填写页按同一次访问中的页面打开计次，生成报告和 LINE 按按钮事件计次。生成报告按钮包含表单校验未通过的点击。按钮埋点启用前的点击无法回溯。"
             "生成到 LINE 的转化按同一次访问中先点击生成、后点击 LINE 的人次计算。"
             "设备统计使用浏览器请求中的设备提示，按打开资料填写页的访问分组。手机包含可识别的平板，缺少设备信息的访问归为未识别。"},
    {"name": "广告转化", "table": "landing_visits / landing_visit_activity", "origin": "带来源和活动标签的 H5 访问及同一次访问的操作事件",
     "rule": "按访问开始时间筛选，最多保留最近 30 天。同一步按浏览器去重。新访问从填写页开始，历史欢迎页访问和按钮点击仍可回看。广告平台链接点击数尚未接入。"},
    {"name": "次日回访人数", "table": "landing_visits / landing_visit_activity", "origin": "新访问、打开页面或恢复前台的记录",
     "rule": "按北京时间自然日计算。同一浏览器连续两天有访问记录，第二天算回访。按回访日期筛选，范围内每个浏览器计一次。"
             "轨迹按发生时间归日，历史无轨迹使用访问记录时间。"},
    {"name": "最后页面与操作", "table": "landing_visits.last_page / last_action / last_activity_at / last_state", "origin": "H5 页面、操作及浏览器前后台/离开事件的最后一次成功上报",
     "rule": "时间为服务器收到最新事件的时间。前台表示上报时可见，不保证当前在线；切到后台不等于离开。离开事件不能区分关闭、刷新或跳转。外部收银台内部页面不可观测，支付结果以服务端核验为准。历史缺失显示未采集，隐私设置、断网或浏览器关闭可能造成漏报；不据此推断放弃或离开原因。"},
    {"name": "操作轨迹与停留", "table": "landing_visit_activity", "origin": "H5 原页面和操作埋点、可见状态变化及每 15 秒的时长检查点",
     "rule": "只累计前台可见时间，不等于阅读时间。每次进入页面按累计最大时长去重，再求和；补发不会重复计时。操作时间来自浏览器，接收时间来自服务器。保留 30 天，旧记录不回填；浏览器关闭可能缺最后一段。待发队列最多 500 条，溢出数量单独标记。"},
    {"name": "程序错误原因", "table": "landing_visit_activity / h5_request_failures / report_model_usage",
     "origin": "浏览器异常、Flutter 启动及框架错误、接口失败和模型调用失败",
     "rule": "前端按服务器收到事件的时间展示，同一次页面打开只上报同类异常的首次记录。仅上传预定义错误类别。服务端未捕获的异常只记录异常类型。历史缺少的原因无法回填。"},
    {"name": "填写进度与已提交资料", "table": "landing_visit_activity / landing_visit_reports / life_reports.input",
     "origin": "H5 表单必填校验的状态，以及服务器保存的关联报告",
     "rule": "填写进度取最近一次记录，包括未选资料、下一项需要填写的内容、已填完。表单上报只包含状态。"
             "访问轨迹详情从同一访客的关联报告读取已提交的出生资料。旧访问缺少进度时显示未采集。"},
    {"name": "报告与权限", "table": "life_reports", "origin": "现有报告创建与生成服务",
     "rule": "按报告创建时间筛选，展示当前状态。同一浏览器的相同输入可能复用报告。总览的去重人数按每位浏览器访客在现存报告中的首次创建时间统计。已解锁不等于实收，过期生成租约标记为中断待核查。"},
    {"name": "订单与到账", "table": "life_card_payments.sunlands_order / provider_order", "origin": "官方建单回执及服务端核验结果",
     "rule": "建单量按订单创建时间统计，历史缺少建单时间时使用报告创建时间。核验实收按服务端核验通过的时间统计，只计凭据与本单匹配的正式到账订单。历史缺少核验时间的已核验实收可在全部记录中查看。"},
    {"name": "建单来源", "table": "landing_visits → life_card_payments.landing_*", "origin": "建单请求关联的同一浏览器访问",
     "rule": "首次写入订单时保存本次访问编号、渠道、活动和投放地区。未取得有效访问时显示未归因。报告首次来源单独展示。"},
    {"name": "模型调用", "table": "report_model_usage", "origin": "原模型请求链的用量、校验结果和耗时",
     "rule": "仅展示关联 H5 报告的调用；失败的单次调用可能后来修复成功。历史未记录的原因和耗时显示未知。Token 来自上游返回，不估算金额；未返回用量不代表零消耗。"},
    {"name": "报告首次归因", "table": "landing_visitors → life_reports.landing_*", "origin": "创建报告时保存访客编号及该编号首次入站的渠道、活动和投放地区",
     "rule": "报告保留创建时所存的值。早期缺失的首次来源显示未归因，首次访问没有渠道标签的显示未标记。地区为链接提供的投放标签。"},
    {"name": "处理记录", "table": "admin_audit / admin_cases", "origin": "已登录管理员提交的业务操作和备注",
     "rule": "处理进度只是内部跟进状态，不修改订单支付状态或报告权限。所有操作记录管理员、时间、原因与结果。"},
    {"name": "LINE 联系与报告发放", "table": "landing_visit_activity / life_reports / admin_audit", "origin": "H5 添加好友按钮、二维码显示事件和客服确认",
     "rule": "按北京时间筛选报告的首次领取记录。系统收到领取入口操作时登记，缺记录时以客服首次确认时间补记。每份报告计一次，展示当前发放状态。"
             "总览和销售端的已登记发送量均按发送登记时间筛选。待发报告和待确认好友展示全部待办。"
             "领取入口操作按匿名浏览器去重。二维码展示和入口操作分别显示区间内收到的记录，以及其中在区间内发生的记录。发生时间取浏览器记录，最晚按服务器接收时间计算。最多保留 30 天。"},
    {"name": "接口失败", "table": "h5_request_failures", "origin": "现有 H5 API 请求边界中的非成功响应",
     "rule": "保留最近 30 天且最多 20000 条。同一设备的同一次提交被受理后，刷新恢复时产生的查询 404 从接口失败统计中排除。记录接口模板、HTTP 状态、错误码、耗时、匿名访客哈希和访问编号；按所有权核对关联。包含地点查询和报告创建前的失败；客户端网络或响应解析异常单独标注，不当作服务端 HTTP 失败。不保存请求体、手机号、访问密钥、IP 或查询参数。"},
]


VERIFIED_PAYMENT = """
    p.provider_order IS NOT NULL AND p.sunlands_order_number <> '' AND p.sunlands_gateway <> ''
    AND p.provider_order = p.sunlands_gateway || '/' || p.sunlands_order_number
    AND p.sunlands_order::jsonb->>'paymentStatus' = 'PAID'
"""
RECEIPT_MATCH = f"""
    FROM tarot_receipts t LEFT JOIN life_card_payments p ON p.tarot_receipt_hash=t.request_hash
    WHERE (t.claim_code=%s AND (NOT t.checkout_requested OR ({VERIFIED_PAYMENT}))) OR p.reference=%s
"""


class Login(Input):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


class Action(Input):
    request_id: UUID
    action: Literal["check_payment", "retry_report", "note"]
    note: str = Field(min_length=1, max_length=1000)
    case_status: Literal["open", "investigating", "resolved"] = "open"


class LineDeliveryAction(Input):
    action: Literal["confirm", "retry", "mark_sent"]


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


class H5Admin:
    def __init__(self, store, settings, reports, *, tarot_readings=None, tarot_payments=None):
        self.tarot_readings = tarot_readings
        self.tarot_store = tarot_readings.store if tarot_readings is not None else store
        self.tarot_payments = tarot_payments or getattr(reports, "card_payments", None)
        self.store, self.settings, self.reports = store, settings, reports
        line_database_url = settings.admin_tarot_line_database_url
        self.tarot_line_store = Storage(line_database_url) if line_database_url else None

        self.primary_site = settings.tarot_site or ("t59" if settings.tarot_web_copy else "t32")
        self.receipt_stores = {self.primary_site: self.tarot_store}
        for site, url in settings.admin_tarot_support_urls.items():
            self.receipt_stores[site] = Storage(url)

    def receipt_store(self, site):
        # Cross-site writes always require an explicit site, even if the code looks unique.
        if site is None and len(self.receipt_stores) == 1:
            return self.tarot_store
        store = self.receipt_stores.get(site)
        if store is None:
            raise HTTPException(422, "admin_tarot_site_required")
        if store is not self.tarot_store:
            try:
                store.verify_schema(tarot_only=True)
            except RuntimeError:
                raise HTTPException(503, "admin_tarot_support_unavailable") from None
        return store

    def find_receipt_site(self, code, actor):
        matches = []
        for site in self.receipt_stores:
            with self.receipt_store(site).connect() as db:
                if db.execute("SELECT 1 " + RECEIPT_MATCH, (code, code)).fetchone():
                    matches.append(site)
        if len(matches) == 1:
            return matches[0]
        with self.tarot_store.connect() as db:
            self.audit_tarot_receipt(db, actor, code, "tarot_receipt_lookup", "跨站查询塔罗订单或领取登记",
                                     found=False, ambiguous=bool(matches))
        if matches:
            raise HTTPException(409, "admin_tarot_receipt_ambiguous")
        raise HTTPException(404, "admin_tarot_receipt_not_found")

    def mira_source(self):
        url = self.settings.admin_tarot_mira_database_url
        if not url:
            return self.tarot_store
        if url in (self.settings.database_url, self.settings.tarot_database_url):
            raise HTTPException(503, "admin_tarot_site_unavailable")
        try:
            store = Storage(url)
        except (RuntimeError, ValueError, psycopg.Error):
            raise HTTPException(503, "admin_tarot_site_unavailable") from None
        if self.settings.app_env == "production" and store.database_name not in ("fatetarot", "fate_tarot_mira"):
            raise HTTPException(503, "admin_tarot_site_unavailable")
        return store

    def paid_tarot_source(self, product: TarotProduct | None):
        # The local wallet fixture shares a store. A missing live source must never fall back to the other site.
        if self.settings.tarot_local_payment_isolated or not product:
            return self.tarot_store, None
        if product == ("t59" if self.settings.tarot_web_copy else "t32"):
            return self.tarot_store, product
        if product != "t59":
            raise HTTPException(503, "admin_tarot_site_unavailable")
        url = self.settings.admin_tarot_t59_database_url
        if not url or url in (self.settings.database_url, self.settings.tarot_database_url):
            raise HTTPException(503, "admin_tarot_site_unavailable")
        try:
            store = Storage(url)
        except (RuntimeError, ValueError, psycopg.Error):
            raise HTTPException(503, "admin_tarot_site_unavailable") from None
        if self.settings.app_env == "production" and (
                store.database_name not in ("fatecard", "fate_tarot_t59") or store.database_name == self.tarot_store.database_name):
            raise HTTPException(503, "admin_tarot_site_unavailable")
        return store, "t59"

    def tarot_journeys(self, filters, *, visit=None, export=False):
        line_store = self.tarot_line_store if filters.mode == "line_friend" else None
        if filters.mode == "h5_payment":
            if self.settings.tarot_local_payment_isolated and not filters.product:
                filters = filters.model_copy(update={"product": "t59" if self.settings.tarot_web_copy else "t32"})
            store, database_product = self.paid_tarot_source(filters.product)
        else:
            store, database_product = line_store or self.tarot_store, None
        try:
            return query_journeys(store, filters, visit=visit, export=export, database_product=database_product,
                                  include_line_history=line_store is not None)
        except psycopg.Error:
            if database_product == "t59":
                raise HTTPException(503, "admin_tarot_site_unavailable") from None
            if line_store is None:
                raise
            logger.warning("LINE Tarot analytics database query failed")
            raise HTTPException(503, "admin_tarot_line_data_unavailable") from None

    def record_failure(self, request, status, duration_ms):
        route = request.scope.get("route")
        fallback = "/api/life-reports/{unrouted}" if request.url.path.startswith("/api/life-reports") else "/api/thai-locations" if request.url.path == "/api/thai-locations" else "/api/landing/{unrouted}"
        path = getattr(route, "path", fallback)
        code = str(getattr(request.state, "failure_code", "http_" + str(status)))[:160]
        if not re.fullmatch(r"[A-Za-z0-9_:.-]+", code):
            code = "http_" + str(status)
        report_id = request.path_params.get("report_id", "")[:128]
        key = request.headers.get("X-Report-Key", "")
        key_owner = owner_for(key) if re.fullmatch(r"[A-Za-z0-9_-]{32,128}", key) else None
        try:
            visit_id = str(UUID(request.headers.get("X-Visit-Id", ""))) if key_owner else None
        except ValueError:
            visit_id = None
        owner = key_owner if visit_id else None
        try:
            with self.store.connect() as db:
                db.execute("SET LOCAL lock_timeout = '100ms'")
                if report_id and not db.execute("SELECT 1 FROM life_reports WHERE id=%s AND owner=%s", (report_id, key_owner)).fetchone():
                    report_id = ""
                recovery_key = None
                if (request.method == "GET" and path == "/api/life-reports/submissions/{submission_id}"
                        and status == 404 and code == "life_submission_not_found" and key_owner):
                    submission_id = UUID(str(request.path_params["submission_id"]))
                    recovery_key = self.reports.lock_submission(db, key_owner, submission_id)
                    receipt = db.execute("SELECT report_id FROM life_report_submissions WHERE owner=%s AND submission_id=%s",
                                         (key_owner, submission_id)).fetchone()
                    report_id = receipt["report_id"] if receipt else None
                db.execute("""INSERT INTO h5_request_failures(created,method,path,http_status,code,duration_ms,report_id,owner,visit_id,recovery_key)
                              VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                           (time.time(), request.method, path, status, code, duration_ms, report_id, owner, visit_id, recovery_key))
                db.execute("DELETE FROM h5_request_failures WHERE created<%s", (time.time() - 30 * 86400,))
                db.execute("DELETE FROM h5_request_failures WHERE id IN (SELECT id FROM h5_request_failures ORDER BY created DESC OFFSET 20000)")
        except psycopg.Error:
            # Observability must never change the original business response.
            logger.warning("H5 request failure could not be recorded")

    @property
    def accounts(self):
        settings = self.settings
        accounts = {}
        if settings.admin_username and settings.admin_password_hash:
            accounts[settings.admin_username] = ("admin", settings.admin_password_hash)
        if (settings.report_support_username and settings.report_support_password_hash
                and settings.report_support_username != settings.admin_username):
            accounts[settings.report_support_username] = ("report_support", settings.report_support_password_hash)
        return accounts

    @staticmethod
    def credential(username, role, password_hash):
        if role == "admin":
            return digest(username + password_hash)
        return digest(json.dumps([role, username, password_hash]))

    def session(self, request: Request):
        accounts = self.accounts
        if not accounts:
            raise HTTPException(503, "admin_not_configured")
        token = request.cookies.get(COOKIE, "")
        with self.store.connect() as db:
            row = db.execute("SELECT * FROM admin_sessions WHERE hash=%s AND expires>%s",
                             (digest(token), time.time())).fetchone()
        account = accounts.get(row["actor"]) if row else None
        if not account or not hmac.compare_digest(row["credential"], self.credential(row["actor"], *account)):
            raise HTTPException(401, "admin_login_required")
        return {"username": row["actor"], "role": account[0], "expires": row["expires"], "csrf": digest("csrf:" + token)}

    @staticmethod
    def same_origin(request):
        origin = request.headers.get("origin")
        if request.headers.get("sec-fetch-site") == "cross-site" or (origin and
                (urlsplit(origin).scheme, urlsplit(origin).netloc) != (request.url.scheme, request.url.netloc)):
            raise HTTPException(403, "admin_origin_rejected")

    def write_session(self, request: Request):
        session = self.session(request)
        self.same_origin(request)
        if not hmac.compare_digest(request.headers.get("x-csrf-token", ""), session["csrf"]):
            raise HTTPException(403, "admin_csrf_required")
        return session

    def login(self, request, response, body):
        self.same_origin(request)
        if request.headers.get("x-admin-request") != "1":
            raise HTTPException(403, "admin_origin_rejected")
        accounts = self.accounts
        if not accounts:
            raise HTTPException(503, "admin_not_configured")
        network, now = digest(request.client.host if request.client else "unknown"), time.time()
        with self.store.connect() as db:
            db.execute("LOCK TABLE admin_login_attempts IN SHARE ROW EXCLUSIVE MODE")
            db.execute("DELETE FROM admin_login_attempts WHERE created<%s", (now - 900,))
            if db.execute("SELECT COUNT(*) AS count FROM admin_login_attempts WHERE network=%s", (network,)).fetchone()["count"] >= 5:
                raise HTTPException(429, "admin_login_limited")
            db.execute("INSERT INTO admin_login_attempts VALUES(%s,%s)", (network, now))
        account = accounts.get(body.username)
        role, password_hash = account or ("", DUMMY_PASSWORD_HASH)
        try:
            valid = password_matches(body.password, password_hash)
        except (ValueError, TypeError):
            valid = False
        if not (valid and account):
            raise HTTPException(401, "admin_invalid_credentials")
        token, expires = secrets.token_urlsafe(32), now + 8 * 3600
        with self.store.connect() as db:
            db.execute("DELETE FROM admin_login_attempts WHERE network=%s", (network,))
            db.execute("DELETE FROM admin_sessions WHERE expires<%s OR hash=%s", (now, digest(request.cookies.get(COOKIE, ""))))
            db.execute("INSERT INTO admin_sessions VALUES(%s,%s,%s,%s)",
                       (digest(token), body.username, expires, self.credential(body.username, role, password_hash)))
        response.set_cookie(COOKIE, token, max_age=8 * 3600, httponly=True, secure=self.settings.app_env == "production",
                            samesite="strict", path="/api/admin")
        return {"username": body.username, "role": role, "expires": expires, "csrf": digest("csrf:" + token)}

    def rows(self, sql, params=()):
        with self.store.connect() as db:
            return [dict(row) for row in db.execute(BASE + sql, params)]

    @staticmethod
    def cutoff(days):
        return time.time() - days * 86400 if days else 0

    def report_buttons(self, days, *, click_range=None):
        start, end = click_range if click_range else (self.cutoff(days), None)
        start = max(start, time.time() - VISIT_RETENTION_SECONDS)
        rows = self.rows("""
            SELECT a.button_id, COUNT(*) AS clicks, COUNT(DISTINCT v.owner) AS people
            FROM landing_visit_activity a JOIN active_visits v ON v.id=a.visit_id
            WHERE a.button_id IS NOT NULL AND a.kind='action'
              AND a.action IN ('button_click','click_line','copy_claim_code')
              AND LEAST(a.occurred_at,a.received_at)>=%s
              AND (%s::double precision IS NULL OR LEAST(a.occurred_at,a.received_at)<%s)
            GROUP BY a.button_id
        """, (start, end, end))
        counts = {row["button_id"]: row for row in rows}
        return {"items": [{**button, "clicks": counts.get(button["id"], {}).get("clicks", 0),
                           "people": counts.get(button["id"], {}).get("people", 0)} for button in ALL_ASTRO_BUTTONS]}

    def page_diagnostics(self, days):
        since = max(self.cutoff(days), time.time() - VISIT_RETENTION_SECONDS)
        pages = self.rows("""
            SELECT s.page,COUNT(*) entries,SUM(s.visible_ms) visible_ms,ROUND(AVG(s.visible_ms)) average_ms
            FROM page_stays s JOIN active_visits v ON v.id=s.visit_id
            WHERE v.visited_at>=%s GROUP BY s.page ORDER BY SUM(s.visible_ms) DESC,s.page
        """, (since,))
        errors = self.rows("""
            SELECT category,code,path,http_status,created,visit_id,visitor_number,report_id
            FROM issues WHERE category IN ('runtime','request','model') AND created>=%s
            ORDER BY created DESC,id DESC LIMIT 25
        """, (since,))
        for error in errors:
            if error["category"] == "request" and error["code"] in MESSAGES:
                error["description"] = MESSAGES[error["code"]][0]
        return {"pages": pages, "errors": errors}

    def tarot_activity(self, days, page=1, product: TarotProduct | None = None):
        if self.settings.tarot_local_payment_isolated and not product:
            product = "t59" if self.settings.tarot_web_copy else "t32"
        store, database_product = self.paid_tarot_source(product)
        try:
            return self._tarot_activity(store, days, page, product, database_product)
        except psycopg.Error:
            if database_product == "t59":
                raise HTTPException(503, "admin_tarot_site_unavailable") from None
            raise

    def _tarot_activity(self, store, days, page, product, database_product):
        since = self.cutoff(days)
        page_size = 50
        scope = "WITH scoped AS (SELECT * FROM tarot_activity WHERE recorded_at >= to_timestamp(%(since)s))"
        if product:
            scope = (OPENINGS if database_product else PRODUCT_OPENINGS) + """
                , scoped AS (
                    SELECT e.* FROM tarot_activity e
                    LEFT JOIN openings v ON v.id=e.session_id AND v.visitor_hash=e.visitor_hash
                    WHERE e.recorded_at >= to_timestamp(%(since)s)
                      AND (e.context->>'product'=%(product)s OR (e.context->>'product' IS NULL AND v.id IS NOT NULL))
                )
            """
        with store.connect() as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            result = db.execute(scope + """
                , totals AS (
                    SELECT event, COUNT(DISTINCT visitor_hash) AS people, COUNT(*) AS times,
                           SUM(visible_ms) AS total_ms, ROUND(AVG(visible_ms))::bigint AS average_ms
                    FROM scoped GROUP BY event
                ), paging AS (
                    SELECT GREATEST(1,(COALESCE(MAX(times),0)+%(size)s-1)/%(size)s) AS last_page,
                           COALESCE(MAX(times),0) AS total FROM totals WHERE event='visit'
                )
                SELECT total,last_page,LEAST(last_page,%(page)s) AS page,
                    (SELECT jsonb_object_agg(event,totals) FROM totals) AS events,
                    (SELECT jsonb_agg(item ORDER BY created DESC,id DESC) FROM (
                        SELECT id,device_type,EXTRACT(EPOCH FROM recorded_at)::double precision AS created
                        FROM scoped WHERE event='visit' ORDER BY recorded_at DESC,id DESC
                        LIMIT %(size)s OFFSET (LEAST(last_page,%(page)s)-1)*%(size)s
                    ) item) AS visits
                FROM paging
            """, {"since": since, "product": product, "size": page_size, "page": page,
                  "database_product": database_product, "mode": "h5_payment"}).fetchone()
        events = result["events"] or {}
        return {
            "pages": [events.get(page, {"event": page, "people": 0, "times": 0,
                                       "total_ms": None, "average_ms": None}) for page in TAROT_PAGES],
            "actions": [events.get(action, {"event": action, "people": 0, "times": 0})
                        for action in (*TAROT_ACTIONS, *JOURNEY_EVENTS)],
            "buttons": [{**button, **events.get(f"button:{button['id']}", {
                "event": f"button:{button['id']}", "people": 0, "times": 0,
            })} for button in TAROT_BUTTONS],
            "visits": {"items": result["visits"] or [], "total": result["total"],
                       "page": result["page"], "last_page": result["last_page"]},
        }

    def visit_funnel(self, days, *, ad_summary=False, visit_range=None, paid_only=False):
        start, end = visit_range if visit_range else (self.cutoff(days), None)
        if not ad_summary:
            start = max(start, VISIT_FUNNEL_START.timestamp())
        metrics = self.rows("""
            , funnel_visits AS (
                SELECT v.id, v.owner, v.device_type,
                    BOOL_OR(a.page='welcome' AND a.action='view' AND a.state='visible') AS welcome,
                    BOOL_OR(a.page='welcome' AND a.kind='action' AND a.action='click_welcome_start') AS welcome_click,
                    COUNT(DISTINCT a.page_view_id) FILTER (
                        WHERE a.page='birth_form' AND a.state='visible'
                          AND (a.action='view' OR (a.kind='state' AND a.action<>'leave_page'))
                    ) AS birth_form_views,
                    COUNT(*) FILTER (
                        WHERE a.page='birth_form' AND a.kind='action' AND a.action='click_generate_report'
                    ) AS generate_clicks,
                    COUNT(*) FILTER (WHERE a.page='preview_report' AND a.kind='action' AND a.action='click_line') AS line_clicks,
                    COUNT(DISTINCT a.page_view_id) FILTER (
                        WHERE a.page='generating_preview' AND a.state='visible'
                          AND (a.action='view' OR (a.kind='state' AND a.action<>'leave_page'))
                    ) AS generation_page_views,
                    COUNT(DISTINCT a.page_view_id) FILTER (
                        WHERE a.page='preview_report' AND a.state='visible' AND a.action='report_ready'
                    ) AS free_report_views,
                    MIN(a.sequence) FILTER (
                        WHERE a.page='birth_form' AND a.kind='action' AND a.action='click_generate_report'
                    ) AS first_generate_click,
                    MAX(a.sequence) FILTER (
                        WHERE a.page='preview_report' AND a.kind='action' AND a.action='click_line'
                    ) AS last_line_click
                FROM active_visits v JOIN landing_visit_activity a ON a.visit_id=v.id
                WHERE v.visited_at>=%s AND (%s::double precision IS NULL OR v.visited_at<%s)
                  AND v.source<>'' AND v.campaign<>''
                  AND (NOT %s OR (lower(v.source) IN ('fb','ig','facebook','instagram')
                                  AND v.campaign ~ '^[1-9][0-9]*$'))
                  AND a.kind IN ('action','state')
                  AND (a.action IN ('view','click_welcome_start','click_generate_report','report_ready','click_line')
                       OR (a.page IN ('birth_form','generating_preview') AND a.kind='state'
                           AND a.state='visible' AND a.action<>'leave_page'))
                GROUP BY v.id,v.owner,v.device_type
            ), device_counts AS (
                SELECT COALESCE(device_type,'unknown') AS device,
                    COUNT(DISTINCT owner) AS people, COUNT(*) AS visits, SUM(birth_form_views)::bigint AS events
                FROM funnel_visits WHERE birth_form_views > 0 AND NOT %s
                GROUP BY COALESCE(device_type,'unknown')
            )
            -- Missing arrival telemetry must not discard independently observed later events.
            -- Arrival counts still require an actual welcome/form view; clicks do not backfill them.
            SELECT COUNT(*) FILTER (WHERE welcome OR birth_form_views > 0) AS entry_visits,
                COUNT(DISTINCT owner) FILTER (WHERE welcome OR birth_form_views > 0) AS entry_people,
                COUNT(*) FILTER (WHERE welcome) AS welcome_visits,
                COUNT(DISTINCT owner) FILTER (WHERE welcome) AS welcome_people,
                COUNT(DISTINCT owner) FILTER (WHERE welcome AND welcome_click) AS welcome_click_people,
                COUNT(DISTINCT owner) FILTER (WHERE birth_form_views > 0) AS birth_form_people,
                COUNT(*) FILTER (WHERE birth_form_views > 0) AS birth_form_visits,
                COALESCE(SUM(birth_form_views), 0)::bigint AS birth_form_views,
                COUNT(DISTINCT owner) FILTER (WHERE generate_clicks > 0) AS generate_click_people,
                COUNT(*) FILTER (WHERE generate_clicks > 0) AS generate_click_visits,
                COALESCE(SUM(generate_clicks), 0)::bigint AS generate_clicks,
                COUNT(DISTINCT owner) FILTER (WHERE line_clicks > 0) AS line_click_people,
                COUNT(*) FILTER (WHERE line_clicks > 0) AS line_click_visits,
                COALESCE(SUM(line_clicks), 0)::bigint AS line_clicks,
                jsonb_build_object(
                    'generation_page', jsonb_build_object(
                        'people', COUNT(DISTINCT owner) FILTER (WHERE generation_page_views > 0),
                        'visits', COUNT(*) FILTER (WHERE generation_page_views > 0),
                        'events', COALESCE(SUM(generation_page_views), 0)::bigint
                    ),
                    'free_report', jsonb_build_object(
                        'people', COUNT(DISTINCT owner) FILTER (WHERE free_report_views > 0),
                        'visits', COUNT(*) FILTER (WHERE free_report_views > 0),
                        'events', COALESCE(SUM(free_report_views), 0)::bigint
                    ),
                    'line_after_generate_visits', COUNT(*) FILTER (WHERE first_generate_click < last_line_click)
                ) AS report_flow,
                (SELECT COALESCE(jsonb_object_agg(device, to_jsonb(device_counts) - 'device'), '{}'::jsonb)
                 FROM device_counts) AS devices
            FROM funnel_visits
        """, (start, end, end, paid_only, ad_summary))[0]
        if ad_summary:
            del metrics["birth_form_views"], metrics["generate_clicks"], metrics["line_clicks"]
            del metrics["birth_form_visits"], metrics["generate_click_visits"], metrics["line_click_visits"]
            del metrics["devices"], metrics["report_flow"]
        else:
            del metrics["welcome_click_people"]
        return metrics

    def line_contacts(self, days, report_id, delivery, page, report_range=None):
        since = self.cutoff(days)
        unconfirmed = "line_confirmed_at IS NULL"
        pending = "line_confirmed_at IS NOT NULL AND line_sent_at IS NULL"
        filters = {
            "unconfirmed": (f"preview IS NOT NULL AND line_contact_at IS NOT NULL AND {unconfirmed}",
                            "line_contact_at DESC", ()),
            "pending": (f"preview IS NOT NULL AND {pending}", "line_confirmed_at", ()),
            "sent": (LINE_SENT_REPORTS, "line_sent_at DESC", (since,)),
        }
        match, order, params = filters[delivery]
        if re.fullmatch(r"[1-9][0-9]{4}", report_id):
            match, params = "preview IS NOT NULL AND claim_code=%s", (int(report_id),)
        elif report_id:
            match, params = "preview IS NOT NULL AND id=%s", (report_id,)
        retention = time.time() - VISIT_RETENTION_SECONDS
        activity_since = max(retention, since)
        with self.store.connect() as db:
            # The count and page must see the same records while agents mark reports sent.
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            total = db.execute(f"SELECT COUNT(*) AS total FROM life_reports WHERE {match}", params).fetchone()["total"]
            items = db.execute(f"""
                SELECT id, claim_code::text AS claim_code, line_contact_at, line_confirmed_at, line_sent_at, full_state
                FROM life_reports WHERE {match}
                ORDER BY {order}, id LIMIT %s OFFSET %s
            """, (*params, LINE_PAGE_SIZE, (page - 1) * LINE_PAGE_SIZE)).fetchall()
            metrics = db.execute(f"""
                SELECT COUNT(*) FILTER (WHERE a.action='line_qr_shown') AS qr_popups,
                       COUNT(DISTINCT v.owner) FILTER (WHERE a.action IN ('open_line_contact','click_line')) AS click_visitors,
                       COUNT(*) FILTER (WHERE a.action='line_qr_shown' AND a.occurred_at >= %s) AS occurred_popups,
                       COUNT(DISTINCT v.owner) FILTER (WHERE a.action IN ('open_line_contact','click_line')
                                                      AND a.occurred_at >= %s) AS occurred_visitors,
                       (SELECT COUNT(*) FROM life_reports WHERE {LINE_SENT_REPORTS}) AS line_sent
                FROM landing_visit_activity a JOIN landing_visits v ON v.id=a.visit_id
                WHERE v.visited_at >= %s AND a.received_at >= %s
                  AND a.page='preview_report' AND a.kind='action'
                  AND a.action IN ('open_line_contact','click_line','line_qr_shown')
            """, (activity_since, activity_since, since, retention, activity_since)).fetchone()
            occurred = {"qr_popups": metrics.pop("occurred_popups"), "click_visitors": metrics.pop("occurred_visitors")}
            last_page = max(1, (total + LINE_PAGE_SIZE - 1) // LINE_PAGE_SIZE)
            result = {"items": items, "total": total, "last_page": last_page, "has_more": page < last_page, "metrics": metrics}
            result["activity_by_occurrence"] = occurred
            if report_range is not None:
                count_columns = f"""
                    COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE {unconfirmed}) AS unconfirmed,
                    COUNT(*) FILTER (WHERE {pending}) AS pending,
                    COUNT(*) FILTER (WHERE line_sent_at IS NOT NULL) AS sent
                """
                # A visitor with an earlier contact outside the range is not new in this range.
                for row in db.execute(f"""
                    WITH reports_in_range AS (
                        SELECT id, owner, line_contact_at, line_confirmed_at, line_sent_at
                        FROM life_reports
                        WHERE preview IS NOT NULL AND line_contact_at >= %s AND line_contact_at < %s
                    ), first_in_range AS (
                        SELECT DISTINCT ON (owner) owner, line_confirmed_at, line_sent_at
                        FROM reports_in_range
                        ORDER BY owner, line_contact_at, id
                    ), first_contacts AS (
                        SELECT visitor.line_confirmed_at, visitor.line_sent_at
                        FROM first_in_range visitor
                        WHERE NOT EXISTS (
                            SELECT 1 FROM life_reports earlier
                            WHERE earlier.owner=visitor.owner AND earlier.preview IS NOT NULL
                              AND earlier.line_contact_at < %s
                        )
                    )
                    SELECT 'report_counts' AS series, {count_columns} FROM reports_in_range
                    UNION ALL
                    SELECT 'first_contact_visitor_counts' AS series, {count_columns} FROM first_contacts
                """, (*report_range, report_range[0])):
                    series = row.pop("series")
                    result[series] = row
        return result

    def lookup_expired_h5_code(self, code, actor):
        with self.store.connect() as db:
            db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,20261123))", (actor,))
            now = time.time()
            recent = db.execute(
                "SELECT COUNT(*) AS count FROM admin_audit WHERE action='h5_code_lookup' AND actor=%s AND created>%s",
                (actor, now - 60),
            ).fetchone()["count"]
            if recent >= 30:
                raise HTTPException(429, "too_many_requests")
            match = self.store.expired_h5_login_code(db, code, now)
            result = None
            if match:
                result = db.execute("""
                    SELECT accounts.user_id, visitors.visitor_number,
                           source.claim_code::text AS issued_claim_code, to_jsonb(latest) AS latest_report
                    FROM (VALUES (%s::text,%s::text)) AS link(owner,report_id)
                    LEFT JOIN h5_app_accounts accounts ON accounts.owner=link.owner
                    LEFT JOIN landing_visitors visitors ON visitors.owner=link.owner
                    LEFT JOIN life_reports source ON source.id=link.report_id AND source.owner=link.owner
                    LEFT JOIN LATERAL (
                        SELECT id,claim_code::text AS claim_code,created,preview_state,full_state
                        FROM life_reports WHERE owner=link.owner ORDER BY created DESC,id DESC LIMIT 1
                    ) latest ON TRUE
                """, (match["owner"], match["report_id"])).fetchone()
            latest = result["latest_report"] if result else None
            # Audit the operator and report without recording the submitted login code.
            db.execute(
                """INSERT INTO admin_audit(id,report_id,created,actor,action,status,note)
                   VALUES(%s,%s,%s,%s,'h5_code_lookup',%s,%s)""",
                (str(uuid4()), latest["id"] if latest else "", now, actor,
                 "succeeded" if match else "failed", "回查已过期的 App 登录码"),
            )
        return result

    @staticmethod
    def audit_tarot_receipt(db, actor, code, action, note, found=True, *, ambiguous=False):
        failure = "admin_tarot_receipt_ambiguous" if ambiguous else "admin_tarot_receipt_not_found"
        db.execute(
            """INSERT INTO admin_audit(id,report_id,created,actor,action,status,code,note)
               VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",
            (str(uuid4()), code if found else "", time.time(), actor, action,
             "succeeded" if found else "failed", "" if found else failure, note),
        )

    def lookup_tarot_receipt(self, code, actor, *, store=None):
        store = store or self.tarot_store
        with store.connect() as db:
            row = db.execute(
                """
                SELECT t.request_hash, t.staged_draft_hash, t.claim_code, t.report_id, t.question, t.topic, t.spread_id, t.language, t.cards,
                       t.created_at, t.accepted_at, t.sent_at, t.paid_reading, p.reference AS order_reference,
                       p.sunlands_order_number, p.sunlands_pay_number, p.sunlands_order,
                       p.provider_order, p.sunlands_gateway, p.amount AS order_amount
                """ + RECEIPT_MATCH,
                (code, code),
            ).fetchone()
            self.audit_tarot_receipt(db, actor, code, "tarot_receipt_lookup", "查询塔罗订单或领取登记", found=row is not None)
        if row:
            request_hash = row.pop("request_hash")
            staged_hash = row.pop("staged_draft_hash")
            reference = row.pop("order_reference")
            verified = self.tarot_payments.verified_sunlands_order(row)
            row.pop("sunlands_gateway")
            group_order = row.pop("sunlands_order_number")
            pay_number = row.pop("sunlands_pay_number")
            order_record = row.pop("sunlands_order")
            provider_order = row.pop("provider_order")
            amount = row.pop("order_amount")
            if reference:
                state = "paid" if verified else "review" if provider_order else self.tarot_payments.tarot_order_state({
                    "sunlands_order": order_record, "sunlands_order_number": group_order, "sunlands_pay_number": pay_number,
                })
                if state in {"creating", "prepared"}:
                    state = "pending"
                if state == "paid" and row["paid_reading"] is None:
                    state = "paid_waiting_report"
                payment = {"reference": reference, "sunlands_order_number": group_order, "amount": amount, "state": state}
                if verified and self.tarot_readings:
                    with store.connect() as db:
                        resolution = self.tarot_readings.report_review_action(db, row["claim_code"])
                        reason = None
                        formal = None
                        if state == "paid_waiting_report" and not staged_hash:
                            formal = self.tarot_readings.formal_for_receipt(request_hash, db=db)
                            reason = self.tarot_readings.formal_review_reason(formal)
                    if resolution == TAROT_REPLACEMENT_CONSENT and reason in ("tarot_frozen_conflict", "tarot_frozen_review"):
                        resolution = None
                    if resolution:
                        payment["report_resolution"] = {
                            TAROT_REPLACEMENT_CONSENT: "replacement_pending", TAROT_REFUND_REVIEW: "refund_review",
                            TAROT_REPLACEMENT_SAVED: "replacement",
                        }[resolution]
                    elif reason:
                        payment["report_resolution"] = "manual_review"
                        payment["report_error"] = reason
                        with store.connect() as db:
                            payment["frozen_review_requested"] = self.frozen_review_requested(db, row["claim_code"])
                        payment["can_resume_frozen"] = (self.tarot_readings.can_resume_frozen(formal)
                                                        and not payment["frozen_review_requested"])
                    if "report_resolution" in payment:
                        payment["claim_code"] = row["claim_code"]
                details = json.loads(order_record)
                if exception := details.get("tarotPaymentReview"):
                    payment["settlement_review"] = self.receipt(exception)
                if state == "review":
                    checks = details.get("paymentChecks", [])
                    last_check = checks[-1] if checks else {}
                    payment["review"] = self.receipt({
                        "createdAt": details.get("createdAt"), "failureStage": details.get("failureStage"),
                        "errorType": details.get("errorType"), "gatewayRequestId": details.get("gatewayRequestId"),
                        "checkedAt": last_check.get("checkedAt"), "errorCode": last_check.get("errorCode"),
                    })
                if state != "paid":
                    return {"payment": payment}
                row["payment"] = payment
        return row

    async def recheck_tarot_receipt(self, reference, actor):
        if not re.fullmatch(r"[0-9]{12}", reference):
            raise HTTPException(422, "invalid_order_reference")
        with self.tarot_store.connect() as db:
            order = db.execute("SELECT * FROM life_card_payments WHERE reference=%s AND tarot_receipt_hash IS NOT NULL",
                               (reference,)).fetchone()
            self.audit_tarot_receipt(db, actor, reference, "tarot_payment_check", "客服请求核查塔罗订单", found=order is not None)
        if not order:
            return None
        if not self.tarot_payments.order_only:
            raise HTTPException(409, "admin_tarot_payment_check_unavailable")
        try:
            await self.tarot_payments.recheck_tarot_order(order, source="admin")
        except HTTPException as error:
            result = self.lookup_tarot_receipt(reference, actor)
            if result:
                result["check_error"] = error.detail
            return result
        return self.lookup_tarot_receipt(reference, actor)

    def update_tarot_receipt(self, body, actor):
        store = self.receipt_store(body.site)
        if body.action in ("replacement_consent", "refund_review", "resume_frozen", "frozen_review"):
            return self.record_tarot_review(body, actor, store)
        with store.connect() as db:
            row = db.execute(
                f"""SELECT t.accepted_at, t.sent_at FROM tarot_receipts t WHERE t.claim_code=%s
                   AND (NOT t.checkout_requested OR (t.paid_reading IS NOT NULL AND EXISTS (
                       SELECT 1 FROM life_card_payments p WHERE p.tarot_receipt_hash=t.request_hash AND ({VERIFIED_PAYMENT})
                   ))) FOR UPDATE""", (body.code,),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "admin_tarot_receipt_not_found")
            if body.action == "mark_sent" and row["accepted_at"] is None:
                raise HTTPException(409, "admin_tarot_receipt_not_accepted")
            field, note = (
                ("accepted_at", "客服已在 LINE 收到塔罗编号")
                if body.action == "accept" else ("sent_at", "客服已在 LINE 手工发送塔罗报告")
            )
            if row[field] is None:
                row[field] = max(time.time(), row["accepted_at"] or 0)
                db.execute(f"UPDATE tarot_receipts SET {field}=%s WHERE claim_code=%s", (row[field], body.code))
                self.audit_tarot_receipt(db, actor, body.code, f"tarot_receipt_{body.action}", note)
        return row

    def record_tarot_review(self, body, actor, store):
        note = body.note.strip()
        if body.action != "resume_frozen" and not note:
            raise HTTPException(422, "admin_tarot_review_note_required")
        action = TAROT_REPLACEMENT_CONSENT if body.action == "replacement_consent" else TAROT_REFUND_REVIEW
        with store.connect() as db:
            order = db.execute("""
                SELECT p.*,t.report_id AS tarot_report_id,t.staged_draft_hash,t.paid_reading
                FROM tarot_receipts t JOIN life_card_payments p ON p.tarot_receipt_hash=t.request_hash
                WHERE t.claim_code=%s AND t.checkout_requested FOR UPDATE OF t
            """, (body.code,)).fetchone()
            if not order or not self.tarot_payments.verified_sunlands_order(order):
                raise HTTPException(404, "admin_tarot_receipt_not_found")
            current = self.tarot_readings.report_review_action(db, body.code)
            if body.action in ("resume_frozen", "frozen_review"):
                formal = self.tarot_readings.formal_for_receipt(order["tarot_receipt_hash"], db=db)
                reason = self.tarot_readings.formal_review_reason(formal)
                if order["paid_reading"] is not None or not reason:
                    return {"report_resolution": body.action}
                if (current not in (None, TAROT_REPLACEMENT_CONSENT) or order["staged_draft_hash"] is not None
                        or reason not in ("tarot_frozen_conflict", "tarot_frozen_review")):
                    raise HTTPException(409, "admin_tarot_review_unavailable")
                review_requested = self.frozen_review_requested(db, body.code)
                if body.action == "frozen_review":
                    if not review_requested:
                        self.audit_tarot_receipt(db, actor, body.code, "tarot_frozen_review_requested", note)
                else:
                    if review_requested or not self.tarot_readings.can_resume_frozen(formal):
                        raise HTTPException(409, "admin_tarot_review_unavailable")
                    key = (order["tarot_report_id"], formal["input_hash"])
                    if self.tarot_readings.resume_frozen_receipt(db, key, order["tarot_receipt_hash"], "tarot:" + order["network"]):
                        self.audit_tarot_receipt(db, actor, body.code, "tarot_frozen_resumed", "保留已展示正文并继续生成")
                return {"report_resolution": body.action}
            if current != action:
                if current or order["paid_reading"] is not None or order["staged_draft_hash"] is not None:
                    raise HTTPException(409, "admin_tarot_review_unavailable")
                formal = self.tarot_readings.formal_for_receipt(order["tarot_receipt_hash"], db=db)
                reason = self.tarot_readings.formal_review_reason(formal)
                if not reason or (body.action == "replacement_consent" and reason != "tarot_report_source_missing"):
                    raise HTTPException(409, "admin_tarot_review_unavailable")
                self.audit_tarot_receipt(db, actor, body.code, action, note)
        return {"report_resolution": body.action}

    @staticmethod
    def frozen_review_requested(db, code):
        return db.execute("""
            SELECT 1 FROM admin_audit WHERE report_id=%s AND action='tarot_frozen_review_requested' AND status='succeeded' LIMIT 1
        """, (code,)).fetchone() is not None

    def line_contact_report(self, report_id):
        with self.store.connect() as db:
            row = db.execute("""
                SELECT * FROM life_reports WHERE id=%s AND preview IS NOT NULL
                AND line_confirmed_at IS NOT NULL AND full_state='ready'
            """, (report_id,)).fetchone()
        if not row:
            raise HTTPException(404, "admin_delivery_report_unavailable")
        return self.reports.public(row, line_delivery=True)

    async def line_delivery_action(self, report_id, action, actor):
        with self.store.connect() as db:
            row = db.execute("SELECT * FROM life_reports WHERE id=%s AND preview IS NOT NULL FOR UPDATE",
                             (report_id,)).fetchone()
            if not row:
                raise HTTPException(404, "life_report_not_found")
            confirmed = row["line_confirmed_at"] is not None
            state = row["full_state"]
            now = time.time()
            if action == "mark_sent":
                if not confirmed or state != "ready":
                    raise HTTPException(409, "admin_delivery_report_unavailable")
                if row["line_sent_at"] is not None:
                    return {"full_state": state}
                db.execute("UPDATE life_reports SET line_sent_at=%s WHERE id=%s", (now, report_id))
                note = "客服已在 LINE 发送完整报告"
            else:
                if action == "confirm":
                    if confirmed:
                        return {"full_state": state}
                    if self.reports.h5_line_checkout and not self.reports.card_payments.verified_sunlands_order(
                            self.reports.card_payments.order_for(report_id)):
                        raise HTTPException(409, "admin_delivery_payment_required")
                    # Manual claims may arrive without an H5 contact event.
                    db.execute(
                        "UPDATE life_reports SET line_contact_at=COALESCE(line_contact_at, %s), "
                        "line_confirmed_at=%s WHERE id=%s", (now, now, report_id),
                    )
                    note = "客服按报告编号确认已添加 LINE 好友"
                else:
                    if not confirmed or row["line_sent_at"] is not None:
                        raise HTTPException(409, "admin_delivery_not_pending")
                    if state in ("queued", "pending", "generating", "ready"):
                        return {"full_state": state}
                    note = "重试生成待发送的 LINE 报告"
                state = self.reports.queue_full_generation(db, row, row["preview_network"] or row["owner"])
            db.execute("INSERT INTO admin_audit(id,report_id,created,actor,action,status,code,note) "
                       "VALUES(%s,%s,%s,%s,%s,'succeeded',%s,%s)",
                       (str(uuid4()), report_id, now, actor, "line_" + action, "queued" if state == "pending" else state, note))
        if action != "mark_sent":
            self.reports.wake_dispatcher()
        return {"full_state": state}

    def overview(self, days):
        since = self.cutoff(days)
        metrics = self.rows("""SELECT COUNT(*) visits,COUNT(DISTINCT owner) visitors,
                               COUNT(submitted_at) submitted,COUNT(seen_at) seen
                               FROM active_visits WHERE visited_at>=%s""", (since,))[0]
        # Use the original start time when the first upload of a visit is delayed.
        metrics["next_day_return_visitors"] = self.rows("""
            , observed_visits AS (
                SELECT v.owner,LEAST(v.visited_at, (
                    SELECT MIN(a.occurred_at) FROM landing_visit_activity a
                    WHERE a.visit_id=v.id AND a.kind<>'dwell'
                )) AS observed_at
                FROM active_visits v
                UNION ALL
                SELECT v.owner,LEAST(a.occurred_at,a.received_at) AS observed_at
                FROM active_visits v JOIN landing_visit_activity a ON a.visit_id=v.id
                WHERE a.state='visible' AND (
                    (a.kind='action' AND a.action IN ('view','enter_form'))
                    OR (a.kind='state' AND a.action<>'leave_page')
                )
            ), visit_days AS (
                SELECT DISTINCT owner,(to_timestamp(observed_at) AT TIME ZONE 'Asia/Shanghai')::date AS visit_day
                FROM observed_visits
                WHERE observed_at BETWEEN EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)::double precision-%s
                    AND EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)::double precision
            )
            SELECT COUNT(DISTINCT returned.owner) AS value
            FROM visit_days returned JOIN visit_days prior
                ON prior.owner=returned.owner AND prior.visit_day=returned.visit_day-1
            WHERE %s=0 OR returned.visit_day>(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date-%s
        """, (VISIT_RETENTION_SECONDS, days, days))[0]["value"]
        metrics.update(self.rows(
            f"SELECT COUNT(*) paid,COALESCE(SUM(amount),0) revenue FROM orders "
            f"WHERE {VERIFIED_LIVE} AND (%s=0 OR paid_at>=%s)",
            (days, since),
        )[0])
        # The count and its detail list apply the range after finding each visitor's first report.
        metrics.update(self.rows("""
            SELECT (SELECT COUNT(*) FROM life_reports WHERE created >= %s) AS reports,
                   (SELECT COUNT(*) FROM first_reports WHERE created >= %s) AS first_report_creators
        """, (since, since))[0])
        for name, sql in {
            "line_sent": f"SELECT COUNT(*) value FROM life_reports WHERE {LINE_SENT_REPORTS}",
            "report_failures": "SELECT COUNT(*) value FROM reports WHERE created>=%s AND status IN ('failed','stalled')",
            "unlocked": "SELECT COUNT(*) value FROM reports WHERE created>=%s AND unlocked=1",
            "orders": "SELECT COUNT(*) value FROM orders WHERE created>=%s",
            "order_issues": "SELECT COUNT(*) value FROM orders WHERE created>=%s AND status IN ('check_failed','create_failed','needs_review')",
            "calls": "SELECT COUNT(*) value FROM calls WHERE created>=%s",
            "failed_calls": "SELECT COUNT(*) value FROM calls WHERE created>=%s AND status='failed'",
            "missing_usage": "SELECT COUNT(*) value FROM calls WHERE created>=%s AND usage_received=0",
            "tokens": "SELECT COALESCE(SUM(prompt_tokens+completion_tokens),0) value FROM calls WHERE created>=%s",
        }.items():
            metrics[name] = self.rows(sql, (since,))[0]["value"]
        channels = self.rows("SELECT source,campaign,COUNT(*) visits,COUNT(DISTINCT owner) visitors,"
                             "COUNT(submitted_at) submitted,COUNT(seen_at) seen FROM active_visits WHERE visited_at>=%s "
                             "GROUP BY source,campaign ORDER BY visitors DESC,visits DESC,source,campaign LIMIT 20", (since,))
        trend = self.rows("SELECT to_char(to_timestamp(created) AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day,COUNT(*) reports,"
                          "COUNT(*) FILTER (WHERE status IN ('failed','stalled')) failed "
                          "FROM reports WHERE created>=%s GROUP BY day ORDER BY day", (max(since, time.time() - 30 * 86400),))
        return {"metrics": metrics, "channels": channels, "trend": trend, "generated_at": time.time(),
                "environment": self.settings.app_env, "database": self.store.database_name, "timezone": "Asia/Shanghai"}

    def records(self, kind, days, q, status, source, page, page_size,
                category="", case_status="", time_basis="created", report_scope="all", *, exclude_tarot_audit=False):
        columns = {
            "reports": "id,name,visitor_number,visitor,code", "orders": "id,report_id,visitor_number,name,order_number,code,landing_visit_id",
            "visits": "id,visitor,visitor_number,campaign", "calls": "id,report_id,visitor_number,request_id,code,model,reading",
            "issues": "id,report_id,visitor_number,visit_id,name,code,category,path", "audit": "id,report_id,visitor_number,actor,note,action,code",
        }
        if kind not in columns:
            raise HTTPException(404, "admin_category_not_found")
        since = self.cutoff(days)
        verified = kind == "orders" and time_basis == "verified"
        time_column = "paid_at" if verified else "created"
        time_filter = f"{VERIFIED_LIVE} AND (%s=0 OR paid_at>=%s)" if verified else "created>=%s"
        if kind == "reports" and report_scope == "first":
            time_filter += " AND id IN (SELECT id FROM first_reports)"
        time_params = [days, since] if verified else [since]
        where, params = [time_filter], [*time_params]
        if exclude_tarot_audit and kind == "audit":
            where.append("NOT starts_with(action,'tarot_')")
        if category and kind == "issues":
            where.append("category=%s")
            params.append(category)
        if case_status and kind in ("reports", "orders", "calls", "issues"):
            where.append("case_status=%s")
            params.append(case_status)
        if q:
            where.append("(" + " OR ".join(f"{col} ILIKE %s" for col in columns[kind].split(",")) + ")")
            params.extend(["%" + q + "%"] * len(columns[kind].split(",")))
        if source:
            where.append("source=%s")
            params.append("" if source == "__untagged" else source)
        clause = " AND ".join(where)
        with self.store.connect() as db:
            # Keep the page and its counts on the same snapshot while reports are added or deleted.
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            facets = db.execute(BASE + f"SELECT status,COUNT(*) count FROM {kind} WHERE {clause} GROUP BY status",
                                params).fetchall()
            if status:
                clause += " AND status=%s"
                params.append(status)
            total = db.execute(BASE + f"SELECT COUNT(*) total FROM {kind} WHERE {clause}", params).fetchone()["total"]
            items = db.execute(BASE + f"SELECT * FROM {kind} WHERE {clause} "
                               f"ORDER BY {time_column} DESC NULLS LAST,id DESC LIMIT %s OFFSET %s",
                               [*params, page_size, (page - 1) * page_size]).fetchall()
            sources = db.execute(BASE + f"SELECT DISTINCT source FROM {kind} WHERE {time_filter} ORDER BY source",
                                 time_params).fetchall() if kind != "audit" else []
        return {"items": items, "total": total, "page": page, "page_size": page_size,
                "facets": facets, "source_options": [row["source"] for row in sources]}

    def visit_detail(self, visit_id, page, *, include_button_ids=True):
        visits = self.rows("SELECT * FROM visits WHERE id=%s", (visit_id,))
        if not visits:
            raise HTTPException(404, "landing_visit_not_found")
        with self.store.connect() as db:
            button_id = "button_id" if include_button_ids else "NULL AS button_id"
            events = db.execute(f"SELECT sequence,page,action,state,kind,occurred_at,received_at,visible_ms,{button_id} "
                                "FROM landing_visit_activity WHERE visit_id=%s AND kind<>'dwell' "
                                "ORDER BY sequence LIMIT 50 OFFSET %s", (visit_id, (page - 1) * 50)).fetchall()
            total = db.execute("SELECT COUNT(*) count FROM landing_visit_activity WHERE visit_id=%s AND kind<>'dwell'", (visit_id,)).fetchone()["count"]
            pages = db.execute(BASE + """SELECT page,SUM(visible_ms) visible_ms,COUNT(*) entries FROM page_stays
                WHERE visit_id=%s GROUP BY page ORDER BY page""", (visit_id,)).fetchall()
            profiles = db.execute("""
                SELECT r.id report_id,r.input::jsonb #>> '{profile,birth_date}' birth_date,
                       r.input::jsonb #>> '{profile,birth_time}' birth_time,
                       (r.input::jsonb #> '{profile,birth_time}')='null'::jsonb birth_time_unknown,
                       r.input::jsonb #>> '{profile,birthplace}' birthplace
                FROM landing_visit_reports l JOIN landing_visits v ON v.id=l.visit_id
                JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner
                WHERE v.id=%s ORDER BY r.created DESC,r.id LIMIT 50
            """, (visit_id,)).fetchall()
        return {"visit": visits[0], "events": [dict(row) for row in events], "pages": [dict(row) for row in pages],
                "total": total, "page": page, "page_size": 50,
                "submitted_profiles": [dict(row) for row in profiles],
                "failures": self.rows("SELECT * FROM issues WHERE category IN ('runtime','request') AND visit_id=%s ORDER BY created DESC,id DESC LIMIT 100", (visit_id,))}

    def report(self, report_id):
        with self.store.connect() as db:
            row = db.execute("SELECT * FROM life_reports WHERE id=%s", (report_id,)).fetchone()
        if not row:
            raise HTTPException(404, "life_report_not_found")
        return dict(row)

    @staticmethod
    def report_editions(row, chapters):
        editions = ["preview"] if row["preview"] else []
        if row["unlocked"] and row["full_state"] == "ready" and (chapters or row["plan"]):
            editions.append("full")
        return editions

    def report_content(self, report_id, edition):
        row = self.report(report_id)
        try:
            if edition not in self.report_editions(row, json.loads(row["chapters"])):
                raise HTTPException(409, "admin_report_content_unavailable")
            if edition == "preview":
                row.update(unlocked=0, chapters="{}", plan=None, full_state="not_started",
                           generation_progress="{}")
            return self.reports.public(row, line_delivery=edition == "full")
        except (KeyError, TypeError, ValueError):
            raise HTTPException(422, "admin_report_content_invalid") from None

    def receipt(self, raw):
        allowed = {"state", "gateway", "endpoint", "createdAt", "updatedAt", "paidAt", "checkoutStartedAt", "paymentStatus", "orderNumber", "payNumber",
                   "itemNo", "productNo", "currency", "httpStatus", "elapsedMs", "failureStage", "errorType", "errorCode",
                   "validationErrors", "responseSummary", "responseHash", "gatewayRequestId", "attemptCount", "attemptStartedAt",
                   "status", "checkedAt", "source", "attempts", "paymentChecks", "associationConflict",
                   "checkRetry", "retryable", "queryErrors", "beforeSendRetry",
                   "code", "bankOrderNumbers", "reportedPaidAmount"}
        result = {key: value for key, value in raw.items() if key in allowed}
        for key in ("attempts", "paymentChecks"):
            if key in result:
                result[key] = [self.receipt(row) for row in result[key] if isinstance(row, dict)]
        secrets_to_hide = [self.settings.sunlands_app_secret, self.settings.payso_test_api_key, self.settings.payso_test_secret_key,
                           self.settings.roxy_api_key, *(config.key for config in self.settings.providers.values())]
        def redact(value):
            if isinstance(value, dict):
                return {key: redact(item) for key, item in value.items()}
            if isinstance(value, list):
                return [redact(item) for item in value]
            if isinstance(value, str):
                for secret in secrets_to_hide:
                    if secret:
                        value = value.replace(secret, "[redacted]")
            return value
        return redact(result)

    def detail(self, report_id):
        row = self.report(report_id)
        chapters = list(json.loads(row["chapters"]))
        summaries = self.rows("SELECT * FROM reports WHERE id=%s", (report_id,))
        if not summaries:
            raise HTTPException(404, "life_report_not_found")
        with self.store.connect() as db:
            payment = db.execute("SELECT * FROM life_card_payments WHERE report_id=%s", (report_id,)).fetchone()
            case = db.execute("SELECT * FROM admin_cases WHERE report_id=%s", (report_id,)).fetchone()
        return {"report": summaries[0],
                "input": json.loads(row["input"]), "progress": json.loads(row["generation_progress"]),
                "completed_chapters": chapters, "has_plan": bool(row["plan"]),
                "content_editions": self.report_editions(row, chapters),
                "payment": self.rows("SELECT * FROM orders WHERE report_id=%s", (report_id,)),
                "receipt": self.receipt(json.loads(payment["sunlands_order"])) if payment else {},
                "calls": self.rows("SELECT * FROM calls WHERE report_id=%s ORDER BY created DESC LIMIT 100", (report_id,)),
                "audit": self.rows("SELECT * FROM audit WHERE report_id=%s ORDER BY created DESC LIMIT 100", (report_id,)),
                "case": dict(case) if case else {"status": "untracked", "note": ""}}

    async def action(self, report_id, body, actor):
        row = self.report(report_id)
        identifier = str(body.request_id)
        with self.store.connect() as db:
            audit = db.execute("INSERT INTO admin_audit(id,report_id,created,actor,action,status,note) "
                               "VALUES(%s,%s,%s,%s,%s,'running',%s) ON CONFLICT(id) DO NOTHING",
                               (identifier, report_id, time.time(), actor, body.action, body.note))
            if not audit.rowcount:
                raise HTTPException(409, "admin_action_duplicate")
        status, code = "failed", "admin_action_failed"
        try:
            if body.action == "note":
                with self.store.connect() as db:
                    db.execute("INSERT INTO admin_cases VALUES(%s,%s,%s,%s,%s) ON CONFLICT(report_id) DO UPDATE SET "
                               "status=excluded.status,updated=excluded.updated,actor=excluded.actor,note=excluded.note",
                               (report_id, body.case_status, time.time(), actor, body.note))
                code = body.case_status
            elif body.action == "check_payment":
                order = self.reports.card_payments.order_for(report_id)
                if not order or not order["merchant"].startswith("sunlands:"):
                    raise HTTPException(409, "admin_no_verifiable_order")
                paid = await self.reports.confirm_card_order(order, row["owner"])
                code = "payment_verified" if paid else "payment_pending"
                if not paid:
                    current = self.reports.card_payments.order_for(report_id)
                    if current and json.loads(current["sunlands_order"]).get("paymentStatus") == "EXPIRED":
                        code = "life_order_expired"
            else:
                if not row["preview"]:
                    await self.reports.start_preview_generation(row, LifeInput.model_validate_json(row["input"]), row["owner"], "admin:" + actor)
                else:
                    # Never call the development free-unlock path from administrator actions.
                    if not row["unlocked"]:
                        raise HTTPException(402, "life_payment_required")
                    if row["full_state"] == "ready":
                        raise HTTPException(409, "admin_report_already_ready")
                    await self.reports.start_full_generation(report_id, row["owner"], "admin:" + actor)
                current = self.report(report_id)
                code = (current["full_state"] if current["preview"] else current["preview_state"])
                if current["preview"] and code == "pending":
                    code = "queued"
                if code not in ("queued", "generating", "ready"):
                    raise HTTPException(409, "admin_retry_" + code)
            status = "succeeded"
            return {"ok": True, "code": code}
        except HTTPException as error:
            code = str(error.detail)
            raise
        except Exception as error:
            code = "admin_action_" + type(error).__name__
            logger.exception("Administrator action failed: %s", body.action)
            raise HTTPException(503, "admin_action_failed") from None
        finally:
            with self.store.connect() as db:
                db.execute("UPDATE admin_audit SET status=%s,code=%s WHERE id=%s", (status, code, identifier))


def admin_router(service, natal=None, *, natal_host=""):
    router = APIRouter(prefix="/api/admin", tags=["H5 administration"])

    def session_projects(request, current):
        projects = {}
        if natal is not None:
            projects["natal_project"] = request.url.hostname == natal_host
        if service.settings.admin_zx_host:
            projects["zx_project"] = request.url.hostname == service.settings.admin_zx_host
        return {**current, **projects, "receipt_sites": list(service.receipt_stores)}

    @router.post("/login")
    def login(body: Login, request: Request, response: Response):
        return session_projects(request, service.login(request, response, body))

    @router.get("/session")
    def session(request: Request, current=Depends(service.session)):
        return session_projects(request, current)

    @router.post("/logout")
    def logout(request: Request, response: Response, current=Depends(service.write_session)):
        with service.store.connect() as db:
            db.execute("DELETE FROM admin_sessions WHERE hash=%s", (digest(request.cookies.get(COOKIE, "")),))
        response.delete_cookie(COOKIE, path="/api/admin", secure=service.settings.app_env == "production", httponly=True, samesite="strict")
        return {"ok": True}

    router.include_router(admin_data_router(service, service))
    if natal is not None:
        router.include_router(admin_data_router(natal, service, natal_host=natal_host))
    return router


def admin_data_router(service, auth, *, natal_host=None):
    is_natal = natal_host is not None

    def require_natal_host(request: Request):
        if request.url.hostname != natal_host:
            raise HTTPException(404, "admin_project_unavailable")

    router = APIRouter(prefix="/natal" if is_natal else "",
                       dependencies=[Depends(require_natal_host)] if is_natal else [])

    def only_admin(current=Depends(auth.session)):
        if current["role"] != "admin":
            raise HTTPException(403, "admin_permission_denied")

    @router.get("/overview")
    def overview(days: int = Query(30, ge=0, le=365), current=Depends(only_admin)):
        return service.overview(days)

    def calendar_range(start_date, end_date):
        if start_date is None and end_date is None:
            return None
        if start_date is None or end_date is None or not start_date <= end_date <= datetime.now(BEIJING).date():
            raise HTTPException(422, "admin_visit_range_invalid")
        midnight = datetime.min.time()
        start = datetime.combine(start_date, midnight, BEIJING).timestamp()
        end = datetime.combine(end_date + timedelta(days=1), midnight, BEIJING).timestamp()
        return start, end

    @router.get("/visit-funnel")
    def visit_funnel(days: int = Query(30, ge=0, le=365), start_date: date | None = None,
                     end_date: date | None = None, current=Depends(only_admin)):
        return service.visit_funnel(days, visit_range=calendar_range(start_date, end_date), paid_only=is_natal)

    def report_buttons(days: int = Query(30, ge=0, le=365), start_date: date | None = None,
                       end_date: date | None = None, current=Depends(only_admin)):
        return service.report_buttons(days, click_range=calendar_range(start_date, end_date))

    def natal_line_friends(filters: Annotated[NatalLineFilters, Query()], current=Depends(only_admin)):
        start, end = filters.start_date, filters.end_date
        if start is None and end is None:
            end = datetime.now(BEIJING).date()
            start = end - timedelta(days=6)
        date_range = calendar_range(start, end)
        if (end - start).days > 365:
            raise HTTPException(422, "admin_visit_range_invalid")
        return query_natal_line(service.store, filters, date_range)

    @router.get("/page-diagnostics")
    def page_diagnostics(days: int = Query(30, ge=0, le=365), current=Depends(only_admin)):
        return service.page_diagnostics(days)

    def tarot_activity(days: int = Query(30, ge=0, le=365), page: int = Query(1, ge=1),
                       product: TarotProduct | None = None, current=Depends(only_admin)):
        return service.tarot_activity(days, page, product)

    def tarot_journeys(filters: Annotated[TarotJourneyFilters, Query()], current=Depends(only_admin)):
        return service.tarot_journeys(filters)

    def tarot_mira(filters: Annotated[TarotDateFilters, Query()], current=Depends(only_admin)):
        store = service.mira_source()
        try:
            return {**query_mira(store, filters), "data_source": "local" if store is service.tarot_store else "standalone"}
        except psycopg.Error:
            raise HTTPException(503, "admin_tarot_site_unavailable") from None

    def tarot_report_alerts(site: Literal["t32", "t59", "mira"], current=Depends(only_admin)):
        source, product = (service.mira_source(), None) if site == "mira" else service.paid_tarot_source(site)
        try:
            return {"orders": paid_report_alerts(source, site, product)}
        except psycopg.Error:
            raise HTTPException(503, "admin_tarot_site_unavailable") from None

    def export_tarot_journeys(filters: Annotated[TarotJourneyFilters, Query()], current=Depends(only_admin)):
        rows = service.tarot_journeys(filters, export=True)
        suffix = "-" + filters.product if filters.product else ""
        return Response(journey_excel(rows, filters.mode),
                        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="tarot-{filters.mode}{suffix}.xlsx"',
                                 "Cache-Control": "no-store"})

    def tarot_journey(visit: UUID, filters: Annotated[TarotJourneyFilters, Query()], current=Depends(only_admin)):
        return service.tarot_journeys(filters, visit=visit)

    @router.get("/ad-funnel")
    def ad_funnel(days: int = Query(30, ge=0, le=365), current=Depends(only_admin)):
        return service.visit_funnel(days, ad_summary=True, paid_only=is_natal)

    @router.get("/sources")
    def sources(current=Depends(only_admin)):
        return {"items": SOURCES}

    @router.get("/records/{kind}")
    def records(kind: str, days: int = Query(30, ge=0, le=365), q: str = Query("", max_length=100),
                status: str = Query("", max_length=40), source: str = Query("", max_length=64),
                category: str = Query("", max_length=20), case_status: str = Query("", max_length=20),
                time_basis: Literal["created", "verified"] = "created",
                report_scope: Literal["all", "first"] = "all",
                page: int = Query(1, ge=1, le=10000), page_size: int = Query(25, ge=1, le=100), current=Depends(only_admin)):
        return service.records(kind, days, q, status, source, page, page_size, category, case_status,
                               time_basis, report_scope, exclude_tarot_audit=is_natal)

    @router.get("/reports/{report_id}")
    def detail(report_id: str, current=Depends(only_admin)):
        return service.detail(report_id)

    @router.get("/reports/{report_id}/content")
    def report_content(report_id: str, edition: Literal["preview", "full"], current=Depends(only_admin)):
        return service.report_content(report_id, edition)

    @router.get("/visits/{visit_id}")
    def visit_detail(visit_id: str, page: int = Query(1, ge=1, le=10000), current=Depends(only_admin)):
        return service.visit_detail(visit_id, page, include_button_ids=not is_natal)

    @router.post("/reports/{report_id}/actions", dependencies=[Depends(only_admin)])
    async def action(report_id: str, body: Action, current=Depends(auth.write_session)):
        if is_natal and body.action == "check_payment":
            raise HTTPException(409, "admin_no_verifiable_order")
        return await service.action(report_id, body, current["username"])

    @router.get("/line-contacts")
    def line_contacts(days: int = Query(30, ge=0, le=365), report_id: str = Query("", max_length=128),
                      delivery: Literal["unconfirmed", "pending", "sent"] = "pending",
                      page: int = Query(1, ge=1, le=10000),
                      contact_start: int | None = Query(None, ge=0, le=253402300799),
                      contact_end: int | None = Query(None, ge=0, le=253402300799),
                      current=Depends(auth.session)):
        report_range = None
        if contact_start is not None or contact_end is not None:
            if contact_start is None or contact_end is None or contact_start >= contact_end:
                raise HTTPException(422, "admin_line_range_invalid")
            report_range = (contact_start, contact_end)
        return service.line_contacts(days, report_id, delivery, page, report_range)

    @router.post("/line-contacts/{report_id}/actions")
    async def line_delivery_action(report_id: str, body: LineDeliveryAction, current=Depends(auth.write_session)):
        return await service.line_delivery_action(report_id, body.action, current["username"])

    @router.post("/line-contacts/{report_id}/report")
    def line_contact_report(report_id: str, current=Depends(auth.write_session)):
        return service.line_contact_report(report_id)

    @router.post("/line-contacts/app-code-lookup")
    def lookup_expired_h5_code(body: H5AppLoginInput, current=Depends(auth.write_session)):
        result = service.lookup_expired_h5_code(body.code, current["username"])
        if result is None:
            raise HTTPException(404, "admin_expired_code_not_found")
        return result

    def receipt_details(store, site, result, role):
        if result is None:
            raise HTTPException(404, "admin_tarot_receipt_not_found")
        result["site"] = site
        result["can_check_payment"] = store is service.tarot_store and service.tarot_payments.order_only
        payment = result.get("payment")
        if role == "admin" and payment and payment["state"] in ("paid", "paid_waiting_report"):
            with store.connect() as db:
                linked = db.execute("""
                    SELECT t.report_id FROM tarot_receipts t
                    JOIN life_card_payments p ON p.tarot_receipt_hash=t.request_hash
                    WHERE p.reference=%s AND p.provider_order IS NOT NULL
                """, (payment["reference"],)).fetchone()
                if linked:
                    payment["report_id"] = linked["report_id"]
                    payment["attempts"] = paid_model_attempts(db, [linked["report_id"]])
        return result

    async def lookup_tarot_receipt(body: TarotReceiptLookup, current=Depends(auth.write_session)):
        actor = current["username"]
        site = body.site
        if site is None and not body.check_payment and len(service.receipt_stores) > 1:
            site = await run_in_threadpool(service.find_receipt_site, body.code, actor)
        store = await run_in_threadpool(service.receipt_store, site)
        if body.check_payment:
            # A support connection never grants access to a different site's merchant account.
            if store is not service.tarot_store:
                raise HTTPException(409, "admin_tarot_payment_check_unavailable")
            result = await service.recheck_tarot_receipt(body.code, actor)
        else:
            result = await run_in_threadpool(service.lookup_tarot_receipt, body.code, actor, store=store)
        return await run_in_threadpool(receipt_details, store, site or service.primary_site, result, current["role"])

    def update_tarot_receipt(body: TarotReceiptAction, current=Depends(auth.write_session)):
        return service.update_tarot_receipt(body, current["username"])

    if is_natal:
        router.add_api_route("/line-friends", natal_line_friends, methods=["GET"])
    else:
        router.add_api_route("/report-buttons", report_buttons, methods=["GET"])
        router.add_api_route("/tarot-activity", tarot_activity, methods=["GET"])
        router.add_api_route("/tarot-mira", tarot_mira, methods=["GET"])
        router.add_api_route("/tarot-report-alerts", tarot_report_alerts, methods=["GET"])
        router.add_api_route("/tarot-journeys", tarot_journeys, methods=["GET"])
        router.add_api_route("/tarot-journeys/export", export_tarot_journeys, methods=["GET"])
        router.add_api_route("/tarot-journeys/{visit}", tarot_journey, methods=["GET"])
        router.add_api_route("/line-contacts/tarot-lookup", lookup_tarot_receipt, methods=["POST"])
        router.add_api_route("/line-contacts/tarot-status", update_tarot_receipt, methods=["POST"])
    return router


def admin_page_router():
    router = APIRouter()

    @router.get("/admin", include_in_schema=False)
    @router.get("/admin/", include_in_schema=False)
    def page():
        return FileResponse(ASSETS / "index.html")

    @router.get("/admin/{asset}", include_in_schema=False)
    def asset(asset: str):
        if asset not in {"admin.js", "admin.css"}:
            raise HTTPException(404)
        return FileResponse(ASSETS / asset)

    return router
