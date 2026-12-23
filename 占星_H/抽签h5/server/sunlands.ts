import { createHash, createHmac } from 'node:crypto';
import { trueMoneyMethod as method, walletKind, type PaymentMode } from '../src/payment';
import type { Language } from '../src/report';
import type { CheckoutPool } from './checkoutPool';

type Form = Record<string, string>;
export type Device = 'iOS' | 'Android' | 'other';
export type Receipt = { number: string; user: string; item: string; sub: string; channel: string; direct: string };
export type Verification = { paid: boolean; sub: string; closed?: string[] };
export type Quote = { form: Form; at: number; settled: boolean; language: Language };
export type Purchase = { id: string; amount: number; language: Language };
const trade = '/tradeApi/trade/';
const direct = ['trade.sunlands.com/trade/web/trade/payDirect.action', 'epay.sunlands.com/epay-war/ep_pay/epayPay/payDirect.action'];
const intermediate = ['epay.sunlands.com/paymentApi/base/redirectCashier', 'pay.sunlands.com/paymentApi/base/redirectCashier'];
const signed = ['epay.sunlands.com/epay-h5/index.html', 'epay.sunlands.com/epay-pc/index.html', ...intermediate];
const orderNumber = /^[A-Za-z0-9_-]{1,64}$/;
const money = (amount: number) => (amount / 100).toFixed(2);
const normal = (type: unknown) => type === 'NORMAL' || type === 'OVERSEAS_NORMAL';

export class PaymentError extends Error {
  constructor(readonly code: string, readonly status = 409) { super(code); }
}

// Only connection failures known to precede the HTTP request are safe to retry.
export function notSent(error: unknown) {
  const code = (error as { cause?: { code?: string } })?.cause?.code;
  return !!code && ['ECONNREFUSED','ENOTFOUND','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT'].includes(code);
}

export function requirePayment(value: unknown, code = 'verification_failed', status = 409): asserts value {
  if (!value) throw new PaymentError(code, status);
}

function cents(value: unknown) {
  const match = /^(\d{1,10})(?:\.(\d{1,2})0*)?$/.exec(String(value));
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN;
}

function object(value: unknown): Record<string, unknown> {
  requirePayment(value && typeof value === 'object' && !Array.isArray(value), 'gateway_response', 502);
  return value as Record<string, unknown>;
}

function single(value: unknown) {
  requirePayment(Array.isArray(value) && value.length === 1);
  return object(value[0]);
}

function identifier(value: unknown) {
  requirePayment(typeof value === 'string' && orderNumber.test(value));
  return value;
}

function cashierUrl(value: unknown, number: string, first = false) {
  requirePayment(typeof value === 'string' && !/[\\\s\x00-\x1f]/.test(value));
  const url = new URL(value);
  const paths = first ? direct : [...direct, ...signed];
  requirePayment(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
    (!url.hash || (!first && signed.includes(url.host + url.pathname))) &&
    paths.includes(url.host + url.pathname) && url.searchParams.getAll('orderNumber').length === 1 &&
    url.searchParams.get('orderNumber') === number);
  url.protocol = 'https:';
  // The signed H5 redirect can carry a client-side route after #. Only the query contains the signature.
  url.hash = '';
  return url;
}

export function walletUrl(value: unknown) {
  requirePayment(typeof value === 'string' && walletKind(value), 'invalid_wallet');
  return new URL(value).href;
}

export function deviceType(agent = '', platform = ''): Device {
  if (/iphone|ipod|ipad|ios/i.test(agent + platform)) return 'iOS';
  return /android/i.test(agent + platform) ? 'Android' : 'other';
}

export function validateNotice(params: Form, receipt: Receipt, amount: number) {
  requirePayment(params.callBackType === 'pay' && params.subOrderStatusCode === 'PAID' &&
    params.orderNumber === receipt.number && params.userId === receipt.user && params.itemNo === receipt.item &&
    params.currency === 'THB' && cents(params.amount) === amount && normal(params.orderType) &&
    identifier(params.subOrderNumber) && (!receipt.sub || receipt.sub === params.subOrderNumber));
}

