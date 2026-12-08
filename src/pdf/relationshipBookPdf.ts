import type {Content, ContentText, Style, TDocumentDefinitions} from "pdfmake/interfaces";
import type {BookReport} from "./relationshipBook";
import {birthLine, bookSections, coverKeys, transitTimeline, pageNote, wheelSvg, type BookKey, type RelationshipBook} from "./relationshipBook";

const paper="#FBFAF6", ink="#2C2630", muted="#6D6569", accent="#62446F", gold="#A3804C", line="#DAD1C5";
const width=511;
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
const rule=(w=width): Content=>({canvas:[{type:"line",x1:0,y1:0,x2:w,y2:0,lineWidth:.55,lineColor:line}]});
// The four-point LUNAMU mark is vector artwork and stays sharp in print.
const mark='<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path fill="'+gold+'" d="M8 0C9.1 5.5 10.5 6.9 16 8C10.5 9.1 9.1 10.5 8 16C6.9 10.5 5.5 9.1 0 8C5.5 6.9 6.9 5.5 8 0Z"/></svg>';

export function relationshipPdf(report: BookReport, book: RelationshipBook,
  runs: (value:string,bold?:boolean)=>ContentText[]): TDocumentDefinitions {
  const l=book.labels, sky=book.sky, lang=report.input.profile.language;
  const txt=(value:string,style:Style={}):ContentText=>({text:runs(value,!!style.bold),...style});
  const note=(value:string):Content=>({table:{widths:["*"],body:[[{...txt(value,{fontSize:9.4,color:accent}),margin:[9,6,9,6],fillColor:"#F0EAF3"}]]},layout:"noBorders",margin:[0,12,0,0]});
  const head=(name:string,id:string):ContentText & {id:string}=>({...txt(name,{fontSize:23,bold:true,lineHeight:1.12}),id,margin:[0,0,0,10]});
  const table=(rows:string[][],sizes:("*"|"auto"|number)[],fs=9.3):Content=>({layout:{
    hLineWidth:i=>i===0?0:.45,hLineColor:()=>line,vLineWidth:()=>0,
    paddingLeft:()=>2,paddingRight:()=>3,paddingTop:()=>3,paddingBottom:()=>3,
  },table:{widths:sizes,body:rows.map(r=>r.map((v,i)=>txt(v,{fontSize:fs,color:i?ink:accent})))}});
  const sections=bookSections(book.sections);
  const directory=[...sections.map(s=>({id:s.key,title:s.title})),{id:"appendix",title:l.sections.appendix}];
  const chart=wheelSvg(book,lang,report.chart);
  const cover:Content[]=[
    {...head(book.title,"cover"),fontSize:27,margin:[0,0,0,10]},
    {...txt(birthLine(report,book),{fontSize:11,color:muted}),margin:[0,0,0,18]},rule(),
    {columns:[
      {width:307,stack:[{svg:chart,width:307},txt(sky.known ? l.wheel : l.unknown,{fontSize:8.7,color:muted,alignment:"center"})]},
      {width:"*",stack:[{...txt(l.chartKeys,{fontSize:12,bold:true}),margin:[0,12,0,13]},...coverKeys(book).flatMap(([label,value]):Content[]=>[
        txt(label,{fontSize:8.4,color:muted}),{...txt(value,{fontSize:11,bold:true,color:accent}),margin:[0,2,0,4]},rule(175),{text:"",margin:[0,0,0,10]},
      ])]},
    ],columnGap:18,margin:[0,12,0,18]},rule(),
    {...txt(l.contents,{fontSize:14,color:accent,bold:true}),margin:[0,20,0,10]},
  ];
  for(let i=0;i<directory.length;i+=3) {
    cover.push({columns:directory.slice(i,i+3).map(s=>({width:"*",stack:[
      {text:[{pageReference:"book-"+s.id,color:gold},"   ",...runs(s.title)],fontSize:9.7,linkToDestination:"book-"+s.id},
    ]})),columnGap:8,margin:[0,5,0,5]});
  }
  const content:Content[]=[...cover];
  for(const [index,page] of sections.entries()) {
    const number=index<7?String(index+1).padStart(2,"0")+"   ":"";
    content.push({...head(number+page.title,"book-"+page.key),pageBreak:"before"});
    content.push({...txt(chapterSubtitles[page.key][lang==="th"?1:0],{fontSize:10.5,color:muted}),margin:[0,0,0,8]});
    if(page.key==="future" && sky.period.length) content.push({...txt(sky.period.join("  —  "),{fontSize:10,color:muted}),margin:[0,0,0,8]});
    const journal=page.key==="journal";
    const long=page.items.reduce((sum,v)=>sum+v.text.length,0);
    const bodySize=journal?11.2:long>1350?10.8:12.35;
    for(const [index,q] of page.items.entries()){
      if(index) content.push(rule());
      content.push({unbreakable:true,stack:[
        {...txt(q.question,{fontSize:14.6,bold:true}),margin:[0,journal?8:16,0,journal?5:10]},
        {...txt(q.text,{fontSize:bodySize,lineHeight:1.34}),margin:[0,0,0,9]},
        {text:[...runs(l.evidence,true),"     ",...runs(q.evidence.join("   /   "))],fontSize:9,color:accent,lineHeight:1.14,margin:[0,0,0,journal?7:14]},
      ]});
    }
    const annotation=pageNote(book,page.key);
    if(annotation) content.push(note(annotation));
    if(page.key==="future" && sky.windows.length) {
      content.push({...txt(l.forecast,{fontSize:10,bold:true,color:accent}),margin:[0,9,0,3]},
        {svg:transitTimeline(book),width:width-16},table(sky.windows.map(w=>[w.utc.replace("T"," "),w.label,w.orb.toFixed(2)+"°"]),[125,"*",45],8.5));
    }
    const fields=l.worksheets[page.key];
    if(fields) content.push({...txt(l.worksheet,{fontSize:10.3,color:accent,bold:true}),margin:[0,12,0,7]},
      {columns:fields.map(f=>({width:"*",stack:[txt(f,{fontSize:9.1,color:muted}),{text:" ",margin:[0,4,0,3]},rule(140)]})),columnGap:12});
    if(journal) {
      content.push({...txt(l.score,{fontSize:13.6,color:accent,bold:true}),margin:[0,6,0,4]},
        {...txt(l.scoring,{fontSize:9,color:muted}),margin:[0,0,0,4]},table(l.checks.map(c=>[c,"____ / 2"]),["*",56],9.3));
    }
  }
  content.push({...head(l.sections.appendix,"book-appendix"),pageBreak:"before"},txt(birthLine(report,book),{fontSize:11.2}),
    {...txt([sky.zone,sky.utc,sky.coordinates].filter(Boolean).join("   /   "),{fontSize:9,color:muted}),margin:[0,4,0,12]},
    {columns:[{width:"*",stack:[table(sky.points.map(p=>[p.name,p.position,p.house]),["auto","*","auto"],8.7)]},
      ...(sky.houses.length?[{width:177,stack:[table(sky.houses.map(h=>[h.name,h.position]),["auto","*"],8.7)]}]:[])],columnGap:20});
  if(sky.aspects.length) content.push({...txt(l.aspects,{fontSize:13,bold:true}),margin:[0,15,0,5]},table(sky.aspects.map(a=>[a.label]),["*"],8.9));
  if(sky.windows.length) content.push({...txt(l.forecast,{fontSize:13,bold:true}),margin:[0,13,0,4]},
    table(sky.windows.map(w=>[w.utc.replace("T"," "),w.label,w.orb.toFixed(2)+"°"]),["auto","*","auto"],8.7));
  return {info:{title:book.title,author:"LUNAMU",creator:"LUNAMU",producer:"LUNAMU",subject:l.name},pageSize:"A4",pageMargins:[42,67,42,52],
    defaultStyle:{font:"NotoChinese",fontSize:11,color:ink},
    background:(_n,size)=>({canvas:[{type:"rect",x:0,y:0,w:size.width,h:size.height,color:paper}]}),
    header:()=>({stack:[{columns:[{svg:mark,width:12,margin:[0,2,0,0]},{width:57,text:"LUNAMU",fontSize:11.5,bold:true,color:gold},
      {...txt(l.name,{bold:true,fontSize:10}),width:"*"}],columnGap:5,margin:[0,0,0,9]},rule()],margin:[42,23,42,0]}),
    footer:(n,total)=>({stack:[rule(),{columns:[txt([report.input.profile.birth_date,report.input.profile.birth_time,l.localTime].filter(Boolean).join("  "),{fontSize:8,color:muted}),
      txt(String(n).padStart(2,"0")+" / "+total,{fontSize:8.8,color:accent,alignment:"right"})],margin:[0,7,0,0]}],margin:[42,0,42,0]}),
    content};
}
