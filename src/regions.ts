import type { Language, Localized } from './language';
import usDirectoryUrl from './data/us-regions.json?url';

export type CityId = string;
type RegionCountry = 'all' | 'CN' | 'TH' | 'US';
export type City = {
  id: CityId;
  name: Localized<string>;
  pathLabels?: Localized<string>;
  english: string;
  latitude: number;
  longitude: number;
  zone: string;
  country: Exclude<RegionCountry, 'all'> | 'other';
  territoryCode?: string;
  level: 'province' | 'city' | 'district';
  parentId?: string;
  aliases?: string[];
  relatedCountyIds?: string[];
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
  US: { th: 'สหรัฐอเมริกา', 'zh-CN': '美国' },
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
  const values = new Set([city.name.th, city.name['zh-CN'], city.english, city.id, city.id.replace(/^(cn|th|us)-/, ''), ...(city.aliases ?? [])]);
  values.add(city.name['zh-CN'].replace(/(?:特别行政区|自治区|自治州|自治县|地区|省|市|区|县)$/u, ''));
  const thaiPrefix = city.country === 'CN'
    ? /^(?:เขต(?:ปกครองตนเอง|บริหารพิเศษ|ป่าไม้|ใหม่)?|อำเภอ(?:ปกครองตนเอง)?|มณฑล|นคร|เมือง|ตำบล)\s*/u
    : /^(?:จังหวัด|อำเภอ|ตำบล|แขวง|เขต)\s*/u;
  values.add(city.name.th.replace(thaiPrefix, ''));
  return [...new Set([...values].map(compactName).filter(Boolean))];
}

function compactName(value: string) {
  if (/^[\x00-\x7f]*$/.test(value)) return value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalize(value).replace(/ /g, '');
}

const COUNTRY_TERMS = {
  CN: '中国|china', TH: 'ไทย|泰国|thailand', other: '',
  US: '美国|美國|美利坚合众国|สหรัฐ|อเมริกา|us|usa|unitedstates|unitedstatesofamerica|america',
};
const US_COUNTRY_NAMES = new Set(COUNTRY_TERMS.US.split('|'));
const US_TERRITORIES: Readonly<Record<string, string | undefined>> = { '60': 'AS', '66': 'GU', '69': 'MP', '72': 'PR', '78': 'VI' };

type SearchEntry = { city: City; names: string[]; scope: string; paths: string };
type Catalog = {
  cities: City[];
  byId: Map<string, City>;
  ancestors: Map<string, City[]>;
  entries: SearchEntry[];
  previous?: { term: string; matches: SearchEntry[] };
};

function startCatalog(cities: City[]) {
  const byId = new Map<string, City>();
  for (const city of cities) byId.set(city.id, city);
  if (byId.size !== cities.length) throw new Error('Duplicate region IDs');
  const ancestors = new Map<string, City[]>();
  const entries: SearchEntry[] = [];
  const catalog: Catalog = { cities, byId, ancestors, entries };
  const lineages = new Map<string, City[]>();
  const namesById = new Map<string, string[]>();
  const scopes = new Map<string, { terms: string; zh: string; th: string; en: string }>();
  function namesOf(city: City) {
    let names = namesById.get(city.id);
    if (!names) { names = ownNames(city); namesById.set(city.id, names); }
    return names;
  }
  function add(city: City) {
    if (!city.name.th || !city.name['zh-CN'] || !city.english || !city.zone ||
      !Number.isFinite(city.latitude) || !Number.isFinite(city.longitude) ||
      Math.abs(city.latitude) > 90 || Math.abs(city.longitude) > 180) throw new Error('Invalid region: ' + city.id);
    const parentKey = city.parentId ?? '';
    let parents = lineages.get(parentKey);
    if (!parents) {
      parents = [];
      let parentId = city.parentId;
      while (parentId) {
        const parent = byId.get(parentId);
        if (!parent || parent === city || parents.includes(parent)) throw new Error('Invalid region hierarchy: ' + city.id);
        parents.unshift(parent);
        parentId = parent.parentId;
      }
      lineages.set(parentKey, parents);
    }
    ancestors.set(city.id, parents);
    // Siblings share one country/state/county index, including county aliases for cross-county places.
    const scopeId = city.country + parentKey + (city.relatedCountyIds?.join('|') ?? '');
    let scope = scopes.get(scopeId);
    if (scope === undefined) {
      const related = (city.relatedCountyIds ?? []).map((id) => {
        const county = byId.get(id);
        if (!county) throw new Error('Unknown county: ' + id);
        return county;
      });
      const country = COUNTRY_NAMES[city.country];
      scope = {
        terms: [COUNTRY_TERMS[city.country], ...parents.flatMap(namesOf), ...related.flatMap(namesOf)].join('|'),
        zh: compactName(country['zh-CN'] + parents.map((p) => p.name['zh-CN']).join('')),
        th: compactName(country.th + parents.map((p) => p.name.th).join('')),
        en: compactName(parents.map((p) => p.english).join('')),
      };
      scopes.set(scopeId, scope);
    }
    const paths = [scope.zh + compactName(city.name['zh-CN']), scope.th + compactName(city.name.th),
      scope.en + compactName(city.english)].join('|');
    entries.push({ city, names: namesOf(city), scope: scope.terms, paths });
  }
  return { catalog, add };
}

