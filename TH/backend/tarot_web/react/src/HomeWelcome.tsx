import * as React from 'react';
import {type FormEvent, useEffect, useRef, useState} from 'react';

type WelcomeProps = {
  language: 'zh' | 'th';
  portrait: string;
  utility?: React.ReactNode;
  guide?: React.ReactNode;
};

// The build renders the same introduction before the browser has downloaded React.
export function HomeWelcome({language, portrait, utility, guide}: WelcomeProps) {
  const [fullPortrait, setFullPortrait] = useState<string>();
  useEffect(() => {
    // Keep the embedded first paint until the full-size artwork loads.
    const image = new Image();
    image.onload = () => setFullPortrait(image.src);
    image.src = new URL('./mira-home-hd.webp', import.meta.url).href;
    return () => { image.onload = null; };
  }, []);

  const text = (zh: string, th: string) => language === 'th' ? th : zh;
  return <div className="studio-welcome">
    <section className="studio-hero">
      <div className="studio-portrait">
        <img src={fullPortrait ?? portrait} alt={language === 'th' ? 'มิรา ผู้นำทางไพ่ทาโรต์' : '神秘塔罗引导者米拉'} />
      </div>
      <div className="studio-intro"><h1>
        {text('HI～我是咨询师月光米拉','เรื่องรักในใจ')}<br/>
        <em>{text('你的疑惑，在这里会有答案','ค่อย ๆ เล่าให้ฟัง')}</em>
      </h1></div>
    </section>
    <div className="studio-utility">{utility}</div>
    <div className="studio-card">
      <p>{text('今天想聊什么？无论你有什么迷茫、纠结或者焦虑都可以开问我，让塔罗给你力量和指引。','วันนี้อยากคุยเรื่องอะไร? ถามมิราได้เลย ให้ไพ่ช่วยเติมกำลังใจและชี้แนวทางให้คุณ')}</p>
      {guide}
    </div>
  </div>;
}

type Language = 'zh' | 'th';
type HomeData = {language:Language;portrait:string;visitTotal:number;prompts:Record<Language,string>[][]};

const iconPaths = {
  back:'M19 12H5m6-6-6 6 6 6', arrow:'M5 12h14m-6-6 6 6-6 6',
  book:'M4 4h6a3 3 0 0 1 2 2 3 3 0 0 1 2-2h6v16h-6a3 3 0 0 0-2 1 3 3 0 0 0-2-1H4z M12 6v15',
  close:'m6 6 12 12M6 18 18 6', chat:'M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 1 1 17-5z',
  send:'m3 3 19 9-19 9 4-9zM7 12h15',
  refresh:'M4 11a8 8 0 0 1 13.7-5.7L20 8m0-5v5h-5M20 13A8 8 0 0 1 6.3 18.7L4 16m0 5v-5h5',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9.1 9a3 3 0 0 1 5.8 1c0 1.8-2.9 2.1-2.9 4m0 3h.01',
};

export function Icon({name}:{name:keyof typeof iconPaths}) {
  return <svg className="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]}/></svg>;
}

