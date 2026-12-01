import { beforeAll, describe, expect, it } from 'vitest';
import { getCity, getRegionCatalog, getRegionPath, loadRegions, searchCities } from './regions';

beforeAll(async () => { await loadRegions(); });

describe('birthplace directory', () => {
  it('loads every Thai administrative level and all Chinese province-level regions without duplicate entries', () => {
    const all = getRegionCatalog();
    expect(new Set(all.map((city) => city.id)).size).toBe(all.length);
    expect(searchCities('', 'CN')).toHaveLength(34);
    expect(searchCities('', 'TH')).toHaveLength(77);
    expect(all.filter((city) => city.country === 'CN')).toHaveLength(3633);
    expect(all.filter((city) => city.country === 'CN' && city.level === 'city')).toHaveLength(355);
    expect(all.filter((city) => city.country === 'TH' && city.level === 'city')).toHaveLength(929); // 928 districts plus Pattaya city.
    expect(all.filter((city) => city.country === 'TH' && city.level === 'district')).toHaveLength(7436);
    expect(all.filter((city) => city.country === 'CN' && city.level === 'district')).toHaveLength(3244);
    for (const city of all) {
      expect(Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90).toBe(true);
      expect(Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180).toBe(true);
      if (city.parentId) expect(getCity(city.parentId)).toBeDefined();
    }
    for (const zone of new Set(all.map((city) => city.zone))) {
      expect(() => new Intl.DateTimeFormat('en', { timeZone: zone })).not.toThrow();
    }
  });

  it('keeps curated multilingual names and quick-pick IDs on the full administrative hierarchy', () => {
    for (const query of ['กรุงเทพฯ', '曼谷', ' BANGKOK ']) expect(searchCities(query)[0].id).toBe('bangkok');
    expect(getRegionCatalog().some((city) => city.id === 'th-10')).toBe(false);
    expect(getCity('th-1001')?.parentId).toBe('bangkok');
    expect(getRegionPath(getCity('th-100101')!, 'zh-CN')).toContain('曼谷');
    expect(searchCities('Chiang Mai')[0].id).toBe('chiang-mai');
    expect(searchCities('北京')[0].id).toBe('beijing');
    expect(getCity('tokyo')?.zone).toBe('Asia/Tokyo');
  });

  it('disambiguates districts with parent names and ranks an exact own-name match ahead of descendants', () => {
    const nanshan = searchCities('广东 深圳 南山', 'CN');
    expect(nanshan.some((city) => city.id === 'cn-440305')).toBe(true);
    expect(nanshan.every((city) => getRegionPath(city, 'zh-CN').includes('广东'))).toBe(true);
    expect(searchCities('Guangdong Shenzhen Nanshan', 'CN').some((city) => city.id === 'cn-440305')).toBe(true);
    expect(searchCities('Mae Rim', 'TH')[0].id).toBe('th-5007');
    expect(searchCities('เชียงใหม่ แม่ริม', 'TH').some((city) => city.id === 'th-5007')).toBe(true);
    expect(searchCities('广东省深圳市南山区', 'CN').some((city) => city.id === 'cn-440305')).toBe(true);
    expect(searchCities('台北 大安', 'CN').some((city) => city.name['zh-CN'].includes('大安'))).toBe(true);
    expect(searchCities('臺北 大安', 'CN').map((city) => city.id)).toEqual(searchCities('台北 大安', 'CN').map((city) => city.id));
    expect(searchCities('台中 西屯', 'CN').some((city) => city.name['zh-CN'].includes('西屯'))).toBe(true);
    expect(searchCities('Bangkok', 'CN')).toEqual([]);
  });

  it('resolves distant regions and their appropriate civil time zones', () => {
    for (const query of ['乌鲁木齐', '拉萨', '漠河', '三亚']) {
      const result = searchCities(query, 'CN')[0];
      expect(result).toBeDefined();
      expect(result.zone).toBe('Asia/Shanghai');
    }
    expect(getCity('hk')?.zone).toBe('Asia/Hong_Kong');
    expect(searchCities('澳门', 'CN')[0].zone).toBe('Asia/Macau');
    expect(getCity('taipei')?.zone).toBe('Asia/Taipei');
    expect(searchCities('Narathiwat', 'TH')[0].zone).toBe('Asia/Bangkok');
    expect(getRegionCatalog().filter((city) => city.coordinateAccuracy === 'shared-region-center')).toHaveLength(18);
  });

  it('reuses the loaded catalog on repeated requests and leaves unmatched searches empty', async () => {
    const first = getRegionCatalog();
    await Promise.all([loadRegions(), loadRegions()]);
    expect(getRegionCatalog()).toBe(first);
    expect(searchCities('zzzz-no-such-birth-region')).toEqual([]);
    expect(searchCities('')).toHaveLength(6);
    expect(getCity(null)).toBeUndefined();
  });
});
