import type { Language, Localized } from './language';

export type CityId = string;
export type RegionCountry = 'all' | 'CN' | 'TH';
export type City = {
  id: CityId;
  name: Localized<string>;
  english: string;
  latitude: number;
  longitude: number;
  zone: string;
  country: 'CN' | 'TH' | 'other';
  level: 'province' | 'city' | 'district';
  parentId?: string;
  aliases?: string[];
  coordinateAccuracy?: 'region-center' | 'shared-region-center' | 'parent-center' | 'city-center' | 'representative-area' | 'district-centers-mean';
};

// Quick picks remain available while the full directory loads on the birthplace step.
const COMMON_DATA = [
  ['bangkok', 'กรุงเทพมหานคร', '曼谷', 'Bangkok', 13.7563, 100.5018, 'Asia/Bangkok', 'th-10'],
  ['chiang-mai', 'เชียงใหม่', '清迈', 'Chiang Mai', 18.7883, 98.9853, 'Asia/Bangkok', 'th-50'],
  ['phuket', 'ภูเก็ต', '普吉', 'Phuket', 7.8804, 98.3923, 'Asia/Bangkok', 'th-83'],
  ['khon-kaen', 'ขอนแก่น', '孔敬', 'Khon Kaen', 16.4419, 102.8359, 'Asia/Bangkok', 'th-40'],
  ['hat-yai', 'หาดใหญ่', '合艾', 'Hat Yai', 7.0084, 100.4767, 'Asia/Bangkok', 'th-9011'],
  ['pattaya', 'พัทยา', '芭提雅', 'Pattaya', 12.9236, 100.8825, 'Asia/Bangkok', ''],
  ['chiang-rai', 'เชียงราย', '清莱', 'Chiang Rai', 19.9105, 99.8406, 'Asia/Bangkok', 'th-57'],
  ['udon-thani', 'อุดรธานี', '乌隆他尼', 'Udon Thani', 17.4138, 102.7872, 'Asia/Bangkok', 'th-41'],
  ['nakhon-ratchasima', 'นครราชสีมา', '呵叻', 'Nakhon Ratchasima', 14.9799, 102.0978, 'Asia/Bangkok', 'th-30'],
  ['chonburi', 'ชลบุรี', '春武里', 'Chonburi', 13.3611, 100.9847, 'Asia/Bangkok', 'th-20'],
  ['surat-thani', 'สุราษฎร์ธานี', '素叻他尼', 'Surat Thani', 9.1382, 99.3215, 'Asia/Bangkok', 'th-84'],
  ['ayutthaya', 'พระนครศรีอยุธยา', '大城', 'Ayutthaya', 14.3532, 100.5689, 'Asia/Bangkok', 'th-14'],
  ['krabi', 'กระบี่', '甲米', 'Krabi', 8.0863, 98.9063, 'Asia/Bangkok', 'th-81'],
  ['ubon-ratchathani', 'อุบลราชธานี', '乌汶', 'Ubon Ratchathani', 15.2447, 104.8473, 'Asia/Bangkok', 'th-34'],
  ['singapore', 'สิงคโปร์', '新加坡', 'Singapore', 1.3521, 103.8198, 'Asia/Singapore', ''],
  ['kuala-lumpur', 'กัวลาลัมเปอร์', '吉隆坡', 'Kuala Lumpur', 3.139, 101.6869, 'Asia/Kuala_Lumpur', ''],
  ['beijing', 'ปักกิ่ง', '北京', 'Beijing', 39.9042, 116.4074, 'Asia/Shanghai', 'cn-110000'],
  ['shanghai', 'เซี่ยงไฮ้', '上海', 'Shanghai', 31.2304, 121.4737, 'Asia/Shanghai', 'cn-310000'],
  ['guangzhou', 'กว่างโจว', '广州', 'Guangzhou', 23.1291, 113.2644, 'Asia/Shanghai', 'cn-440100'],
  ['chengdu', 'เฉิงตู', '成都', 'Chengdu', 30.5728, 104.0668, 'Asia/Shanghai', 'cn-510100'],
  ['hk', 'ฮ่องกง', '香港', 'Hong Kong', 22.3193, 114.1694, 'Asia/Hong_Kong', 'cn-810000'],
  ['taipei', 'ไทเป', '台北', 'Taipei', 25.033, 121.5654, 'Asia/Taipei', 'cn-830100'],
  ['tokyo', 'โตเกียว', '东京', 'Tokyo', 35.6762, 139.6503, 'Asia/Tokyo', ''],
] as const;

