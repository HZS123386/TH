import { Body, Equator, Horizon, MoonPhase, Observer } from 'astronomy-engine';
import type { Language, Localized } from './language';
import { PLANET_IDS } from './reading';

import { getCity, getRegionPath } from './regions';
import type { City, CityId } from './regions';
export { getCity, getRegionCatalog, getRegionPath, loadRegions, searchCities } from './regions';
export type { City, CityId, RegionCountry } from './regions';

export function formatBirthTime(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

export function localTimeAt(birthday: Date, minutes: number, zone: string) {
  const wallTime = birthday.getTime() + minutes * 60_000;
  const formatter = new Intl.DateTimeFormat('en-GB-u-ca-gregory-nu-latn', { timeZone: zone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  let instant = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const p = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    const local = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    const corrected = instant + wallTime - local;
    if (corrected === instant) break;
    instant = corrected;
  }
  return new Date(instant);
}

const PLANET_BODIES = { moon: Body.Moon, mars: Body.Mars, saturn: Body.Saturn };

export function getSkyPreview(birthday: Date, time: number | null | undefined, cityId: City | CityId | null | undefined) {
  const city = getCity(cityId);
  const approximate = time == null || !city;
  const instant = localTimeAt(birthday, time ?? 12 * 60, city?.zone ?? 'Asia/Bangkok');
  const phase = MoonPhase(instant);
  const phaseIndex = Math.round(phase / 45) % 8;
  const observer = city && time != null ? new Observer(city.latitude, city.longitude, 0) : null;
  const positions = observer ? PLANET_IDS.map((id) => {
    const equator = Equator(PLANET_BODIES[id], instant, observer, true, true);
    const horizon = Horizon(instant, observer, equator.ra, equator.dec);
    return { id, altitude: Math.round(horizon.altitude), azimuth: Math.round(horizon.azimuth) % 360 };
  }) : [];
  return { city, time, phaseIndex, approximate, positions };
}

export type SkyPreview = ReturnType<typeof getSkyPreview>;

export const ASTRO_COPY = {
  th: {
    timeTitle: 'คุณรู้เวลาเกิดของตัวเองไหม?',
    timeDescription: 'ข้อมูลนี้ช่วยให้เราระบุตำแหน่งดาวเคราะห์บนท้องฟ้าขณะคุณเกิด',
    hour: 'ชั่วโมง', minute: 'นาที', period: 'ช่วงเวลา', am: 'ก่อนเที่ยง', pm: 'หลังเที่ยง',
    timeUnknown: 'จำไม่ได้แล้ว', birthTime: 'เวลาเกิด',
    cityTitle: 'คุณเกิดที่ไหน?',
    cityDescription: 'สถานที่แห่งนี้สำคัญอย่างยิ่งต่อการทำความเข้าใจบุคลิกพื้นฐาน ความต้องการ และความปรารถนาของคุณ',
    cityLabel: 'ค้นหาพื้นที่เกิด', cityPlaceholder: 'สถานที่เกิดของคุณ',
    results: 'ผลการค้นหา', emptyCity: 'ไม่พบพื้นที่นี้ ลองใช้ชื่อภาษาอังกฤษ หรือเพิ่มชื่อรัฐ จังหวัด หรือเขต',
    regionsLoading: 'กำลังโหลดรายชื่อพื้นที่…', regionsError: 'โหลดรายชื่อพื้นที่ไม่สำเร็จ', regionsRetry: 'ลองอีกครั้ง',
    resultCount: (count: number) => `พบ ${count.toLocaleString('th-TH')} พื้นที่`,
    moreRegions: 'แสดงเพิ่มอีก 40 พื้นที่',
    cityUnknown: 'ข้าม', skyTitle: 'คุณชอบสีไหนมากที่สุด?',
    skyDescription: 'สีที่คุณชอบช่วยให้เราปรับรายงานให้เข้ากับคุณมากขึ้น',
    localSky: 'ท้องฟ้าเหนือเมืองเกิด', phase: 'ข้างขึ้นข้างแรม', approximatePhase: 'ข้างขึ้นข้างแรมโดยประมาณ',
    phaseNames: ['จันทร์ดับ', 'จันทร์เสี้ยวข้างขึ้น', 'จันทร์ครึ่งดวงข้างขึ้น', 'จันทร์นูนข้างขึ้น', 'จันทร์เต็มดวง', 'จันทร์นูนข้างแรม', 'จันทร์ครึ่งดวงข้างแรม', 'จันทร์เสี้ยวข้างแรม'],
    phaseObservations: [
      'เขียนเรื่องที่อยากเริ่มในสัปดาห์นี้หนึ่งบรรทัด แล้วสังเกตว่าวันไหนคุณอยากกลับมาเปิดอ่านอีก',
      'มองหาความคืบหน้าเล็กที่สุดของสิ่งที่เพิ่งเริ่ม ลองจดว่าอะไรช่วยให้ก้าวนั้นเกิดขึ้น',
      'นึกถึงจังหวะที่ต้องเลือกสองทาง จดข้อมูลเพียงข้อเดียวที่อยากรู้ก่อนตัดสินใจ',
      'ลองกลับไปดูงานที่เกือบเสร็จ เลือกหนึ่งจุดที่ถ้าปรับอีกนิด คุณจะอยากนำไปใช้จริง',
      'มองย้อนกลับไปหาสิ่งที่ทำสำเร็จแล้วหนึ่งอย่าง คุณเห็นความเปลี่ยนแปลงชัดที่สุดจากตรงไหน?',
      'จดสิ่งที่เพิ่งเรียนรู้ แล้วนึกถึงคนหนึ่งคนที่น่าจะได้ประโยชน์หากคุณเล่าให้เขาฟัง',
      'สังเกตว่างานประจำชิ้นไหนกินเวลาแต่ให้ผลน้อย ลองลดลงหนึ่งครั้งแล้วดูว่ามีเวลาเหลือให้เรื่องใด',
      'ลองเว้นช่วงว่างไว้สิบนาทีหลังจบวัน ดูว่าเรื่องไหนยังอยู่ในใจและเรื่องไหนพร้อมวางลงแล้ว',
    ],
    horizon: 'มุมเงยจากขอบฟ้า', azimuth: 'มุมทิศ',
    positionNote: 'เพิ่มเมืองและเวลาเกิดเพื่อดูมุมของดาวเหนือขอบฟ้า',
    noTime: 'ไม่ระบุเวลา', noCity: 'ไม่ระบุเมือง',
    focusTitle: 'คุณชอบธาตุไหนในธรรมชาติมากที่สุด?',
    focusDescription: 'ธาตุธรรมชาติที่คุณชอบเป็นส่วนสำคัญในการปรับรายงานให้เหมาะกับคุณ',
    focusReturn: 'กลับไปเลือกธาตุ',
    reportSky: 'ข้อมูลท้องฟ้า ณ วันเกิด',
  },
  'zh-CN': {
    timeTitle: '你知道你的出生时间吗？',
    timeDescription: '这有助于我们找出你在出生时行星在天空中的位置',
    hour: '小时', minute: '分钟', period: '时段', am: '上午', pm: '下午',
    timeUnknown: '不记得了', birthTime: '当地出生时刻',
    cityTitle: '你出生在哪里？',
    cityDescription: '这个地方对于探索你的核心性格特征、需求和欲望非常重要',
    cityLabel: '搜索出生地区', cityPlaceholder: '你的出生地',
    results: '搜索结果', emptyCity: '没有找到这个地区，试试英文地名，或加上所属州、省、府或县名。',
    regionsLoading: '正在加载地区目录…', regionsError: '地区目录加载失败', regionsRetry: '重新加载',
    resultCount: (count: number) => `找到 ${count.toLocaleString('zh-CN')} 个地区`,
    moreRegions: '再显示 40 个地区',
    cityUnknown: '跳过', skyTitle: '你更喜欢以下哪种颜色？',
    skyDescription: '颜色对于更好的个性化很重要。',
    localSky: '出生地上空', phase: '出生月相', approximatePhase: '出生月相 · 约',
    phaseNames: ['新月', '蛾眉月', '上弦月', '盈凸月', '满月', '亏凸月', '下弦月', '残月'],
    phaseObservations: [
      '把这周想开始的一件事写成一句话。隔天再看，你还想给哪个念头一点时间？',
      '找一个刚起步的小小进展，记下它是在什么条件下发生的。',
      '留意一次左右为难的时刻。作决定前，你最需要再弄清哪一件事？',
      '找一件快做完的事，看看再改哪一个细节，就能把它真正用起来。',
      '回看一件已经完成的事。哪项看得见的变化，最能说明你走了多远？',
      '记下最近学会的一件事，并想想身边谁也许正好用得上这段经验。',
      '留意一项花时间却收效很小的日常事务。试着少做一次，看看腾出的时间能留给什么。',
      '在一天结束时留出十分钟空白。哪些事情还值得惦记，哪些已经可以放下？',
    ],
    horizon: '距地平线高度', azimuth: '方位角',
    positionNote: '填写出生城市和时刻后，可以查看星球的地平坐标。',
    noTime: '时刻未填写', noCity: '城市未填写',
    focusTitle: '你最喜欢大自然的哪个元素？',
    focusDescription: '自然元素对于更好的个性化至关重要',
    focusReturn: '返回选择元素',
    reportSky: '出生天空数据',
  },
} satisfies Localized<Record<string, string | string[] | ((count: number) => string)>>;

export function getSkyProfile(sky: SkyPreview, language: Language) {
  const labels = ASTRO_COPY[language];
  const phase = getBirthPhase(sky, language);
  return [
    { label: labels.localSky, value: sky.city ? `${sky.city.name[language]} · ${getRegionPath(sky.city, language)}` : labels.noCity },
    { label: labels.birthTime, value: sky.time == null ? labels.noTime : formatBirthTime(sky.time) },
    { label: phase.label, value: phase.name },
  ];
}

export function getBirthPhase(sky: SkyPreview, language: Language) {
  const copy = ASTRO_COPY[language];
  return {
    label: sky.approximate ? copy.approximatePhase : copy.phase,
    name: copy.phaseNames[sky.phaseIndex],
    observation: copy.phaseObservations[sky.phaseIndex],
  };
}
