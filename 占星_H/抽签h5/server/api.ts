import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { isIP } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { lots, topics, type Topic } from '../src/fortune';
import { actions, pages, orderIdPattern, trueMoneyMethod, type Activity } from '../src/payment';
import { isLanguage, questionLimit, reportPath } from '../src/report';
import { Orders, dbFile } from './orders';
import { Checkout } from './checkout';
import { CheckoutPool } from './checkoutPool';
import { DeliveryQueue } from './report';
import { productionErrors } from './production';
import type { interpret } from './interpret';
import { deviceType, PaymentError, requirePayment, Sunlands, walletUrl } from './sunlands';

const notifyPath = '/api/life-reports/payment/sunlands/notify';
const visitsPath = '/api/landing/visits';
const keyPattern = /^[a-f0-9]{64}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function content(req: IncomingMessage, limit: number) {
  requirePayment(Number(req.headers['content-length'] || 0) <= limit, 'too_large', 413);
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    text += chunk;
    requirePayment(text.length <= limit, 'too_large', 413);
  }
  return text;
}

function formFields(text: string) {
  const result: Record<string,string> = Object.create(null);
  const params = new URLSearchParams(text);
  requirePayment(params.size <= 32, 'invalid_form', 400);
  for (const [key, value] of params) {
    requirePayment(!Object.hasOwn(result, key), 'invalid_form', 400);
    result[key] = value;
  }
  return result;
}

const tag = (value: unknown) => typeof value === 'string' && /^[\p{L}\p{M}\p{N}_.~-]{1,64}$/u.test(value) ? value : '';
const platformTag = (value: unknown) => typeof value === 'string' &&
  /^(?:ios|android|web|(?:instagram|facebook)(?:\.(?:ios|android|other))?)$/.test(value) ? value : '';

function record(orders: Orders, events: Activity[]) {
  requirePayment(Array.isArray(events) && events.length <= 20, 'invalid_activity', 400);
  const save = orders.db.prepare('INSERT OR IGNORE INTO activities VALUES(?,?,?,?,?,?,?,?,?,?)');
  const now = Date.now();
  for (const event of events) {
    if (!event || typeof event.id !== 'string' || typeof event.visit !== 'string' ||
      !orderIdPattern.test(event.id) || !orderIdPattern.test(event.visit) ||
      !actions.includes(event.action) || !pages.includes(event.page) || !Number.isSafeInteger(event.timestamp)) continue;
    const orderId = typeof event.order === 'string' && orderIdPattern.test(event.order) ? event.order : null;
    const platform = platformTag(event.platform);
    const source = tag(event.source);
    const added = save.run(event.id, event.visit, event.page, event.action, orderId,
      event.timestamp, now, platform, source, tag(event.campaign));
    // Only older, already open clients need a late snapshot. Never replace a saved attribution.
    if (added.changes && orderId && event.action === 'preview_ready' && platform) {
      orders.db.prepare(`UPDATE orders SET entry_source=coalesce(entry_source,?),entry_platform=coalesce(entry_platform,?),
        draw_platform=?,attributed_at=coalesce(nullif(attributed_at,0),?)
        WHERE id=? AND visit=? AND coalesce(draw_platform,'')='' AND created_at>=?`)
        .run(source, platform, platform, now, orderId, event.visit, now - 86400000);
    }
  }
}

