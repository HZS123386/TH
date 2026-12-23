import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { loadRegions } from '../regions';
import { blank, birthClock, birthDate, parseProfile, profileLabel, questionIn, questionWindow, reportTitle } from './profile';
import { generate } from './client';
import {emptyThread} from './useConversations';
import {readIntake,requestWindow,matchReading,repeatNotice} from './consultation';
import { wordFile } from './word';

describe('studio intake',()=>{
  beforeAll(async()=>loadRegions(undefined,{includeUS:false}),15000);
  it.each([
    ['พุธ23ธ.ค2535ราชบุรีน่าจะเช้าไม่ทราบเวลาเกิด','1992-12-23','','ราชบุรี'],
    ['23 สิงหา 2535 เวลา 07.32','1992-08-23','07:32',undefined],
    ['เกิดวันที่12 มกราคม 2542 13.25 เชียงใหม่','1999-01-12','13:25','เชียงใหม่'],
    ['19/02/2543 จ.สุพรรณบุรี ไม่ทราบเวลาเกิด','2000-02-19','','สุพรรณบุรี'],
    ['25 ตุลาคม 1997 เวลา 07.05 น. จังหวัดขอนแก่น ประเทศไทย','1997-10-25','07:05','ขอนแก่น'],
    ['22 มี.ค. 2520 สถานที่เกิด กรุงเทพมหานคร','1977-03-22','','กรุงเทพมหานคร'],
    ['1996年09月12日，6点04，河北省沧州市','1996-09-12','06:04','เมืองชางโจว'],
    ['18 พฤศจิกายนต์ 2536 สถานที่เกิดพิจิตร','1993-11-18','','พิจิตร'],
  ])('reads %s',(raw,date,time,place)=>{
    const p=parseProfile(raw);
    expect([p.date,p.time,p.city?.name.th]).toEqual([date,time,place]);
  });
  it('takes only a matching time, supports Thai digits and question years',()=>{
    expect(birthDate('๒๖ สิงหาคม ๒๕๒๕')).toBe('1982-08-26');
    expect(birthClock('๑๓.๒๕ น.')).toBe('13:25');
    expect(birthDate('31/2/2525')).toBe('');
    expect(birthClock('26.08.2525')).toBe('');
    expect(birthClock('24:60')).toBe('');
    const q=questionIn('15 พฤศจิกายน 2537\nมีความก้าวหน้าเรื่องงานไหมคะปี2570');
    expect(q).toBe('มีความก้าวหน้าเรื่องงานไหมคะปี2570');
    expect(questionWindow(q,'2026-12-17')).toBe('2027');
    expect(questionWindow('明年事业','2026-12-17')).toBe('2027');
  });
  afterEach(()=>{vi.unstubAllGlobals();});
  const user={username:'staff',csrf:'test-csrf',expires:0};
  it('sends the selected dates and coordinates to the staff service without a browser chart',async()=>{
    const profile=parseProfile('10 มกราคม 2543 13.29 เชียงใหม่');
    expect(profileLabel(profile,'th')).toContain('2543');
    expect(reportTitle('year','2027','th')).toContain('2570');
    const post=vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch',post);
    const thread=emptyThread();
    thread.revision=1;
    thread.draft={...thread.draft,...profile,city_id:profile.city!.id,mode:'question',question:'  工作  '};
    await generate(user,thread,'2027',false,new AbortController().signal);
    expect(post).toHaveBeenCalledOnce();
    const [url,options]=post.mock.calls[0];
    expect(url).toBe('/api/admin/studio/generate');
    expect(options.headers['X-CSRF-Token']).toBe(user.csrf);
    expect(JSON.parse(options.body)).toEqual({thread_id:thread.id,revision:1,force:false,reply_to:null,mode:'question',window:'2027',zone:'Asia/Bangkok',
      birth_date:'2000-01-10',birth_time:'13:29',latitude:profile.city!.latitude,longitude:profile.city!.longitude,question:'工作'});
  });
  it('preserves missing details and clearly surfaces RoxyAPI failures without a fallback',async()=>{
    const post=vi.fn().mockResolvedValue(Response.json({code:'roxy_invalid_response'},{status:503}));
    vi.stubGlobal('fetch',post);
    const thread=emptyThread();
    thread.draft.date='1996-09-12';
    await expect(generate(user,thread,'2026-12-17',false,new AbortController().signal)).rejects.toThrow('RoxyAPI');
    expect(post).toHaveBeenCalledOnce();
    expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({birth_time:null,latitude:null,longitude:null});
  });
  it('keeps prior questions separate from the latest screenshot request and preserves the conversation ID',()=>{
    const base=emptyThread();
    expect(base.id).not.toBe(emptyThread().id);
    const p=readIntake(base.draft,'',{birth_date:'1996-09-12',birth_time:'14:20',place:'เชียงใหม่',
      mode:'question',question:'ปี 2570 งานจะดีไหม',year:'2027',covered:'',history:'已发年度报告'});
    expect(p.city_id).toBeTruthy();
    expect(p.notes).toBe('已发年度报告');
    expect(requestWindow(p)).toBe('2027');
    const reply=readIntake({...p,reply_to:'source'},'下一步怎么准备？');
    expect(reply.reply_to).toBe('source');
    const unknownCity=readIntake(p,'',{birth_date:'',birth_time:'',place:'未识别小镇',mode:'question',question:'换工作吗',year:'',history:'',covered:''});
    expect(unknownCity.city_id).toBe('');
    expect(readIntake(p,'明年感情怎么样？').date).toBe('1996-09-12');
    expect(()=>readIntake(p,'2000年1月1日')).toThrow('出生日期与当前会话不同');
    expect(readIntake(base.draft,'1996年9月12日 生成2027年运势报告').mode).toBe('year');
  });
  it('reuses matching questions but not other periods or profiles',()=>{
    const p={...emptyThread().draft,date:'1996-09-12',mode:'question' as const,question:'工作 呢？'};
    const entry={id:'one',created_at:'',subject:{mode:p.mode,window:'2027',birth_date:p.date,birth_time:null,
      latitude:null,longitude:null,place:'',city_id:'',question:'工作呢',zone:p.zone},
      reading:{intro:{zh:'建议',th:'คำตอบ'},sections:[]}};
    expect(matchReading([entry],p,'2027')?.id).toBe('one');
    expect(matchReading([entry],p,'2028')).toBeUndefined();
    expect(matchReading([entry],{...p,time:'12:00'},'2027')).toBeUndefined();
    expect(matchReading([entry],{...p,reply_to:'other'},'2027')).toBeUndefined();
  });
  it('asks before repeating imported or differently focused reports, without blocking new questions',()=>{
    const p={...emptyThread().draft,date:'1996-09-12',mode:'year' as const,notes:'客服已发送佛历2570年年度运势报告。'};
    expect(repeatNotice([],p,'2027')?.message).toContain('已发送');
    expect(repeatNotice([],p,'2028')).toBeUndefined();
    expect(repeatNotice([],{...p,notes:'客户想要2027年度报告，尚未发送'},'2027')).toBeUndefined();
    expect(repeatNotice([],{...p,mode:'question'},'2027')).toBeUndefined();
    expect(repeatNotice([],{...p,mode:'question',covered:'已经回复'},'2027')?.message).toBe('已经回复');
    const daily={...p,mode:'daily' as const,notes:'2025-11-16 已发当日运势'};
    expect(repeatNotice([],daily,'2025-11-16')).toBeDefined();
    expect(repeatNotice([],daily,'2025-11-17')).toBeUndefined();
    const entry={id:'old',created_at:'',subject:{mode:p.mode,window:'2027',birth_date:p.date,birth_time:null,
      latitude:null,longitude:null,place:'',city_id:'',question:'工作',zone:p.zone},
      reading:{intro:{zh:'建议',th:'คำตอบ'},sections:[]}};
    expect(matchReading([entry],p,'2027')).toBeUndefined();
    expect(repeatNotice([entry],p,'2027')?.turn?.id).toBe('old');
  });
  it('exports a real, language-specific DOCX with no footer or shared data',async()=>{
    const pair={zh:'中国 & <测试>',th:'ภาษาไทย'};
    const f=wordFile({profile:{...blank(),date:'1996-09-12'},mode:'daily',window:'2026-12-17',
      reading:{intro:pair,sections:[{title:pair,text:pair}]}},'zh');
    const zip=unzipSync(new Uint8Array(await f.arrayBuffer()));
    expect(Object.keys(zip).some(n=>n.includes('footer'))).toBe(false);
    const doc=strFromU8(zip['word/document.xml']);
    expect(doc).toContain('中国 &amp; &lt;测试&gt;');
    expect(doc).not.toContain('ภาษาไทย');
    expect(doc).not.toContain('footerReference');
  });
});
