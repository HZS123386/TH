import { createServer } from 'node:http';
import { createApi } from './api';
import { productionErrors } from './production';
import { price } from '../src/payment';

const env = process.env as Record<string, string>;
if (process.argv.includes('--check-production') || process.argv.includes('--production')) {
  const errors = productionErrors(env);
  if (errors.length) {
    console.error('未启用正式收款，配置检查未通过\n' + errors.map(error => '  - ' + error).join('\n'));
    process.exit(1);
  }
  console.log('到账核验方式 · ' + (env.SUNLANDS_MERCHANT_NOTIFY_URI
    ? '回跳查单、后台补查与异步通知复核' : '回跳查单与后台补查，尚未登记异步通知'));
  if (process.argv.includes('--check-production')) {
    console.log('正式支付配置格式检查通过 · TrueMoney · ' + price(Number(env.PAYMENT_AMOUNT_SATANG)));
    console.log('未连接网关，未建单，未扣款。');
    process.exit(0);
  }
}

// Public deployments forward /api/ here and serve dist/ on the same origin.
const api = createApi(env, { trustedProxy: true });
const port = Number(process.env.PORT || 8787);
const server = createServer(api.handler);
server.listen(port, '127.0.0.1', () => console.log('解签 API 已启动', port, api.orders.mode));
function stop() {
  server.close(() => api.close());
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
