import { strToU8, zipSync } from 'fflate';
import { profileLabel, reportTitle } from './profile';
import type { Locale, Mode, Profile, Reading } from './profile';

export type Draft = { profile: Profile; mode: Mode; window: string; reading: Reading };

const escape = (s:string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const wordMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

type Block = {kind:'chapter'; title:string} | {kind:'section'; title:string; text:string}
  | {kind:'actions'; header:string[]; rows:string[][]};

// Keep the same order and action table in the web preview, clipboard and Word.
export function reportBlocks(reading:Reading, lang:Locale) {
  const blocks:Block[]=[];
  for(const s of reading.sections) {
    if(s.chapter)blocks.push({kind:'chapter',title:s.chapter[lang]});
    if(!s.signal) {
      blocks.push({kind:'section',title:s.title[lang],text:s.text[lang]});
      continue;
    }
    const row=[s.title[lang],s.text[lang],s.signal[lang]];
    const previous=blocks[blocks.length-1];
    if(previous?.kind==='actions')previous.rows.push(row);
    else blocks.push({kind:'actions',rows:[row],header:lang==='th'
      ?['ด้าน','สิ่งที่ลองทำได้ในสัปดาห์นี้','สัญญาณที่บอกว่าดีขึ้น']
      :['运势','本周可以做的事','怎样看出有改善']});
  }
  return blocks;
}

export function replyText(reading:Reading, lang:Locale) {
  return [reading.intro[lang],...reportBlocks(reading,lang).map(block=>{
    if(block.kind==='chapter')return block.title;
    if(block.kind==='actions')return block.rows.map(([topic,action,signal])=>
      [topic,block.header[1]+'　'+action,block.header[2]+'　'+signal].join('\n')).join('\n\n');
    return block.title+'\n'+block.text;
  })].join('\n\n');
}

export function wordFile(d:Draft, lang:Locale) {
  const th=lang==='th';
  function para(text:string,size:number,bold=false,color='272132',before=0,after=90,heading=false,newPage=false) {
    const font=th?'Leelawadee UI':'Microsoft YaHei';
    const runs = text.trim().split(/\r?\n/).map((s,i)=>(i?'<w:br/>':'')+'<w:t xml:space="preserve">'+escape(s)+'</w:t>').join('');
    return '<w:p><w:pPr>'+(heading?'<w:keepNext/>':'')+(newPage?'<w:pageBreakBefore/>':'')+'<w:widowControl/>'+
      '<w:spacing w:before="'+before+'" w:after="'+after+'" w:line="315" w:lineRule="auto"/>'+
      (heading?'<w:outlineLvl w:val="0"/>':'')+'</w:pPr><w:r><w:rPr>'+
      '<w:rFonts w:ascii="'+font+'" w:hAnsi="'+font+'" w:eastAsia="Microsoft YaHei" w:cs="Leelawadee UI"/>'+
      (bold?'<w:b/><w:bCs/>':'')+'<w:color w:val="'+color+'"/><w:sz w:val="'+size+'"/><w:szCs w:val="'+size+'"/>'+
      (th?'<w:cs/>':'')+'<w:lang w:val="'+(th?'th-TH':'zh-CN')+'" w:eastAsia="zh-CN" w:bidi="th-TH"/></w:rPr>'+runs+'</w:r></w:p>';
  }
  const body = [
    para('L U N A M U',19,true,'765486',0,160),
    para(reportTitle(d.mode,d.window,lang),36,true,'241A37',0,80,true),
    para((th?'เกิดวันที่ ':'出生日期　')+profileLabel(d.profile,lang),21,false,'665F74',0,200),
    para(d.reading.intro[lang],25,true,'603F7F',0,170),
  ];
  function actionTable(header:string[],rows:string[][]) {
    const widths=[1570,4150,3690];
    const borders=['top','bottom','left','right','insideH','insideV']
      .map(k=>'<w:'+k+' w:val="single" w:sz="5" w:color="DBD4E5"/>').join('');
    return '<w:tbl><w:tblPr><w:tblW w:w="9410" w:type="dxa"/><w:tblBorders>'+borders+
      '</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>'+
      '<w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>'+
      widths.map(width=>'<w:gridCol w:w="'+width+'"/>').join('')+'</w:tblGrid>'+
      [header,...rows].map((row,i)=>'<w:tr><w:trPr><w:cantSplit/>'+(i?'':'<w:tblHeader/>')+'</w:trPr>'+
        row.map((value,j)=>'<w:tc><w:tcPr><w:tcW w:w="'+widths[j]+'" w:type="dxa"/>'+
          (i?'':'<w:shd w:val="clear" w:fill="F1EDF7"/>')+'</w:tcPr>'+
          para(value,th?22:21,!i||!j,'342546',75,75)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
  }
  for(const [i,block] of reportBlocks(d.reading,lang).entries()) {
    if(block.kind==='chapter')body.push(para(block.title,30,true,'603F7F',205,95,true,i>0));
    else if(block.kind==='actions')body.push(actionTable(block.header,block.rows));
    else {
      body.push(para(block.title,27,true,'342546',145,60,true,d.mode==='year' && [3,5,11].includes(i)));
      body.push(para(block.text,th?24:23));
    }
  }
  const doc='<w:document xmlns:w="'+w+'"><w:body>'+body.join('')+
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1248" w:bottom="1060" w:left="1248" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>';
  const bytes=zipSync({
    '[Content_Types].xml':strToU8(xml+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="'+wordMime+'.main+xml"/></Types>'),
    '_rels/.rels':strToU8(xml+'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml':strToU8(xml+doc),
  });
  return new Blob([new Uint8Array(bytes)],{type:wordMime});
}

export function downloadWord(d:Draft,lang:Locale) {
  const url=URL.createObjectURL(wordFile(d,lang));
  const a=document.createElement('a');
  a.href=url;
  a.download=[d.profile.date,reportTitle(d.mode,d.window,lang),d.window==='natal'?'':d.window,lang==='zh'?'中文':'TH'].filter(Boolean).join('-')+'.docx';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
