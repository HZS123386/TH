import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { Agent } from 'node:https';
import { getCACertificates } from 'node:tls';
import { lots } from '../src/fortune';
import { isReport, type Language, type Report, type ReportEvent, type ReportRequest } from '../src/report';
import { IncompleteReport, interpret } from './interpret';
import type { Order, Orders } from './orders';
import { requirePayment } from './sunlands';

interface Settings {
  XINGLUO_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_API_KEY_FILE?: string;
  OPENAI_HTTPS_PROXY?: string;
}

function loadOpenAIKey(settings: Settings) {
  if (settings.OPENAI_API_KEY?.trim()) return settings.OPENAI_API_KEY.trim();
  const file = settings.OPENAI_API_KEY_FILE;
  if (!file) return '';
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

// Keep each provider paired with its own credential, including on translation jobs.
export function loadModel(settings: Settings) {
  const key = settings.XINGLUO_API_KEY?.trim();
  if (key) return { endpoint: 'https://43.152.237.42:18444/v1/chat/completions', key };
  return { endpoint: 'https://api.openai.com/v1/responses', key: loadOpenAIKey(settings) };
}

// Fulfilment belongs to the paid order. A browser disconnect only stops its progress stream.
export class DeliveryQueue {
  private agent: Agent;
  private running = 0;
  private translations = new Map<string, {progress: number; result: Promise<Report>}>();
  private stopped = false;
  constructor(private orders: Orders, private settings: Settings, private generate = interpret) {
    const proxy = settings.XINGLUO_API_KEY?.trim() ? undefined : settings.OPENAI_HTTPS_PROXY;
    this.agent = new Agent({
      keepAlive: true,
      ...(proxy && {
        proxyEnv: { HTTPS_PROXY: proxy },
        ca: [...getCACertificates('default'), ...getCACertificates('system')],
      }),
    });
  }

  configured() { return !!loadModel(this.settings).key; }

  stop() {
    this.stopped = true;
    this.agent.destroy();
  }

  pump() {
    if (this.stopped) return;
    const { db } = this.orders;
    // Reclaim interrupted jobs after the upstream deadline, never an active generation.
    db.prepare(`UPDATE orders SET delivery='waiting' WHERE status='paid' AND delivery='generating'
      AND job_started < ?`).run(Date.now() - 120000);
    while (this.running < 6) {
      const job = db.prepare(`UPDATE orders SET delivery='generating', progress=0, failure=NULL, job_started=?, attempts=attempts+1
        WHERE id=(SELECT id FROM orders WHERE status='paid' AND delivery='waiting' ORDER BY paid_at LIMIT 1)
        RETURNING *`).get(Date.now()) as unknown as Order | undefined;
      if (!job) break;
      this.running++;
      void this.run(job).finally(() => {
        this.running--;
        if (!this.stopped) this.pump();
      });
    }
  }

  private async run(job: Order) {
    const { db } = this.orders;
    const { id, number, question, topic, language, attempts } = job;
    const input: ReportRequest = { number, question, topic, language };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const lot = lots.find(l => l.number === number);
      const model = loadModel(this.settings);
      if (!model.key || !lot) throw new Error('not_configured');
      const report = await this.generate(input, lot, model, this.agent, controller.signal, count => {
        if (!this.stopped) db.prepare('UPDATE orders SET progress=? WHERE id=? AND attempts=?').run(count, id, attempts);
      });
      if (!isReport(report, input)) throw new IncompleteReport();
      if (!this.stopped) db.prepare("UPDATE orders SET report=?, delivery='ready' WHERE id=? AND attempts=?")
        .run(JSON.stringify(report), id, attempts);
    } catch (error) {
      const code = controller.signal.aborted ? 'timeout' :
        error instanceof IncompleteReport || error instanceof SyntaxError ? 'incomplete' : 'unavailable';
      if (!this.stopped) db.prepare("UPDATE orders SET delivery='error', failure=? WHERE id=? AND attempts=?")
        .run(code, id, attempts);
    } finally {
      clearTimeout(timeout);
    }
  }

  // Only an owned, paid, finished report can be translated. Never replace the original.
  translate(order: Order, language: Language, res: ServerResponse) {
    requirePayment(order.status === 'paid', 'payment_required', 402);
    requirePayment(order.delivery === 'ready' && !!order.report, 'report_not_ready', 409);
    const {id, number, topic, question} = order;
    const input = {number, topic, question, language};
    const {db} = this.orders;
    const cached = db.prepare('SELECT report FROM report_translations WHERE order_id=? AND language=?')
      .get(id, language);
    const send = (event: ReportEvent) => {
      if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n');
    };
    const headers = {'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no'};
    if (cached) {
      res.writeHead(200, headers);
      send({type: 'done', number, report: JSON.parse(String(cached.report))});
      return res.end();
    }

    const token = id + ':' + language;
    let job = this.translations.get(token);
    if (!job) {
      requirePayment(this.running < 6, 'busy', 429);
      const model = loadModel(this.settings);
      const lot = lots.find(item => item.number === number);
      requirePayment(model.key && lot, 'service_unavailable', 503);
      const source: Report = JSON.parse(order.report);
      requirePayment(isReport(source, order), 'invalid_report', 409);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 90000);
      this.running++;
      const result = Promise.resolve().then(() =>
        this.generate(input, lot, model, this.agent, controller.signal, n => { if (job) job.progress = n; }, source)
      ).then(report => {
        if (this.stopped || !isReport(report, input)) throw new IncompleteReport();
        db.prepare('INSERT OR IGNORE INTO report_translations(order_id, language, report) VALUES (?,?,?)')
          .run(id, language, JSON.stringify(report));
        return report;
      }).finally(() => {
        clearTimeout(timeout);
        this.translations.delete(token);
        this.running--;
        this.pump();
      });
      job = {progress: 0, result};
      this.translations.set(token, job);
    }

    res.writeHead(200, headers);
    let sent = -1;
    const poll = () => {
      if (job && job.progress > sent) send({type: 'progress', completed: sent = job.progress});
    };
    const timer = setInterval(poll, 250);
    res.on('close', () => clearInterval(timer));
    poll();
    void job.result.then(report => send({type: 'done', number, report}),
      () => send({type: 'error', code: 'unavailable'})).finally(() => {
        clearInterval(timer);
        if (!res.destroyed) res.end();
      });
  }

  stream(order: Order, retry: boolean, res: ServerResponse) {
    requirePayment(order.status === 'paid', 'payment_required', 402);
    if (retry && order.delivery === 'error') {
      requirePayment(order.attempts < 5 || Date.now() - (order.job_started || 0) > 60000, 'busy', 429);
      this.orders.db.prepare("UPDATE orders SET delivery='waiting', progress=0 WHERE id=? AND delivery='error'").run(order.id);
    }
    this.pump();
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
    let sent = -1;
    const send = (event: ReportEvent) => res.write(JSON.stringify(event) + '\n');
    const poll = () => {
      if (this.stopped || res.destroyed || res.writableEnded) {
        clearInterval(timer);
        if (!res.destroyed) res.end();
        return;
      }
      const current = this.orders.get(order.id);
      if (current.progress > sent) send({ type: 'progress', completed: sent = current.progress });
      if (current.delivery === 'ready' && current.report) {
        send({ type: 'done', number: current.number, report: JSON.parse(current.report) });
      } else if (current.delivery === 'error') {
        send({ type: 'error', code: current.failure ?? 'unavailable' });
      } else return;
      clearInterval(timer);
      res.end();
    };
    const timer = setInterval(poll, 200);
    res.on('close', () => clearInterval(timer));
    poll();
  }
}
