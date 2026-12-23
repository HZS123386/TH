import type { DeliveryQueue } from './report';
import type { Order, Orders } from './orders';
import { type Device, type Quote, type Sunlands, notSent, requirePayment, validateNotice, walletUrl } from './sunlands';

export class Checkout {
  private quotes = new Map<string, Quote>();
  private preparing = new Map<string, Promise<void>>();
  private opening = new Map<string, Promise<string | undefined>>();
  private checking = new Map<string, Promise<Order>>();
  private stopped = false;

  constructor(private orders: Orders, private gateway: Sunlands, private delivery: DeliveryQueue) {}

  stop() { this.stopped = true; }

  // Reserve creation before sending. A lost response must not lead to a second channel order.
  prepare(order: Order, device: Device) {
    if (order.status === 'paid') return Promise.resolve();
    const inFlight = this.preparing.get(order.id);
    if (inFlight) return inFlight;
    const work = this.preload(order, device).finally(() => this.preparing.delete(order.id));
    this.preparing.set(order.id, work);
    return work;
  }

  private async preload(order: Order, device: Device) {
    const { id } = order;
    const { db } = this.orders;
    if (order.remote === 'idle') {
      const reserved = db.prepare("UPDATE orders SET remote='creating' WHERE id=? AND remote='idle'").run(id);
      if (!reserved.changes) return;
      try {
        const receipt = await this.gateway.create(order);
        if (this.stopped) return;
        db.prepare("UPDATE orders SET remote_number=?, receipt=?, remote='ready' WHERE id=?")
          .run(receipt.number, JSON.stringify(receipt), id);
      } catch (error) {
        if (!this.stopped) db.prepare('UPDATE orders SET remote=? WHERE id=?').run(notSent(error) ? 'idle' : 'unknown', id);
        throw error;
      }
    }
    if (this.stopped) return;
    const current = this.orders.get(id);
    if (current.wallet_started || current.status === 'paid') return;
    const quote = this.quotes.get(id);
    if (quote && quote.at + 60000 > Date.now() && quote.form.deviceType === device && quote.language === current.language) return;
    const fresh = await this.gateway.quote(current, this.orders.receipt(current), device);
    this.quotes.set(id, fresh);
  }

  async start(order: Order, device: Device) {
    requirePayment(order.status !== 'unpaid');
    if (order.status === 'paid') return;
    const pending = this.opening.get(order.id);
    if (pending) return pending;
    const work = this.openWallet(order, device).finally(() => this.opening.delete(order.id));
    this.opening.set(order.id, work);
    return work;
  }

  private async openWallet(order: Order, device: Device) {
    const { id } = order;
    if (order.wallet_started) {
      const state = await this.check(order, true);
      if (state.status === 'paid') return;
      if (state.wallet_started) {
        requirePayment(state.wallet, 'check_first');
        return walletUrl(state.wallet);
      }
    }
    await this.prepare(this.orders.get(id), device);
    // A preloaded quote may still have been in flight when the visitor changed language.
    const prepared = this.quotes.get(id);
    if (!this.stopped && prepared && (prepared.language !== order.language || prepared.form.deviceType !== device)) {
      await this.prepare(this.orders.get(id), device);
    }
    if (this.stopped) return;
    const quote = this.quotes.get(id);
    this.quotes.delete(id);
    requirePayment(quote && quote.at + 60000 > Date.now() && quote.form.deviceType === device && quote.language === order.language, 'quote_expired');
    if (quote.settled) {
      await this.check(this.orders.get(id), true);
      return;
    }
    const { db } = this.orders;
    const started = Date.now();
    const reserved = db.prepare(`UPDATE orders SET wallet_started=? WHERE id=? AND status='pending'
      AND remote='ready' AND wallet_started IS NULL`).run(started, id);
    if (!reserved.changes) return;
    let target: string;
    try {
      target = await this.gateway.launch(order, quote);
    } catch (error) {
      if (!this.stopped && notSent(error)) {
        db.prepare("UPDATE orders SET wallet_started=NULL WHERE id=? AND status='pending' AND wallet_started=?").run(id, started);
      }
      throw error;
    }
    if (this.stopped) return;
    const saved = db.prepare(`UPDATE orders SET wallet=?,wallet_received_at=coalesce(wallet_received_at,?)
      WHERE id=? AND status='pending' AND wallet_started=?`).run(target, Date.now(), id, started);
    if (saved.changes) return target;
  }

