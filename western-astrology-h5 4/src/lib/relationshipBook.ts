import type { LifeReport } from "./lifeReport";

export const bookKeys = ["love", "pair", "partner", "future", "reconnect", "marriage", "boundaries", "journal"] as const;
export type BookKey = typeof bookKeys[number];
export interface BookItem { question: string; text: string; evidence: string[] }
export interface BookSection { key: BookKey; title: string; items: BookItem[] }
interface BookPoint { id: string; name: string; longitude: number | null; position: string; house: string }
interface BookHouse { number: number; longitude: number; name: string; position: string }
export interface BookWindow { date: string; label: string; orb: number; samples: { date: string; orb: number }[]; progressedDate?: string; progressed?: string }
export interface RelationshipBook {
  edition: "relationship-book-1"; title: string; writer: string; model: string;
  labels: Record<"name"|"chartKeys"|"evidence"|"wheel"|"localTime"|"contents"|"aspects"|"forecast"|"unknown"|"score"|"scoring"|"orb"|"progressed"|"juno", string> &
    { sections: Record<BookKey|"appendix", string>; checks: string[]; worksheet: string; pairNote: string;
      zodiac?: string; fifthCusp?: string; seventhCusp?: string;
      worksheets: Partial<Record<BookKey, string[]>> };
  sky: { known: boolean; signs: string[]; points: BookPoint[]; houses: BookHouse[];
    aspects: {a: string; b: string; kind: string; label: string}[]; period: string[]; windows: BookWindow[];
    utc: string; zone: string; coordinates: string; houseSystem: string; engine: string; version: string; sensitivity: string };
  sections: BookSection[];
}

export function fullRelationshipBook(report: LifeReport) {
  return report.access === "full" && report.full_state === "ready" && report.natal?.book?.edition === "relationship-book-1"
    ? report.natal.book : undefined;
}

export function coverKeys(book: RelationshipBook) {
  const {points, houses} = book.sky;
  return [points.find(p => p.id === "venus"), points.find(p => p.id === "moon"), points.find(p => p.id === "mars"),
    houses.find(h => h.number === 5), houses.find(h => h.number === 7), points.find(p => p.id === "juno")]
    .filter((v): v is BookPoint | BookHouse => v != null)
    .map(v => {
      const cusp = "number" in v && (v.number === 5 ? book.labels.fifthCusp : book.labels.seventhCusp);
      return [cusp || v.name, [v.position, "house" in v && v.house].filter(Boolean).join(" · ")];
    });
}

export function birthLine(report: LifeReport, book: RelationshipBook) {
  const p = report.input.profile;
  return [p.birthplace, [p.birth_date, p.birth_time, p.birth_time && book.labels.localTime].filter(Boolean).join("  ")].join("   /   ");
}

export function birthTimeNote(book: RelationshipBook) {
  const {engine, sensitivity} = book.sky;
  // Older saved reports sometimes name the chart service inside this observation.
  return engine && sensitivity ? sensitivity.replaceAll(engine, book.labels.wheel) : sensitivity;
}

export function bookPages(book: RelationshipBook) {
  return book.sections.flatMap(s => s.key === "love"
    ? [{...s, anchor:s.key, items:s.items.slice(0, 3)}, {...s, anchor:"love-more", items:s.items.slice(3)}]
    : [{...s, anchor:s.key}]);
}

export function escapeMarkup(value: string | number) {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
}

const zodiac = ["Ari", "Tau", "Gem", "Can", "Leo", "Vir", "Lib", "Sco", "Sag", "Cap", "Aqu", "Pis"];
const planetTags: Record<string, string> = {sun:"Su",moon:"Mo",mercury:"Me",venus:"Ve",mars:"Ma",jupiter:"Ju",saturn:"Sa",uranus:"Ur",neptune:"Ne",pluto:"Pl"};
const chineseTags: Record<string, string> = {sun:"日",moon:"月",mercury:"水",venus:"金",mars:"火",jupiter:"木",saturn:"土",uranus:"天",neptune:"海",pluto:"冥"};
const hues = ["#F1DDCD", "#DEE8D9", "#DFE8EF", "#E9E1F0"];
const aspectColors: Record<string,string> = {conjunction:"#A2773B", sextile:"#477C72", trine:"#477C72", square:"#995E71", opposition:"#995E71"};
const xy = (a: number, r: number) => ({x: 175 + Math.cos(a * Math.PI / 180) * r, y: 175 - Math.sin(a * Math.PI / 180) * r});
const f = (n: number) => n.toFixed(2);
type XY = {x: number; y: number};
const line = (p: XY, q: XY, color: string, w = .7) => `<line x1="${f(p.x)}" y1="${f(p.y)}" x2="${f(q.x)}" y2="${f(q.y)}" stroke="${color}" stroke-width="${w}"/>`;
const circle = (p: XY, r: number, color: string, stroke = "none") => `<circle cx="${f(p.x)}" cy="${f(p.y)}" r="${r}" fill="${color}" stroke="${stroke}" stroke-width=".6"/>`;
const svgLabel = (p: XY, s: string, size: number, color: string) =>
  `<text x="${f(p.x)}" y="${f(p.y + size * .32)}" text-anchor="middle" font-family="NotoChinese" font-size="${size}" fill="${color}">${escapeMarkup(s)}</text>`;

