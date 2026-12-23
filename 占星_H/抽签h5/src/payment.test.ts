import { createServer } from 'node:http';
import { once } from 'node:events';
import { env, fixtureWallet, id, input, notice, receipt, testGateway } from './test/SunlandsFixture';
import { readdirSync, readFileSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    expect(productionErrors({ ...live, OPENAI_API_KEY: '', XINGLUO_API_KEY: 'fixture' })).toEqual([]);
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

  it('切换语言后使用原订单更新收银台语言，只创建一笔订单并拉起一次钱包', async () => {
    const { calls, send } = testGateway();
    const languages: string[] = [];
    const gateway = new Sunlands('live', env, async (url, init) => {
      if (/(loadCheckout|paySingle)$/.test(String(url))) {
        languages.push(new Headers(init?.headers).get('accept-language')!);
      }
      return send(url, init);
    });
    const orders = new Orders(':memory:', 'live');
    const delivery = new DeliveryQueue(orders, env);
    const checkout = new Checkout(orders, gateway, delivery);
    try {
      await checkout.prepare(orders.prepare(id, 'test-owner', '', input, 3200), 'iOS');
      const changed = orders.start(orders.get(id), input.question, 'en');
      expect(await checkout.start(changed, 'iOS')).toBe(fixtureWallet(1));
      expect(languages).toEqual(['zh-CN','en','en']);
      expect(calls.filter(name => name === 'externalCreateOrder')).toHaveLength(1);
      expect(calls.filter(name => name === 'paySingle')).toHaveLength(1);
      expect(orders.start(orders.get(id), input.question, 'th').language).toBe('en');
    } finally { checkout.stop(); delivery.stop(); orders.db.close(); }
  });

  it.each(['回跳查单', '后台补查','25 小时后补查','8 天后补查'])('未登记通知时不发送通知路径，%s核实到账后仅生成一次', async source => {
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
      const day = 86400000;
      const age = source === '8 天后补查' ? 8*day : source === '25 小时后补查' ? 25*3600000 : 70000;
      if (age > day) {
        orders.db.prepare('UPDATE orders SET wallet_started=?,checked_at=? WHERE id=?').run(now-age, now-120000, id);
        checkout.recover();
        expect(calls.filter(p => p === 'queryOrderDetailInfo')).toHaveLength(1);
      }
      orders.db.prepare('UPDATE orders SET wallet_started=?,checked_at=? WHERE id=?').run(now-age, now-age+1000, id);
      if (source === '回跳查单') await checkout.check(orders.get(id));
      else { checkout.recover(); checkout.recover(); }
      await vi.waitFor(() => expect(orders.get(id)).toMatchObject({ status: 'paid', delivery: 'ready' }));
      checkout.recover();
      await checkout.check(orders.get(id));
      expect(calls.filter(p => p === 'queryOrderDetailInfo')).toHaveLength(2);
      expect(calls.filter(p => p === 'paySingle')).toHaveLength(1);
      expect(orders.get(id)).toMatchObject({ wallet_received_at: expect.any(Number), verified_at: expect.any(Number) });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.calls[0][0]).toEqual(input);
    } finally {
      checkout.stop();
      delivery.stop();
      orders.db.close();
    }
  });

  it('历史库回填只采用同一会话和本次出签的证据，重复启动、清理与原单重试均不改变归因', () => {
    const folder = mkdtempSync(join(tmpdir(), 'lot-stat-test-'));
    const file = join(folder, 'fixture.sqlite');
    const db = new DatabaseSync(file);
    const now = Date.now();
    db.exec(`CREATE TABLE orders (id TEXT PRIMARY KEY,owner TEXT,visit TEXT,number INTEGER,language TEXT,
      topic TEXT,amount INTEGER,created_at INTEGER,status TEXT,remote TEXT,delivery TEXT,clicked_at INTEGER,
      checked_at INTEGER,paid_at INTEGER,wallet_started INTEGER);
      CREATE TABLE activities(id TEXT PRIMARY KEY,visit TEXT,page TEXT,action TEXT,order_id TEXT,
        occurred_at INTEGER,received_at INTEGER,platform TEXT,source TEXT,campaign TEXT);`);
    db.prepare("INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,'unpaid','ready','waiting',NULL,NULL,NULL,NULL)")
      .run(id,'owner','visit',input.number,input.language,input.topic,3200,now);
    const event = db.prepare("INSERT INTO activities VALUES(?,?,'home',?,?,?, ?,?,'ig','')");
    event.run('a','visit','view',null,now-2000,now-2000,'web');
    event.run('b','other','preview_ready',id,now-1000,now-1000,'ios');
    event.run('c','visit','preview_ready',id,now,now,'android');
    db.close();
    try {
      for (let i=0; i<2; i++) {
        const orders = new Orders(file,'test');
        try {
          orders.db.exec('DELETE FROM activities');
          const row = orders.prepare(id,'owner','other',input,3200,{source:'fb',entryPlatform:'ios',drawPlatform:'ios'});
          expect(row).toMatchObject({entry_source:'ig',entry_platform:'web',draw_platform:'android',
            status:'unpaid',amount:3200,attributed_at:now-2000});
          expect(orders.view(row)).not.toHaveProperty('entry_source');
        } finally { orders.db.close(); }
      }
    } finally { unlinkSync(file); rmdirSync(folder); }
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
      expect(await (await post('orders/check', {walletNotOpened:true})).json()).not.toHaveProperty('walletUnpaid');
      const opened = await Promise.all([start(), start()]);
      expect(opened[0]).toMatchObject({ redirect_url: fixtureWallet(1), status: 'pending' });
      expect(opened[0]).not.toHaveProperty('claimCode');
      expect(opened[0]).toEqual(opened[1]);
      expect((await (await post('orders/check')).json()).redirect_url).toBeUndefined();
      const resumed = await (await post('orders/check', { resumeWallet: true })).json();
      expect(resumed.redirect_url).toBe(fixtureWallet(1));
      expect(resumed).not.toHaveProperty('walletUnpaid');
      const beforeReturn = calls.filter(x => x === 'queryOrderDetailInfo').length;
      const stayed = await (await post('orders/check', {walletNotOpened:true, resumeWallet:true})).json();
      expect(stayed).toMatchObject({status:'pending', walletUnpaid:true, redirect_url:fixtureWallet(1)});
      expect(calls.filter(x => x === 'queryOrderDetailInfo')).toHaveLength(beforeReturn);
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
      expect(local.orders.db.prepare('SELECT code FROM line_claim_codes').all()).toHaveLength(0);
      state.amount = '32.00';
      expect((await Promise.all([notify(), notify()])).map(r => r.status)).toEqual([200,200]);
      expect(generate).toHaveBeenCalledTimes(1);
      const paid = await start();
      expect(paid.status).toBe('paid');
      expect(paid.claimCode).toMatch(/^C[0-9]{8}$/);
      expect((await (await post('orders/check')).json()).claimCode).toBe(paid.claimCode);
      expect(local.orders.db.prepare('SELECT code FROM line_claim_codes').all()).toEqual([{code:paid.claimCode}]);
      expect(await (await post('orders/check', {walletNotOpened:true})).json()).not.toHaveProperty('walletUnpaid');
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
      const shows = ['line_offer_return_shown','line_offer_paid_shown','line_offer_stayed_shown',
        'line_offer_reopen_shown','line_offer_shown'].map((action,i) => ({
          ...event, action, id: String(i + 1).repeat(32), page: i === 1 || i === 3 ? 'full_report' : 'preview_report',
        }));
      await post('landing/visits', { events: shows });
      await post('landing/visits', { events: shows });
      expect(local.orders.db.prepare("SELECT action FROM activities WHERE action LIKE 'line_offer%' ORDER BY id").all())
        .toEqual(shows.map(({action}) => ({action})));
    } finally {
      server.close();
      local.close();
    }
  });

  it('历史已付订单各补一个领取码，重启不换码，未付和待付订单不发码', () => {
    const folder = mkdtempSync(join(tmpdir(), 'lot-claim-test-'));
    const file = join(folder, 'orders.sqlite');
    let orders = new Orders(file, 'test');
    try {
      for (const digit of ['1','2','3','4']) {
        const created = orders.prepare(digit.repeat(32), 'owner', '', input, 3200);
        expect(orders.view(created)).not.toHaveProperty('claimCode');
        if (digit !== '1') orders.start(created,input.question);
        if (digit === '3' || digit === '4') {
          orders.db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=?").run(Date.now(),created.id);
        }
      }
      const codes = () => orders.db.prepare('SELECT order_id,code FROM line_claim_codes ORDER BY order_id').all();
      orders.db.close();
      orders = new Orders(file,'test');
      const first = codes();
      expect(first.map(r=>r.order_id)).toEqual(['3'.repeat(32),'4'.repeat(32)]);
      expect(new Set(first.map(r=>r.code)).size).toBe(2);
      orders.db.close();
      orders = new Orders(file,'test');
      expect(codes()).toEqual(first);
      expect(orders.view(orders.get('3'.repeat(32))).claimCode).toBe(first[0].code);
    } finally {
      orders.db.close();
      for (const name of readdirSync(folder)) unlinkSync(join(folder,name));
      rmdirSync(folder);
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
