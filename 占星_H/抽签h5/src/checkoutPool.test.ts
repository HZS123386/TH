import { Agent, createServer, request } from 'node:https';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { getCertificate } from '@vitejs/plugin-basic-ssl';
import { expect, it, vi } from 'vitest';
import { CheckoutPool } from '../server/checkoutPool';
import { Sunlands } from '../server/sunlands';
import { env, id, input, fixtureWallet, testGateway } from './test/SunlandsFixture';

it('正式支付传输复用 TLS，签名与原单不变，慢请求不堵塞其他订单，断线不重放', async () => {
  const {calls, send} = testGateway();
  const logs = vi.spyOn(console,'info').mockImplementation(() => {});
  const cert = await getCertificate('node_modules/.vite/checkout-test','localhost',['localhost']);
  const agent = new Agent({keepAlive:true, ca:cert, servername:'localhost'});
  const failures: unknown[] = [];
  let connections = 0;
  let drops = 0;
  let finish: (() => void) | undefined;
  const server = createServer({key:cert, cert}, async (req, res) => {
    if(req.url === '/stall') {
      finish = () => res.end('{}');
      return;
    }
    if(req.url === '/next') return res.end('{}');
    if(req.url === '/drop') { drops++; req.socket.destroy(); return; }
    if(req.url === '/redirect') { res.writeHead(302,{Location:'/next'}); res.end(); return; }
    try {
      const response = await send('https://api-prod.sunlands.com'+req.url, {
        method:req.method, headers:req.headers as Record<string,string>, body:await text(req),
      });
      res.end(await response.text());
    } catch (error) {
      failures.push(error);
      res.writeHead(500);
      res.end();
    }
  });
  server.on('secureConnection', () => connections++);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('test listener');
  const base = 'https://127.0.0.1:' + address.port;
  const pool = new CheckoutPool(agent, (url, options) => request(base + new URL(url).pathname, options));
  try {
    const gateway = new Sunlands('live', env, send, undefined, pool);
    const order = {id, amount:3200, language:input.language};
    const receipt = await gateway.create(order);
    const quote = await gateway.quote(order, receipt, 'iOS');
    expect(await gateway.launch(order, quote)).toBe(fixtureWallet(1));
    expect(failures).toEqual([]);
    expect(connections).toBe(1);
    expect(calls.filter(x => x === 'paySingle')).toHaveLength(1);
    const slow = pool.post(base+'/stall','paySingle',{},'');
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect((await pool.post(base+'/next','loadCheckout',{},'')).ok).toBe(true);
    expect(connections).toBe(2);
    finish!();
    await slow;
    expect((await pool.post(base+'/redirect','paySingle',{},'')).ok).toBe(false);
    await expect(pool.post(base+'/drop','paySingle',{},'')).rejects.toThrow();
    await new Promise(resolve => setImmediate(resolve));
    expect(drops).toBe(1);
    const metrics = logs.mock.calls.filter(args=>args[0]==='[checkout]').map(args=>JSON.parse(args[1]));
    expect(metrics.slice(0,3)).toMatchObject([{reused:false},{reused:true},{phase:'paySingle',reused:true}]);
    expect(JSON.stringify(metrics)).not.toMatch(/N23|tmn\.app|proxy-authorization|abc123|merchant-test/i);
  } finally {
    finish?.();
    pool.close();
    server.close();
    logs.mockRestore();
  }
});
