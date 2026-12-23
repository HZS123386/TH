import { interpretationFor, lotCount, topics, type Lot, type Reading, type Topic } from './fortune';
import { localText, type Language } from './report';

const gradeLabels = {
  zh: { 上上: '上上签', 上吉: '上吉签', 中吉: '中吉签', 中平: '中平签', 下下: '下下签' },
  th: { 上上: 'ดีเลิศ', 上吉: 'ดีมาก', 中吉: 'ดี', 中平: 'ปานกลาง', 下下: 'ควรระวัง' },
  en: { 上上: 'Excellent', 上吉: 'Very good', 中吉: 'Good', 中平: 'Neutral', 下下: 'Caution' },
};
const topicLabels = {
  zh: topics,
  th: {general:'ภาพรวม', career:'การงาน', relationship:'ความรัก', money:'การเงิน', study:'การเรียน'},
  en: {general:'General', career:'Work', relationship:'Love', money:'Money', study:'Study'},
};

export function gradeName(grade: Lot['grade'], language: Language) {
  return gradeLabels[language][grade];
}

export function topicName(topic: Topic, language: Language, short = false) {
  if (language === 'th' && short) return {general:'ทั่วไป',career:'งาน',relationship:'รัก',money:'เงิน',study:'เรียน'}[topic];
  return topicLabels[language][topic];
}

export function lotLabel(number: number, language: Language, total = false) {
  return localText(language)('第 ' + number + ' 签' + (total ? ' / 共 ' + lotCount + ' 签' : ''),
    'ใบที่ ' + number + (total ? ' จาก ' + lotCount + ' ใบ' : ''),
    'No. ' + number + (total ? ' of ' + lotCount : ''));
}

export interface LocalLot {
  number: number;
  title: string;
  poem: readonly string[];
  meaning: string;
  summary: string;
  story: string;
  focus: Record<Topic, string>;
  guidance: Record<'career'|'health'|'money'|'relationship', string>;
}

// The Chinese originals are the source of draw numbers, grades and topics.
// A failed translation download must not hold up another language or its payment.
const books = new Map<Language, Map<number, LocalLot>>();
const pending = new Map<Language, Promise<void>>();

export function hasBook(language: Language) {
  return language === 'zh' || books.has(language);
}

export function loadBook(language: Language): Promise<void> {
  if (hasBook(language)) return Promise.resolve();
  const existing = pending.get(language);
  if (existing) return existing;
  const source = language === 'en' ? import('./data/lingqian-en.json') : import('./data/lingqian-th.json');
  const request = source.then(({default: entries}) => {
    const book = new Map<number, LocalLot>(entries.map(lot => [lot.number, lot]));
    if (book.size !== lotCount) throw Error('Incomplete fortune book');
    books.set(language, book);
  }).finally(() => pending.delete(language));
  pending.set(language, request);
  return request;
}

export function localizeLot(lot: Lot, language: Language): LocalLot {
  if (language !== 'zh') {
    const entry = books.get(language)?.get(lot.number);
    if (!entry) throw new Error('Missing fortune ' + language + '/' + lot.number);
    return entry;
  }
  const note = interpretationFor(lot);
  return { number:lot.number, title:lot.title, poem:lot.poem, meaning:note.jie, summary:note.yunshi.整体,
    story:note.diangu, focus:note.focus, guidance: {
      career:note.yunshi.事业, health:note.yunshi.健康, money:note.yunshi.财运, relationship:note.yunshi.婚姻,
    } };
}

export function lotTitle(lot: Lot, language: Language) {
  return language === 'zh' ? lot.title : localizeLot(lot, language).title;
}

export function nextStepFor(reading: Reading, language: Language) {
  if (language === 'zh') return reading.nextStep;
  const text = localText(language);
  const { question, topic } = reading;
  if (topic === 'career' && /งานใหม่|เปลี่ยนงาน|ลาออก|new job|quit|offer/i.test(question)) {
    return text('', 'ลองเทียบงานเดิมกับงานใหม่ในเรื่องที่สำคัญที่สุดสำหรับคุณ แล้วถามให้ชัดว่างานในแต่ละวันเป็นอย่างไร',
      'Compare the two roles on the one condition that matters most to you. Ask what an ordinary day in the new job looks like.');
  }
  if (topic === 'relationship' && /แฟนเก่า|คืนดี|กลับมา|\bex\b|back together/i.test(question)) {
    return text('', 'ลองทบทวนว่าสาเหตุที่เคยห่างกันเปลี่ยนไปอย่างไร แล้วถามอีกฝ่ายว่าอยากกลับมาคุยกันไหม',
      'Consider what has changed since you parted, then ask whether the other person would welcome a conversation.');
  }
  const prompts = {
    general: text('', 'เขียนสิ่งที่ยังไม่แน่ใจหนึ่งข้อ แล้วลองหาวิธีตรวจสอบโดยไม่ต้องรีบตัดสินใจ', 'Name one uncertainty and find a way to check it before making a commitment.'),
    career: text('', 'เลือกเรื่องงานที่อยากเปลี่ยนหนึ่งอย่าง แล้วคุยกับคนที่ตอบคำถามนั้นได้โดยตรง', 'Choose one work condition you want to change and ask the person who can clarify it.'),
    money: text('', 'ลองจดรายจ่ายที่จำเป็นสัปดาห์นี้ แล้วดูว่ามีรายการไหนที่เลื่อนได้', 'Write down this week’s essential expenses and see what can wait.'),
    relationship: text('', 'แยกสิ่งที่เห็นจากสิ่งที่คาดเดา แล้วเลือกเวลาที่ทั้งสองคนสะดวกใจจะคุยกัน', 'Separate what happened from what you inferred. Find a time when both of you feel comfortable talking.'),
    study: text('', 'ลองทำแบบฝึกหัดสั้น ๆ โดยไม่เปิดเฉลย แล้วจดจุดที่ยังติดไว้ทบทวน', 'Try one short exercise without looking at the solution. Note where you get stuck and revisit that part.'),
  };
  return prompts[topic];
}
