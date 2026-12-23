import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectMetaBrowser, isWeChat, visualBounds } from './browser';

afterEach(() => vi.unstubAllGlobals());

describe('内置浏览器识别', () => {
  it('仅对明确带有微信标识的客户端使用微信入口', () => {
    expect(isWeChat('Android; wv MicroMessenger/8.0.0')).toBe(true);
    for (const ua of ['Android; wv', 'Instagram', '[FBAN/FBIOS]', 'Chrome', 'iPhone Safari', 'OtherMicroMessenger']) {
      expect(isWeChat(ua)).toBe(false);
    }
  });
  it('区分 Meta 两个客户端和系统平台', () => {
    expect(detectMetaBrowser('Mozilla/5.0 Android 15 Instagram 410.0.0.0')).toEqual({ name: 'instagram', platform: 'android' });
    expect(detectMetaBrowser('Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/500.0.0.0]')).toEqual({ name: 'facebook', platform: 'ios' });
    expect(detectMetaBrowser('Mozilla/5.0 (Macintosh) Instagram 410.0.0.0', 5)).toEqual({ name: 'instagram', platform: 'ios' });
  });

  it('不把普通 Android WebView 或 iOS Safari 当作 Meta 客户端', () => {
    expect(detectMetaBrowser('Mozilla/5.0 Android 14; wv Chrome/139.0.0.0')).toBeNull();
    expect(detectMetaBrowser('Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1')).toBeNull();
  });
});

describe('可视视口', () => {
  function viewport(height: number, offsetTop: number, scale = 1) {
    vi.stubGlobal('window', { visualViewport: { height, offsetTop, scale } });
    vi.stubGlobal('document', { documentElement: { clientHeight: 844 } });
  }

  it('给键盘留下空间，同时对齐可视视口', () => {
    viewport(430, 36);
    expect(visualBounds()).toEqual({ height: 430, top: 36, bottom: 378 });
  });

  it('完整视口不跟随工具栏的虚假偏移', () => {
    viewport(844, 44);
    expect(visualBounds()).toEqual({ height: 844, top: 0, bottom: 0 });
  });

  it('捏合放大时继续使用布局视口', () => {
    viewport(420, 10, 2);
    expect(visualBounds()).toEqual({ height: 844, top: 0, bottom: 0 });
  });
});
