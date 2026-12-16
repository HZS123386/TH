import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { Agent } from 'node:https';
import { getCACertificates } from 'node:tls';
import { lots } from '../src/fortune';
import { isReport, type ReportEvent, type ReportRequest } from '../src/report';
import { IncompleteReport, interpret } from './interpret';
import type { Order, Orders } from './orders';
import { requirePayment } from './sunlands';

interface Settings {
  OPENAI_API_KEY?: string;
  OPENAI_API_KEY_FILE?: string;
  OPENAI_HTTPS_PROXY?: string;
}

export function loadKey(settings: Settings) {
  if (settings.OPENAI_API_KEY?.trim()) return settings.OPENAI_API_KEY.trim();
  const file = settings.OPENAI_API_KEY_FILE;
  if (!file) return '';
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

// Fulfilment belongs to the paid order. A browser disconnect only stops its progress stream.
export class DeliveryQueue {
  private agent: Agent;
  private running = 0;
  private stopped = false;
  constructor(private orders: Orders, private settings: Settings, private generate = interpret) {
    const proxy = settings.OPENAI_HTTPS_PROXY;
    this.agent = new Agent({
      keepAlive: true,
      ...(proxy && {
        proxyEnv: { HTTPS_PROXY: proxy },
        ca: [...getCACertificates('default'), ...getCACertificates('system')],
      }),
    });
  }

  configured() { return !!loadKey(this.settings); }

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
      const key = loadKey(this.settings);
      if (!key || !lot) throw new Error('not_configured');
      const report = await this.generate(input, lot, key, this.agent, controller.signal, count => {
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
