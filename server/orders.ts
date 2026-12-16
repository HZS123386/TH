import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Delivery, OrderView, PaymentMode, PaymentStatus } from '../src/payment';
import type { ReportRequest } from '../src/report';
import type { Receipt } from './sunlands';
import { requirePayment } from './sunlands';

export interface Order extends ReportRequest {
  id: string;
  owner: string;
  visit: string;
  status: PaymentStatus;
  amount: number;
  receipt: string | null;
  remote: 'idle' | 'creating' | 'ready' | 'unknown';
  wallet: string | null;
  wallet_started: number | null;
  closed: string;
  paid_at: number | null;
  delivery: Delivery;
  progress: number;
  report: string | null;
  failure: 'timeout' | 'unavailable' | 'incomplete' | null;
  job_started: number | null;
  attempts: number;
  checked_at: number | null;
}

export function dbFile(scope: string) {
  const dir = join(homedir(), '.huangdaxian-h5');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, scope + '.sqlite');
}

export class Orders {
  readonly db: DatabaseSync;
  constructor(file: string, readonly mode: PaymentMode) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, visit TEXT NOT NULL, number INTEGER NOT NULL,
        language TEXT NOT NULL, topic TEXT NOT NULL, question TEXT NOT NULL DEFAULT '',
        amount INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'THB',
        created_at INTEGER NOT NULL, clicked_at INTEGER, checked_at INTEGER, paid_at INTEGER,
        status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN ('unpaid','pending','paid')),
        remote TEXT NOT NULL DEFAULT 'idle', remote_number TEXT UNIQUE, receipt TEXT,
        wallet_started INTEGER, wallet TEXT, closed TEXT NOT NULL DEFAULT '[]',
        delivery TEXT NOT NULL DEFAULT 'waiting', progress INTEGER NOT NULL DEFAULT 0,
        job_started INTEGER, attempts INTEGER NOT NULL DEFAULT 0, report TEXT, failure TEXT,
        CHECK((status='unpaid' AND clicked_at IS NULL AND paid_at IS NULL)
           OR (status='pending' AND clicked_at IS NOT NULL AND paid_at IS NULL)
           OR (status='paid' AND clicked_at IS NOT NULL AND paid_at IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS order_queue ON orders(status,delivery,checked_at);
      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY, visit TEXT NOT NULL, page TEXT NOT NULL, action TEXT NOT NULL,
        order_id TEXT, occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL, platform TEXT NOT NULL,
        source TEXT NOT NULL, campaign TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_time ON activities(received_at);
    `);
    this.purgeActivity();
  }

  get(id: string) {
    const order = this.db.prepare('SELECT * FROM orders WHERE id=?').get(id) as unknown as Order | undefined;
    requirePayment(order, 'order_not_found', 404);
    return order;
  }

  purgeActivity() {
    this.db.prepare('DELETE FROM activities WHERE received_at < ?').run(Date.now() - 30 * 86400000);
  }

  owned(id: string, owners: string[]) {
    const order = this.get(id);
    requirePayment(owners.includes(order.owner), 'order_not_found', 404);
    return order;
  }

  prepare(id: string, owner: string, visit: string, input: Omit<ReportRequest, 'question'>, amount: number) {
    this.db.prepare(`INSERT INTO orders(id, owner, visit, number, language, topic, amount, created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .run(id, owner, visit, input.number, input.language, input.topic, amount, Date.now());
    const order = this.owned(id, [owner]);
    requirePayment(order.number === input.number && order.topic === input.topic && order.language === input.language, 'different_draw');
    return order;
  }

  start(order: Order, question: string) {
    this.db.prepare("UPDATE orders SET status='pending', clicked_at=?, question=? WHERE id=? AND status='unpaid'")
      .run(Date.now(), question, order.id);
    const current = this.get(order.id);
    requirePayment(current.question === question, 'different_draw');
    return current;
  }

  receipt(order: Order): Receipt {
    requirePayment(order.receipt && order.remote === 'ready', 'order_unconfirmed', 503);
    return JSON.parse(order.receipt);
  }

  confirm(id: string, receipt: Receipt) {
    requirePayment(receipt?.sub && receipt.number);
    this.db.prepare(`UPDATE orders SET status='paid', paid_at=?, wallet=NULL, receipt=?
      WHERE id=? AND status='pending' AND remote='ready' AND remote_number=?`)
      .run(Date.now(), JSON.stringify(receipt), id, receipt.number);
    const order = this.get(id);
    requirePayment(order.status === 'paid');
    return order;
  }

  view(order: Order): OrderView {
    const { id, number, language, topic, question, amount, status, delivery } = order;
    return { id, number, language, topic, question, amount, status, delivery, mode: this.mode, currency: 'THB' };
  }
}