// Yield to taps and the globe animation while opening the full directory on mobile.
async function inBatches<T>(items: T[], visit: (item: T) => void) {
  let since = performance.now();
  for (let start = 0; start < items.length; start += 128) {
    const end = Math.min(start + 128, items.length);
    for (let i = start; i < end; i++) visit(items[i]);
    if (performance.now() - since >= 6) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      since = performance.now();
    }
  }
}

async function indexDirectory(cities: City[]) {
  const index = startCatalog(cities);
  await inBatches(cities, index.add);
  return index.catalog;
}

function quickPicks(country: City['country']) {
  const cities = COMMON_CITIES.filter((city) => city.country === country);
  const index = startCatalog(cities);
  cities.forEach(index.add);
  return index.catalog;
}

const catalogs = { TH: quickPicks('TH'), CN: quickPicks('CN'), other: quickPicks('other') };
let usCatalog: Catalog | undefined;
let combinedCities: City[] | undefined;
const loading: Partial<Record<'TH' | 'CN', Promise<void>>> = {};
let usLoading: Promise<void> | undefined;
const stateByPostalCode = new Map<string, string>();

function loadCountry(country: 'TH' | 'CN'): Promise<void> {
  return loading[country] ??= buildCountry(country).catch((error: unknown) => {
    delete loading[country];
    throw error;
  });
}

async function buildCountry(country: 'TH' | 'CN') {
  const data = country === 'TH' ? await import('./data/thailand-regions.json') : await import('./data/china-regions.json');
  const rows = data.default as City[];
  const commonByRegion = new Map<string, City>();
  COMMON_DATA.forEach((row, index) => { if (row[7]) commonByRegion.set(row[7], COMMON_CITIES[index]); });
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
    if (common.country === country && !mergedIds.has(common.id)) {
      merged.push(common.id === 'pattaya' ? { ...common, parentId: 'chonburi' } : common);
    }
  }
  // Publish a complete hierarchy at once, independently of slower countries.
  catalogs[country] = await indexDirectory(merged);
  combinedCities = undefined;
}

export function loadUsRegions(): Promise<void> {
  if (!usLoading) {
    usLoading = fetch(usDirectoryUrl).then(async (response) => {
      if (!response.ok) throw new Error('US birthplace directory unavailable');
      type Row = [string, string, string, number, number, string, string?, string?, string?, ...string[]];
      const table: Row[] = await response.json();
      const cities: City[] = [];
      await inBatches(table, ([id, parent, english, latitude, longitude, zone, zh, th, related, ...aliases]) => {
        cities.push({ id: 'us-' + id, parentId: parent ? 'us-' + parent : undefined, english,
          name: { th: th || english, 'zh-CN': zh || english }, latitude, longitude, zone,
          country: 'US', territoryCode: US_TERRITORIES[id.slice(1, 3)],
          level: id[0] === 's' ? 'province' : id[0] === 'p' ? 'city' : 'district',
          coordinateAccuracy: 'region-center', aliases,
          relatedCountyIds: related ? related.split(',').map((code) => 'us-' + code) : undefined });
      });
      usCatalog = await indexDirectory(cities);
      for (const state of cities.filter((city) => city.level === 'province')) {
        const postal = state.aliases?.find((alias) => /^[A-Z]{2}$/.test(alias));
        if (postal) stateByPostalCode.set(postal.toLowerCase(), state.id.slice(-2));
      }
      combinedCities = undefined;
    }).catch((error: unknown) => { usLoading = undefined; throw error; });
  }
  return usLoading;
}

