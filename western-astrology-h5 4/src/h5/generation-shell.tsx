import {Suspense,lazy,useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './generation-shell.css';
import BirthForm from './birth-form';

type Profile = {birth_date?:string};
type GenerationState = {
  title:string;
  message:string;
  percent:number;
  target:number;
  reportId?:string;
  profile?:Profile;
  phase?:'queued'|'generating'|'ready';
};
type GenerationEvent = CustomEvent<Partial<GenerationState>>;
type ShellLabels = {
  title:string;
  basics:string;
  placements:string;
  reading:string;
  complete:string;
  preparing:string;
  birthDate:string;
};

declare global {
  interface Window {
    fateBirthCopies?:Record<string,{shell?:Partial<ShellLabels>;[key:string]:unknown}>;
    fateH5?:{
      ownerKey?:()=>string;
      metaBrowser?:string;
      exportDocument?:(payload:string,format:string)=>Promise<string>;
      trackFailure?:(path:string,code:string,method:string)=>void;
      trackActivity?:(payload:string,key:string,endpoint:string)=>void;
      reportReady?:()=>void;
      today?:(zone:string)=>string;
      visitContext?:()=>string;
      warmReportExperience?:()=>Promise<unknown>;
      trackViewReadingClick?:()=>Promise<void>;
    };
    fateBoot?:{fail?:(reason?:string)=>void;ready?:()=>void};
    fateWarmReactReport?:()=>Promise<unknown>;
    fateOpenReactReport?:(reportId:string)=>boolean;
  }
}

const defaults:Record<string,ShellLabels> = {
  zh:{title:'正在解读你的星盘',basics:'基础信息',placements:'星体与宫位',reading:'运程解读',complete:'你的解读已准备好',preparing:'星盘已就绪，正在等待首段解读',birthDate:'出生日期'},
  th:{title:'กำลังอ่านแผนที่ดวงดาวของคุณ',basics:'ข้อมูลพื้นฐาน',placements:'ดาวและเรือน',reading:'อ่านดวง',complete:'คำอ่านดวงของคุณพร้อมแล้ว',preparing:'แผนที่ดวงดาวพร้อมแล้ว กำลังรอคำอ่านส่วนแรก',birthDate:'วันเกิด'},
  en:{title:'Reading your birth chart',basics:'Basic details',placements:'Planets and houses',reading:'Reading',complete:'Your reading is ready',preparing:'Your chart is ready. Preparing the first reading',birthDate:'Birth date'},
  vi:{title:'Đang đọc bản đồ sao của bạn',basics:'Thông tin cơ bản',placements:'Hành tinh và cung nhà',reading:'Luận giải',complete:'Bản luận giải đã sẵn sàng',preparing:'Bản đồ sao đã sẵn sàng, đang chuẩn bị phần luận giải đầu tiên',birthDate:'Ngày sinh'},
  my:{title:'သင့်မွေးရာပါကြယ်ဇယားကို ဖတ်နေသည်',basics:'အခြေခံအချက်အလက်',placements:'ဂြိုဟ်နှင့်အိမ်များ',reading:'ဖတ်ချက်',complete:'သင့်ဖတ်ချက် အဆင်သင့်ဖြစ်ပါပြီ',preparing:'ကြယ်ဇယားအဆင်သင့်ဖြစ်ပြီး ပထမဖတ်ချက်ကို ပြင်ဆင်နေသည်',birthDate:'မွေးသက္ကရာဇ်'},
  km:{title:'កំពុងអានផែនទីតារារបស់អ្នក',basics:'ព័ត៌មានមូលដ្ឋាន',placements:'ភព និងផ្ទះ',reading:'ការអាន',complete:'ការអានរបស់អ្នករួចរាល់',preparing:'ផែនទីតារារួចរាល់ កំពុងរៀបចំការអានដំបូង',birthDate:'ថ្ងៃកំណើត'},
  lo:{title:'ກຳລັງອ່ານແຜນດວງດາວຂອງທ່ານ',basics:'ຂໍ້ມູນພື້ນຖານ',placements:'ດາວ ແລະ ເຮືອນ',reading:'ຄຳອ່ານ',complete:'ຄຳອ່ານຂອງທ່ານພ້ອມແລ້ວ',preparing:'ແຜນດວງພ້ອມແລ້ວ ກຳລັງກຽມຄຳອ່ານສ່ວນທຳອິດ',birthDate:'ວັນເກີດ'},
  ms:{title:'Membaca carta kelahiran anda',basics:'Maklumat asas',placements:'Planet dan rumah',reading:'Tafsiran',complete:'Tafsiran anda sudah tersedia',preparing:'Carta sudah tersedia. Menyediakan tafsiran pertama',birthDate:'Tarikh lahir'},
  id:{title:'Membaca bagan kelahiran Anda',basics:'Informasi dasar',placements:'Planet dan rumah',reading:'Pembacaan',complete:'Pembacaan Anda sudah siap',preparing:'Bagan sudah siap. Menyiapkan pembacaan pertama',birthDate:'Tanggal lahir'}
};

const language = document.documentElement.lang || 'th';
const labels:ShellLabels = {...(defaults[language] || defaults.th),...window.fateBirthCopies?.[language]?.shell};
const ReportRoute = lazy(() => import('./report-route'));
window.fateWarmReactReport = () => import('./report-route');

function H5Root({host,initial}:{host:HTMLElement;initial:GenerationState}) {
  const [reportId,setReportId] = useState(reportIdFromLocation());
  const information = /\/(privacy|support)\.html$/u.exec(location.pathname)?.[1] as 'privacy'|'support'|undefined;
  useEffect(() => {
    if (!reportId) return;
    const birth = document.getElementById('fate-birth');
    if (birth) birth.hidden = true;
    document.documentElement.removeAttribute('data-birth-visible');
  },[reportId]);
  useEffect(() => {
    const open = (event:Event) => {
      const id = (event as CustomEvent<{reportId?:string}>).detail?.reportId;
      if (!id || !/^[A-Za-z0-9_-]{8,128}$/u.test(id)) return;
      host.hidden = false;
      setReportId(id);
    };
    window.addEventListener('fate-react-report-open',open);
    return () => window.removeEventListener('fate-react-report-open',open);
  },[host]);
  return information ? <InformationPage kind={information}/>
    : reportId
    ? <Suspense fallback={<GenerationShell initial={{...initial,reportId}}/>}><ReportRoute key={reportId} reportId={reportId}/></Suspense>
    : <GenerationShell initial={initial}/>;
}

function InformationPage({kind}:{kind:'privacy'|'support'}) {
  const language=document.documentElement.lang;
  const translations:Record<string,{privacyTitle:string;privacy:string[];supportTitle:string;support:string[];back:string}>={
    zh:{privacyTitle:'隐私与资料使用说明',privacy:['出生资料仅用于排盘、生成解读及恢复您本人创建的报告。','报告访问凭据保存在当前浏览器；服务端会按隐私政策保存生成所需资料。','您可以联系支持团队查询或申请删除相关资料。'],supportTitle:'帮助与支持',support:['请保留报告编号，并说明所用浏览器、手机型号和遇到问题的步骤。','如果页面暂时无法打开，请先检查网络，再重新打开原链接。'],back:'返回首页'},
    th:{privacyTitle:'นโยบายความเป็นส่วนตัวและการใช้ข้อมูล',privacy:['ข้อมูลวัน เวลา และสถานที่เกิดใช้เพื่อคำนวณดวง สร้างคำอ่าน และเปิดรายงานของคุณอีกครั้งเท่านั้น','ข้อมูลสำหรับเปิดรายงานจะเก็บไว้ในเบราว์เซอร์นี้ และระบบจัดเก็บข้อมูลที่จำเป็นตามนโยบายความเป็นส่วนตัว','ติดต่อทีมสนับสนุนเพื่อสอบถามหรือขอลบข้อมูลได้'],supportTitle:'ช่วยเหลือและติดต่อ',support:['โปรดเก็บเลขที่รายงาน พร้อมแจ้งเบราว์เซอร์ รุ่นโทรศัพท์ และขั้นตอนที่พบปัญหา','หากหน้าเว็บเปิดไม่ได้ชั่วคราว ให้ตรวจสอบเครือข่ายแล้วเปิดลิงก์เดิมอีกครั้ง'],back:'กลับหน้าหลัก'},
    en:{privacyTitle:'Privacy and data use',privacy:['Birth details are used only to calculate the chart, generate the reading, and restore reports you created.','Report access credentials stay in this browser; required generation data is stored according to the privacy policy.','Contact support to ask about or request deletion of related data.'],supportTitle:'Help and support',support:['Keep the report ID and include your browser, phone model, and the steps that caused the issue.','If the page is temporarily unavailable, check the connection and reopen the original link.'],back:'Back to home'}
  };
  const copy=translations[language]||translations.en;
  const title=kind==='privacy'?copy.privacyTitle:copy.supportTitle;
  const paragraphs=kind==='privacy'?copy.privacy:copy.support;
  useEffect(()=>{document.title=`FATE — ${title}`;window.fateBoot?.ready?.()},[title]);
  return <main className="fate-information-page"><div className="fate-generation-status-brand">✦ FATE</div><h1>{title}</h1>{paragraphs.map(paragraph=><p key={paragraph}>{paragraph}</p>)}<a href="./">{copy.back}</a></main>;
}

window.fateOpenReactReport = reportId => {
  if (!/^[A-Za-z0-9_-]{8,128}$/u.test(reportId)) return false;
  if (window.fateBoot) (window.fateBoot as typeof window.fateBoot & {openingReportId?:string}).openingReportId = reportId;
  window.dispatchEvent(new CustomEvent('fate-react-report-open',{detail:{reportId}}));
  return true;
};

function reportIdFromLocation() {
  if (!/\/report\.html$/u.test(location.pathname)) return undefined;
  const value = new URLSearchParams(location.search).get('id') || '';
  return /^[A-Za-z0-9_-]{8,128}$/u.test(value) ? value : undefined;
}

function currentState(host:HTMLElement):GenerationState {
  const text = (id:string) => host.querySelector<HTMLElement>('#' + id)?.textContent?.trim() || '';
  return {
    title:labels.title || text('fate-generation-status-title'),
    message:labels.preparing || text('fate-generation-status-message'),
    percent:0,
    target:0,
    reportId:reportIdFromLocation()
  };
}

function clamp(value:unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0,Math.min(100,Math.round(number))) : 0;
}

