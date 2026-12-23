export interface BookReport {
  access: string;
  full_state: string;
  input: {profile: {language: string; birth_date: string; birth_time?: string | null; birthplace?: string | null}};
  method?: {house_system?: string};
  chart?: {aspects?: {planet1: string; planet2: string; type: string; orb: number}[]};
  natal?: {book?: RelationshipBook};
}

const bookKeys = ["love", "pair", "partner", "future", "reconnect", "marriage", "boundaries", "journal"] as const;
export type BookKey = typeof bookKeys[number];
const chapterSubtitles: Record<BookKey,[string,string]> = {
  love: ["碰到一件好笑的小事，你最想先讲给谁听？", "เวลาเจอเรื่องขำ ๆ คุณอยากเล่าให้ใครฟังเป็นคนแรก?"],
  pair: ["从你的本命盘看相互吸引与磨合的线索", "สิ่งที่ดวงกำเนิดของคุณบอกได้เกี่ยวกับแรงดึงดูดและการปรับตัว"],
  partner: ["从初次心动，到愿意一起商量的未来", "จากความประทับใจแรก สู่อนาคตที่คุณอยากวางแผนด้วยกัน"],
  future: ["把行运日期与关系中实际发生的互动放在一起观察", "สังเกตเหตุการณ์ที่เกิดขึ้นจริงในความสัมพันธ์ควบคู่กับจังหวะดาวจร"],
  reconnect: ["想念、重新联系，以及各自可以选择的回应", "ความคิดถึง การกลับมาพูดคุย และสิทธิที่จะเลือกตอบ"],
  marriage: ["共同生活里的分工、压力和修复", "การแบ่งหน้าที่ ความกดดัน และการดูแลความสัมพันธ์หลังผิดนัด"],
  boundaries: ["亲眼看见的事、自己的猜测，以及可以说清的界限", "สิ่งที่เห็นด้วยตัวเอง สิ่งที่คาดเดา และขอบเขตที่คุยกันได้"],
  journal: ["记录一次具体互动，两周后回来核对它的变化", "บันทึกปฏิสัมพันธ์หนึ่งครั้ง แล้วกลับมาดูความเปลี่ยนแปลงในอีกสองสัปดาห์"],
};

export function chapterSubtitle(key: BookKey, language: string) {
  return chapterSubtitles[key][language === "th" ? 1 : 0];
}

interface BookItem { question: string; text: string; evidence: string[] }
export interface BookSection { key: BookKey; title: string; items: BookItem[] }
interface BookPoint { id: string; signIndex: number; name: string; longitude: number | null; position: string; house: string }
interface BookHouse { number: number; longitude: number; name: string; position: string }
interface BookWindow { phase: number; date: string; utc: string; label: string; orb: number }
export interface RelationshipBook {
  edition: "lunamu-relationship-1"; title: string; writer: string; model: string;
  labels: Record<"name"|"chartKeys"|"evidence"|"wheel"|"localTime"|"contents"|"aspects"|"forecast"|"unknown"|"score"|"scoring", string> &
    { sections: Record<BookKey|"appendix", string>; checks: string[]; worksheet: string; pairNote: string;
      worksheets: Partial<Record<BookKey, string[]>> };
  sky: { known: boolean; signs: string[]; points: BookPoint[]; houses: BookHouse[];
    aspects: {a: string; b: string; kind: string; label: string}[]; period: string[]; windows: BookWindow[];
    utc: string; zone: string; coordinates: string; houseSystem: string; engine: string; version: string };
  sections: BookSection[];
}

export function fullRelationshipBook(report: BookReport) {
  return report.access === "full" && report.full_state === "ready" && report.natal?.book?.edition === "lunamu-relationship-1"
    ? report.natal.book : undefined;
}

export function coverKeys(book: RelationshipBook) {
  const {points, houses} = book.sky;
  return [points.find(p => p.id === "venus"), points.find(p => p.id === "moon"), points.find(p => p.id === "mars"),
    houses.find(h => h.number === 5), houses.find(h => h.number === 7), points.find(p => p.id === "ascendant")]
    .filter((v): v is BookPoint | BookHouse => v != null)
    .map(v => [v.name, [v.position, "house" in v && v.house].filter(Boolean).join(" · ")]);
}

export function birthLine(report: BookReport, book: RelationshipBook) {
  const p = report.input.profile;
  return [p.birthplace, [p.birth_date, p.birth_time, p.birth_time && book.labels.localTime].filter(Boolean).join("  ")].filter(Boolean).join("   /   ");
}

export function bookSections(sections: BookSection[]) {
  // Archived books put the three questions about attraction, pace and habits last.
  return sections.map(section => section.key === "love"
    ? {...section, items: section.items.slice(-3)}
    : section);
}

