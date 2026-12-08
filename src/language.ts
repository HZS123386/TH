import { readEntry, saveEntry } from './session';

export const LANGUAGE_OPTIONS = [
  { code: 'th', label: 'ไทย' },
  { code: 'zh-CN', label: '中文' },
] as const;

export type Language = (typeof LANGUAGE_OPTIONS)[number]['code'];
export type GenderId = 'female' | 'male' | 'nonbinary';
export type Localized<T> = Record<Language, T>;
export const DEFAULT_LANGUAGE: Language = 'th';
const STORAGE_KEY = 'lunamu-language';

export function loadLanguage(): Language {
  // A restricted store can still return an old value after silently dropping a write.
  const candidates: (string | null | undefined)[] = [];
  try {
    candidates.push(window.localStorage.getItem(STORAGE_KEY));
  } catch { /* Embedded browser storage */ }
  try {
    candidates.push(document.cookie.split(/;\s*/).find((c) => c.startsWith(STORAGE_KEY + '='))?.split('=')[1]);
  } catch { /* Cookies are optional. */ }
  candidates.push(readEntry<string>(STORAGE_KEY));
  let newest = -1;
  let preference: Language | undefined;
  for (const value of candidates) {
    const match = typeof value === 'string' && /^(th|zh-CN)(?:\.(\d{1,13}))?$/.exec(value);
    if (match && Number(match[2] ?? 0) > newest) {
      newest = Number(match[2] ?? 0);
      preference = match[1] as Language;
    }
  }
  if (preference) return preference;
  if (typeof location === 'undefined') return DEFAULT_LANGUAGE;
  const campaign = new URLSearchParams(location.search).get('lang');
  return campaign === 'zh' || campaign === 'zh-CN' ? 'zh-CN' : DEFAULT_LANGUAGE;
}

export function saveLanguage(language: Language) {
  const preference = language + '.' + Date.now();
  saveEntry(STORAGE_KEY, preference);
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
  } catch { /* Current entry still works. */ }
  try {
    document.cookie = STORAGE_KEY + '=' + preference + '; Path=/; SameSite=Lax; Max-Age=31536000' +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch { /* Current entry still works. */ }
}

const thai = {
  pageTitle: 'LUNAMU · จักรวาลในตัวคุณ',
  pageDescription: 'สำรวจราศี ข้างขึ้นข้างแรม และท้องฟ้าในวันเกิด พร้อมคำอ่านโหราศาสตร์เฉพาะคุณกับ LUNAMU',
  languageSelector: 'เลือกภาษา',
  homeLink: 'LUNAMU หน้าหลัก',
  back: 'ย้อนกลับ',
  next: 'ไปต่อ',
  steps: {
    birth: 'วันเกิด', time: 'เวลา', origin: 'เมือง', sky: 'สีที่ชอบ', focus: 'ธาตุธรรมชาติ',
  },
  trail: {
    title: 'เส้นทางดวงดาว',
    progress: 'ความคืบหน้า',
    total: (total: number) => '/ ' + total,
    status: (completed: number, total: number) => 'ทำแล้ว ' + completed + ' จาก ' + total + ' ขั้นตอน',
  },
  hero: {
    eyebrow: 'โหราศาสตร์เฉพาะคุณ',
    title: 'สร้างรายงานโหราศาสตร์เฉพาะคุณ',
    accent: 'ใน 1 นาที พร้อมคำทำนายทรงพลัง',
  },
  gender: {
    heading: 'เพศของคุณกำหนดจุดเน้นในการอ่านดวงกำเนิด',
    options: { female: 'หญิง', male: 'ชาย', nonbinary: 'นอนไบนารี' },
    descriptions: {
      female: { lead: 'จันทร์และศุกร์', detail: 'นำทางการอ่านดวง' },
      male: { lead: 'อาทิตย์และอังคาร', detail: 'นำทางการอ่านดวง' },
      nonbinary: { lead: 'สองดาวร่ายรำ', detail: 'ผสานมุมมองการอ่านดวง' },
    },
  },
  birth: {
    title: 'วันเกิดของคุณคือวันไหน?',
    description: 'การทราบวันเกิดของคุณก็สำคัญต่อการพยากรณ์ที่ครบถ้วนและแม่นยำ',
    dateLabel: 'วันเดือนปีเกิด',
    day: 'วัน',
    month: 'เดือน',
    year: 'ปี พ.ศ.',
    months: [
      'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
      'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
    ],
    formatYear: (year: number) => 'พ.ศ. ' + (year + 543),
    dragHint: 'เลื่อนขึ้นลง',
  },
  focus: {
    options: 'ธาตุธรรมชาติที่คุณชอบ',
  },
  reveal: {
    title: 'บันทึกดวงดาวของคุณ',
    details: 'ข้อมูลของคุณ', birth: 'วันและเวลาเกิด', place: 'สถานที่เกิด',
    relationship: 'สถานะความรัก', goals: 'เป้าหมาย',
    modality: 'รูปแบบราศี', modes: ['ริเริ่ม', 'คงที่', 'ปรับตัว'],
    polarity: 'ขั้วพลังราศี', yang: 'หยาง', yin: 'หยิน',
    guide: 'จากนักโหราศาสตร์',
    generating: 'กำลังจัดทำรายงานดวงชะตาฉบับฟรีของคุณ…',
    retryGuide: 'ลองอ่านจุดเด่นอีกครั้ง',
    ready: 'รายงานดวงชะตาฉบับฟรีของคุณพร้อมแล้ว',
    approximate: 'ราศีจันทร์และราศีอาทิตย์เป็นค่าโดยประมาณ ต้องมีทั้งเวลาและสถานที่เกิดจึงจะหาลัคนาได้',
    progress: 'ความคืบหน้าในการจัดทำรายงาน', continue: 'ดูรายงาน',
  },
  report: {
    eyebrow: 'ผลการอ่านดวง',
    titlePrefix: 'ดวงดาวของ',
    titleSuffix: '',
    defaultName: 'คุณ',
    zodiac: 'ตัวตน',
    favoriteColor: 'สีที่ชอบ',
    favoriteElement: 'ธาตุที่คุณชอบ',
    energyPlanet: 'พลังดาว',
    elementPrompt: (label: string) => 'แตะรู้จัก' + label,
    advice: 'สิ่งที่ลองทำได้',
    questionTitle: 'คำถามชวนคิด',
    areasTitle: 'อ่านต่อใน 4 ด้านของชีวิต',
    viewFull: 'เพิ่มเพื่อนใน LINE เพื่อรับรายงาน',
    areaLabels: { love: 'ความรักและความสัมพันธ์', work: 'งานและการเรียนรู้', money: 'เงินและการใช้จ่าย', self: 'ตัวเองและจังหวะชีวิต' },
    plan: {
      title: 'แผนเล็ก ๆ สำหรับสัปดาห์นี้',
      observe: 'สองวันแรก · สังเกต',
      act: 'กลางสัปดาห์ · ลงมือ',
      review: 'ปลายสัปดาห์ · ทบทวน',
    },
    restart: 'เริ่มใหม่',
    share: 'แชร์ผลการอ่านดวง',
    copied: 'คัดลอกผลการอ่านดวงแล้ว',
    copyHint: 'แตะข้อความด้านล่างเพื่อเลือกและคัดลอก',
    shareText: 'ผลการอ่านดวงสำหรับแชร์',
    footnote: 'โหราศาสตร์ตะวันตก · อ่านเพื่อความบันเทิงและทบทวนตัวเอง',
  },
};