function GenerationShell({initial}:{initial:GenerationState}) {
  const [content,setContent] = useState(initial);
  const [appReady,setAppReady] = useState(false);
  const readyAt = useRef(0);
  const reportId = content.reportId || reportIdFromLocation();
  const steps = useMemo(() => [labels.basics,labels.placements,labels.reading],[]);

  useEffect(() => {
    const update = (event:Event) => {
      const detail = (event as GenerationEvent).detail || {};
      setContent(previous => ({...previous,...detail,
        percent:detail.percent == null ? previous.percent : clamp(detail.percent),
        target:detail.target == null ? previous.target : clamp(detail.target)
      }));
    };
    const ready = () => setAppReady(true);
    window.addEventListener('fate-generation-state',update);
    window.addEventListener('fate-app-ready',ready,{once:true});
    return () => {
      window.removeEventListener('fate-generation-state',update);
      window.removeEventListener('fate-app-ready',ready);
    };
  },[]);

  useEffect(() => {
    if (appReady || content.percent >= content.target) return;
    const timer = window.setInterval(() => setContent(previous => {
      if (previous.percent >= previous.target) return previous;
      const distance = previous.target - previous.percent;
      return {...previous,percent:Math.min(previous.target,previous.percent + (distance > 24 ? 2 : 1))};
    }),90);
    return () => window.clearInterval(timer);
  },[appReady,content.percent,content.target]);

  useEffect(() => {
    if (!reportId || appReady) return;
    let stopped = false;
    let finished = false;
    let timer = 0;
    const poll = async () => {
      try {
        const owner = window.fateH5?.ownerKey?.() || '';
        const response = await fetch('/api/life-reports/' + encodeURIComponent(reportId),{
          headers:{'Accept-Language':language,...(owner ? {'X-Report-Key':owner} : {})},
          cache:'no-store'
        });
        if (!response.ok) throw Error(String(response.status));
        const report = await response.json();
        if (stopped) return;
        const state = report.preview_state === 'ready' ? 'ready' : report.preview_state === 'queued' ? 'queued' : 'generating';
        const reported = clamp(report.preview_generation_progress?.percent);
        const fallback = state === 'ready' ? 100 : state === 'queued' ? 5 : 12;
        const target = Math.max(reported,fallback);
        if (state === 'ready') {
          finished = true;
          if (!readyAt.current) readyAt.current = Date.now();
        }
        setContent(previous => ({
          ...previous,
          reportId,
          profile:report.input?.profile || previous.profile,
          phase:state,
          target:Math.max(previous.target,target),
          message:state === 'ready' ? labels.complete : previous.message || labels.preparing
        }));
      } catch { /* Flutter keeps its own retry and error handling. */ }
      if (!stopped && !finished) timer = window.setTimeout(poll,1200);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  },[appReady,reportId]);

  useEffect(() => {
    if (appReady || content.phase !== 'ready' || !readyAt.current || !window.fateH5?.metaBrowser) return;
    const timer = window.setInterval(() => {
      if (Date.now() - readyAt.current < 8000 || !document.documentElement.hasAttribute('data-opening-report')) return;
      const key = 'fate-report-recovery:' + reportId;
      try {
        const previous = Number(sessionStorage.getItem(key) || 0);
        if (Date.now() - previous < 120000) return;
        sessionStorage.setItem(key,String(Date.now()));
      } catch { return; }
      location.reload();
    },500);
    return () => window.clearInterval(timer);
  },[appReady,content.phase,reportId]);

  const completedSteps = content.phase === 'ready' ? 3 : content.target >= 66 ? 2 : content.target >= 24 ? 1 : 0;
  return <div className="fate-generation-panel mx-auto w-full max-w-[560px]">
    <div className="fate-generation-status-brand select-none" aria-hidden="true">✦ FATE</div>
    <h1 id="fate-generation-status-title">{labels.title || content.title}</h1>
    <section className="fate-generation-details" aria-label={labels.basics}>
      <h2>{labels.basics}</h2>
      {content.profile?.birth_date && <p><span>{labels.birthDate}</span><strong>{content.profile.birth_date}</strong></p>}
    </section>
    <section className="fate-generation-progress-card">
      <ol className="fate-generation-steps">
        {steps.map((step,index) => <li key={step} data-complete={index < completedSteps || undefined}>
          <span>{index < completedSteps ? '✓' : index + 1}</span>{step}
        </li>)}
      </ol>
      <p id="fate-generation-status-message">{content.phase === 'ready' ? labels.complete : content.message || labels.preparing}</p>
      <div className="fate-generation-meter-row">
        <div className="fate-generation-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={content.percent}>
          <span className="fate-shell-progress" style={{width:content.percent + '%'}}><i aria-hidden="true">✦</i></span>
        </div>
        <strong data-testid="generation-percent">{content.percent}%</strong>
      </div>
    </section>
  </div>;
}

const host = document.getElementById('fate-generation-status');
if (host) {
  const initial = currentState(host);
  const reportId = reportIdFromLocation();
  if (reportId) host.hidden = false;
  createRoot(host).render(<H5Root host={host} initial={initial}/>);
  document.documentElement.dataset.reactH5 = 'ready';
  performance.mark?.('fate-react-h5-ready');
}

const birthHost = document.getElementById('fate-birth');
if (birthHost) {
  createRoot(birthHost).render(<BirthForm/>);
}
