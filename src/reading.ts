import { DEFAULT_LANGUAGE } from './language';
import type { GenderId, Language, Localized } from './language';
import type { BirthChartSnapshot } from './birthChart';
import { NATAL_READING_COPY } from './birthChartCopy';
import { COLOR_READINGS, type ColorPlanet } from './colorPlanets';
import { RELATIONSHIP_COPY } from './relationship';
import type { RelationshipStatus } from './relationship';
import { FUTURE_GOALS_COPY, FUTURE_GOAL_IDS, GOAL_REFLECTIONS } from './futureGoals';
import type { FutureGoalId } from './futureGoals';
import { getNatureElement, type ElementId } from './natureElements';

export type BirthDraft = { day: number | ''; month: number | ''; year: number | '' };

export const EMPTY_BIRTH: BirthDraft = { day: '', month: '', year: '' };
export const FIRST_BIRTH_YEAR = 1900;
const INITIAL_BIRTH_PICKER = { year: 1990, month: 6, day: 15 };

const birthDateFormatters: Localized<Intl.DateTimeFormat> = {
  th: new Intl.DateTimeFormat('th-TH-u-ca-buddhist', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
  'zh-CN': new Intl.DateTimeFormat('zh-CN-u-ca-gregory', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
};
const bangkokDateFormatter = new Intl.DateTimeFormat('en-CA-u-ca-gregory', {
  day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Asia/Bangkok',
});

export function getThaiToday(now = new Date()) {
  const parts = bangkokDateFormatter.formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  return new Date(Date.UTC(year, month - 1, day));
}

export function getBirthDate({ day, month, year }: BirthDraft, today: Date) {
  if (!day || !month || !year || year < FIRST_BIRTH_YEAR) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    return null;
  }
  return date <= today ? date : null;
}

export function getBirthPickerState(birth: BirthDraft, today: Date) {
  const lastYear = today.getUTCFullYear();
  const year = Math.min(lastYear, Math.max(FIRST_BIRTH_YEAR, birth.year || INITIAL_BIRTH_PICKER.year));
  const monthCount = year === lastYear ? today.getUTCMonth() + 1 : 12;
  const month = Math.min(monthCount, birth.month || INITIAL_BIRTH_PICKER.month);
  const dayCount = year === lastYear && month === monthCount
    ? today.getUTCDate()
    : new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(dayCount, birth.day || INITIAL_BIRTH_PICKER.day);

  return { date: { year, month, day }, lastYear, monthCount, dayCount };
}

const ELEMENTS = {
  fire: {
    tint: '#fcc587',
    text: {
      th: { label: 'ธาตุไฟ', message: 'คุณได้พลังจากการลงมือทำ ลองให้เวลากับสิ่งที่ทำให้คุณอยากลุกขึ้นมาเริ่มต้นอีกครั้ง' },
      'zh-CN': { label: '火象', message: '行动能给你带来能量。给那些让你想再次出发的事留一点时间。' },
    },
  },
  earth: {
    tint: '#e0f799',
    text: {
      th: { label: 'ธาตุดิน', message: 'คุณได้พลังจากสิ่งที่จับต้องได้ การจัดพื้นที่เล็ก ๆ หรือทำเรื่องที่ค้างไว้ให้เสร็จอาจช่วยให้ใจนิ่งขึ้น' },
      'zh-CN': { label: '土象', message: '看得见的进展会让你感到踏实。整理一个小角落，或做完一件搁置的小事，也许就能让心静下来。' },
    },
  },
  air: {
    tint: '#d1bbff',
    text: {
      th: { label: 'ธาตุลม', message: 'คุณได้พลังจากไอเดียใหม่ ๆ ลองคุยกับคนที่มองโลกต่างจากคุณ แล้วเก็บหนึ่งมุมมองที่อยากลองใช้' },
      'zh-CN': { label: '风象', message: '新点子能给你带来能量。试着和看法不同的人聊一聊，带走一个你愿意尝试的新角度。' },
    },
  },
  water: {
    tint: '#f6abdb',
    text: {
      th: { label: 'ธาตุน้ำ', message: 'คุณได้พลังจากการเข้าใจความรู้สึก ลองเว้นช่วงเงียบ ๆ ให้ตัวเองสังเกตว่าอะไรทำให้ใจเบาลง' },
      'zh-CN': { label: '水象', message: '理解自己的感受会给你带来能量。留一小段安静时间，留意什么能让你的心轻松下来。' },
    },
  },
} satisfies Record<ElementId, { tint: string; text: Localized<{ label: string; message: string }> }>;

export function getElement(id: ElementId, language: Language) {
  const { tint, text } = ELEMENTS[id];
  return { tint, ...text[language] };
}

type ReadingText = { label: string; headline: string; reading: string };
type Zodiac = {
  from: number;
  glyph: string;
  element: ElementId;
  text: Localized<ReadingText>;
};

// แบ่งราศีตะวันตกตามช่วงวันเกิดโดยประมาณ เรียงจากปลายปีไปต้นปี
const ZODIAC: Zodiac[] = [
  {
    from: 1222, glyph: '♑︎', element: 'earth',
    text: {
      th: { label: 'ราศีมังกร', headline: 'เติบโตอย่างมั่นคง', reading: 'คุณถนัดมองไกลและค่อย ๆ ทำให้แผนเป็นจริง ความพากเพียรช่วยให้ไปได้ไกล และการพักระหว่างทางก็เป็นส่วนหนึ่งของความสำเร็จ' },
      'zh-CN': { label: '摩羯座', headline: '一步步走得更远', reading: '你擅长看长远，也愿意慢慢把计划变成现实。坚持能带你走得更远，适时休息也能帮你走得更稳。' },
    },
  },
  {
    from: 1122, glyph: '♐︎', element: 'fire',
    text: {
      th: { label: 'ราศีธนู', headline: 'หัวใจของนักสำรวจ', reading: 'การได้ลองอะไรใหม่ ๆ ทำให้คุณรู้สึกเป็นตัวเอง ลองเลือกสิ่งที่อยากเรียนรู้จริง ๆ สักอย่าง แล้วให้เวลากับมันนานพอที่จะได้เห็นอีกด้าน' },
      'zh-CN': { label: '射手座', headline: '一颗爱探索的心', reading: '尝试新鲜事物时，你最能感到自己在发光。选一件真心想学的事，多投入一点时间，看看它还有哪些你没发现的一面。' },
    },
  },
  {
    from: 1023, glyph: '♏︎', element: 'water',
    text: {
      th: { label: 'ราศีพิจิก', headline: 'มองเห็นสิ่งที่อยู่ลึกลงไป', reading: 'คุณให้ค่ากับความจริงใจและชอบมองให้ถึงต้นเหตุ ลองเล่าความรู้สึกทีละนิดกับคนที่ไว้ใจ คุณอาจเจอพื้นที่ที่วางความระวังลงได้' },
      'zh-CN': { label: '天蝎座', headline: '看见表面之下的东西', reading: '你看重真诚，也会追问事情的根源。试着向信任的人分享一点感受，也许你会发现一处能慢慢放下戒备的地方。' },
    },
  },
  {
    from: 923, glyph: '♎︎', element: 'air',
    text: {
      th: { label: 'ราศีตุลย์', headline: 'ประสานความต่าง', reading: 'คุณมองเห็นหลายมุมในเรื่องเดียวและช่วยให้คนหาจุดร่วมได้ เวลาต้องตัดสินใจ ลองให้น้ำหนักกับสิ่งที่ตัวเองต้องการพอ ๆ กับเสียงของคนอื่น' },
      'zh-CN': { label: '天秤座', headline: '在不同意见里找到共识', reading: '你能从多个角度看同一件事，也擅长帮大家找到共同点。做决定时，给自己的需要留出和他人的意见一样多的位置。' },
    },
  },
  {
    from: 823, glyph: '♍︎', element: 'earth',
    text: {
      th: { label: 'ราศีกันย์', headline: 'ใส่ใจรายละเอียดเล็ก ๆ', reading: 'คุณสังเกตเรื่องที่คนอื่นมองข้ามและเก่งเรื่องปรับสิ่งต่าง ๆ ให้ดีขึ้น บางเรื่องอาจดีพอแล้ว ลองให้ตัวเองได้ชื่นชมสิ่งที่ทำสำเร็จก่อนแก้จุดถัดไป' },
      'zh-CN': { label: '处女座', headline: '留意容易被忽略的细节', reading: '你常能发现别人略过的小地方，也擅长让事情一点点变好。着手改下一处之前，先肯定一下自己已经做好的部分。' },
    },
  },
  {
    from: 723, glyph: '♌︎', element: 'fire',
    text: {
      th: { label: 'ราศีสิงห์', headline: 'กล้าเปล่งประกายในแบบของคุณ', reading: 'คุณมีพลังในการส่งต่อความสนุกและความมั่นใจให้คนรอบตัว ลองทำสิ่งสร้างสรรค์สักอย่างเพราะชอบ แล้วสังเกตว่ามีความสุขกับส่วนไหนที่สุด' },
      'zh-CN': { label: '狮子座', headline: '用自己的方式发光', reading: '你能把快乐和信心传给身边的人。试着为自己的喜爱做一件有创意的事，留意过程里哪个瞬间最让你开心。' },
    },
  },
  {
    from: 621, glyph: '♋︎', element: 'water',
    text: {
      th: { label: 'ราศีกรกฎ', headline: 'โอบรับความรู้สึก', reading: 'คุณไวต่อบรรยากาศและจำได้ว่าอะไรทำให้คนสำคัญรู้สึกดี ลองดูแลความต้องการของตัวเองด้วยความละเอียดอ่อนแบบเดียวกัน' },
      'zh-CN': { label: '巨蟹座', headline: '给感受留一点空间', reading: '你容易察觉气氛的变化，也记得什么能让在乎的人开心。试着把这份细心也用来照顾自己的需要。' },
    },
  },
  {
    from: 521, glyph: '♊︎', element: 'air',
    text: {
      th: { label: 'ราศีเมถุน', headline: 'อยากรู้และเชื่อมโยงเก่ง', reading: 'คำถามใหม่ ๆ และบทสนทนาสนุก ๆ ทำให้คุณคึกคัก เวลาสนใจหลายเรื่อง ลองเลือกหนึ่งเรื่องมาขุดให้ลึกแล้วแชร์สิ่งที่ค้นพบ' },
      'zh-CN': { label: '双子座', headline: '好奇心让你发现联系', reading: '新问题和有趣的对话总能让你精神起来。感兴趣的事很多时，就挑一件深入看看，再和别人分享一个发现。' },
    },
  },
  {
    from: 420, glyph: '♉︎', element: 'earth',
    text: {
      th: { label: 'ราศีพฤษภ', headline: 'มั่นใจในจังหวะของตัวเอง', reading: 'คุณถนัดสร้างความมั่นคงผ่านกิจวัตรและสิ่งที่ทำได้ต่อเนื่อง ลองปรับกิจวัตรเพียงนิดเดียวเพื่อเปิดพื้นที่ให้เรื่องใหม่โดยยังรู้สึกสบายใจ' },
      'zh-CN': { label: '金牛座', headline: '相信自己的节奏', reading: '你擅长靠日常习惯和持续的行动找到稳定感。稍微调整一项习惯，就能在让自己舒服的节奏里给新鲜事留出空间。' },
    },
  },
  {
    from: 321, glyph: '♈︎', element: 'fire',
    text: {
      th: { label: 'ราศีเมษ', headline: 'มีพลังของการเริ่มต้น', reading: 'คุณมักเห็นโอกาสในจังหวะที่คนอื่นยังลังเล ลองใช้ความกล้านั้นเริ่มเรื่องที่มีความหมาย แล้วให้เวลาตัวเองทบทวนทิศทางเป็นระยะ' },
      'zh-CN': { label: '白羊座', headline: '拥有率先起步的勇气', reading: '别人还在犹豫时，你往往已经看到机会。用这份勇气开启一件对你有意义的事，再定期停下来看看方向。' },
    },
  },
  {
    from: 219, glyph: '♓︎', element: 'water',
    text: {
      th: { label: 'ราศีมีน', headline: 'อ่อนโยนและเปี่ยมจินตนาการ', reading: 'คุณรับรู้อารมณ์และเรื่องราวได้ลึกซึ้ง ลองถ่ายทอดสิ่งที่รู้สึกผ่านเพลง งานเขียน หรือภาพสักชิ้น แล้วดูว่าได้รู้อะไรเกี่ยวกับตัวเอง' },
      'zh-CN': { label: '双鱼座', headline: '温柔而富有想象力', reading: '你对情绪和故事有细腻的感受。试着用一首歌、一段文字或一幅图表达此刻的心情，看看能从中认识怎样的自己。' },
    },
  },
  {
    from: 120, glyph: '♒︎', element: 'air',
    text: {
      th: { label: 'ราศีกุมภ์', headline: 'เห็นความเป็นไปได้ใหม่ ๆ', reading: 'คุณมองโจทย์เดิมจากมุมที่คนอื่นอาจคาดไม่ถึง ลองเล่าไอเดียหนึ่งให้คนที่คุยด้วยสบายใจฟัง แล้วดูว่าอยากพัฒนาส่วนไหนต่อ' },
      'zh-CN': { label: '水瓶座', headline: '看到新的可能性', reading: '面对旧问题，你常能想到不一样的角度。把一个点子讲给聊得来的人听，看看你还想继续完善哪一部分。' },
    },
  },
];

export function getZodiac(date: Date, language: Language = DEFAULT_LANGUAGE) {
  const monthDay = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  const { from, glyph, element, text } = ZODIAC.find((sign) => monthDay >= sign.from) ?? ZODIAC[0];
  return { from, glyph, element, ...text[language] };
}

export const ZODIAC_GLYPHS = ['♈︎', '♉︎', '♊︎', '♋︎', '♌︎', '♍︎', '♎︎', '♏︎', '♐︎', '♑︎', '♒︎', '♓︎'] as const;

export function getZodiacByIndex(index: number, language: Language = DEFAULT_LANGUAGE) {
  const sign = ZODIAC.find(({ glyph }) => glyph === ZODIAC_GLYPHS[index]);
  if (!sign) throw new RangeError('Zodiac index must be an integer from 0 to 11');
  return { from: sign.from, glyph: sign.glyph, element: sign.element, ...sign.text[language] };
}

export const FOCUS_IDS = ['love', 'work', 'money', 'self'] as const;
export type FocusId = (typeof FOCUS_IDS)[number];

type FocusText = ReadingText & {
  caption: string;
  prompt: string;
  actionPrompt: string;
  weekStep: string;
  next: Record<ElementId, string>;
};

const FOCUS = {
  love: {
    tint: '#f6abdb', hue: -18,
    text: {
      th: {
        label: 'ความรัก', caption: 'เรื่องของหัวใจ',
        prompt: 'ความสัมพันธ์แบบไหนที่ทำให้คุณเป็นตัวเองได้เต็มที่?',
        actionPrompt: 'คุณอยากเริ่มบทสนทนาเรื่องไหนกับคนสำคัญ?',
        weekStep: 'หาเวลาคุยสบาย ๆ สิบนาทีกับคนสำคัญ เล่าเรื่องหนึ่งที่คุณรู้สึกขอบคุณ แล้วถามว่าช่วงนี้เขาอยากให้คุณรับฟังเรื่องไหน',
        headline: 'เมื่ออยู่กับใครแล้วคุณกล้าพูดจนจบประโยค',
        reading: 'ลองสังเกตว่าคุณรู้สึกอย่างไรหลังได้ใช้เวลากับใครสักคน ความสบายใจที่เกิดขึ้นซ้ำ ๆ บอกอะไรได้มากกว่าการพยายามเดาว่าอีกฝ่ายคิดอะไรอยู่',
        next: { fire: 'ลองชวนคุยจากความรู้สึกของตัวเอง แล้วเว้นเวลาให้อีกฝ่ายได้ตอบ', earth: 'ดูว่าการกระทำเล็ก ๆ ที่สม่ำเสมอแบบไหนทำให้คุณรู้สึกว่าได้รับการใส่ใจ', air: 'ลองถามคำถามหนึ่งที่ช่วยให้เข้าใจกันมากขึ้น แล้วตั้งใจฟังคำตอบ', water: 'เลือกความรู้สึกหนึ่งอย่างที่อยากบอกกับคนที่ไว้ใจ' },
      },
      'zh-CN': {
        label: '感情', caption: '看见内心的需要',
        prompt: '在怎样的关系里，你最能自在地做自己？',
        actionPrompt: '你想和在乎的人聊起哪一件事？',
        weekStep: '找一个都不赶时间的时刻，和在乎的人聊十分钟。说一件你感激的小事，再问问对方最近想和你聊什么。',
        headline: '在谁身边，你愿意把话说完？',
        reading: '试着留意和一个人相处之后的感受。如果每次相处都觉得自在，这比反复猜对方在想什么更能说明问题。',
        next: {
          fire: '从自己的感受说起，也给对方一点回应的时间。',
          earth: '留意哪些持之以恒的小举动会让你感到被在乎。',
          air: '问一个能让彼此多了解一点的问题，再认真听听答案。',
          water: '挑一种最近的感受，告诉一位你信任的人。',
        },
      },
    },
  },
  work: {
    tint: '#d4beff', hue: 28,
    text: {
      th: {
        label: 'การงาน', caption: 'ก้าวต่อไปของคุณ',
        prompt: 'ถ้าเลือกพัฒนาทักษะได้หนึ่งอย่าง คุณจะเลือกอะไร?',
        actionPrompt: 'คุณอยากลงมือทำอะไรให้เห็นความคืบหน้าในสัปดาห์นี้?',
        weekStep: 'กันเวลา 25 นาทีให้เรื่องเดียว แล้วกำหนดผลลัพธ์เล็ก ๆ ไว้ก่อน เช่น ส่งอีเมลหนึ่งฉบับ หรือทำโครงร่างหนึ่งหน้า',
        headline: 'ผลงานชิ้นไหนเล่าแทนคุณได้',
        reading: 'บางวันคุณสะสางเรื่องให้คนอื่นจนหมดวัน พอมีคนถามว่าทำอะไรไปบ้างกลับนึกไม่ออก ลองเก็บงานก่อนและหลังที่คุณลงมือไว้สักชิ้น ครั้งหน้าที่คุยเรื่องงาน คุณจะชี้ให้เห็นได้ว่าอะไรดีขึ้นเพราะฝีมือคุณ',
        next: { fire: 'ใช้แรงฮึดกับงานที่อยากปิดให้จบหนึ่งชิ้น ก่อนเริ่มสิ่งใหม่', earth: 'แตกงานที่อยากทำให้เป็นขั้นเล็ก ๆ แล้วเลือกขั้นแรกที่ทำได้ในวันนี้', air: 'เอาไอเดียที่คิดไว้มาลองทำตัวอย่างเล็ก ๆ ให้คนอื่นช่วยสะท้อนมุมมอง', water: 'เทียบงานที่ให้พลังกับงานที่ดูดพลัง แล้วจัดเวลาให้สิ่งสำคัญในช่วงที่คุณพร้อมที่สุด' },
      },
      'zh-CN': {
        label: '事业', caption: '看看下一步怎么走',
        prompt: '如果只能提升一项技能，你会选什么？',
        actionPrompt: '这周你最想先推进哪一件事？',
        weekStep: '腾出 25 分钟只做一件事。开始前写下这段时间要完成什么，比如发出一封邮件，或者列出一页提纲。',
        headline: '哪一个结果，能替你把做过的事说清？',
        reading: '有些日子，你替人理顺了好几件事，收工时却说不清自己的时间去了哪里。留一份经你改过的前后对照，下次聊起工作，你就能指给别人看，事情具体在哪一步变好了。',
        next: {
          fire: '把当下的劲头用来收尾一件事，再开启新的任务。',
          earth: '把手头的任务拆成小步骤，挑出今天能完成的第一步。',
          air: '把脑海里的点子做成一个小样，问问别人从中看到了什么。',
          water: '留意哪些工作让你有劲、哪些让你疲惫。把最重要的事排到自己状态最好的时候。',
        },
      },
    },
  },
  money: {
    tint: '#f9d38a', hue: 12,
    text: {
      th: {
        label: 'การเงิน', caption: 'ความสบายใจกับเงิน',
        prompt: 'การใช้เงินเรื่องไหนที่ทำให้คุณรู้สึกคุ้มค่าที่สุด?',
        actionPrompt: 'นิสัยเรื่องเงินข้อไหนที่คุณอยากลองปรับในสัปดาห์นี้?',
        weekStep: 'ใช้เวลาสิบนาทีดูรายจ่ายประจำหนึ่งรายการ แล้วถามตัวเองว่ายังได้ใช้และอยากเก็บไว้ไหม',
        headline: 'รายจ่ายไหนที่คุณยังยิ้มได้เมื่อนึกถึง',
        reading: 'เปิดดูรายการใช้จ่ายล่าสุด คุณอาจจำอาหารมื้อหนึ่งหรือเวลาที่ได้อยู่กับใครบางคนได้ชัดกว่าราคาบนบิล เลือกรายการที่อยากจ่ายให้อีกครั้ง สิ่งที่คุณอยากเก็บไว้ในชีวิตจะเริ่มชัดขึ้น',
        next: { fire: 'ก่อนซื้อของที่เพิ่งสะดุดตา ลองพักไว้หนึ่งคืนแล้วดูว่ายังอยากได้อยู่ไหม', earth: 'ตั้งเป้าเก็บเงินเล็ก ๆ สำหรับเรื่องที่มีความหมายกับคุณ', air: 'ลองจดค่าใช้จ่ายหนึ่งสัปดาห์เพื่อดูว่ามีรูปแบบไหนที่ไม่เคยสังเกต', water: 'สังเกตว่าอารมณ์แบบไหนทำให้คุณอยากใช้เงิน แล้วหาอย่างอื่นที่ช่วยให้รู้สึกดีได้' },
      },
      'zh-CN': {
        label: '财务', caption: '花得明白，心里踏实',
        prompt: '哪一笔花费让你觉得最值得？',
        actionPrompt: '这周你想先调整哪个花钱习惯？',
        weekStep: '用十分钟回看一项固定支出，例如订阅或每周的固定花费。想想自己上次用到它是什么时候，再决定是否继续。',
        headline: '哪一笔花费，回想起来你还会再选？',
        reading: '翻开最近的账单，你可能已经忘了价钱，却还记得那顿饭和谁一起吃、那本书让你想通了什么。圈出一笔你愿意再花的钱，你想为怎样的日子留下余地，就会清楚一点。',
        next: {
          fire: '看中的东西先放一晚，明天再确认自己还想不想买。',
          earth: '为一件对你有意义的事，定一个容易开始的储蓄小目标。',
          air: '试着记一周的支出，看看有没有以前没注意到的花钱习惯。',
          water: '留意什么情绪让你特别想花钱，想想还有什么能让自己好受一点。',
        },
      },
    },
  },
  self: {
    tint: '#e1f598', hue: -50,
    text: {
      th: {
        label: 'ตัวฉัน', caption: 'กลับมาฟังใจตัวเอง',
        prompt: 'ช่วงไหนของวันที่คุณรู้สึกเป็นตัวเองที่สุด?',
        actionPrompt: 'สัปดาห์นี้คุณอยากกันเวลาไว้ทำอะไรเพื่อตัวเอง?',
        weekStep: 'เลือกกิจกรรมที่ทำให้ใจโล่งขึ้น แล้วกันเวลา 15 นาทีแบบไม่ถูกรบกวน สังเกตว่าก่อนและหลังทำ ความรู้สึกต่างกันอย่างไร',
        headline: 'พอไม่มีใครรอคำตอบ คุณอยากกลับไปทำอะไร',
        reading: 'ลองนึกถึงสิบนาทีที่ว่างขึ้นมาโดยไม่มีใครนัด คุณเอื้อมมือไปหยิบอะไร หรืออยากกลับไปทำเรื่องไหนที่ค้างอยู่ ความสนใจที่ผุดขึ้นมาเองแบบนั้นอาจสมควรมีที่ประจำในตารางของคุณ',
        next: { fire: 'เลือกเรื่องที่อยากลองสักอย่าง แล้วให้ตัวเองสนุกกับการเริ่มต้น', earth: 'สร้างกิจวัตรสั้น ๆ ที่ทำเพื่อตัวเองจริง ๆ สักหนึ่งอย่าง', air: 'หาเวลาว่างสั้น ๆ ไว้จดความคิดโดยไม่ต้องเรียบเรียงให้ดี', water: 'ลองเช็กอินกับตัวเองตอนท้ายวันว่าอะไรทำให้ใจเบาหรือหนักขึ้น' },
      },
      'zh-CN': {
        label: '自我', caption: '听听自己的心声',
        prompt: '一天里，哪个时刻你最像自己？',
        actionPrompt: '这周你想留一点时间为自己做什么？',
        weekStep: '留出不被打扰的 15 分钟，做一件能让你放松的小事。开始和结束时各记下一个词，看看心情有什么变化。',
        headline: '没人等你回复时，你最想回到哪件事？',
        reading: '回想突然空出来的十分钟，你的手先伸向了什么，又想起了哪件做到一半的事？那点自发的兴趣，也值得在你的日历里有一个固定的位置。',
        next: {
          fire: '挑一件一直想试的事，做起来，享受刚开始的感觉。',
          earth: '给自己留一个日常的小习惯，哪怕每天只做几分钟。',
          air: '抽一点时间随手记下脑海里的想法，可以写得很随意。',
          water: '睡前回想一下，今天什么让你觉得轻松，什么让你觉得沉重。',
        },
      },
    },
  },
} satisfies Record<FocusId, { tint: string; hue: number; text: Localized<FocusText> }>;

export function getFocus(id: FocusId, language: Language, relationship?: RelationshipStatus | null) {
  const { tint, hue, text } = FOCUS[id];
  const localized = text[language];
  const reading = id === 'love' && relationship ? RELATIONSHIP_COPY[language].options[relationship].reading : localized.reading;
  return { id, tint, hue, ...localized, reading };
}

export const PLANET_IDS = ['moon', 'mars', 'saturn'] as const;
export type PlanetId = (typeof PLANET_IDS)[number];

type PlanetText = { label: string; energy: string; hint: string; reading: string; weekObservation: string };
const PLANETS: Record<PlanetId, { tint: string; text: Localized<PlanetText> }> = {
  moon: {
    tint: '#d5c0ff',
    text: {
      th: { label: 'ดวงจันทร์', energy: 'ความสงบ', hint: 'พักสักนิด แล้วฟังความรู้สึกของตัวเอง', reading: 'ลองให้เวลาตัวเองสักสามนาทีโดยวางหน้าจอลง หายใจช้า ๆ แล้วเขียนหนึ่งประโยคว่าตอนนี้คุณต้องการอะไรจริง ๆ', weekObservation: 'ก่อนนอนสองคืนติดกัน จดคำหนึ่งคำที่อธิบายอารมณ์ของวันนี้ และนึกถึงช่วงเวลาที่ทำให้รู้สึกอย่างนั้น' },
      'zh-CN': { label: '月亮', energy: '平静', hint: '慢一点，听听自己的感受。', reading: '放下屏幕三分钟，慢慢呼吸，然后用一句话写下此刻真正需要什么。', weekObservation: '连续两个晚上，各用一个词形容当天的情绪，再记下一个让你产生这种感受的时刻。' },
    },
  },
  mars: {
    tint: '#ffad94',
    text: {
      th: { label: 'ดาวอังคาร', energy: 'ความกล้า', hint: 'ให้ตัวเองได้ลองก้าวแรก', reading: 'เลือกเรื่องหนึ่งที่อยากขยับไปข้างหน้า แล้วทำส่วนที่ใช้เวลาไม่ถึงสิบนาที เก็บความรู้สึกหลังลงมือไว้เป็นคำตอบประกอบการอ่านครั้งนี้', weekObservation: 'สังเกตว่าเรื่องไหนที่คุณอยากเริ่มแต่ผัดไว้บ่อย ๆ จดสิ่งที่ทำให้ลังเลหนึ่งอย่างเพื่อหาวิธีเริ่มที่ง่ายขึ้น' },
      'zh-CN': { label: '火星', energy: '勇气', hint: '给自己一次迈出第一步的机会。', reading: '挑一件想推进的事，只做十分钟内能完成的部分。做完后，留意事情变了多少，也留意自己的感受。', weekObservation: '留意一件想开始却总往后拖的事，写下让你迟迟没开始的具体原因。' },
    },
  },
  saturn: {
    tint: '#f5cc91',
    text: {
      th: { label: 'ดาวเสาร์', energy: 'ความมั่นคง', hint: 'จัดสิ่งสำคัญให้เห็นชัดขึ้น', reading: 'เขียนสามเรื่องที่อยู่ในใจ แล้วเลือกหนึ่งเรื่องที่อยู่ในมือคุณจริง ๆ จัดเวลาให้มันก่อนเรื่องอื่นในวันพรุ่งนี้', weekObservation: 'สังเกตช่วงเวลาที่กิจวัตรสะดุดง่ายที่สุด แล้วจดว่าอะไรเกิดขึ้นก่อนหน้านั้นหนึ่งอย่าง' },
      'zh-CN': { label: '土星', energy: '稳定', hint: '理一理什么对你最重要。', reading: '写下三件正在占据注意力的事，挑出一件你确实能影响的。明天先给它留一小段时间。', weekObservation: '找出日常节奏最容易乱掉的一个时段，记下每次被打断前正在发生什么。' },
    },
  },
};

export function getPlanet(id: PlanetId, language: Language) {
  const { tint, text } = PLANETS[id];
  return { id, tint, ...text[language] };
}

type QuestionId = 'reflect' | 'act';

const QUESTIONS: Record<QuestionId, Localized<{ label: string; guidance: string; weekReview: string }>> = {
  reflect: {
    th: { label: 'เข้าใจตัวเอง', guidance: 'ลองเขียนคำตอบแรกที่ผุดขึ้นมา แล้วอ่านอีกครั้งเมื่อผ่านไปหนึ่งวัน คุณอาจเห็นความรู้สึกบางอย่างชัดขึ้น', weekReview: 'กลับมาอ่านคำถามของคุณอีกครั้ง แล้วเขียนว่าตอนนี้เข้าใจความรู้สึกหรือความต้องการของตัวเองเพิ่มขึ้นตรงไหน' },
    'zh-CN': { label: '理解此刻', guidance: '写下第一个浮现的答案，隔一天再看。留意哪些感受一直在，哪些已经悄悄变化。', weekReview: '重新读一遍给自己的问题。和最初的答案相比，你对自己哪一种感受或需要有了更清楚的认识？' },
  },
  act: {
    th: { label: 'หาก้าวต่อไป', guidance: 'เปลี่ยนคำตอบของคุณเป็นสิ่งเล็ก ๆ ที่ลงมือได้ แล้วเลือกเวลาที่จะลองทำในสัปดาห์นี้', weekReview: 'ทบทวนว่าก้าวเล็ก ๆ ไหนที่คุณทำได้จริง แล้วเลือกว่าจะทำซ้ำหรือปรับตรงไหนให้เริ่มง่ายขึ้นครั้งหน้า' },
    'zh-CN': { label: '找到下一步', guidance: '把答案缩成一个小行动，再定下这周可以尝试的时间。', weekReview: '回顾哪一步真的做到了。下次想重复它，还是需要把它拆得更小、更容易开始？' },
  },
};

type ReadingSelection = {
  mode: 'astrology';
  birthDate: Date;
  sunSignIndex?: number;
  chart?: BirthChartSnapshot;
  gender?: GenderId;
  relationship?: RelationshipStatus | null;
  futureGoals?: readonly FutureGoalId[];
} & ({ color: ColorPlanet; planetId?: never } | { planetId: PlanetId; color?: never })
  & ({ favoriteElement: ElementId } | { focusId: FocusId; questionId: QuestionId });

const LENS_BODIES = { female: ['moon', 'venus'], male: ['sun', 'mars'], nonbinary: ['sun', 'moon'] } as const;

function readNatalChart(chart: BirthChartSnapshot, gender: GenderId, language: Language) {
  const copy = NATAL_READING_COPY[language];
  const [firstId, secondId] = LENS_BODIES[gender];
  const first = chart.planets.find(({ id }) => id === firstId);
  const second = chart.planets.find(({ id }) => id === secondId);
  if (!first || !second) return null;

  function placement(id: keyof typeof copy.bodies, position: BirthChartSnapshot['sun']) {
    const sign = getZodiacByIndex(position.signIndex, language);
    const degree = chart.approximate ? '' : ' ' + Math.floor(position.longitude % 30) + '°';
    return { element: sign.element, text: copy.placement(copy.bodies[id], sign.label + degree) };
  }

  const start = placement(firstId, first);
  const focus = placement(secondId, second);
  const rising = chart.ascendant ? getZodiacByIndex(chart.ascendant.signIndex, language) : null;
  return {
    reading: copy.pair(start.text, focus.text, chart.approximate) + copy.perspective[gender][focus.element],
    rising: rising ? copy.rising(rising.label) + copy.firstImpression[rising.element] : null,
  };
}

function getFocusReading(selection: ReadingSelection, birthElement: ElementId, language: Language, exampleGoal?: string) {
  if ('favoriteElement' in selection) {
    const focus = getNatureElement(selection.favoriteElement, language);
    return {
      favoriteElement: selection.favoriteElement, focus, focusAdvice: exampleGoal ? focus.adviceForGoal(exampleGoal) : focus.advice,
      question: { ...QUESTIONS.reflect[language], prompt: focus.prompt },
    };
  }
  const focus = getFocus(selection.focusId, language, selection.relationship);
  const prompt = selection.questionId === 'reflect' ? focus.prompt : focus.actionPrompt;
  return {
    favoriteElement: null, focus, focusAdvice: focus.next[birthElement],
    question: { ...QUESTIONS[selection.questionId][language], prompt },
  };
}

export function createReading(selection: ReadingSelection, language: Language = DEFAULT_LANGUAGE) {
  const sunIndex = selection.chart?.sun.signIndex ?? selection.sunSignIndex;
  const zodiac = sunIndex === undefined
    ? getZodiac(selection.birthDate, language)
    : getZodiacByIndex(sunIndex, language);
  const futureGoals = FUTURE_GOAL_IDS.filter((id) => selection.futureGoals?.includes(id))
    .map((id) => ({ id, ...FUTURE_GOALS_COPY[language].options[id] }));
  const goalNames = futureGoals.map(({ label }) => label);
  const goalList = typeof Intl.ListFormat === 'function' ? new Intl.ListFormat(language).format(goalNames)
    : goalNames.join(language === 'th' ? ' และ ' : '、');
  const status = selection.relationship ? RELATIONSHIP_COPY[language].options[selection.relationship] : null;
  const { color } = selection;
  const planet = getPlanet(color ? color.readingPlanet : selection.planetId, language);
  const areas = FOCUS_IDS.map((id) => {
    const area = getFocus(id, language, selection.relationship);
    return {
      id, headline: area.headline, text: area.reading, tint: area.tint,
      prompt: area.prompt, advice: area.next[zodiac.element],
      goalQuestions: futureGoals.filter((goal) => GOAL_REFLECTIONS[goal.id].area === id)
        .map((goal) => ({ id: goal.id, label: goal.label, text: GOAL_REFLECTIONS[goal.id][language] })),
    };
  });
  return {
    ...getFocusReading(selection, zodiac.element, language, futureGoals[0]?.label),
    planet: color ? { ...planet, reading: COLOR_READINGS[color.id][language] } : planet,
    color: color ?? null,
    natal: selection.chart ? readNatalChart(selection.chart, selection.gender ?? 'nonbinary', language) : null,
    relationship: status ? { label: status.label, reading: goalList ? status.withGoals(goalList) : status.reading } : null,
    mode: selection.mode,
    birthLabel: birthDateFormatters[language].format(selection.birthDate),
    zodiac,
    element: getElement(zodiac.element, language),
    futureGoals,
    areas,
  };
}

export type Reading = ReturnType<typeof createReading>;