export async function loadRegions(onSourceReady?: () => void, { includeUS = true } = {}): Promise<void> {
  const requests = [loadCountry('TH'), loadCountry('CN')];
  if (includeUS) requests.push(loadUsRegions());
  const sources = await Promise.allSettled(requests.map((request) => request.then(onSourceReady)));
  if (sources.some((s) => s.status === 'rejected')) throw new Error('Birthplace directory incomplete');
}

export function getCity(id: City | CityId | null | undefined): City | undefined {
  if (id && typeof id === 'object') return id;
  if (!id) return undefined;
  if (id.startsWith('us-')) return usCatalog?.byId.get(id);
  return catalogs.TH.byId.get(id) ?? catalogs.CN.byId.get(id) ?? catalogs.other.byId.get(id);
}

export function getRegionPath(city: City, language: Language) {
  if (city.pathLabels) return city.pathLabels[language];
  const country = EXTRA_COUNTRIES[city.zone] ?? COUNTRY_NAMES[city.country];
  const directory = city.country === 'US' ? usCatalog : catalogs[city.country];
  const parents = directory?.ancestors.get(city.id) ?? [];
  // Some county equivalents are coextensive with their state (DC, Guam) or city.
  const shown = city.country === 'US' ? parents.filter((p, i) => p.english !== parents[i - 1]?.english && p.english !== city.english) : parents;
  return [country[language], ...shown.map((parent) => parent.name[language])].join(' · ');
}

// Capture the coordinates and translated hierarchy the user actually confirmed.
export function selectedBirthplace(city: City): City {
  const {id, name, english, country, level, zone, latitude, longitude, territoryCode} = city;
  return {id, name, english, country, level, zone, latitude, longitude, territoryCode,
    pathLabels: {th: getRegionPath(city, 'th'), 'zh-CN': getRegionPath(city, 'zh-CN')}};
}

export function loadBirthplaceDirectory(id: CityId) {
  if (id.startsWith('us-')) return loadUsRegions();
  return loadCountry(id.startsWith('cn-') || getCity(id)?.country === 'CN' ? 'CN' : 'TH');
}

export function getRegionCatalog(): readonly City[] {
  return combinedCities ??= catalogs.CN.cities.concat(catalogs.TH.cities, catalogs.other.cities, usCatalog?.cities ?? []);
}

function matchingEntries(directory: Catalog, term: string, tokens: string[]) {
  const previous = directory.previous;
  if (previous?.term === term) return previous.matches;
  // Extending a query can only narrow text matches. Apply postal filters and ranking afterwards.
  const candidates = previous && term.startsWith(previous.term) ? previous.matches : directory.entries;
  const matches = candidates.filter(({ names, scope, paths }) =>
    tokens.every((token) => scope.includes(token) || paths.includes(token) || names.some((n) => n.includes(token))));
  directory.previous = { term, matches };
  return matches;
}

export function searchCities(query: string, country: RegionCountry = 'all'): City[] {
  const term = normalize(query);
  if (!term) {
    return country === 'all'
      ? COMMON_CITIES.slice(0, 6).map((city) => getCity(city.id)!)
      : getRegionCatalog().filter((city) => city.country === country && city.level === 'province');
  }
  const compact = term.replace(/ /g, '');
  if (US_COUNTRY_NAMES.has(compact)) {
    return country === 'all' || country === 'US' ? (usCatalog?.cities ?? []) : [];
  }
  const tokens = term.split(' ');
  const postal = tokens.length > 1 ? stateByPostalCode.get(tokens[tokens.length - 1]) : undefined;
  const cityTerm = postal ? tokens.slice(0, -1).join('') : compact;
  const ranked: City[][] = [[], [], [], [], []];
  for (const directory of [catalogs.CN, catalogs.TH, catalogs.other, usCatalog]) {
    if (!directory || (country !== 'all' && directory.cities[0]?.country !== country)) continue;
    for (const { city, names } of matchingEntries(directory, term, tokens)) {
      if (postal && city.country === 'US' && city.id.slice(4, 6) !== postal) continue;
      const name = city.country === 'US' ? cityTerm : compact;
      let rank = 4;
      if (names.includes(name)) {
        rank = city.country === 'US' && city.level === 'city' && city.name['zh-CN'] !== city.english ? 0 : 1;
      } else if (names.some((n) => n.startsWith(name))) rank = 2;
      else if (names.some((n) => n.includes(name))) rank = 3;
      ranked[rank].push(city);
    }
  }
  return ranked.flat();
}
