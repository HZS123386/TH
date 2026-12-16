import { topics, type Reading } from './fortune';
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

const grades = { 上上: 'ดีเลิศ', 上吉: 'ดีมาก', 中吉: 'ดี', 中平: 'ปานกลาง', 下下: 'ควรระวังอย่างยิ่ง' };
const thaiTopics = { general: 'โดยรวม', career: 'การงาน', relationship: 'ความรัก', money: 'การเงิน', study: 'การเรียน' };

export function reportLabels({ lot, topic }: Reading, language: Language = 'zh') {
  return {
    ...translations[language],
    grade: language === 'th' ? grades[lot.grade] : lot.grade + '签',
    number: language === 'th' ? 'ใบที่ ' + lot.number : '第 ' + lot.number + ' 签',
    subject: language === 'th' ? thaiTopics[topic] : topics[topic],
  };
}

// The public share text deliberately excludes both the question and model output.
export function publicText({ lot, interpretation }: Reading) {
  return [
    `黄大仙灵签 · 第${lot.number}签「${lot.title}」`, '签级 ' + lot.grade, '',
    '原文签文', ...lot.poem, '', '白话签意', interpretation.jie, '', '摘要', interpretation.yunshi.整体,
  ].join('\n');
}

export function savedReport(reading: Reading, report: Report, language: Language) {
  const { lot, interpretation, question } = reading;
  const t = reportLabels(reading, language);
  return [
    [t.brand, t.number, report.thaiTitle ?? lot.title, t.grade].join('　'), report.lead,
    [t.poem, report.thaiVerse, language === 'th' && lot.title, ...lot.poem],
    report.answer && [question ? t.question : t.focus, question || t.subject, report.answer],
    [t.meaning, report.meaning], [t.overall, report.overall], [t.insight, report.insight],
    [t.story, report.thaiStory, report.thaiLesson, report.thaiBackground, interpretation.diangu],
    t.guidance, ...aspects.map(key => [t[key], report[key]]),
    [t.advice, t.favor + '　' + report.favor, t.avoid + '　' + report.avoid],
    [t.action, report.action], [t.closing, report.closing], t.note,
  ].filter(Boolean).map(block => Array.isArray(block) ? block.filter(Boolean).join('\n') : block).join('\n\n');
}