export function createApi(env: Record<string,string>, options: {
  localOrigin?: string; database?: string; generate?: typeof interpret; send?: typeof fetch; trustedProxy?: boolean;
} = {}) {
  const mode = env.PAYMENT_MODE;
  if (mode === 'live' || env.APP_ENV === 'production' || env.SUNLANDS_PAYMENT_REQUIRED === 'true') {
    const errors = productionErrors(env);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  requirePayment(mode === 'live' || mode === 'test', 'invalid_PAYMENT_MODE');
  const pool = mode === 'live' && !options.send && options.trustedProxy ? new CheckoutPool() : undefined;
  const gateway = new Sunlands(mode, env, options.send, options.localOrigin, pool);
  const orders = new Orders(options.database || dbFile(gateway.scope), mode);
  const delivery = new DeliveryQueue(orders, env, options.generate);
  const checkout = new Checkout(orders, gateway, delivery);
  const limits = new Map<string, { expiry: number; count: number }>();
  function limit(key: string, max: number) {
    const now = Date.now();
    const current = limits.get(key);
    const bucket = current && current.expiry > now ? current : { expiry: now + 60000, count: 0 };
    requirePayment(++bucket.count <= max, 'busy', 429);
    limits.set(key, bucket);
  }
  let lastCleanup = Date.now();
  const worker = setInterval(() => {
    if (Date.now() - lastCleanup >= 86400000) {
      orders.purgeActivity();
      lastCleanup = Date.now();
    }
    for (const [key, bucket] of limits) if (bucket.expiry < Date.now()) limits.delete(key);
    checkout.recover();
  }, 15000);
  worker.unref();
  delivery.pump();

  async function handler(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url || '').split('?')[0];
    const notify = path === notifyPath;
    const json = (data: unknown, status = 200) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (path === '/api/health' && req.method === 'GET') return json({
        ok: true, mode, method: trueMoneyMethod, currency: 'THB', amount: gateway.amount,
        returnOrigin: gateway.origin, notify: !!env.SUNLANDS_MERCHANT_NOTIFY_URI,
      });
      requirePayment(req.method === 'POST', 'method', 405);
      const { host, origin, cookie } = req.headers;
      const peer = req.socket.remoteAddress ?? '';
      const forwarded = String(req.headers['x-real-ip'] || '');
      const ip = options.trustedProxy && peer === '127.0.0.1' && isIP(forwarded) ? forwarded : peer;
      const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
      if (notify) {
        requirePayment(env.SUNLANDS_MERCHANT_NOTIFY_URI, 'unavailable', 404);
        requirePayment(type === 'application/x-www-form-urlencoded', 'invalid_form', 415);
        await checkout.notify(formFields(await content(req, 8192)));
        return json({ code: 1, msg: 'success' });
      }
      requirePayment(!origin || origin === 'http://' + host || origin === 'https://' + host, 'origin', 403);
      if (gateway.origin) requirePayment(origin === gateway.origin && host === new URL(gateway.origin).host, 'origin', 403);
      requirePayment(type === 'application/json', 'expected_json', 415);
      limit('api:' + ip, 300);
      const body = JSON.parse(await content(req, path === visitsPath ? 24576 : 4096));
      requirePayment(body && typeof body === 'object' && !Array.isArray(body), 'invalid', 400);
      const tracking = req.headers.dnt !== '1' && req.headers['sec-gpc'] !== '1';
      if (path === visitsPath) {
        if (tracking) record(orders, body.events);
        return json({ ok: true });
      }

      const id = body.id;
      requirePayment(typeof id === 'string' && orderIdPattern.test(id), 'invalid_order', 400);
      const cookieKey = /(?:^|;\s*)lot_owner=([a-f0-9]{64})(?:;|$)/.exec(cookie || '')?.[1];
      const headerKey = String(req.headers['x-report-key'] || '');
      const keys = [cookieKey || '', headerKey].filter(k => keyPattern.test(k));
      const device = deviceType(req.headers['user-agent'], String(req.headers['sec-ch-ua-platform'] || ''));
      if (path === '/api/orders/prepare') {
        limit('draw:' + ip, 40);
        requirePayment(typeof body.topic === 'string' && Object.hasOwn(topics, body.topic) &&
          isLanguage(body.language) && lots.some(lot => lot.number === body.number), 'invalid_draw', 400);
        const key = keys[0] || randomBytes(32).toString('hex');
        const visit = tracking && typeof body.visit === 'string' && orderIdPattern.test(body.visit) ? body.visit : '';
        const entryPlatform = platformTag(body.attribution?.entryPlatform);
        const drawPlatform = platformTag(body.attribution?.drawPlatform);
        const legacy = visit && !entryPlatform ? orders.db.prepare(
          'SELECT source,platform FROM activities WHERE visit=? ORDER BY received_at,rowid LIMIT 1').get(visit) : undefined;
        const attribution = entryPlatform && drawPlatform ? {source: tag(body.attribution.source), entryPlatform, drawPlatform}
          : legacy ? {source: tag(legacy.source), entryPlatform: platformTag(legacy.platform), drawPlatform: ''} : undefined;
        const order = orders.prepare(id, digest(key), visit,
          { number: body.number, topic: body.topic as Topic, language: body.language }, gateway.amount, attribution);
        res.setHeader('Set-Cookie', 'lot_owner=' + key + '; HttpOnly; Path=/api; SameSite=Lax; Max-Age=2592000' +
          (origin?.startsWith('https://') ? '; Secure' : ''));
        void checkout.prepare(order, device).catch(() => { /* Start rechecks the saved reservation. */ });
        return json(orders.view(order));
      }

      const order = orders.owned(id, keys.map(digest));
      if (path === reportPath) {
        requirePayment(body.language === undefined || isLanguage(body.language), 'invalid_language', 400);
        if (body.language && body.language !== order.language) {
          return delivery.translate(order, body.language, res);
        }
        return delivery.stream(order, body.retry === true, res);
      }
      if (path === '/api/orders/check') {
        // A return offer needs a fresh, successful inquiry for an actual wallet attempt.
        const fromWallet = body.walletReturn === true && order.status === 'pending' &&
          order.remote === 'ready' && (!!order.wallet_started || order.closed !== '[]');
        const current = await checkout.check(order, fromWallet);
        const view = orders.view(current);
        // A silent launch uses the existing poll, without bypassing verification or its rate limit.
        const noLeave = body.walletNotOpened === true && current.remote === 'ready' &&
          current.wallet && current.wallet_started && current.checked_at && current.verified_at &&
          !current.check_failed_at && current.verified_at >= current.checked_at &&
          current.checked_at >= current.wallet_started && Date.now() - current.verified_at < 3000;
        if ((fromWallet || noLeave) && current.status === 'pending') view.walletUnpaid = true;
        // Restore the existing wallet only for the owner. Checking never starts a new payment.
        if (current.status === 'pending' && current.wallet && body.resumeWallet === true) {
          view.redirect_url = walletUrl(current.wallet);
        }
        return json(view);
      }
      if (path === '/api/orders/start') {
        // Older open tabs omit both fields and still use the same fixed channel.
        requirePayment((body.method === undefined && body.checkout === undefined) ||
          (body.method === trueMoneyMethod && body.checkout === 'pay'), 'method_unavailable', 400);
        requirePayment(typeof body.question === 'string' && body.question.length <= questionLimit &&
          body.number === order.number && body.amount === order.amount, 'different_draw', 400);
        if (order.status === 'paid') return json(orders.view(order));
        requirePayment(delivery.configured(), 'service_unavailable', 503);
        limit('start:' + ip, 15);
        requirePayment(body.language === undefined || isLanguage(body.language), 'invalid_language', 400);
        const pending = orders.start(order, body.question.trim(), body.language);
        const target = await checkout.start(pending, device);
        const view = orders.view(orders.get(id));
        if (view.status !== 'paid') {
          requirePayment(target, 'check_first');
          view.redirect_url = target;
        }
        return json(view);
      }
      throw new PaymentError('not_found', 404);
    } catch (error) {
      const problem = error instanceof PaymentError ? error :
        error instanceof SyntaxError ? new PaymentError('invalid_data', 400) : new PaymentError('unavailable', 503);
      if (!res.headersSent) json(notify ? { code: 0, msg: problem.code } : { error: problem.code }, problem.status);
      else res.end();
    }
  }

  return { handler, orders, close() {
    clearInterval(worker);
    checkout.stop();
    pool?.close();
    delivery.stop();
    orders.db.close();
  } };
}

