import { getRegionCatalog, searchCities } from '../regions';
import type { City } from '../regions';

export type Mode = 'daily' | 'year' | 'guidance' | 'question';
export type Locale = 'zh' | 'th';
export type Pair = Record<Locale, string>;
export type Profile = { date: string; time: string; place: string; city?: City; zone: string };
export type Reading = { intro: Pair; sections: { title: Pair; text: Pair; chapter?: Pair; signal?: Pair }[] };
export const blank = (): Profile => ({ date: '', time: '', place: '', zone: 'Asia/Bangkok' });
export const todayIn = (zone: string) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const months = [
  ['มกราคม','มกรา','มค'],['กุมภาพันธ์','กุมภา','กพ'],['มีนาคม','มีนา','มีค'],
  ['เมษายน','เมษา','เมย'],['พฤษภาคม','พฤษภา','พค'],['มิถุนายน','มิถุนา','มิย'],
  ['กรกฎาคม','กรกฎา','กค'],['สิงหาคม','สิงหา','สค'],['กันยายน','กันยา','กย'],
  ['ตุลาคม','ตุลา','ตค'],['พฤศจิกายน','พฤศจิกา','พย'],['ธันวาคม','ธันวา','ธค'],
];
const digitize = (s: string) => s.normalize('NFC').replace(/[๐-๙]/g, x => String(x.charCodeAt(0) - 0x0e50));
const pad = (v: number) => String(v).padStart(2,'0');
export const westernYear = (v: number) => v >= 2400 ? v - 543 : v;

export function birthDate(input: string) {
  const raw = digitize(input).replace(/(?:พ\.?\s*ศ\.?|ค\.?\s*ศ\.?)/g, '');
  const iso = raw.match(/(?:^|[^\d])(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})(?!\d)/);
  const num = raw.match(/(?:^|[^\d])(\d{1,2})\s*[\-/.]\s*(\d{1,2})\s*[\-/.]\s*(\d{4})(?!\d)/);
  const thai = raw.match(/(\d{1,2})\s*([ก-๛.]{2,18})\s*(\d{4})(?!\d)/);
  const day = Number(iso?.[3] ?? num?.[1] ?? thai?.[1]);
  const month = Number(iso?.[2] ?? num?.[2] ?? (months.findIndex(set => set.some((x,i) =>
    i===2 ? thai?.[2].replace(/\./g,'') === x : thai?.[2].startsWith(x)))+1));
  const year = westernYear(Number(iso?.[1] ?? num?.[3] ?? thai?.[3]));
  if (!year || !month || !day || year < 1800 || year > new Date().getFullYear()) return '';
  const result = year+'-'+pad(month)+'-'+pad(day);
  const date = new Date(Date.UTC(year, month-1, day));
  return date.toISOString().slice(0,10) === result ? result : '';
}

export const unknownBirthTime = (value: string) =>
  /(?:ไม่ทราบ|ไม่รู้|ไม่แน่ใจ)เวลา\s*เกิด|出生时间\s*[:：]?\s*(?:未知|不详)|时辰(?:不详|未知)|不知道出生时间|birth\s*time\s*:?\s*unknown|unknown\s*birth\s*time/i.test(value) ||
  /(?:^|[\s,，;；])(?:时间未知|时间不详|不知道时间|ไม่ทราบเวลา|ไม่รู้เวลา|ไม่แน่ใจเวลา)(?=$|[\s,，;；。])/u.test(value);