  async check(order: Order, force = false, notifiedSub?: string) {
    if (order.status !== 'pending' || order.remote !== 'ready') return order;
    const pending = this.checking.get(order.id);
    if (pending) return pending;
    if (!force && Date.now() - (order.checked_at ?? 0) < 2000) return order;
    const work = this.verify(order, notifiedSub).catch(error => {
      if (!this.stopped) this.orders.db.prepare("UPDATE orders SET check_failed_at=? WHERE id=? AND status='pending'")
        .run(Date.now(), order.id);
      throw error;
    }).finally(() => this.checking.delete(order.id));
    this.checking.set(order.id, work);
    return work;
  }

  private async verify(order: Order, notifiedSub?: string) {
    const { id } = order;
    const { db } = this.orders;
    const receipt = this.orders.receipt(order);
    db.prepare('UPDATE orders SET checked_at=? WHERE id=?').run(Date.now(), id);
    const result = await this.gateway.verify(order, receipt, JSON.parse(order.closed));
    requirePayment(!notifiedSub || result.sub === notifiedSub);
    if (this.stopped) return order;
    if (result.paid) {
      const current = this.orders.confirm(id, { ...receipt, sub: result.sub });
      this.delivery.pump();
      return current;
    }
    const now = Date.now();
    db.prepare('UPDATE orders SET verified_at=?,check_failed_at=NULL WHERE id=?').run(now, id);
    if (result.closed && order.wallet_started) {
      db.prepare(`UPDATE orders SET wallet_started=NULL, wallet=NULL, closed=?, wallet_closed_at=?
        WHERE id=? AND status='pending' AND wallet_started=?`).run(JSON.stringify(result.closed), now, id, order.wallet_started);
    }
    return this.orders.get(id);
  }

  async notify(params: Record<string, string>) {
    const found = this.orders.db.prepare('SELECT id FROM orders WHERE remote_number=?').get(params.orderNumber ?? '');
    requirePayment(found, 'order_not_found', 404);
    const order = this.orders.get(String(found.id));
    const receipt = this.orders.receipt(order);
    validateNotice(params, receipt, order.amount);
    const verified = await this.check(order, true, params.subOrderNumber);
    requirePayment(verified.status === 'paid' && this.orders.receipt(verified).sub === params.subOrderNumber);
  }

  recover() {
    for (const [id, quote] of this.quotes) if (quote.at + 60000 <= Date.now()) this.quotes.delete(id);
    this.delivery.pump();
    const now = Date.now();
    // Separate quotas prevent a backlog of old attempts from delaying recent payments.
    // A sweep can only query an existing order. It never creates or launches a payment.
    const day = 86400000;
    const due = this.orders.db.prepare(`SELECT id FROM orders WHERE status='pending' AND remote='ready'
      AND wallet_started > ? AND wallet_started <= ? AND (checked_at IS NULL OR checked_at <= ?)
      ORDER BY checked_at,wallet_started LIMIT ?`);
    for (const [oldest, newest, gap, limit] of [
      [now - day, now - 45000, 60000, 6],
      [now - 7 * day, now - day, 3600000, 2],
      [0, now - 7 * day, day, 2],
    ]) {
      for (const row of due.all(oldest, newest, now - gap, limit)) {
        void this.check(this.orders.get(String(row.id))).catch(() => { /* Retried on the next due sweep. */ });
      }
    }
  }
}
