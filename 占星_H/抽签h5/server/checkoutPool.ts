import { Agent, request } from 'node:https';
import type { Agent as HttpAgent, ClientRequest, RequestOptions } from 'node:http';
import { json } from 'node:stream/consumers';

type Send = (url: string, options: RequestOptions) => ClientRequest;
type Phase = 'externalCreateOrder' | 'loadCheckout' | 'paySingle';

// Keep checkout sockets separate from reconciliation. Idle sockets are reusable,
// but an active payment never queues behind another user's slow response.
export class CheckoutPool {
  constructor(
    private readonly agent: HttpAgent = new Agent({
      keepAlive: true, timeout: 12000, maxFreeSockets: 12, scheduling: 'lifo',
    }),
    private readonly send: Send = request,
  ) {}

  close() { this.agent.destroy(); }

  post(url: string, phase: Phase, headers: Record<string, string>, body: string) {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let connectedMs: number | undefined;
    let headersMs: number | undefined;
    let status: number | undefined;
    let reused = false;
    return new Promise<Pick<Response, 'ok' | 'json'>>((resolve, reject) => {
      const req = this.send(url, {
        method: 'POST', agent: this.agent, signal: AbortSignal.timeout(15000),
        headers: { ...headers, Accept: 'application/json', 'Accept-Encoding': 'identity',
          'Content-Length': Buffer.byteLength(body) },
      });
      req.once('socket', socket => {
        reused = req.reusedSocket;
        if (reused) connectedMs = 0;
        else socket.once('secureConnect', () => { connectedMs = elapsed(); });
      });
      // Do not replay a POST on a broken socket. Preserve fetch's error shape for notSent().
      req.once('error', cause => reject(new Error('Checkout connection failed', { cause })));
      req.once('response', response => {
        headersMs = elapsed();
        status = response.statusCode;
        if (!status || status < 200 || status >= 300) {
          response.resume();
          resolve({ok: false, json: async () => null});
          return;
        }
        void json(response).then(data => resolve({ ok: true, json: async () => data }), reject);
      });
      req.end(body);
    }).finally(() => {
      // No request headers, URLs, identifiers, payloads or customer details in diagnostics.
      const totalMs = elapsed();
      setImmediate(() => console.info('[checkout]', JSON.stringify({phase, status, reused, connectedMs, headersMs, totalMs})));
    });
  }
}