function escapeMarkup(value: string | number) {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
}

const zodiac = ["Ari", "Tau", "Gem", "Can", "Leo", "Vir", "Lib", "Sco", "Sag", "Cap", "Aqu", "Pis"];
const planetTags: Record<string, string> = {sun:"Su",moon:"Mo",mercury:"Me",venus:"Ve",mars:"Ma",jupiter:"Ju",saturn:"Sa",uranus:"Ur",neptune:"Ne",pluto:"Pl"};
const chineseTags: Record<string, string> = {sun:"日",moon:"月",mercury:"水",venus:"金",mars:"火",jupiter:"木",saturn:"土",uranus:"天",neptune:"海",pluto:"冥"};
const hues = ["#F1DDCD", "#DEE8D9", "#DFE8EF", "#E9E1F0"];
const nightHues = ["#57344C", "#36374A", "#30355C", "#472E59"];
const nightAspects: Record<string,string> = {conjunction:"#EEC285",sextile:"#99DCBD",trine:"#99DCBD",square:"#F595A9",opposition:"#F595A9"};
const aspectColors: Record<string,string> = {conjunction:"#A2773B", sextile:"#477C72", trine:"#477C72", square:"#995E71", opposition:"#995E71"};
const xy = (a: number, r: number) => ({x: 175 + Math.cos(a * Math.PI / 180) * r, y: 175 - Math.sin(a * Math.PI / 180) * r});
const f = (n: number) => n.toFixed(2);
type XY = {x: number; y: number};
const line = (p: XY, q: XY, color: string, w = .7) => `<line x1="${f(p.x)}" y1="${f(p.y)}" x2="${f(q.x)}" y2="${f(q.y)}" stroke="${color}" stroke-width="${w}"/>`;
const circle = (p: XY, r: number, color: string, stroke = "none") => `<circle cx="${f(p.x)}" cy="${f(p.y)}" r="${r}" fill="${color}" stroke="${stroke}" stroke-width=".6"/>`;
const svgLabel = (p: XY, s: string, size: number, color: string) =>
  `<text x="${f(p.x)}" y="${f(p.y + size * .32)}" text-anchor="middle" font-family="NotoChinese" font-size="${size}" fill="${color}">${escapeMarkup(s)}</text>`;

