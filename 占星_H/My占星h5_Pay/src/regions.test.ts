import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getCity, getRegionCatalog, getRegionPath, loadRegions, searchCities } from './regions';
import usRows from './data/us-regions.json?raw';
import { localTimeAt } from './astrology';
import { reportInput } from './reportService';

beforeAll(async () => {
  const asset = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(usRows));
  try { await loadRegions(); } finally { asset.mockRestore(); }
});

describe('birthplace directory', () => {
  it('has no overlapping US names or paths for the full Thai names that skip the US download', () => {
    const catalog = getRegionCatalog();
    const terms = new Set(['อเมริกา','สหรัฐ']);
    const compact = (text:string) => text.normalize('NFKC').replace(/[^ก-๛a-zA-Z0-9]/g,'');
    for (const city of catalog) {
      if (city.country !== 'US') continue;
      for (const value of [city.name.th, ...(city.aliases ?? [])]) {
        if (/[ก-๛]/.test(value)) terms.add(compact(value));
      }
      terms.add(compact(getRegionPath(city, 'th') + city.name.th).split(/[a-zA-Z0-9]/)[0]);
    }
    const index = [...terms].join('|');
    const shared = catalog.filter(c => c.country === 'TH' && /^[ก-๛]{4,}$/.test(c.name.th) && index.includes(compact(c.name.th)));
    expect(shared.map(c => c.name.th)).toEqual([]);
  });

  it('narrows Bangkok as the user types, and searches the full directory again after editing', () => {
    const expected = searchCities('กรุงเทพ').map(({ id }) => id);
    expect(expected[0]).toBe('bangkok');
    for (const query of ['ก', 'กร', 'กรุ', 'กรุง', 'กรุงเท']) {
      expect(searchCities(query).some(({ id }) => id === 'bangkok')).toBe(true);
    }
    expect(searchCities('กรุงเทพ').map(({ id }) => id)).toEqual(expected);
    expect(searchCities('ภูเก็ต')[0].id).toBe('phuket');
    expect(searchCities('กรุงเทพ').map(({ id }) => id)).toEqual(expected);
  });

  it('loads Thai districts independently and reuses them without fetching the US directory', async () => {
    vi.resetModules();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('US unavailable'));
    try {
      const directory = await import('./regions');
      await directory.loadBirthplaceDirectory('th-1001');
      expect(directory.getCity('th-1001')?.parentId).toBe('bangkok');
      expect(directory.getCity('cn-110108')).toBeUndefined();
      expect(directory.searchCities('กรุงเทพ')[0].id).toBe('bangkok');
      const firstDistrict = directory.getCity('th-1001');
      await directory.loadRegions(undefined, { includeUS: false });
      expect(directory.getCity('cn-110108')?.name.th).toBe('เขตไห่เตี้ยน');
      expect(directory.getCity('th-1001')).toBe(firstDistrict);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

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
    expect(all.find((city) => !Number.isFinite(city.latitude) || Math.abs(city.latitude) > 90 ||
      !Number.isFinite(city.longitude) || Math.abs(city.longitude) > 180 ||
      (city.parentId && !getCity(city.parentId)) || city.relatedCountyIds?.some((id) => !getCity(id)))).toBeUndefined();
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

  it('displays Chinese provinces, cities and districts in Thai and keeps all three search languages', () => {
    const china = getRegionCatalog().filter((city) => city.country === 'CN');
    const thaiLabel = /^[\p{Script=Thai}\s·]+$/u;
    expect(china.find((city) => !thaiLabel.test(`${getRegionPath(city, 'th')} · ${city.name.th}`))).toBeUndefined();
    expect(getRegionPath(getCity('cn-110108')!, 'th')).toBe('จีน · ปักกิ่ง');
    expect(getCity('cn-110108')?.name.th).toBe('เขตไห่เตี้ยน');
    expect(getCity('cn-110116')?.name.th).toBe('เขตหวยโหรว');
    expect(getRegionPath(getCity('cn-120101')!, 'th')).toBe('จีน · นครเทียนจิน');
    expect(getCity('cn-120101')?.name.th).toBe('เขตเหอผิง');
    expect(getCity('cn-120102')?.name.th).toBe('เขตเหอตง');
    for (const query of ['ไห่เตี้ยน', '海淀区', 'Hai Dian']) expect(searchCities(query, 'CN')[0]?.id).toBe('cn-110108');
    expect(searchCities('กวางตุ้ง เซินเจิ้น หนานซาน', 'CN').some((city) => city.id === 'cn-440305')).toBe(true);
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

  it('covers the US states, DC, inhabited territories, counties, places and local subdivisions', () => {
    const us = getRegionCatalog().filter((c) => c.country === 'US');
    expect(searchCities('', 'US')).toHaveLength(56);
    expect(us.filter((c) => c.id.startsWith('us-c'))).toHaveLength(3235);
    expect(us.filter((c) => c.level === 'city')).toHaveLength(32642);
    expect(us.filter((c) => c.id.startsWith('us-d'))).toHaveLength(36360);
    expect(searchCities('USA')[0].level).toBe('province');
    expect(searchCities('美国', 'TH')).toEqual([]);
    for (const [place, zone] of Object.entries({ 'San Juan PR': 'America/Puerto_Rico', 'Hagatna GU': 'Pacific/Guam',
      'Garapan MP': 'Pacific/Saipan', 'Pago Pago AS': 'Pacific/Pago_Pago', 'Charlotte Amalie VI': 'America/St_Thomas' })) {
      expect(searchCities(place)[0]?.zone).toBe(zone);
    }
  });

  it('finds US places by translated name, state abbreviation and county, including multi-county cities', () => {
    for (const query of ['洛杉矶', 'ลอสแอนเจลิส', 'Los Angeles, CA']) {
      const la = searchCities(query)[0];
      expect(la.id).toBe('us-p0644000');
      expect(getRegionPath(la, 'zh-CN')).toBe('美国 · 加利福尼亚州 · 洛杉矶县');
    }
    expect(searchCities('Brooklyn NY')[0]?.id).toBe('us-d3604710022');
    expect(searchCities('Portland OR')[0]?.id).toBe('us-p4159000');
    expect(searchCities('Portland ME')[0]?.id).toBe('us-p2360545');
    expect(searchCities('Queens County NYC').some((c) => c.id === 'us-p3651000')).toBe(true);
    expect(getRegionPath(getCity('us-p3651000')!, 'th')).toBe('สหรัฐอเมริกา · รัฐนิวยอร์ก');
  });

  it('uses the selected US location and its historical timezone in the report', () => {
    const ny = searchCities('纽约市')[0];
    const date = new Date('1990-07-01T00:00:00Z');
    expect(localTimeAt(date, 720, ny.zone).toISOString()).toBe('1990-07-01T16:00:00.000Z');
    expect(localTimeAt(new Date('1990-01-01T00:00:00Z'), 720, ny.zone).getUTCHours()).toBe(17);
    expect(searchCities('Phoenix AZ')[0]?.zone).toBe('America/Phoenix');
    expect(searchCities('Window Rock AZ')[0]?.zone).toBe('America/Denver');
    expect(searchCities('Adak AK')[0]?.zone).toBe('America/Adak');
    const { profile } = reportInput(date, 720, ny, { gender: 'female', relationship: 'single', goals: ['travel'],
      color: 'blue', element: 'water' }, 'th', 2026);
    expect(profile).toMatchObject({ country_code: 'US', timezone: 'America/New_York', latitude: ny.latitude,
      longitude: ny.longitude, birthplace: 'สหรัฐอเมริกา · รัฐนิวยอร์ก · นิวยอร์ก', birth_time: '12:00' });
    const guam = searchCities('Hagatna GU')[0];
    expect(getRegionPath(guam, 'zh-CN')).toBe('美国 · 关岛');
    expect(reportInput(date, 720, guam, { gender: 'male', relationship: 'single', goals: ['travel'],
      color: 'blue', element: 'water' }, 'zh-CN', 2026).profile).toMatchObject({ country_code: 'GU', timezone: 'Pacific/Guam' });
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