export function wheelSvg(book: RelationshipBook, language: string) {
  const sky = book.sky;
  const asc = sky.points.find(p => p.id === "ascendant")?.longitude;
  if (!sky.known || asc == null || sky.houses.length !== 12) return "";
  const angle = (n: number) => (180 + n - asc + 360) % 360;
  const center = {x:175,y:175};
  const shapes: string[] = [];
  for (let i = 0; i < 12; i++) {
    const a = xy(angle(30*i), 146), b = xy(angle(30*i+30),146);
    shapes.push(`<path d="M175 175 L${f(a.x)} ${f(a.y)} A146 146 0 0 0 ${f(b.x)} ${f(b.y)}Z" fill="${hues[i%4]}"/>`);
  }
  shapes.push(circle(center, 121, "#FFFDF8", "#C8BEAD"), circle(center,146,"none","#B9AA95"),circle(center,84,"#FAF6ED","#E0D7C8"));
  for (let d = 0; d < 360; d += 5) shapes.push(line(xy(angle(d),121), xy(angle(d),d%30===0?146:d%10===0?127:124),"#B9B0A0",.5));
  for (let i=0; i<12; i++) {
    const h=sky.houses[i], next=sky.houses[(i+1)%12];
    shapes.push(svgLabel(xy(angle(i*30+15),134),language==="zh"?sky.signs[i].replace(/座$/u,""):zodiac[i],9,"#3C3540"),
      line(xy(angle(h.longitude),86),xy(angle(h.longitude),121),i%3===0?"#AC8B5B":"#D3CABE",i%3===0?1.15:.6),
      svgLabel(xy(angle(h.longitude+(next.longitude-h.longitude+360)%360/2),96),String(h.number),7.3,"#686064"));
  }
  const planets = sky.points.filter(p => p.id in planetTags && p.longitude != null);
  for (const aspect of sky.aspects.slice(0,5)) {
    const p=planets.find(v=>v.id===aspect.a), q=planets.find(v=>v.id===aspect.b);
    if(p && q) shapes.push(line(xy(angle(p.longitude!),83),xy(angle(q.longitude!),83),aspectColors[aspect.kind] || "#9C8398",1.15));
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
    shapes.push(line(anchor,tag,"#7A687E"),circle(anchor,1.6,"#67516C"),circle(tag,7.8,dark?"#513B5D":"#EEE7F0","#C4B5C9"),
      svgLabel(tag, (language==="zh"?chineseTags:planetTags)[point.id],8,dark?"#FFFFFF":"#382D3D"));
  });
  const mc=sky.points.find(p=>p.id==="midheaven")?.longitude;
  for(const [lon,name] of [[asc,"ASC"],[asc+180,"DSC"],...(mc==null?[]:[[mc,"MC"],[mc+180,"IC"]])] as [number,string][]) {
    shapes.push(line(xy(angle(lon),146),xy(angle(lon),152),"#A5824C"),svgLabel(xy(angle(lon),163),name,7.8,"#846537"));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 350 350" width="350" height="350">${shapes.join("")}</svg>`;
}

export function forecastRows(book: RelationshipBook) {
  const windows = book.sky.windows;
  const hasProgressions = windows.some(w => w.progressed);
  return windows.map(w => [w.date, w.label + " · " + w.orb.toFixed(2) + "°",
    ...(hasProgressions ? [w.progressed ? [w.progressedDate, book.labels.progressed, w.progressed].filter(Boolean).join(" · ") : ""] : [])]);
}

export function pageNote(book: RelationshipBook, anchor: string) {
  const {labels:l, sky} = book;
  if (anchor === "pair") return l.pairNote;
  if (!sky.known && ["love-more","partner","future"].includes(anchor)) return l.unknown;
  if (anchor === "love-more") return sky.houses.filter(h=>h.number===5||h.number===7)
    .map(h=>[h.number===5 ? l.fifthCusp || h.name : l.seventhCusp || h.name, h.position].join(" · ")).join("   /   ");
  const ids = anchor === "love" ? ["venus","moon"] : anchor === "partner" ? ["juno","saturn"] : [];
  return ids.map(id=>sky.points.find(p=>p.id===id)).filter((p): p is BookPoint=>p!=null)
    .map(p=>[p.name,p.position,p.house].filter(Boolean).join(" · ")).join("   /   ");
}

export function curveSvg(w: BookWindow) {
  const top = Math.max(.25, ...w.samples.map(s=>s.orb));
  const pts=w.samples.map((s,i)=>({x:27+i*158/Math.max(1,w.samples.length-1),y:51-39*s.orb/top}));
  if (pts.length < 2) return "";
  const marks = [0,Math.floor(pts.length/2),pts.length-1];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="204" height="70" viewBox="0 0 204 70">${line({x:27,y:12},{x:185,y:12},"#D8CFC4")}${line({x:27,y:51},{x:185,y:51},"#B9AD9C")}${svgLabel({x:12,y:12},top.toFixed(1)+"°",7,"#6B6269")}${svgLabel({x:12,y:51},"0°",7,"#6B6269")}<polyline points="${pts.map(p=>f(p.x)+","+f(p.y)).join(" ")}" fill="none" stroke="#467269" stroke-width="1.7"/>${circle(pts[marks[1]],2.3,"#A47C42")}${marks.map(i=>svgLabel({x:pts[i].x,y:62},w.samples[i].date.slice(5),7.5,"#675F62")).join("")}</svg>`;
}
