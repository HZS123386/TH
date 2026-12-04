import {useEffect,useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {createRoot} from 'react-dom/client';
import './generation-shell.css';
import BirthForm, {saveSubmission} from './birth-form';

type Profile = {birth_date?:string; language?:string};
type ReportEntry = {id:string; accepted?:LifeReport; navigate?:()=>void};
type ReportView = typeof import('./report-route').default;
type ShellLabels = {
  title:string;
  basics:string;
  placements:string;
  reading:string;
  complete:string;
  preparing:string;
  calculating?:string;
  writing?:string;
  validating?:string;
  birthDate:string;
};

declare global {
  interface Window {
    fateBirthCopies?:Record<string,{shell?:Partial<ShellLabels>;generation?:Record<string,string>;ui?:Record<string,string>;[key:string]:unknown}>;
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
    fateOpenReactReport?:(id:string,accepted?:LifeReport,navigate?:()=>void)=>boolean;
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

const loadReportView = () => import('./report-route');
const progressRequestTimeoutMs = 8000;
const legacyModelWaitMs = 15000;
const roxySteps:Record<string,[string,string]> = {
  zh:['Roxy 排盘','ChatGPT 解读'], th:['Roxy คำนวณดวง','ChatGPT อ่านดวง'],
  en:['Roxy chart','ChatGPT reading'], vi:['Roxy lập lá số','ChatGPT luận giải'],
  my:['Roxy ဇာတာတွက်ချက်မှု','ChatGPT ဖတ်ချက်'], km:['Roxy គណនាផែនទី','ChatGPT បកស្រាយ'],
  lo:['Roxy ຄຳນວນດວງ','ChatGPT ອ່ານດວງ'], ms:['Carta Roxy','Tafsiran ChatGPT'],
  id:['Bagan Roxy','Tafsiran ChatGPT'],
};
const chartUnavailable:Record<string,string> = {
  zh:'排盘服务暂时未能返回星盘。出生资料已保存，稍后点「重试」即可继续。',
  th:'บริการผูกดวงยังไม่ส่งผลกลับมา บันทึกข้อมูลเกิดแล้ว กรุณากดลองอีกครั้งในอีกสักครู่',
  en:'The chart service could not return your chart. Your birth details are saved. Try again shortly.',
  vi:'Dịch vụ chưa trả về lá số. Thông tin sinh của bạn đã được lưu. Vui lòng thử lại sau ít phút.',
  my:'ဇာတာတွက်ချက်မှု ရလဒ် မရသေးပါ။ သင့်မွေးဖွားမှု အချက်အလက်များကို သိမ်းထားပြီးပါပြီ။ ခဏနေလျှင် ပြန်စမ်းကြည့်ပါ။',
  km:'សេវាគណនាមិនទាន់អាចផ្ដល់ផែនទីកំណើតបានទេ។ ព័ត៌មានកំណើតរបស់អ្នកត្រូវបានរក្សាទុក។ សូមសាកល្បងម្ដងទៀតបន្តិចទៀត។',
  lo:'ບໍລິການຄຳນວນດວງຍັງບໍ່ສົ່ງຜົນກັບມາ. ຂໍ້ມູນເກີດຂອງທ່ານຖືກບັນທຶກແລ້ວ. ກະລຸນາລອງໃໝ່ອີກຈັກໜ້ອຍ.',
  ms:'Carta anda belum diterima. Maklumat kelahiran anda sudah disimpan. Cuba lagi sebentar nanti.',
  id:'Bagan kelahiran Anda belum diterima. Data kelahiran Anda sudah tersimpan. Coba lagi sebentar lagi.',
};
window.fateWarmReactReport = loadReportView;
let birthRoot:ReturnType<typeof createRoot>|undefined;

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

function reportIdFromLocation() {
  if (!/\/report\.html$/u.test(location.pathname)) return undefined;
  const value = new URLSearchParams(location.search).get('id') || '';
  return /^[A-Za-z0-9_-]{8,128}$/u.test(value) ? value : undefined;
}

function GenerationShell({host}:{host:HTMLElement}) {
  const [entry,setEntry] = useState<ReportEntry|undefined>(() => {
    const id = reportIdFromLocation();
    return id ? {id} : undefined;
  });
  const [profile,setProfile] = useState<Profile>();
  const [report,setReport] = useState<LifeReport|null>(null);
  const [ReportPage,setReportPage] = useState<ReportView>();
  const [chunkFailed,setChunkFailed] = useState(false);
  const [readIssue,setReadIssue] = useState<'reconnecting'|'failed'>();
  const [retrying,setRetrying] = useState(false);
  const [percent,setPercent] = useState(0);
  const [revealed,setRevealed] = useState(false);
  const [preferModelUntil,setPreferModelUntil] = useState(0);
  const language = profile?.language || document.documentElement.lang || 'th';
  const copy = window.fateBirthCopies?.[language];
  const labels = {...(defaults[language] || defaults.th),...copy?.shell};
  const natal = report?.natal;
  const roxyReading = report?.version?.startsWith('roxy-openai-natal-') === true;
  const waitingForLegacyModel = !!preferModelUntil && !revealed && natal?.refining === true && natal.source === 'pyephem_local';
  const ready = (report?.access === 'full' && report.full_state === 'ready') ||
    (report?.preview_state === 'ready' && !waitingForLegacyModel && (!roxyReading || natal?.source === 'openai' && !!natal.preview?.length));
  const terminal = !ready && !!report && (['limited','unavailable','unconfigured'].includes(report.preview_state)
    || roxyReading && report.preview_state === 'ready' && natal?.source === 'roxy_chart' && !natal.refining);

  async function retryPreview() {
    if (!entry || !report?.can_retry_preview || retrying) return;
    setRetrying(true);
    setReadIssue(undefined);
    const path = '/api/life-reports/' + encodeURIComponent(entry.id) + '/retry-preview';
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(),15000);
    try {
      const response = await fetch(path,{method:'POST',cache:'no-store',signal:controller.signal,headers:{
        'Accept-Language':language,'X-Report-Key':window.fateH5?.ownerKey?.() || '',
      }});
      if (!response.ok) throw Error(String(response.status));
      const next:LifeReport = await response.json();
      if (next.id !== entry.id || !next.input?.profile) throw Error('invalid_report');
      if (!revealed) setPercent(roxyReading ? Math.min(99,next.preview_generation_progress?.percent || 0) : 0);
      setChunkFailed(false);
      setReport(next);
      setEntry({...entry,accepted:next});
    } catch {
      setReadIssue('failed');
      // The retry may have been accepted before its response was lost.
      setEntry({...entry,accepted:undefined});
      window.fateH5?.trackFailure?.(path,'react_preview_retry','POST');
    } finally {
      window.clearTimeout(timeout);
      setRetrying(false);
    }
  }

  useEffect(() => {
    const start = (event:Event) => {
      const detail = (event as CustomEvent<{profile?:Profile;startedAt?:number}>).detail;
      // Let the report view download while the form submission is in flight.
      void loadReportView().catch(() => {});
      setProfile(detail?.profile);
      setPreferModelUntil(detail?.startedAt === undefined ? 0 : detail.startedAt + legacyModelWaitMs);
      setRevealed(false);
      setPercent(0);
    };
    window.fateOpenReactReport = (id,accepted,navigate) => {
      if (!/^[A-Za-z0-9_-]{8,128}$/u.test(id)) return false;
      if (window.fateBoot) (window.fateBoot as {openingReportId?:string}).openingReportId = id;
      host.hidden = false;
      const snapshot = accepted?.id === id && accepted.input?.profile ? accepted : undefined;
      setReadIssue(undefined);
      setReport(snapshot || null);
      // Keep the submission receipt and the form URL until the finished reading mounts.
      setEntry({id,accepted:snapshot,navigate});
      window.setTimeout(() => {
        birthRoot?.unmount();
        birthRoot = undefined;
        document.getElementById('fate-birth')?.replaceChildren();
      },0);
      return true;
    };
    window.addEventListener('fate-generation-state',start);
    return () => {
      delete window.fateOpenReactReport;
      window.removeEventListener('fate-generation-state',start);
    };
  },[host]);

  useEffect(() => {
    if (!waitingForLegacyModel) return;
    const timer = window.setTimeout(() => setPreferModelUntil(0),Math.max(0,preferModelUntil - performance.now()));
    return () => window.clearTimeout(timer);
  },[preferModelUntil,waitingForLegacyModel]);

  useEffect(() => {
    if (!entry) return;
    const birth = document.getElementById('fate-birth');
    if (birth) birth.hidden = true;
    document.documentElement.removeAttribute('data-birth-visible');
    let active = true;
    const deadline = window.setTimeout(() => setChunkFailed(true),15000);
    loadReportView().then(module => {
      if (active) {
        setReportPage(() => module.default);
        setChunkFailed(false);
      }
    }).catch(() => { if (active) setChunkFailed(true); }).finally(() => window.clearTimeout(deadline));
    return () => { active = false; window.clearTimeout(deadline); };
  },[entry]);

  useEffect(() => {
    if (!entry) return;
    const needsRead = (value:LifeReport) => {
      if (['limited','unavailable','unconfigured'].includes(value.preview_state)) return false;
      return value.preview_state !== 'ready' || value.natal?.refining === true
        || value.access === 'full' && ['pending','queued','generating'].includes(value.full_state);
    };
    if (entry.accepted && !needsRead(entry.accepted)) return;
    const path = '/api/life-reports/' + encodeURIComponent(entry.id);
    let disposed = false;
    let finished = false;
    let pending:AbortController|undefined;
    let timer = 0;
    let failures = 0;
    const poll = async () => {
      const request = new AbortController();
      pending = request;
      // A stalled status read must not block the next check of this report.
      const deadline = window.setTimeout(() => request.abort(),progressRequestTimeoutMs);
      try {
        const owner = window.fateH5?.ownerKey?.() || '';
        const response = await fetch(path,{signal:request.signal,cache:'no-store',
          headers:{'Accept-Language':language,...(owner ? {'X-Report-Key':owner} : {})}});
        if (!response.ok) throw Error(String(response.status));
        const next:LifeReport = await response.json();
        if (next?.id !== entry.id || !next.input?.profile) throw Error('invalid_report');
        if (disposed) return;
        setReport(next);
        setReadIssue(undefined);
        failures = 0;
        if (!needsRead(next)) {
          finished = true;
          return;
        }
      } catch {
        if (disposed) return;
        failures++;
        setPreferModelUntil(0);
        setReadIssue(failures >= 3 ? 'failed' : 'reconnecting');
        window.fateH5?.trackFailure?.(path,'react_report_read','GET');
      } finally {
        window.clearTimeout(deadline);
        pending = undefined;
      }
      timer = window.setTimeout(poll,failures ? Math.min(6000,1000 * 2 ** failures) : 2500);
    };
    const resume = () => {
      if (disposed || finished || pending || document.hidden) return;
      window.clearTimeout(timer);
      void poll();
    };
    window.addEventListener('online',resume);
    document.addEventListener('visibilitychange',resume);
    void poll();
    return () => {
      disposed = true;
      window.removeEventListener('online',resume);
      document.removeEventListener('visibilitychange',resume);
      window.clearTimeout(timer);
      pending?.abort();
    };
  },[entry,language]);

  const twoStages = !report || roxyReading;
  const reportedPercent = Math.max(0,Math.min(99,report?.preview_generation_progress?.percent || 0));
  const written = roxyReading || waitingForLegacyModel ? natal?.refinement_percent || 0 : reportedPercent;
  const chartReady = report?.generation_queue?.state === 'generating' || waitingForLegacyModel ||
    (roxyReading && (natal?.source === 'roxy_chart' || natal?.source === 'openai'));
  const legacyStage = chartReady ? 18 : report?.preview_state === 'generating' ? 10 : entry ? 7 : profile ? 4 : 0;
  const target = ready ? 100 : twoStages ? reportedPercent : written > 0 ? 18 + Math.ceil(written * 81/100) : legacyStage;
  useEffect(() => {
    if (percent >= target || terminal) return;
    const step = ready ? Math.max(8,Math.ceil((target-percent)/3)) : Math.max(1,Math.ceil((target-percent)/12));
    const timer = window.setTimeout(() => setPercent(Math.min(target,percent+step)),ready ? 40 : 100);
    return () => window.clearTimeout(timer);
  },[percent,target,ready,terminal]);
  useEffect(() => {
    if (!ready || percent !== 100 || !ReportPage) return;
    const timer = window.setTimeout(() => setRevealed(true),200);
    return () => window.clearTimeout(timer);
  },[ready,percent,ReportPage]);

  if (revealed && ready && report && ReportPage) return <ReportPage report={report} onOpen={entry?.navigate}
    onReport={next=>{setReport(next);setEntry(current=>current?{...current,accepted:next}:{id:next.id,accepted:next})}}
    onRetryPreview={report.can_retry_preview ? retryPreview : undefined} retryingPreview={retrying}
    previewError={readIssue === 'failed' ? copy?.generation?.queryError : undefined}/>;
  const steps = twoStages ? roxySteps[language] || roxySteps.en : [labels.basics,labels.placements,labels.reading];
  const completedSteps = percent === 100 ? steps.length : twoStages ? Number(chartReady) : percent >= 66 ? 2 : percent >= 24 ? 1 : 0;
  const birthDate = report?.input.profile.birth_date || profile?.birth_date;
  let status = labels.calculating || labels.preparing;
  if (chartReady) status = labels.preparing;
  if (written > 0) status = labels.writing || labels.preparing;
  if (written >= 90) status = labels.validating || status;
  if (readIssue) status = copy?.generation?.reconnecting || status;
  if (ready) status = labels.complete;
  if (terminal) {
    status = copy?.generation?.previewFailed || copy?.generation?.failed || '';
    if (roxyReading && report?.preview_state === 'unavailable') {
      status = report.preview_failure_code === 'roxy_unavailable'
        ? chartUnavailable[language] || chartUnavailable.en
        : [steps[chartReady ? 1 : 0],status].filter(Boolean).join(' · ');
    }
  }
  const failure = chunkFailed ? (copy?.ui?.network || copy?.generation?.queryError) : readIssue === 'failed' && copy?.generation?.queryError;
  return <div className="fate-generation-panel mx-auto w-full max-w-[560px]">
    <div className="fate-generation-status-brand select-none" aria-hidden="true">✦ FATE</div>
    <h1 id="fate-generation-status-title">{labels.title}</h1>
    <section className="fate-generation-details" aria-label={labels.basics}>
      <h2>{labels.basics}</h2>
      {birthDate && <p><span>{labels.birthDate}</span><strong>{birthDate}</strong></p>}
    </section>
    <section className="fate-generation-progress-card">
      <ol className="fate-generation-steps">
        {steps.map((step,index) => <li key={step} data-complete={index < completedSteps || undefined} aria-current={index === completedSteps ? 'step' : undefined}>
          <span>{index < completedSteps ? '✓' : index + 1}</span>{step}
        </li>)}
      </ol>
      <p id="fate-generation-status-message" role="status">{status}</p>
      {!terminal && <div className="fate-generation-meter-row">
        <div className="fate-generation-meter" role="progressbar" aria-label={labels.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span className="fate-shell-progress" style={{width:percent + '%'}}><i aria-hidden="true">✦</i></span>
        </div>
        <strong data-testid="generation-percent">{percent}%</strong>
      </div>}
    </section>
    {(terminal || failure) && <div className="fate-react-report-error" role="alert">
      {failure && <p>{failure}</p>}
      {report?.can_retry_preview && <button className="me-2" type="button" onClick={retryPreview} disabled={retrying}>{copy?.generation?.retry}</button>}
      {terminal ? <a href={'./?lang='+encodeURIComponent(language)} onClick={() => saveSubmission(null)}>{copy?.generation?.back}</a>
        : <button type="button" onClick={() => location.reload()}>{copy?.generation?.retry}</button>}
    </div>}
  </div>;
}

const host = document.getElementById('fate-generation-status');
const information = /\/(privacy|support)\.html$/u.exec(location.pathname)?.[1] as 'privacy'|'support'|undefined;
const initialReport = reportIdFromLocation();
if (host) {
  if (initialReport || information) host.hidden = false;
  createRoot(host).render(information ? <InformationPage kind={information}/> : <GenerationShell host={host}/>);
  document.documentElement.dataset.reactH5 = 'ready';
  performance.mark?.('fate-react-h5-ready');
}

const birthHost = document.getElementById('fate-birth');
if (birthHost && !initialReport && !information) {
  birthRoot = createRoot(birthHost);
  birthRoot.render(<BirthForm/>);
}
