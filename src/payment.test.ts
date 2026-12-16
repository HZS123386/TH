import { createServer } from 'node:http';
import { once } from 'node:events';
import { env, fixtureWallet, id, input, notice, receipt, testGateway } from './test/SunlandsFixture';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createApi } from '../server/api';
import { Checkout } from '../server/checkout';
import { Orders } from '../server/orders';
import { DeliveryQueue } from '../server/report';
import { deviceType, Sunlands, walletUrl } from '../server/sunlands';
import { productionErrors } from '../server/production';
import { fieldsFor, type Report, type ReportRequest } from './report';
import { actions, walletKind } from './payment';
import { checkoutLink } from './orderClient';
import { receiveReport } from './useReport';


describe('TrueMoney 订单', () => {
  it.each([
    ['Mozilla/5.0 (iPhone) [FBAN/FBIOS]', 'iOS'],
    ['Mozilla/5.0 (Linux; Android 15; wv) Instagram', 'Android'],
    ['Mozilla/5.0 (Windows NT 10.0)', 'other'],
  ] as const)('按设备取得 TrueMoney 专属 payUrl，跳过通用收银页 · %s', async (agent, device) => {
    const { calls, send } = testGateway(env.SUNLANDS_H5_RETURN_URL, id, device);
    const gateway = new Sunlands('test', env, send);
    const order = { ...input, id, amount: 3200 };
    const created = await gateway.create(order);
    const quote = await gateway.quote(order, created, deviceType(agent));
    expect(calls).not.toContain('paySingle');
    await expect(gateway.launch(order, quote)).resolves.toBe(fixtureWallet(1));
    expect(calls.filter(call => call === 'paySingle')).toHaveLength(1);
  });

  it('正式配置固定生产网关、商品、回跳和商户通知，缺项或环境混用时拒绝启动', async () => {
    const live = {
      ...env, APP_ENV: 'production', PAYMENT_MODE: 'live', PAYMENT_AMOUNT_SATANG: '3200',
      H5_CHECKOUT_ENABLED: 'true', H5_PAYMENT_PREPARE_ENABLED: 'true', SUNLANDS_ORDER_ONLY: 'true',
      SUNLANDS_PAYMENT_REQUIRED: 'true', SUNLANDS_BASE_URL: 'https://api-prod.sunlands.com',
      SUNLANDS_ITEM_NO: '101', SUNLANDS_PRODUCT_NO: '102', H5_DOMAIN: 'lots.example.org',
      SUNLANDS_H5_RETURN_URL: 'https://lots.example.org/', SUNLANDS_MERCHANT_NOTIFY_URI: '/registered/lot/notify',
    };
    expect(productionErrors(live)).toEqual([]);
    expect(productionErrors({ ...live, SUNLANDS_MERCHANT_NOTIFY_URI: '' })).toEqual([]);
    for (const field of ['SUNLANDS_APP_SECRET','SUNLANDS_H5_RETURN_URL',
      'SUNLANDS_ORDER_MOBILE','SUNLANDS_ITEM_NO','OPENAI_API_KEY']) {
      expect(productionErrors({ ...live, [field]: '' }).join(' ')).toContain(field);
    }
    for (const override of [{ PAYMENT_MODE: 'demo' }, { SUNLANDS_BASE_URL: 'https://api-test.sunlands.com' },
      { SUNLANDS_MERCHANT_NOTIFY_URI: 'https://elsewhere.example.org/notify' }, { SUNLANDS_MERCHANT_NOTIFY_URI: '//other' },
      { SUNLANDS_H5_RETURN_URL: 'https://elsewhere.example.org/' }, { PAYMENT_AMOUNT_SATANG: '0' }]) {
      expect(() => createApi({ ...live, ...override }, { database: ':memory:' })).toThrow();
    }
    const send: typeof fetch = async (address, init) => {
      expect(String(address)).toBe('https://api-prod.sunlands.com/tradeApi/trade/externalCreateOrder');
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toMatchObject({
        itemNo: '101', totalAmount: '32.00', merchantNotifyUrl: live.SUNLANDS_MERCHANT_NOTIFY_URI,
        returnUrl: live.SUNLANDS_H5_RETURN_URL + '?id=' + id + '&lang=zh&payment_return=1',
      });
      return Response.json({ flag: '1', data: { isSuccess: true, orderNumber: 'N23', stuId: 123,
        payDirectUrl: 'https://trade.sunlands.com/trade/web/trade/payDirect.action?orderNumber=N23',
        orderDetails: [{ itemNo: '101', itemPrice: '32.00' }], totalAmount: '32.00', currency: 'THB' } });
    };
    const gateway = new Sunlands('live', live, send);
    expect((await gateway.create({ ...input, amount: gateway.amount, id })).number).toBe('N23');
    for (const local of ['http://127.0.0.1:5173','http://localhost:4173','https://192.168.1.3:5174']) {
      const localGateway = new Sunlands('live', live, send, local);
      expect(localGateway.origin).toBe(local);
      expect(localGateway.base).toBe(gateway.base);
      expect(localGateway.scope).not.toBe(gateway.scope);
    }
    for (const bad of ['http://localhost:5173/trick', 'http://192.168.1.1:5173', 'https://other.example.org:443', 'http://localhost.evil:5173']) {
      expect(() => new Sunlands('live', live, send, bad)).toThrow('invalid_local_origin');
    }
  });

  it.each(['回跳查单', '后台补查'])('未登记通知时不发送通知路径，%s核实到账后仅生成一次', async source => {
    const { calls, state, send } = testGateway();
    const configuration = { ...env, SUNLANDS_MERCHANT_NOTIFY_URI: '' };
    const gateway = new Sunlands('live', configuration, async (url, init) => {
      if (String(url).endsWith('externalCreateOrder')) {
        expect(new URLSearchParams(String(init?.body)).has('merchantNotifyUrl')).toBe(false);
      }
      return send(url, init);
    });
    const orders = new Orders(':memory:', 'live');
    const generate = vi.fn(async (request: ReportRequest) =>
      Object.fromEntries(fieldsFor(request).map(k => [k, '本签完整解读' + k])) as Report);
    const delivery = new DeliveryQueue(orders, configuration, generate);
    const checkout = new Checkout(orders, gateway, delivery);
    try {
      const created = orders.prepare(id, 'test-owner', '', input, 3200);
      await checkout.prepare(created, 'iOS');
      await checkout.start(orders.start(orders.get(id), input.question), 'iOS');
      expect((await checkout.check(orders.get(id))).status).toBe('pending');
      expect(generate).not.toHaveBeenCalled();
      state.settled = true;
      const now = Date.now();
      orders.db.prepare('UPDATE orders SET wallet_started=?,checked_at=? WHERE id=?').run(now-70000, now-61000, id);
      if (source === '后台补查') checkout.recover();
      else await checkout.check(orders.get(id));
      await vi.waitFor(() => expect(orders.get(id)).toMatchObject({ status: 'paid', delivery: 'ready' }));
      checkout.recover();
      await checkout.check(orders.get(id));
      expect(calls.filter(p => p === 'queryOrderDetailInfo')).toHaveLength(2);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.calls[0][0]).toEqual(input);
    } finally {
      checkout.stop();
      delivery.stop();
      orders.db.close();
    }
  });

  it('预建、连续支付、取消后再付、回调和浏览器核单共用一笔订单，失败报告可以免费重试', async () => {
    const result = Object.fromEntries(fieldsFor(input).map(k => [k, '正确的签文' + k])) as Report;
    const generate = vi.fn(async (request: ReportRequest) => {
      expect(request).toEqual(input);
      return result;
    }).mockRejectedValueOnce(new Error('timeout'));
    const server = createServer().listen(0,'127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('server');
    const base = 'http://127.0.0.1:' + address.port + '/';
    const { calls, state, send } = testGateway(base);
    const local = createApi({ ...env, SUNLANDS_H5_RETURN_URL: base }, { send, generate, database: ':memory:' });
    server.on('request', local.handler);
    const post = (path: string, data: object = {}) => fetch(base + 'api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base.slice(0,-1), 'User-Agent': 'iPhone',
        'X-Report-Key': '1'.repeat(64) }, body: JSON.stringify({ id, ...data }),
    });
    const notify = (body = notice) => fetch(base + 'api/life-reports/payment/sunlands/notify', {
      method: 'POST', body: new URLSearchParams(body),
    });
    try {
      const prepare = () => post('orders/prepare', input).then(r => r.json());
      const start = () => post('orders/start', { ...input, amount: 3200 }).then(r => r.json());
      expect(await Promise.all([prepare(), prepare()])).toEqual([0,1].map(() =>
        expect.objectContaining({ status: 'unpaid', question: '', amount: 3200 })));
      expect(calls).not.toContain('paySingle');
      expect(await (await post('orders/check', { walletReturn: true })).json()).not.toHaveProperty('walletUnpaid');
      const opened = await Promise.all([start(), start()]);
      expect(opened[0]).toMatchObject({ redirect_url: fixtureWallet(1), status: 'pending' });
      expect(opened[0]).toEqual(opened[1]);
      expect((await (await post('orders/check')).json()).redirect_url).toBeUndefined();
      const resumed = await (await post('orders/check', { resumeWallet: true })).json();
      expect(resumed.redirect_url).toBe(fixtureWallet(1));
      expect(resumed).not.toHaveProperty('walletUnpaid');
      const beforeReturn = calls.filter(x => x === 'queryOrderDetailInfo').length;
      const returned = await (await post('orders/check', { walletReturn: true, resumeWallet: true })).json();
      expect(returned).toMatchObject({ status: 'pending', walletUnpaid: true, redirect_url: fixtureWallet(1) });
      expect(calls.filter(x => x === 'queryOrderDetailInfo')).toHaveLength(beforeReturn + 1);
      expect(calls.filter(x => x === 'paySingle')).toHaveLength(1);
      expect(calls.filter(x => x === 'externalCreateOrder')).toHaveLength(1);
      expect(calls.filter(x => x === 'loadCheckout')).toHaveLength(1);
      expect((await post('orders/demo-confirm')).status).toBe(404);
      expect((await notify()).status).toBe(409);
      expect((await post('report')).status).toBe(402);
      expect(await start()).toEqual(opened[0]);
      state.cancelled = true;
      expect((await start()).redirect_url).toBe(fixtureWallet(2));
      expect((await start()).redirect_url).toBe(fixtureWallet(2));
      expect(generate).not.toHaveBeenCalled();
      state.settled = true;
      expect((await notify({ ...notice, subOrderNumber: 'N24' })).status).toBe(409);
      expect((await notify({ ...notice, amount: '1' })).status).toBe(409);
      state.amount = '31.99';
      expect((await notify()).status).toBe(409);
      state.amount = '32.00';
      expect((await Promise.all([notify(), notify()])).map(r => r.status)).toEqual([200,200]);
      expect(generate).toHaveBeenCalledTimes(1);
      expect((await start()).status).toBe('paid');
      expect(await (await post('orders/check', { walletReturn: true })).json()).not.toHaveProperty('walletUnpaid');
      expect((await (await post('orders/check', { resumeWallet: true })).json()).redirect_url).toBeUndefined();
      expect(calls.filter(x => x === 'paySingle')).toHaveLength(2);
      await expect(receiveReport(await post('report', { retry: true }), input, () => {})).resolves.toEqual(result);
      expect(generate).toHaveBeenCalledTimes(2);
      expect(local.orders.get(id)).toMatchObject({ status: 'paid', delivery: 'ready', wallet: null });
      const event = { id, visit: 'c'.repeat(32), order: id, timestamp: Date.now(), page: 'preview_report', action: 'open_payment',
        question: '此字段不应入库', campaign: 'h5', source: 'fb', platform: 'ios' };
      await post('landing/visits', { events: [event, event, { ...event, action: 'paid', id: 'c'.repeat(32) }] });
      const rows = local.orders.db.prepare('SELECT * FROM activities').all();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(event.question);
    } finally {
      server.close();
      local.close();
    }
  });

  it('仅在待支付时使用正式钱包链接，保留网关原始编码并拒绝伪造地址', () => {
    const url = fixtureWallet(1);
    const order = { ...input, id, redirect_url: url, mode: 'live', amount: 3200, currency: 'THB',
      status: 'pending', delivery: 'waiting' } as const;
    expect(walletKind(url)).toBe('app');
    expect(checkoutLink(order)).toBe(url);
    expect(walletUrl(url)).toBe(url);
    expect(walletKind('https://cashier.alipayplus.com/checkout')).toBe('web');
    expect(() => checkoutLink({ ...order, mode: 'test' })).toThrow();
    expect(() => checkoutLink({ ...order, status: 'paid' })).toThrow();
    for (const redirect_url of [url.replace('tmn.app.link','tmn.app.link.invalid'), url.replace('global.alipay.com','other.invalid'),
      url.replace('https:', 'http:'), url + '&codeValue=wrong', 'https://foreign.invalid', '/?checkout=1']) {
      expect(() => walletUrl(redirect_url)).toThrow();
      expect(() => checkoutLink({ ...order, redirect_url })).toThrow();
    }
  });

  it('拒绝错误渠道或商品及非钱包链接，正式模式不自动退回模拟支付', async () => {
    const { send, state } = testGateway();
    const gateway = new Sunlands('test', env, send);
    state.settled = true;
    const order = { ...input, id, amount: 3200 };
    state.item = 'other';
    await expect(gateway.verify(order, receipt, [])).rejects.toThrow();
    state.item = receipt.item;
    state.channel = 'other';
    await expect(gateway.verify(order, receipt, [])).rejects.toThrow();
    for (const url of ['javascript:void(0)', 'http://a.test/', 'https://user@a.test', 'https://epay.sunlands.com/epay-h5/']) {
      expect(() => walletUrl(url)).toThrow();
    }
    expect(() => createApi({ PAYMENT_MODE: 'live' })).toThrow();
    expect(() => createApi({ PAYMENT_MODE: 'demo' })).toThrow();
  });

  it('每个按钮、链接、折叠入口与筛选操作都有合法埋点', () => {
    for (const file of readdirSync('src').filter(f => f.endsWith('.tsx'))) {
      const source = readFileSync('src/' + file, 'utf8');
      for (const [control] of source.matchAll(/<(?:button|a|summary|select)\b[^>]*?(?=onClick|onChange|>)/g)) {
        expect(control, file + ': ' + control).toContain('data-track=');
        for (const [,name] of (control.match(/data-track=(?:"[^"]+"|\{[^}]+\})/)?.[0] || '').matchAll(/["']([a-z_]+)["']/g)) {
          expect(actions, file).toContain(name);
        }
      }
    }
  });
});
