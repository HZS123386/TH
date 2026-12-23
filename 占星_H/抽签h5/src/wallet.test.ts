import { describe, expect, it } from 'vitest';
import { fixtureWallet } from './test/SunlandsFixture';
import { walletTarget } from './wallet';

const original = fixtureWallet(1) + '%3Fkey%3Dx%252By%26n%3D1';
const browser = original + '&%24uri_redirect_mode=2';

describe('TrueMoney 收银台优先', () => {
  it.each(['Android 15 Chrome', 'Android 14 Instagram', 'Android 12 [FB_IAB/FB4A]', 'Android 15; wv'])(
    'Android 先交给钱包包名，无法解析时再交给同一笔订单的 HTTPS 链接 · %s', ua => {
      const target = walletTarget(original, ua, 0);
      expect(target?.kind).toBe('mobile');
      if (target?.kind !== 'mobile') throw Error('mobile');
      const [data, intent] = target.primary.split('#Intent;');
      expect(data.replace('intent:', 'https:')).toBe(original);
      expect(intent.split(';')).toEqual(['scheme=https', 'package=th.co.truemoney.wallet',
        'S.browser_fallback_url=' + encodeURIComponent(browser), 'end']);
      expect(target.browser).toBe(browser);
      expect(target.store).toBe('https://play.google.com/store/apps/details?id=th.co.truemoney.wallet');
      expect(target.primary).not.toMatch(/market:|play\.google|apps\.apple/);
    });

  it.each(['Android 13; wv) MicroMessenger/8.0.51', 'Android 14 micromessenger/8', 'iPhone MicroMessenger/8.0'])(
    '微信中直接使用原单 HTTPS 应用优先链接，保留网关编码 · %s', ua => {
      const result = walletTarget(original, ua, 0);
      expect(result).toMatchObject({kind:'mobile', primary:browser, browser});
      expect(browser).toBe(original + '&%24uri_redirect_mode=2');
      const hosted = 'https://cashier.alipayplus.com/pay?id=fixture%3D';
      expect(walletTarget(hosted,ua,0)).toEqual({kind:'web',primary:hosted});
    });

  it.each([['iPhone Safari', 0], ['iPhone [FBAN/FBIOS]', 0], ['iPhone Instagram', 0],
    ['iPad CriOS', 0], ['Macintosh Safari', 5], ['Instagram iOS', 0]] as const)(
    'iOS 交给系统通用链接，通过网页打开时也优先尝试唤起钱包 · %s', (ua, touches) => {
      expect(walletTarget(original, ua, touches)).toEqual({ kind: 'mobile', platform: 'ios',
        primary: browser, browser, store: 'https://apps.apple.com/app/id663885752' });
      expect(new URL(browser).searchParams.get('codeValue')).toBe(new URL(original).searchParams.get('codeValue'));
      expect(new URL(browser).searchParams.get('$uri_redirect_mode')).toBe('2');
    });

  it('电脑使用同一笔订单的官方 HTTPS 原址，保留编码且不追加唤端参数', () => {
    for (const device of ['Windows NT','Macintosh Safari','X11 Linux']) {
      expect(walletTarget(original, device, 0)).toEqual({ kind: 'web', primary: original });
    }
    const checkout = 'https://cashier.alipayplus.com/pay?id=fixture%3D';
    for (const device of ['Android', 'iPhone', 'Windows NT']) {
      expect(walletTarget(checkout, device, 0)).toEqual({ kind: 'web', primary: checkout });
    }
  });

  it.each(['&codeValue=second', '#Intent;scheme=other;end', '#', ';package=other', '&%24uri_redirect_mode=0',
    '&$fallback_url=https://other.invalid', '&%24web_only=true', '&%24android_url=https://other.invalid'])(
    '拒绝注入意图或重定向参数 · %s', suffix => {
      expect(walletTarget(original + suffix, 'Android', 0)).toBeUndefined();
      expect(walletTarget(original + suffix, 'iPhone', 0)).toBeUndefined();
      expect(walletTarget(original + suffix, 'Windows NT', 0)).toBeUndefined();
    });
});
