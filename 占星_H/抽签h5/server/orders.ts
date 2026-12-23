import { DatabaseSync } from 'node:sqlite';
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Delivery, OrderView, PaymentMode, PaymentStatus } from '../src/payment';
import type { ReportRequest } from '../src/report';
import type { Receipt } from './sunlands';
import { requirePayment } from './sunlands';

export interface Attribution {
  source: string;
  entryPlatform: string;
  drawPlatform: string;
}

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
  verified_at: number | null;
  check_failed_at: number | null;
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
        entry_source TEXT, entry_platform TEXT, draw_platform TEXT, attributed_at INTEGER,
        wallet_received_at INTEGER, wallet_closed_at INTEGER, verified_at INTEGER, check_failed_at INTEGER,
        CHECK((status='unpaid' AND clicked_at IS NULL AND paid_at IS NULL)
           OR (status='pending' AND clicked_at IS NOT NULL AND paid_at IS NULL)
           OR (status='paid' AND clicked_at IS NOT NULL AND paid_at IS NOT NULL))
      );
      CREATE TABLE IF NOT EXISTS report_translations (
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        language TEXT NOT NULL, report TEXT NOT NULL, PRIMARY KEY(order_id, language)
      );
      CREATE TABLE IF NOT EXISTS line_claim_codes (
        order_id TEXT PRIMARY KEY NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        code TEXT NOT NULL UNIQUE CHECK(code GLOB 'C[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')
      );
      CREATE INDEX IF NOT EXISTS order_queue ON orders(status,delivery,checked_at);
      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY, visit TEXT NOT NULL, page TEXT NOT NULL, action TEXT NOT NULL,
        order_id TEXT, occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL, platform TEXT NOT NULL,
        source TEXT NOT NULL, campaign TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_time ON activities(received_at);
      CREATE INDEX IF NOT EXISTS activity_visit ON activities(visit,received_at);
      CREATE INDEX IF NOT EXISTS activity_order ON activities(order_id,action,received_at);
      CREATE INDEX IF NOT EXISTS order_created ON orders(created_at DESC,id);
      CREATE INDEX IF NOT EXISTS order_paid ON orders(paid_at DESC,id) WHERE status='paid';
      CREATE INDEX IF NOT EXISTS order_recovery ON orders(wallet_started,checked_at)
        WHERE status='pending' AND remote='ready' AND wallet_started IS NOT NULL;
    `);
    this.upgradeStatistics();
    this.purgeActivity();
  }

  private upgradeStatistics() {
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(orders)').all().map(row => row.name));
      const fields = { entry_source: 'TEXT', entry_platform: 'TEXT', draw_platform: 'TEXT', attributed_at: 'INTEGER',
        wallet_received_at: 'INTEGER', wallet_closed_at: 'INTEGER', verified_at: 'INTEGER', check_failed_at: 'INTEGER' };
      for (const [name, type] of Object.entries(fields)) {
        if (!columns.has(name)) db.exec('ALTER TABLE orders ADD COLUMN ' + name + ' ' + type);
      }
      // Capture the remaining historical evidence before the first retention sweep.
      // Never infer an opened wallet from paid status or replace an existing source.
      if (!columns.has('entry_source')) {
        db.exec(`UPDATE orders AS o SET (entry_source,entry_platform,attributed_at) = (
          SELECT source,platform,received_at FROM activities a WHERE a.visit=o.visit
          AND a.received_at <= o.created_at + 86400000 ORDER BY a.received_at,a.rowid LIMIT 1
        ) WHERE o.visit!='' AND o.entry_source IS NULL;
        UPDATE orders SET attributed_at=0 WHERE attributed_at IS NULL;
        UPDATE orders AS o SET draw_platform = (SELECT platform FROM activities a
          WHERE a.order_id=o.id AND a.visit=o.visit AND a.action='preview_ready'
          ORDER BY a.received_at,a.rowid LIMIT 1) WHERE o.visit!='';
        UPDATE orders AS o SET wallet_received_at = (SELECT min(received_at) FROM activities a
          WHERE a.order_id=o.id AND a.visit=o.visit AND a.action='open_cashier'
          AND a.received_at >= o.clicked_at) WHERE o.clicked_at IS NOT NULL;`);
      }
      const missing = db.prepare(`SELECT id FROM orders WHERE status='paid'
        AND NOT EXISTS (SELECT 1 FROM line_claim_codes WHERE order_id=orders.id)`).all();
      for (const { id } of missing) this.ensureClaimCode(String(id));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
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

  prepare(id: string, owner: string, visit: string, input: Omit<ReportRequest, 'question'>, amount: number, attribution?: Attribution) {
    const at = Date.now();
    const meta = visit && attribution ? attribution : undefined;
    this.db.prepare(`INSERT INTO orders(id, owner, visit, number, language, topic, amount, created_at,
      entry_source,entry_platform,draw_platform,attributed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .run(id, owner, visit, input.number, input.language, input.topic, amount, at,
        meta?.source ?? null, meta?.entryPlatform ?? null, meta?.drawPlatform ?? null, meta ? at : null);
    const order = this.owned(id, [owner]);
    requirePayment(order.number === input.number && order.topic === input.topic && order.language === input.language, 'different_draw');
    return order;
  }

  start(order: Order, question: string, language = order.language) {
    // The first checkout freezes the question and the primary report language together.
    this.db.prepare("UPDATE orders SET status='pending', clicked_at=?, question=?, language=? WHERE id=? AND status='unpaid'")
      .run(Date.now(), question, language, order.id);
    const current = this.get(order.id);
    requirePayment(current.question === question, 'different_draw');
    return current;
  }

  receipt(order: Order): Receipt {
    requirePayment(order.receipt && order.remote === 'ready', 'order_unconfirmed', 503);
    return JSON.parse(order.receipt);
  }

  // Only the server issues gift references. Duplicate notifications reuse the
  // stored code, while a random collision retries without changing another order.
  private ensureClaimCode(id: string) {
    const lookup = this.db.prepare('SELECT code FROM line_claim_codes WHERE order_id=?');
    const existing = lookup.get(id);
    if (existing) return String(existing.code);
    const insert = this.db.prepare(`INSERT INTO line_claim_codes(order_id,code)
      SELECT id,? FROM orders WHERE id=? AND status='paid' ON CONFLICT DO NOTHING`);
    for (let n = 0; n < 12; n++) {
      const code = 'C' + randomInt(10_000_000, 100_000_000);
      if (insert.run(code, id).changes) return code;
      const other = lookup.get(id);
      if (other) return String(other.code);
    }
    throw new Error('Unable to issue LINE gift code');
  }

  confirm(id: string, receipt: Receipt) {
    requirePayment(receipt?.sub && receipt.number);
    this.db.prepare(`UPDATE orders SET status='paid', paid_at=?, verified_at=?, check_failed_at=NULL, wallet=NULL, receipt=?
      WHERE id=? AND status='pending' AND remote='ready' AND remote_number=?`)
      .run(Date.now(), Date.now(), JSON.stringify(receipt), id, receipt.number);
    const order = this.get(id);
    requirePayment(order.status === 'paid');
    this.ensureClaimCode(id);
    return order;
  }

  view(order: Order): OrderView {
    const { id, number, language, topic, question, amount, status, delivery } = order;
    return { id, number, language, topic, question, amount, status, delivery, mode: this.mode, currency: 'THB',
      ...(status === 'paid' ? { claimCode: this.ensureClaimCode(id) } : {}) };
  }
}