export class Sunlands {
  readonly scope: string;
  readonly origin: string;
  readonly base: string;
  readonly amount: number;
  constructor(readonly mode: PaymentMode, private env: Form, private send: typeof fetch = fetch, localOrigin?: string,
    private readonly pool?: CheckoutPool) {
    this.amount = Number(env.PAYMENT_AMOUNT_SATANG || 3200);
    requirePayment(Number.isSafeInteger(this.amount) && this.amount > 0 && this.amount <= 99999999, 'invalid_price');
    this.base = mode === 'live' ? 'https://api-prod.sunlands.com' : 'https://api-test.sunlands.com';
    const keys = ['APP_KEY','APP_SECRET','ITEM_NO','PRODUCT_NO','ITEM_TITLE','PROVINCE_ID','ORDER_MOBILE','ORDER_NATION_CODE','H5_RETURN_URL'];
    for (const key of keys) requirePayment(env['SUNLANDS_' + key]?.trim(), 'missing_SUNLANDS_' + key);
    requirePayment(!env.SUNLANDS_BASE_URL || env.SUNLANDS_BASE_URL.replace(/\/$/, '') === this.base, 'gateway_mismatch');
    const returnPage = new URL(env.SUNLANDS_H5_RETURN_URL);
    const local = ['localhost','127.0.0.1'].includes(returnPage.hostname);
    requirePayment((returnPage.protocol === 'https:' || (mode === 'test' && local && returnPage.protocol === 'http:')) &&
      returnPage.href === returnPage.origin + '/' && (mode !== 'live' || !local), 'invalid_return_page');
    // The Vite host is chosen by the server from its listening addresses, never from order data.
    if (localOrigin) {
      const url = new URL(localOrigin);
      const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
      const privateNetwork = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname);
      requirePayment(url.port && url.origin === localOrigin && mode === 'live' &&
        ((loopback && ['https:', 'http:'].includes(url.protocol)) ||
          (privateNetwork && url.protocol === 'https:' && /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))), 'invalid_local_origin');
    }
    this.origin = localOrigin || returnPage.origin;
    // FATE omits merchantNotifyUrl until the gateway registers it. The signed inquiry is always required.
    requirePayment(!env.SUNLANDS_MERCHANT_NOTIFY_URI ||
      /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(env.SUNLANDS_MERCHANT_NOTIFY_URI) &&
      env.SUNLANDS_MERCHANT_NOTIFY_URI.length <= 256, 'invalid_notify_uri');
    const phone = env.SUNLANDS_ORDER_MOBILE.replace(/[ \t()-]/g, '');
    const code = env.SUNLANDS_ORDER_NATION_CODE.replace(/^\+/, '');
    requirePayment(/^\d{6,14}$/.test(phone) && /^[1-9]\d{0,2}$/.test(code) && (code + phone).length <= 15, 'invalid_order_contact');
    requirePayment(!/["\r\n]/.test(env.SUNLANDS_APP_KEY), 'invalid_merchant');
    this.scope = mode + '-' + createHash('sha256').update(JSON.stringify([this.base, env.SUNLANDS_APP_KEY, this.origin])).digest('hex').slice(0,16);
  }

  private async post(endpoint: 'externalCreateOrder' | 'loadCheckout' | 'paySingle' | 'queryOrderDetailInfo', fields: Form, language?: Language) {
    const body = new URLSearchParams(fields).toString();
    const date = new Date().toUTCString();
    const digest = 'SHA-256=' + createHash('sha256').update(body).digest('base64');
    const signature = createHmac('sha256', this.env.SUNLANDS_APP_SECRET)
      .update('x-date: ' + date + '\ndigest: ' + digest).digest('base64');
    const headers: Form = {
      'Content-Type': 'application/x-www-form-urlencoded', 'x-date': date, digest,
      'proxy-authorization': 'hmac username="' + this.env.SUNLANDS_APP_KEY + '", algorithm="hmac-sha256", headers="x-date digest", signature="' + signature + '"',
    };
    if (language) headers['Accept-Language'] = language === 'zh' ? 'zh-CN' : language;
    const url = this.base + trade + endpoint;
    const response = this.pool && endpoint !== 'queryOrderDetailInfo'
      ? await this.pool.post(url, endpoint, headers, body)
      : await this.send(url, { headers, method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000) });
    requirePayment(response.ok, 'gateway_unavailable', 502);
    const envelope = object(await response.json());
    if ('flag' in envelope) {
      requirePayment(String(envelope.flag) === '1', 'gateway_rejected', 502);
      return object(envelope.data);
    }
    return envelope;
  }

  async create(order: Purchase): Promise<Receipt> {
    const env = this.env;
    const fields: Form = {
      orderType: 'NORMAL', termType: 'mobile', itemNo: env.SUNLANDS_ITEM_NO, itemTitle: env.SUNLANDS_ITEM_TITLE,
      mobile: env.SUNLANDS_ORDER_MOBILE.replace(/[ \t()-]/g, ''), nationCode: env.SUNLANDS_ORDER_NATION_CODE.replace(/^\+/, ''),
      provinceId: env.SUNLANDS_PROVINCE_ID, totalAmount: money(order.amount), itemPrice: money(order.amount),
      deposit: '0.00', depositAmount: '0.00',
      returnUrl: this.origin + '/?id=' + order.id + '&lang=' + order.language + '&payment_return=1',
    };
    if (env.SUNLANDS_CHANNEL_CODE) fields.channelCode = env.SUNLANDS_CHANNEL_CODE;
    if (env.SUNLANDS_MERCHANT_NOTIFY_URI) fields.merchantNotifyUrl = env.SUNLANDS_MERCHANT_NOTIFY_URI;
    const data = await this.post('externalCreateOrder', fields);
    const number = identifier(data.orderNumber);
    const line = single(data.orderDetails);
    requirePayment(data.isSuccess === true && data.currency === 'THB' && /^[1-9]\d*$/.test(String(data.stuId)) &&
      cents(data.totalAmount) === order.amount && line.itemNo === fields.itemNo && cents(line.itemPrice) === order.amount);
    return { number, user: String(data.stuId), sub: line.subSerialNo ? identifier(line.subSerialNo) : '',
      item: fields.itemNo, channel: fields.channelCode || env.SUNLANDS_APP_KEY, direct: cashierUrl(data.payDirectUrl, number, true).href };
  }

  private async sign(receipt: Receipt, language: Language) {
    const signal = AbortSignal.timeout(12000);
    let url = cashierUrl(receipt.direct, receipt.number, true);
    for (let i = 0; i < 4; i++) {
      const path = url.host + url.pathname;
      const signs = url.searchParams.getAll('sign');
      if (signed.includes(path) && signs.length === 1 && /^[A-Za-z0-9_+/=-]{1,256}$/.test(signs[0])) return signs[0];
      requirePayment([...direct, ...intermediate].includes(path));
      const response = await this.send(url, { method: 'HEAD', headers: { 'Accept-Language': language === 'zh' ? 'zh-CN' : language },
        redirect: 'manual', signal });
      const target = response.headers.get('location');
      requirePayment(response.status >= 300 && response.status < 400 && target && !/[\\\s]/.test(target));
      url = cashierUrl(new URL(target, url).href, receipt.number);
    }
    throw new PaymentError('cashier_unavailable', 502);
  }

  async quote(order: Purchase, receipt: Receipt, device: Device): Promise<Quote> {
    const form = { orderNumber: receipt.number, termType: 'mobile', deviceType: device, sign: await this.sign(receipt, order.language) };
    const envelope = await this.post('loadCheckout', form, order.language);
    const data = object(envelope.data);
    const due = cents(data.waitPaidAmount);
    requirePayment(String(envelope.code) === '1' && data.orderNumber === receipt.number && data.currency === 'THB' &&
      cents(data.totalAmount) === order.amount && [0,order.amount].includes(due));
    if (due !== 0) {
      requirePayment(!['PAID','UNKNOWN','CHECK_FAILED'].includes(String(data.paymentStatus)) &&
        Array.isArray(data.payBankList) && data.payBankList.some(bank => bank?.payMethodCode === method &&
          cents(bank.payMinLimitAmount ?? 0) <= due && cents(bank.payMaxLimitAmount ?? money(due)) >= due), 'method_unavailable');
    }
    return { form, at: Date.now(), settled: due === 0, language: order.language };
  }

  async launch(order: Purchase, quote: Quote) {
    const envelope = await this.post('paySingle', { ...quote.form, payMethodCode: method, payAmountInput: money(order.amount) }, order.language);
    const data = object(envelope.data);
    requirePayment(String(envelope.code) === '1' && (data.orderNumber ?? quote.form.orderNumber) === quote.form.orderNumber &&
      (data.payMethodCode ?? data.payMthodCode ?? method) === method && data.actionType === 'REDIRECT' &&
      String(data.redirectMethod || 'get').toLowerCase() === 'get' && data.payUrl !== data.cashierUrl, 'check_first');
    return walletUrl(data.payUrl);
  }

  async verify(order: Purchase, receipt: Receipt, previous: string[]): Promise<Verification> {
    const result = await this.post('queryOrderDetailInfo', {
      orderSerialNos: JSON.stringify([receipt.number]), orderContent: '["PAY","ITEM"]',
    });
    requirePayment(String(result.retCode) === '0');
    const row = single(result.data);
    const line = single(row.orderDetails);
    const sub = identifier(line.subOrderSerialNo);
    const amount = order.amount;
    requirePayment(row.orderSerialNo === receipt.number && String(row.stuId) === receipt.user && normal(row.orderType) &&
      row.channelCode === receipt.channel && row.currency === 'THB' && cents(row.totalAmount) === amount &&
      line.itemNo === receipt.item && cents(line.totalAmount) === amount && (!receipt.sub || receipt.sub === sub));
    const paid = row.orderStatus === 'PAID';
    requirePayment((paid || row.orderStatus === 'UNPAID') && cents(row.paidAmount) === (paid ? amount : 0) &&
      cents(row.unpaidAmount) === (paid ? 0 : amount));
    const pay = object(line.payInfo ?? {});
    if (paid) {
      requirePayment(line.subOrderStatus === 'PAID' && pay.currency === 'THB' &&
        cents(pay.paidAmount) === amount && cents(pay.totalAmount) === amount);
      return { paid, sub };
    }
    const attempts = Array.isArray(pay.payDetails) ? pay.payDetails : [];
    // Only a confirmed cancellation of this attempt may open another wallet on the same order.
    if (line.subOrderStatus === 'UNPAID' && pay.currency === 'THB' && cents(pay.paidAmount) === 0 &&
      cents(pay.totalAmount) === amount && attempts.length && attempts.every(a => a?.payStatus === 'CANCELLED' &&
        a.tradeStatus === 'fail' && typeof a.bankOrderNumber === 'string' && orderNumber.test(a.bankOrderNumber)) &&
      attempts.some(a => !previous.includes(a.bankOrderNumber) && a.methodCode === method && cents(a.amount) === amount)) {
      return { paid, sub, closed: [...new Set([...previous, ...attempts.map(a => a.bankOrderNumber as string)])] };
    }
    return { paid, sub };
  }
}