export function reportPlugin(local: Record<string,string>): Plugin {
  function install(server: ViteDevServer | PreviewServer, https: boolean) {
    if (!server.httpServer || server.config.mode === 'test') return;
    const file = join(server.config.root, 'deploy', '.env.production');
    const fileEnv = parseEnv(readFileSync(file, 'utf8'));
    const settings = { ...fileEnv, SUNLANDS_MERCHANT_NOTIFY_URI: '',
      OPENAI_HTTPS_PROXY: local.OPENAI_HTTPS_PROXY || fileEnv.OPENAI_HTTPS_PROXY || '' };
    const errors = productionErrors(settings);
    if (errors.length) throw new Error(errors.join('\n'));
    const apis = new Map<string, ReturnType<typeof createApi>>();
    const hosts = new Set(['127.0.0.1', 'localhost']);
    if (https) {
      for (const device of Object.values(networkInterfaces()).flat()) {
        if (device?.family === 'IPv4' && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(device.address)) {
          hosts.add(device.address);
        }
      }
    }
    const scheme = https ? 'https://' : 'http://';
    function apiFor(host: string) {
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') return;
      const name = host.split(':')[0];
      if (!hosts.has(name) || host !== name + ':' + address.port) return;
      let api = apis.get(host);
      if (!api) {
        api = createApi(settings, { localOrigin: scheme + host });
        apis.set(host, api);
      }
      return api;
    }
    server.httpServer?.once('listening', () => {
      const address = server.httpServer?.address();
      if (address && typeof address === 'object') {
        apiFor('127.0.0.1:' + address.port);
        console.log('[支付] TrueMoney 正式网关已启用，出签将创建真实订单。');
      }
    });
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/')) return next();
      const api = apiFor(req.headers.host || '');
      if (!api) { res.writeHead(403); res.end(); return; }
      void api.handler(req, res);
    });
    server.httpServer?.once('close', () => {
      for (const api of apis.values()) api.close();
      apis.clear();
    });
  }
  return {
    name: 'lot-report',
    configureServer(server) { install(server, !!server.config.server.https); },
    configurePreviewServer(server) { install(server, !!server.config.preview.https); },
  };
}
