import type { Reading } from './fortune';
import { localizeLot, topicName, gradeName, lotLabel } from './localizedLot';
import { aspects, type Language, type Report } from './report';

const translations = {
  zh: {
    brand: '黄大仙灵签', back: '返回签文', page: '完整解签', poem: '原文签诗',
    meaning: '整体签意', overall: '整体运势', insight: '此签给你的启示',
    story: '签题与典故', guidance: '六方面的指引', question: '结合你的问题', focus: '你的关注',
    work: '事业', money: '财运', love: '感情', study: '学业', friends: '人际', health: '健康',
    advice: '近期宜忌', favor: '宜', avoid: '忌', action: '今天可以做的一件事', closing: '赠你一言',
    note: 'AI 解签仅供自我反思与娱乐参考', privacy: '下载包含完整解签，分享仅包含公开签文。',
    saved: '已保存', savedHint: '可在首页「已保存的签文」中回看', temporary: '仅在当前页面保留，请下载留存',
    download: '下载签文', downloadReport: '下载完整解签',
    save: '保存签文', share: '分享签文', again: '再抽一次', ask: '换个问题',
    copied: '已复制签文，可以粘贴分享。', manual: '长按下方文字即可复制。',
    source: '查看中文原文',
  },
  en: {
    brand: 'Wong Tai Sin', back: 'Back to fortune', page: 'Full reading', poem: 'The verse',
    meaning: 'What the verse means', overall: 'Your outlook', insight: 'A lesson from the verse',
    story: 'The story behind this stick', guidance: 'Guidance for daily life', question: 'Your question', focus: 'Your focus',
    work: 'Work', money: 'Money', love: 'Love', study: 'Study', friends: 'Relationships', health: 'Well-being',
    advice: 'What to do and what to avoid', favor: 'Do', avoid: 'Avoid', action: 'One thing to try today', closing: 'A parting thought',
    note: 'This AI reading is for reflection and entertainment only.', privacy: 'The download includes the full reading. Sharing includes only the public fortune.',
    saved: 'Saved', savedHint: 'Find this fortune under Saved on the home page.', temporary: 'Only available on this page. Download a copy before you leave.',
    download: 'Download fortune', downloadReport: 'Download full reading',
    save: 'Save', share: 'Share', again: 'Draw again', ask: 'Ask another',
    copied: 'Fortune copied. You can paste it to share.', manual: 'Press and hold the text to copy it.',
    source: 'Read the Chinese original',
  },
  th: {
    brand: 'เซียมซีหว่องไทซิน', back: 'กลับไปดูใบเซียมซี', page: 'คำทำนายฉบับเต็ม', poem: 'กลอนเซียมซี',
    meaning: 'ความหมายของใบนี้', overall: 'ดวงชะตาโดยรวม', insight: 'ข้อคิดจากใบเซียมซีนี้',
    story: 'เรื่องเล่าประจำใบเซียมซี', guidance: 'ข้อคิดสำหรับชีวิตประจำวัน', question: 'คำตอบสำหรับคำถามของคุณ', focus: 'เรื่องที่คุณสนใจ',
    work: 'การงาน', money: 'การเงิน', love: 'ความรัก', study: 'การเรียน', friends: 'เพื่อนฝูง', health: 'สุขภาพ',
    advice: 'สิ่งที่ควรทำและควรเว้น', favor: 'ควรทำ', avoid: 'ควรเว้น', action: 'วันนี้ลองทำอะไรได้บ้าง', closing: 'ฝากไว้ในใจ',
    note: 'คำทำนายจาก AI เพื่อความเพลิดเพลินและทบทวนตนเอง', privacy: 'ดาวน์โหลดคำทำนายฉบับเต็มได้ เมื่อแชร์จะส่งเฉพาะข้อความบนใบเซียมซี',
    saved: 'บันทึกแล้ว', savedHint: 'ดูใบเซียมซีที่บันทึกไว้ได้ที่หน้าแรก', temporary: 'เก็บได้เฉพาะหน้านี้ โปรดดาวน์โหลดเก็บไว้',
    download: 'ดาวน์โหลดใบเซียมซี', downloadReport: 'ดาวน์โหลดคำทำนายฉบับเต็ม',
    save: 'บันทึก', share: 'แชร์ใบเซียมซี', again: 'เสี่ยงเซียมซีอีกครั้ง', ask: 'เปลี่ยนคำถาม',
    copied: 'คัดลอกข้อความแล้ว', manual: 'แตะข้อความด้านล่างค้างไว้เพื่อคัดลอก',
    source: 'อ่านต้นฉบับภาษาจีน',
  },
};

export function reportLabels({ lot, topic }: Reading, language: Language) {
  return {
    ...translations[language],
    grade: gradeName(lot.grade, language),
    number: lotLabel(lot.number, language),
    subject: topicName(topic, language),
  };
}

export function translatedSource(report: Report, language: Language) {
  if (language === 'zh') return null;
  return language === 'th'
    ? { title: report.thaiTitle, verse: report.thaiVerse, story: report.thaiStory, lesson: report.thaiLesson, background: report.thaiBackground }
    : { title: report.englishTitle, verse: report.englishVerse, story: report.englishStory, lesson: report.englishLesson, background: report.englishBackground };
}

// The public share text deliberately excludes both the question and model output.
export function publicText(reading: Reading, language: Language = 'zh') {
  const { lot, interpretation } = reading;
  if (language !== 'zh') {
    const t = reportLabels(reading, language);
    const local = localizeLot(lot, language);
    return [t.brand + ' · ' + t.number + ' · ' + local.title, t.grade, '', t.poem, ...local.poem,
      '', t.meaning, local.meaning, '', t.overall, local.summary].join('\n');
  }
  return [
    `黄大仙灵签 · 第${lot.number}签「${lot.title}」`, '签级 ' + lot.grade, '',
    '原文签文', ...lot.poem, '', '白话签意', interpretation.jie, '', '摘要', interpretation.yunshi.整体,
  ].join('\n');
}

export function savedReport(reading: Reading, report: Report, language: Language) {
  const { lot, interpretation, question } = reading;
  const t = reportLabels(reading, language);
  const source = translatedSource(report, language);
  const space = language === 'zh' ? '　' : ' · ';
  return [
    [t.brand, t.number, source?.title ?? lot.title, t.grade].join(space), report.lead,
    [t.poem, ...(source ? [source.verse] : lot.poem)],
    report.answer && [question ? t.question : t.focus, question || t.subject, report.answer],
    [t.meaning, report.meaning], [t.overall, report.overall], [t.insight, report.insight],
    [t.story, ...(source ? [source.story, source.lesson, source.background] : [interpretation.diangu])],
    t.guidance, ...aspects.map(key => [t[key], report[key]]),
    [t.advice, t.favor + space + report.favor, t.avoid + space + report.avoid],
    [t.action, report.action], [t.closing, report.closing], t.note,
    source && [t.source, lot.title, ...lot.poem, interpretation.diangu],
  ].filter(Boolean).map(block => Array.isArray(block) ? block.filter(Boolean).join('\n') : block).join('\n\n');
}