export function birthClock(input: string) {
  const raw = digitize(input);
  if (unknownBirthTime(raw) || /ไม่ทราบเวลา|ไม่รู้เวลา|ไม่แน่ใจเวลา|时间未知|不知道时间|unknown/i.test(raw)) return '';
  const rest = raw.replace(/\d{1,4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{1,4}/g,' ');
  const m = rest.match(/(?:^|[^\d])(\d{1,2})\s*[:：.点時时]\s*(\d{1,2})(?!\d)/);
  if (!m || +m[1] > 23 || +m[2] > 59) return '';
  const hour = +m[1] + (/下午|晚上|[ap]m\b/i.test(rest) && !/am\b/i.test(rest) && +m[1]<12 ? 12 : 0);
  return pad(hour)+':'+pad(+m[2]);
}

// Resolve only known, unambiguous place names. No need to send the pasted text to a model.
export function matchPlace(text: string) {
  let best: City | undefined, longest = 0;
  const raw = text.toLowerCase();
  for (const city of getRegionCatalog()) {
    if (city.level === 'district' || (city.country !== 'TH' && city.country !== 'CN')) continue;
    const labels = [city.name.th,city.name['zh-CN'], city.english, ...(city.aliases ?? [])];
    for (let name of labels) {
      if (!name || /^[\d_-]+$/.test(name)) continue;
      name = name.toLowerCase().trim();
      if (/^[a-z]/.test(name) && name.length < 5) continue;
      if (name.length < 2 || !raw.includes(name)) continue;
      // 河北省沧州市 contains an equally long province and city. Keep the most specific match.
      const moreSpecific = city.level==='city' && best?.level==='province' && city.parentId===best.id;
      if (name.length<=longest && !moreSpecific) continue;
      best = city; longest = name.length;
    }
  }
  return best;
}

export function parseProfile(raw: string): Profile {
  const city=matchPlace(raw);
  return { date:birthDate(raw), time:birthClock(raw), place:city?.name['zh-CN'] || '', city,
    zone:city?.zone || 'Asia/Bangkok' };
}
export function exactCity(s: string) {
  return s.trim() ? searchCities(s).find(c => [c.name.th,c.name['zh-CN'],c.english].includes(s.trim())) : undefined;
}
export function questionIn(raw:string) {
  const question=/[?？]|ไหม|มั้ย|อย่างไร|หรือเปล่า|เมื่อไหร่|อยากถาม|อยากรู้|怎么样|能不能|会不会/;
  const lines=raw.split(/[\r\n]+/).map(x=>x.trim());
  const explicit=lines.find(x=>!birthDate(x)&&question.test(x)) ||
    raw.match(/(?:คำถาม|问题)\s*[:：]?\s*(.+)/)?.[1] ||
    raw.match(/(?:มีความก้าวหน้า|อยากทราบ|อยากรู้|จะได้|มีโอกาส|อยากถาม|请问|我想问).+/)?.[0];
  if(explicit)return explicit;
  // A pasted birth record and a question can share one line. Keep only a separate question.
  for(const line of lines){
    if(!question.test(line)||!birthDate(line))continue;
    const parts=line.split(/[，,；;]/);
    const tail=parts.pop()!.trim();
    if(parts.length && question.test(tail) && !birthDate(tail) && !birthClock(tail) && !unknownBirthTime(tail))return tail;
  }
  return '';
}

export function questionWindow(q:string, today:string) {
  const y=Number(today.slice(0,4));
  const explicit=digitize(q).match(/(?:ปี|พ\.?ศ\.?|ค\.?ศ\.?)\s*(\d{4})|(\d{4})\s*年/);
  if(explicit) return String(westernYear(+(explicit[1]||explicit[2])));
  if(/ปีหน้า|明年|next year/i.test(q))return String(y+1);
  if(/ปีนี้|今年|this year/i.test(q))return String(y);
  return today;
}
export function profileLabel(p: Profile, lang: Locale) {
  const [year,m,d] = p.date.split('-').map(Number);
  const th=lang==='th';
  const date = th ? d+' '+months[m-1][0]+' '+(year+543) : year+' 年 '+m+' 月 '+d+' 日';
  const time = p.time ? (th ? 'เวลา '+p.time.replace(':','.')+' น.' : p.time) : (th ? 'ไม่ทราบเวลาเกิด' : '出生时间未知');
  const place = p.city?.name[th?'th':'zh-CN'] || p.place.trim();
  const zone = p.zone==='Asia/Bangkok' ? (th?'เวลาประเทศไทย':'泰国时间')
    : p.zone==='Asia/Shanghai' ? (th?'เวลาปักกิ่ง':'北京时间') : p.zone;
  return [date,time,place || zone].join('  ');
}

export function reportTitle(mode:Mode, target:string, lang:Locale) {
  const th=lang==='th';
  if (mode === 'guidance') return th ? 'โอกาส ข้อควรระวัง และวิธีเสริมดวงเฉพาะบุคคล' : '个人吉凶、宜忌与补运化解报告';
  if (mode === 'year') return th ? 'ดวงชะตาประจำปี '+(+target+543) : target+' 年个人运势报告';
  if (mode === 'question') return th ? 'คำตอบสำหรับคำถามของคุณ' : '个人占星咨询解答';
  const [year,m,d]=target.split('-').map(Number);
  return th ? 'ดวงประจำวัน '+d+' '+months[m-1][0]+' '+(year+543) : year+' 年 '+m+' 月 '+d+' 日运势';
}