export function wheelSvg(book: RelationshipBook, language: string, chart?: BookReport["chart"], night = false) {
  const sky = book.sky;
  const tones = night ? nightHues : hues;
  const colors = night ? nightAspects : aspectColors;
  const asc = sky.points.find(p => p.id === "ascendant")?.longitude;
  if (!sky.known || asc == null || sky.houses.length !== 12) {
    // A sign-only diagram has no house divisions, angles or invented degrees.
    const center = {x:175,y:175};
    const marks = [circle(center,143,night?"#372648":"#F4EFF4","#BBAFBA"),circle(center,113,night?"#1B142A":"#FFFCF7","#D9CFBC")];
    sky.signs.forEach((sign, i) => {
      const angle = 180 - i*30;
      const label = language === "zh" ? sign.replace(/座$/u,"") : zodiac[i];
      marks.push(line(xy(angle+15,114),xy(angle+15,143),"#C8B9BF"),svgLabel(xy(angle,129),label,9,night?"#F0C998":"#53445D"));
      const planets = sky.points.filter(p=>p.signIndex===i && p.id in planetTags);
      planets.forEach((p,j) => marks.push(svgLabel(xy(angle,102-j*12),
        (language === "zh" ? chineseTags : planetTags)[p.id],9,night?"#F9F2E8":"#614875")));
    });
    marks.push(circle(center,4,"#A3804C"));
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 350 350" width="350" height="350">'+marks.join("")+'</svg>';
  }
  const angle = (n: number) => (180 + n - asc + 360) % 360;
  const center = {x:175,y:175};
  const shapes: string[] = [];
  for (let i = 0; i < 12; i++) {
    const a = xy(angle(30*i), 146), b = xy(angle(30*i+30),146);
    shapes.push(`<path d="M175 175 L${f(a.x)} ${f(a.y)} A146 146 0 0 0 ${f(b.x)} ${f(b.y)}Z" fill="${tones[i%4]}"/>`);
  }
  shapes.push(circle(center,121,night?"#241933":"#FFFDF8","#C8BEAD"),circle(center,146,"none","#B9AA95"),circle(center,84,night?"#140F22":"#FAF6ED",night?"#79647C":"#E0D7C8"));
  for (let d = 0; d < 360; d += 5) shapes.push(line(xy(angle(d),121), xy(angle(d),d%30===0?146:d%10===0?127:124),"#B9B0A0",.5));
  for (let i=0; i<12; i++) {
    const h=sky.houses[i], next=sky.houses[(i+1)%12];
    shapes.push(svgLabel(xy(angle(i*30+15),134),language==="zh"?sky.signs[i].replace(/座$/u,""):zodiac[i],9,night?"#FFF1D8":"#3C3540"),
      line(xy(angle(h.longitude),86),xy(angle(h.longitude),121),i%3===0?"#AC8B5B":"#D3CABE",i%3===0?1.15:.6),
      svgLabel(xy(angle(h.longitude+(next.longitude-h.longitude+360)%360/2),96),String(h.number),7.3,night?"#D9C9DC":"#686064"));
  }
  const planets = sky.points.filter(p => p.id in planetTags && p.longitude != null);
  const connections = chart?.aspects?.map(a=>({a:a.planet1,b:a.planet2,kind:a.type})) ?? sky.aspects;
  for (const aspect of connections) {
    const p=planets.find(v=>v.id===aspect.a), q=planets.find(v=>v.id===aspect.b);
    if(p && q) shapes.push(line(xy(angle(p.longitude!),83),xy(angle(q.longitude!),83),colors[aspect.kind] || "#9C8398",1.15));
  }
  // Start after the largest gap so a cluster crossing zero degrees stays together.
  const ordered=planets.map(point=>({point,angle:angle(point.longitude!)})).sort((a,b)=>a.angle-b.angle);
  let start=0, largest=-1;
  ordered.forEach((v,i)=>{ const next=(i+1)%ordered.length, gap=(ordered[next].angle-v.angle+360)%360; if(gap>largest){largest=gap;start=next;} });
  const sequence=[...ordered.slice(start),...ordered.slice(0,start)];
  let previous=-Infinity;
  sequence.forEach(({point,angle:a})=>{
    const real = a < sequence[0].angle ? a+360 : a;
    const display = Math.max(real,previous+10.3);
    previous=display;
    const anchor=xy(a,117), tag=xy(display,102);
    const dark=["sun","moon","mercury"].includes(point.id);
    shapes.push(line(anchor,tag,"#7A687E"),circle(anchor,1.6,night?"#F0C998":"#67516C"),circle(tag,7.8,dark?"#513B5D":"#EEE7F0","#C4B5C9"),
      svgLabel(tag, (language==="zh"?chineseTags:planetTags)[point.id],8,dark?"#FFFFFF":"#382D3D"));
  });
  const mc=sky.points.find(p=>p.id==="midheaven")?.longitude;
  for(const [lon,name] of [[asc,"ASC"],[asc+180,"DSC"],...(mc==null?[]:[[mc,"MC"],[mc+180,"IC"]])] as [number,string][]) {
    shapes.push(line(xy(angle(lon),146),xy(angle(lon),152),"#A5824C"),svgLabel(xy(angle(lon),163),name,7.8,night?"#F0C998":"#846537"));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 350 350" width="350" height="350">${shapes.join("")}</svg>`;
}

export function pageNote(book: RelationshipBook, key: BookKey) {
  const {labels:l, sky} = book;
  if (key === "pair") return l.pairNote;
  if (!sky.known && ["love","partner","future"].includes(key)) return l.unknown;
  if (key === "love") return coverKeys(book).filter(([name])=>sky.houses.some(h=>h.name===name))
    .map(row=>row.join(" · ")).join("   /   ");
  if (key !== "partner") return "";
  return ["venus","saturn"].map(id=>sky.points.find(p=>p.id===id)).filter((p): p is BookPoint=>p!=null)
    .map(p=>[p.name,p.position,p.house].filter(Boolean).join(" · ")).join("   /   ");
}

export function transitTimeline(book: RelationshipBook) {
  const {period, windows} = book.sky;
  const start = Date.parse(period[0]+"T00:00:00Z"), end = Date.parse(period[1]+"T23:59:59Z");
  const markers = windows.map(w => {
    const x = 16 + 448 * Math.min(1,Math.max(0,(Date.parse(w.utc)-start)/(end-start)));
    return line({x,y:15},{x,y:30},"#795987",1.2)+circle({x,y:21},3.7,"#795987");
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="46" viewBox="0 0 480 46">'+
    line({x:16,y:21},{x:464,y:21},"#B99B67",1)+circle({x:16,y:21},2,"#B99B67")+circle({x:464,y:21},2,"#B99B67")+
    markers.join("")+svgLabel({x:31,y:38},period[0],8,"#675F62")+svgLabel({x:445,y:38},period[1],8,"#675F62")+'</svg>';
}
