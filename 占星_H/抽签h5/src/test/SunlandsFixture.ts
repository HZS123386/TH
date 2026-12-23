import { createHash, createHmac } from 'node:crypto';
import { expect } from 'vitest';
import type { ReportRequest } from '../report';
import type { Device } from '../../server/sunlands';

export const env = {
  PAYMENT_MODE: 'test', SUNLANDS_APP_KEY: 'merchant-test', SUNLANDS_APP_SECRET: 'placeholder',
  SUNLANDS_ITEM_NO: '101', SUNLANDS_ITEM_TITLE: '完整解签', SUNLANDS_PRODUCT_NO: '102',
  SUNLANDS_ORDER_MOBILE: '13000000000', SUNLANDS_ORDER_NATION_CODE: '86', SUNLANDS_PROVINCE_ID: '1',
  SUNLANDS_MERCHANT_NOTIFY_URI: '/test/notify', SUNLANDS_H5_RETURN_URL: 'https://lots.example.test/',
  OPENAI_API_KEY: 'placeholder',
};
export const id = 'a'.repeat(32);
export const input: ReportRequest = { number: 23, topic: 'career', question: '适合换工作吗', language: 'zh' };
export const channel = 'FM_ANTOM_TRUEMONEY';
export const fixtureWallet = (attempt: number) =>
  'https://tmn.app.link/gncscanb?codeValue=' + encodeURIComponent('https://global.alipay.com/fixture-' + attempt);
export const receipt = { number: 'N23', sub: 'N23_1', user: '123', channel: 'merchant-test', item: '101', direct: '' };
export const notice = { callBackType: 'pay', subOrderStatusCode: 'PAID', orderNumber: receipt.number,
  userId: receipt.user, itemNo: receipt.item, currency: 'THB', amount: '32.00', orderType: 'NORMAL', subOrderNumber: receipt.sub };

export function testGateway(returnPage = env.SUNLANDS_H5_RETURN_URL, orderId = id, deviceType: Device = 'iOS') {
  const calls: string[] = [];
  const state = { settled: false, cancelled: false, amount: '32.00', channel: receipt.channel, item: receipt.item };
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.split('/').pop()!;
    calls.push(path);
    if (init?.method === 'HEAD') {
      expect(init.redirect).toBe('manual');
      if (new URL(String(url)).host === 'trade.sunlands.com') {
        return Response.redirect('https://epay.sunlands.com/epay-war/ep_pay/epayPay/payDirect.action?orderNumber=N23&termType=mobile');
      }
      return Response.redirect('https://epay.sunlands.com/epay-h5/index.html?orderNumber=N23&sign=abc123#/cashier');
    }
    const headers = new Headers(init?.headers);
    const body = String(init?.body);
    expect(body).not.toContain(encodeURIComponent(input.question));
    const digest = 'SHA-256=' + createHash('sha256').update(body).digest('base64');
    const signature = createHmac('sha256', env.SUNLANDS_APP_SECRET)
      .update('x-date: ' + headers.get('x-date') + '\ndigest: ' + digest).digest('base64');
    expect(headers.get('digest')).toBe(digest);
    expect(headers.get('proxy-authorization')).toContain(signature);
    const form = Object.fromEntries(new URLSearchParams(body));
    const response = (data: unknown) => Response.json({ flag: '1', data });
    const base = { currency: 'THB', totalAmount: '32.00' };
    if (path === 'externalCreateOrder') {
      expect(form).toMatchObject({ totalAmount: '32.00', itemPrice: '32.00', itemNo: '101', deposit: '0.00',
        returnUrl: returnPage + '?id=' + orderId + '&lang=zh&payment_return=1' });
      return response({ ...base, isSuccess: true, orderNumber: 'N23', stuId: 123,
        payDirectUrl: 'http://trade.sunlands.com/trade/web/trade/payDirect.action?orderNumber=N23',
        orderDetails: [{ itemNo: '101', itemPrice: '32.00', subSerialNo: 'N23_1' }] });
    }
    if (path === 'loadCheckout') {
      expect(form).toMatchObject({ sign: 'abc123', deviceType, orderNumber: 'N23' });
      return response({ code: 1, data: { ...base, orderNumber: 'N23', waitPaidAmount: '32.00', paymentStatus: 'UNPAID',
        payBankList: [{ payMethodCode: channel }] } });
    }
    if (path === 'paySingle') {
      expect(form).toMatchObject({ payMethodCode: channel, payAmountInput: '32.00', sign: 'abc123', deviceType, termType: 'mobile' });
      expect(form).not.toHaveProperty('payBizContent');
      return response({ code: '1', data: { orderNumber: 'N23', actionType: 'REDIRECT',
        payMethodCode: channel, redirectMethod: 'GET', cashierUrl: 'https://epay.sunlands.com/epay-h5/index.html',
        payUrl: fixtureWallet(calls.filter(x => x === path).length) } });
    }
    expect(path).toBe('queryOrderDetailInfo');
    expect(form.orderSerialNos).toBe('["N23"]');
    const status = state.settled ? 'PAID' : 'UNPAID';
    const paidAmount = state.settled ? state.amount : '0';
    return response({ retCode: '0', data: [{ ...base, stuId: '123', channelCode: state.channel, orderType: 'OVERSEAS_NORMAL',
      orderSerialNo: 'N23', orderStatus: status, paidAmount, unpaidAmount: state.settled ? '0' : '32',
      orderDetails: [{ itemNo: state.item, totalAmount: '32', subOrderStatus: status, subOrderSerialNo: 'N23_1', payInfo: {
        ...base, paidAmount, payDetails: state.cancelled ? [{ payStatus: 'CANCELLED', tradeStatus: 'fail',
          bankOrderNumber: 'cancel1', methodCode: channel, amount: '32.00' }] : [],
      } }] }] });
  };
  return { calls, state, send };
}