const COMMON_CITIES: City[] = COMMON_DATA.map(([id, th, chinese, english, latitude, longitude, zone, regionId]) => ({
  id, name: { th, 'zh-CN': chinese }, english, latitude, longitude, zone,
  country: regionId.startsWith('cn-') ? 'CN' : zone === 'Asia/Bangkok' ? 'TH' : 'other',
  level: 'city', coordinateAccuracy: 'city-center',
  aliases: id === 'bangkok' ? ['กรุงเทพฯ', 'กทม', 'bkk'] : [],
}));

const COUNTRY_NAMES: Record<City['country'], Localized<string>> = {
  CN: { th: 'จีน', 'zh-CN': '中国' },
  TH: { th: 'ไทย', 'zh-CN': '泰国' },
  other: { th: 'ประเทศอื่น', 'zh-CN': '其他地区' },
};
const EXTRA_COUNTRIES: Record<string, Localized<string>> = {
  'Asia/Singapore': { th: 'สิงคโปร์', 'zh-CN': '新加坡' },
  'Asia/Kuala_Lumpur': { th: 'มาเลเซีย', 'zh-CN': '马来西亚' },
  'Asia/Tokyo': { th: 'ญี่ปุ่น', 'zh-CN': '日本' },
};

function normalize(value: string) {
  return value.normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    .replace(/臺/g, '台').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function ownNames(city: City) {
  const values = [city.name.th, city.name['zh-CN'], city.english, city.id, city.id.replace(/^(cn|th)-/, ''), ...(city.aliases ?? [])];
  values.push(city.name['zh-CN'].replace(/(?:特别行政区|自治区|自治州|自治县|地区|省|市|区|县)$/u, ''));
  values.push(city.name.th.replace(/^(?:จังหวัด|อำเภอ|ตำบล|แขวง|เขต)\s*/u, ''));
  return [...new Set(values.map(normalize).filter(Boolean))];
}

type SearchEntry = { city: City; names: string[]; compactNames: string[]; context: string; compactContext: string };

function createCatalog(cities: City[]) {
  const byId = new Map(cities.map((city) => [city.id, city]));
  if (byId.size !== cities.length) throw new Error('Duplicate region IDs');
  const ancestors = new Map<string, City[]>();
  for (const city of cities) {
    if (!city.name.th || !city.name['zh-CN'] || !city.english || !city.zone ||
      !Number.isFinite(city.latitude) || !Number.isFinite(city.longitude) ||
      Math.abs(city.latitude) > 90 || Math.abs(city.longitude) > 180) throw new Error('Invalid region: ' + city.id);
    const parents: City[] = [];
    const visited = new Set([city.id]);
    let parentId = city.parentId;
    while (parentId) {
      const parent = byId.get(parentId);
      if (!parent || visited.has(parentId)) throw new Error('Invalid region hierarchy: ' + city.id);
      visited.add(parentId);
      parents.unshift(parent);
      parentId = parent.parentId;
    }
    ancestors.set(city.id, parents);
  }
  const entries: SearchEntry[] = cities.map((city) => {
    const names = ownNames(city);
    const parents = ancestors.get(city.id)!;
    const lineage = [...parents, city];
    const country = COUNTRY_NAMES[city.country];
    const context = normalize([
      ...names, ...parents.flatMap(ownNames), country.th, country['zh-CN'],
      city.country === 'CN' ? 'China' : city.country === 'TH' ? 'Thailand' : '',
      lineage.map((item) => item.name['zh-CN']).join(''),
      lineage.map((item) => item.name.th).join(' '), lineage.map((item) => item.english).join(' '),
    ].join(' '));
    return { city, names, compactNames: names.map((name) => name.replace(/ /g, '')), context, compactContext: context.replace(/ /g, '') };
  });
  return { cities, byId, ancestors, entries };
}

let catalog = createCatalog(COMMON_CITIES);
let loading: Promise<void> | undefined;

export function loadRegions(): Promise<void> {
  if (!loading) {
    loading = Promise.all([import('./data/china-regions.json'), import('./data/thailand-regions.json')]).then(([china, thailand]) => {
      const rows = [...china.default, ...thailand.default] as City[];
      const importedIds = new Set(rows.map((row) => row.id));
      const commonByRegion = new Map<string, City>();
      for (let index = 0; index < COMMON_DATA.length; index += 1) {
        const regionId = COMMON_DATA[index][7];
        if (regionId && importedIds.has(regionId)) commonByRegion.set(regionId, COMMON_CITIES[index]);
      }
      const merged = rows.map((row): City => {
        const common = commonByRegion.get(row.id);
        return {
          ...row,
          ...(common ? {
            id: common.id,
            name: { th: common.name.th, 'zh-CN': /[\u3400-\u9fff]/u.test(row.name['zh-CN']) ? row.name['zh-CN'] : common.name['zh-CN'] },
            english: common.english,
            aliases: [...(row.aliases ?? []), row.id, row.name.th, row.name['zh-CN'], row.english, common.name.th, common.name['zh-CN'], ...(common.aliases ?? [])],
          } : {}),
          ...(row.parentId ? { parentId: commonByRegion.get(row.parentId)?.id ?? row.parentId } : {}),
        };
      });
      const mergedIds = new Set(merged.map((city) => city.id));
      for (const common of COMMON_CITIES) {
        if (!mergedIds.has(common.id)) merged.push(common.id === 'pattaya' ? { ...common, parentId: 'chonburi' } : common);
      }
      // Publish once the complete hierarchy and search index are ready; a failed load leaves quick picks usable.
      catalog = createCatalog(merged);
    }).catch((error: unknown) => { loading = undefined; throw error; });
  }
  return loading;
}

export function getCity(id: CityId | null | undefined) {
  return id ? catalog.byId.get(id) : undefined;
}

export function getRegionPath(city: City, language: Language) {
  const country = EXTRA_COUNTRIES[city.zone] ?? COUNTRY_NAMES[city.country];
  return [country[language], ...(catalog.ancestors.get(city.id) ?? []).map((parent) => parent.name[language])].join(' · ');
}

export function getRegionCatalog(): readonly City[] {
  return catalog.cities;
}

export function searchCities(query: string, country: RegionCountry = 'all'): City[] {
  const term = normalize(query);
  if (!term) {
    return country === 'all'
      ? COMMON_CITIES.slice(0, 6).map((city) => catalog.byId.get(city.id)!)
      : catalog.cities.filter((city) => city.country === country && city.level === 'province');
  }
  const compact = term.replace(/ /g, '');
  const tokens = term.split(' ');
  return catalog.entries.filter(({ city, context, compactContext }) =>
    (country === 'all' || city.country === country) && tokens.every((token) => context.includes(token) || compactContext.includes(token)),
  ).map((entry) => ({
    city: entry.city,
    rank: entry.names.includes(term) || entry.compactNames.includes(compact) ? 0
      : entry.names.some((name) => name.startsWith(term)) || entry.compactNames.some((name) => name.startsWith(compact)) ? 1
      : entry.names.some((name) => name.includes(term)) || entry.compactNames.some((name) => name.includes(compact)) ? 2 : 3,
  })).sort((a, b) => a.rank - b.rank).map(({ city }) => city);
}
