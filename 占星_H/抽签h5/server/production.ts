import { isIP } from 'node:net';
import { loadModel } from './report';
import { Sunlands } from './sunlands';

const flags: Record<string,string> = {
  APP_ENV: 'production',
  PAYMENT_MODE: 'live',
  H5_CHECKOUT_ENABLED: 'true',
  H5_PAYMENT_PREPARE_ENABLED: 'true',
  SUNLANDS_ORDER_ONLY: 'true',
  SUNLANDS_PAYMENT_REQUIRED: 'true',
  SUNLANDS_BASE_URL: 'https://api-prod.sunlands.com',
};

export function productionErrors(env: Record<string,string>) {
  const errors: string[] = [];
  for (const [key, expected] of Object.entries(flags)) {
    if (env[key] !== expected) errors.push(key + ' 应为 ' + expected);
  }
  for (const key of ['H5_DOMAIN','PAYMENT_AMOUNT_SATANG','SUNLANDS_APP_KEY','SUNLANDS_APP_SECRET',
    'SUNLANDS_ITEM_NO','SUNLANDS_PRODUCT_NO','SUNLANDS_ITEM_TITLE','SUNLANDS_ORDER_MOBILE',
    'SUNLANDS_ORDER_NATION_CODE','SUNLANDS_PROVINCE_ID','SUNLANDS_H5_RETURN_URL']) {
    if (!env[key]?.trim()) errors.push('缺少 ' + key);
  }
  const host = env.H5_DOMAIN || '';
  if (host && (isIP(host) || !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(host) ||
    /(?:^|\.)(?:example|invalid|test|localhost)$/.test(host))) errors.push('H5_DOMAIN 需要使用正式域名');
  if (host && env.SUNLANDS_H5_RETURN_URL && env.SUNLANDS_H5_RETURN_URL !== 'https://' + host + '/') {
    errors.push('SUNLANDS_H5_RETURN_URL 需与 H5_DOMAIN 同源并指向 HTTPS 根路径');
  }
  for (const key of ['SUNLANDS_ITEM_NO','SUNLANDS_PROVINCE_ID']) {
    if (env[key] && !/^\d+$/.test(env[key])) errors.push(key + ' 应为数字');
  }
  if (env.SUNLANDS_CHANNEL_CODE && !/^[A-Za-z0-9_.-]{1,64}$/.test(env.SUNLANDS_CHANNEL_CODE)) errors.push('SUNLANDS_CHANNEL_CODE 格式有误');
  if (!loadModel(env).key) errors.push('缺少 XINGLUO_API_KEY、OPENAI_API_KEY 或可读取的 OPENAI_API_KEY_FILE');
  if (env.PORT && (!/^\d+$/.test(env.PORT) || +env.PORT > 65535 || +env.PORT < 1)) errors.push('PORT 无效');
  if (!errors.length) {
    try { new Sunlands('live', env); }
    catch (error) { errors.push(error instanceof Error && /^[\w-]+$/.test(error.message) ? error.message : '商户参数格式有误'); }
  }
  return errors;
}