export function Header({language,portrait,consulting,setLanguage,onArchive}:{language:Language;portrait:string;consulting:boolean;setLanguage:(value:Language)=>void;onArchive:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <header className="site-header" id="site-header">
    {consulting?<div className="spread-session">
      <a data-tarot-button="nav_back" className="icon-button spread-session-back" href="#draw" aria-label={t('返回','กลับ')}><Icon name="back"/></a>
      <span className="spread-session-portrait"><img src={portrait} width="32" height="32" alt=""/></span>
      <span className="spread-session-name"><strong>{t('月光米拉','มิรา')}</strong><small>{t('塔罗咨询中','กำลังปรึกษาไพ่')}</small></span>
    </div>:<a data-tarot-button="nav_home" className="brand" href="#home" aria-label={t('FATE 首页','หน้าแรก FATE')}><span>✦ FATE</span><small>TAROT STUDIO</small></a>}
    <div className="header-actions">
      <button data-tarot-button="nav_archive" className="icon-button" type="button" onClick={onArchive} aria-label={t('我的报告','คำอ่านของฉัน')}><Icon name="book"/></button>
      <button data-tarot-button="nav_language" className="lang-switch" type="button" onClick={()=>setLanguage(language==='zh'?'th':'zh')}>{language==='zh'?'中文 / TH':'ไทย / 中文'}</button>
    </div>
  </header>;
}

export function DrawPresence({language,visitTotal}:{language:Language;visitTotal:number}) {
  const [prefix,suffix]=language==='th'
    ?['มี ',' คนเปิดไพ่แล้ว เพื่อมองสถานการณ์ตอนนี้ให้ชัดขึ้น']
    :['已有 ',' 人完成抽卡，看清当下困局'];
  return <p className="draw-presence">{prefix}<span data-tarot-visit-total="">{visitTotal}</span>{suffix}</p>;
}

export function Home({language,portrait,visitTotal,prompts,question,setQuestion,onStart,onPrivacy}:HomeData & {
  question:string;setQuestion:(value:string,presetId?:string)=>void;onStart:(question:string,topic:string)=>void;onPrivacy:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const [batch,setBatch]=useState(0);
  const input=useRef<HTMLTextAreaElement>(null);
  const revealComposer=useRef<()=>void>();
  useEffect(()=>{
    const field=input.current;
    const composer=field?.parentElement;
    const page=field?.closest<HTMLElement>('#root');
    if(!field||!composer||!page)return;

    const viewport=window.visualViewport;
    const appleTouchDevice=/iPhone|iPad|iPod/.test(navigator.userAgent)
      ||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    const huaweiBrowser=/HuaweiBrowser|OpenHarmony|HarmonyOS|ArkWeb/i.test(navigator.userAgent)
      &&(navigator.maxTouchPoints>0||/\b(?:Mobile|Phone|Tablet)\b/i.test(navigator.userAgent));
    const keyboard=(navigator as Navigator & {
      virtualKeyboard?:EventTarget & {boundingRect:DOMRectReadOnly}
    }).virtualKeyboard;
    let restingHeight=viewport?.height??document.documentElement.clientHeight;
    let measuredWhileFocused=false;
    let frame=0;
    let scrollSpace=0;
    const alignComposer=()=>{
      frame=0;
      const focused=document.activeElement===field;
      const layoutHeight=document.documentElement.clientHeight;
      const visibleHeight=viewport?.height??layoutHeight;
      const visibleTop=viewport?.offsetTop??0;
      const zoomed=Boolean(viewport&&viewport.scale!==1);
      const viewportInset=Math.max(0,Math.ceil(layoutHeight-visibleHeight));
      const keyboardRect=keyboard?.boundingRect;
      if(huaweiBrowser&&!zoomed){
        if(!focused){
          restingHeight=visibleHeight;
          measuredWhileFocused=false;
        }else if(keyboardRect?.height||Math.max(viewportInset,restingHeight-visibleHeight)>=120){
          measuredWhileFocused=true;
        }
      }
      if(!focused&&!scrollSpace)return;

      const gap=8;
      // On iOS the floating keyboard toolbar can cover part of the reported viewport.
      const bottomGap=appleTouchDevice&&viewportInset>=120?64:gap;
      const visibleBottom=visibleTop+visibleHeight;
      // Some Huawei web views report no viewport change when the keyboard overlays the page.
      const unreportedKeyboard=huaweiBrowser&&focused&&!zoomed&&!measuredWhileFocused;
      const reportedBottom=keyboardRect?.height?keyboardRect.top:visibleBottom;
      const usableBottom=unreportedKeyboard?visibleTop+visibleHeight*0.4:Math.min(visibleBottom,reportedBottom);
      const keyboardInset=zoomed?0:viewportInset+Math.ceil(visibleBottom-usableBottom);
      const nextSpace=keyboardInset?keyboardInset+bottomGap:0;
      if(nextSpace!==scrollSpace){
        scrollSpace=nextSpace;
        page.style.paddingBlockEnd=scrollSpace?`${scrollSpace}px`:'';
      }
      if(!focused||zoomed)return;

      const {top,bottom}=composer.getBoundingClientRect();
      const minTop=visibleTop+gap;
      const maxBottom=Math.max(usableBottom-bottomGap,minTop+bottom-top);
      const delta=bottom>maxBottom?Math.ceil(bottom-maxBottom):Math.floor(Math.min(0,top-minTop));
      if(delta)window.scrollBy({top:delta,behavior:'instant'});
    };
    const scheduleAlignment=()=>{if(!frame)frame=requestAnimationFrame(alignComposer)};
    revealComposer.current=scheduleAlignment;
    if(document.activeElement===field)scheduleAlignment();
    field.addEventListener('focus',scheduleAlignment);
    field.addEventListener('blur',scheduleAlignment);
    window.addEventListener('resize',scheduleAlignment);
    viewport?.addEventListener('resize',scheduleAlignment);
    viewport?.addEventListener('scroll',scheduleAlignment);
    keyboard?.addEventListener('geometrychange',scheduleAlignment);
    return()=>{
      cancelAnimationFrame(frame);
      field.removeEventListener('focus',scheduleAlignment);
      field.removeEventListener('blur',scheduleAlignment);
      window.removeEventListener('resize',scheduleAlignment);
      viewport?.removeEventListener('resize',scheduleAlignment);
      viewport?.removeEventListener('scroll',scheduleAlignment);
      keyboard?.removeEventListener('geometrychange',scheduleAlignment);
      page.style.paddingBlockEnd='';
      revealComposer.current=undefined;
    };
  },[]);
  const submit=(event:FormEvent)=>{
    event.preventDefault();
    const value=question.trim();
    if(value)onStart(value,'general');
  };
  return <main id="app" tabIndex={-1} className="studio-shell">
    <HomeWelcome language={language} portrait={portrait}
      utility={<DrawPresence language={language} visitTotal={visitTotal}/>}
      guide={<div className="studio-guide-footer">
        <a data-tarot-button="home_guide" className="small-info" href="#guide"><Icon name="help"/>{t('塔罗小知识','รู้จักไพ่')}<span aria-hidden="true">›</span></a>
        <button data-tarot-button="home_suggestions_refresh" type="button" className="suggestion-swap" aria-controls="studio-suggestion-list" onClick={()=>setBatch(value=>(value+1)%prompts.length)}><Icon name="refresh"/>{t('换一换','เปลี่ยน')}</button>
      </div>}/>
    <section className="studio-suggestions" aria-labelledby="topics-title">
      <h2 className="sr-only" id="topics-title">{t('不知道怎么问？','ยังไม่รู้จะถามอะไร?')}</h2>
      <div className="suggestion-list" id="studio-suggestion-list" aria-live="polite">
        {prompts[batch].map((item,index)=><button data-tarot-button={`home_suggestion_${batch+1}_${index+1}`} type="button" key={item.zh} className="suggestion-row" onClick={()=>{
          setQuestion(item[language],`home_suggestion_${batch+1}_${index+1}`);
          input.current?.focus({preventScroll:true});
          revealComposer.current?.();
        }}><span>{item[language]}</span><Icon name="arrow"/></button>)}
      </div>
    </section>
    <div className="studio-entry">
      <section className="studio-compose campaign-panel">
        <form id="question-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="question-text">{t('和米拉说说，你在意的事','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง')}</label>
          <div className="composer-box">
            <textarea ref={input} id="question-text" required maxLength={180} rows={2} value={question}
              onChange={event=>setQuestion(event.target.value)} placeholder={t('跟月光米拉说说你在意的事...','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง...')}/>
            <button data-tarot-button="home_question_submit" className="composer-submit" type="submit" hidden={!question.trim()} aria-label={t('提问抽牌','ถามแล้วเลือก')}><Icon name="send"/></button>
          </div>
          <div className="field-meta"><span id="character-count">{`${question.length}/180`}</span></div>
          <p className="studio-ai-note">{t('塔罗解读仅供参考','คำอ่านไพ่ใช้เพื่อเป็นข้อมูลอ้างอิงเท่านั้น')}</p>
        </form>
      </section>
    </div>
    <footer className="studio-footnote"><button data-tarot-button="home_privacy" type="button" onClick={onPrivacy}>{t('隐私与使用说明','ข้อมูลและการใช้งาน')}</button></footer>
  </main>;
}

export function InitialHome(data:HomeData) {
  const noop=()=>{};
  return <div className="relative min-h-screen">
    <a data-tarot-button="skip_content" className="sr-only skip-link" href="#app">Skip</a>
    <Header language={data.language} portrait={data.portrait} consulting={false} setLanguage={noop} onArchive={noop}/>
    <Home {...data} question="" setQuestion={noop} onStart={noop} onPrivacy={noop}/>
  </div>;
}