export const COPY: Localized<typeof thai> = {
  th: thai,
  'zh-CN': {
    pageTitle: 'LUNAMU · 你的内在宇宙',
    pageDescription: '重访出生那天的天空，探索星座、月相与星球，生成属于你的个人占星报告。',
    languageSelector: '选择语言',
    homeLink: 'LUNAMU 首页',
    back: '返回',
    next: '继续',
    steps: {
      birth: '生日', time: '时刻', origin: '地点', sky: '偏好色', focus: '自然元素',
    },
    trail: {
      title: '星轨进度',
      progress: '进度',
      total: (total) => '/ ' + total,
      status: (completed, total) => '已完成 ' + completed + ' 步，共 ' + total + ' 步',
    },
    hero: {
      eyebrow: '个人占星',
      title: '一分钟生成你的专属占星报告，',
      accent: '内含高能预言',
    },
    gender: {
      heading: '你的性别，决定星盘解读的侧重',
      options: { female: '女性', male: '男性', nonbinary: '非二元性别' },
      descriptions: {
        female: { lead: '月亮与金星', detail: '主导的解读视角' },
        male: { lead: '太阳与火星', detail: '主导的解读视角' },
        nonbinary: { lead: '双星共舞', detail: '的解读视角' },
      },
    },
    birth: {
      title: '你的生日是什么时候？',
      description: '了解你的出生日期对于做出完整和准确的预测也很重要',
      dateLabel: '出生日期',
      day: '日',
      month: '月',
      year: '公历年份',
      months: Array.from({ length: 12 }, (_, index) => (index + 1) + '月'),
      formatYear: (year) => year + '年',
      dragHint: '上下滑动',
    },
    focus: {
      options: '喜欢的自然元素',
    },
    reveal: {
      title: '你的星盘档案',
      details: '你的资料', birth: '出生时刻', place: '出生地', relationship: '感情状态', goals: '未来目标',
      modality: '星座模式', modes: ['开创', '固定', '变动'],
      polarity: '星座极性', yang: '阳性', yin: '阴性',
      guide: '占星师寄语',
      generating: '正在生成你的免费占星报告…',
      retryGuide: '重新生成我的星盘寄语',
      ready: '你的免费占星报告已准备好',
      approximate: '日月星座为估算值。补全出生时间和地点后，即可计算上升星座。',
      progress: '报告生成进度', continue: '查看报告',
    },
    report: {
      eyebrow: '个人占星报告',
      titlePrefix: '',
      titleSuffix: '的专属星图',
      defaultName: '你',
      zodiac: '星座',
      favoriteColor: '偏好色',
      favoriteElement: '偏好元素',
      energyPlanet: '能量星球',
      elementPrompt: (label) => '探索' + label + '特质',
      advice: '可以试着做',
      questionTitle: '给自己的提问',
      areasTitle: '四个生活面向',
      viewFull: '添加line好友领取报告',
      areaLabels: { love: '感情与关系', work: '事业与学习', money: '财务与消费', self: '自我与生活节奏' },
      plan: {
        title: '未来一周的小计划',
        observe: '前两天 · 观察',
        act: '周中 · 行动',
        review: '一周后 · 回顾',
      },
      restart: '重新开始',
      share: '分享报告',
      copied: '报告摘要已复制',
      copyHint: '点击下方文字可选择并复制。',
      shareText: '报告分享摘要',
      footnote: '西方占星 · 用于娱乐与自我探索',
    },
  },
};
