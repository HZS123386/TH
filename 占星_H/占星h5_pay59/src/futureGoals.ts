import type { Localized } from './language';
import type { FocusId } from './reading';

export const FUTURE_GOAL_IDS = ['family', 'career', 'health', 'marriage', 'travel', 'education', 'friends', 'children'] as const;
export const MAX_FUTURE_GOALS = 3;
export type FutureGoalId = (typeof FUTURE_GOAL_IDS)[number];

export const GOAL_REFLECTIONS = {
  family: { area: 'love', th: 'ช่วงไหนที่ทุกคนในบ้านได้ฟังกันจริง ๆ และคุณอยากให้เกิดบ่อยขึ้น?', 'zh-CN': '家里哪一次谈话让每个人都有机会开口，你希望它怎样再次发生？' },
  career: { area: 'work', th: 'งานชิ้นไหนจะช่วยให้คุณได้ลองทักษะที่อยากใช้ในหน้าที่ถัดไป?', 'zh-CN': '哪项工作能让你提前试一试下个岗位需要的技能？' },
  health: { area: 'self', th: 'วันไหนที่กิจวัตรดูแลตัวเองเข้ากับตารางของคุณได้พอดี?', 'zh-CN': '回想这周，哪一天最容易把照顾自己排进日常？' },
  marriage: { area: 'love', th: 'ในวันธรรมดาของชีวิตคู่ คุณอยากแบ่งเวลาและหน้าที่กันอย่างไร?', 'zh-CN': '想象共同生活里普通的一天，你希望怎样分配时间和家务？' },
  travel: { area: 'money', th: 'ทริปที่อยากไปมีค่าใช้จ่ายรายการไหนที่คุณอยากลองหาข้อมูลก่อน?', 'zh-CN': '为想去的那趟旅行做准备时，你最想先查清哪一笔开销？' },
  education: { area: 'work', th: 'ถ้าได้ลองเรียนหนึ่งบท คุณอยากทำอะไรได้ด้วยตัวเองหลังเรียนจบ?', 'zh-CN': '试听一节课之后，你希望能亲手做成什么，以判断它值不值得继续？' },
  friends: { area: 'love', th: 'กิจกรรมแบบไหนทำให้คุณอยากกลับไปเจอคนกลุ่มเดิมอีกครั้ง?', 'zh-CN': '参加什么活动时，你会自然地想和同一群人再见一次？' },
  children: { area: 'love', th: 'ในเรื่องการเลี้ยงดูลูก คุณอยากขอแรงใครในเรื่องไหนเป็นอันดับแรก?', 'zh-CN': '想到养育孩子，你最希望谁能在哪件具体的小事上搭把手？' },
} satisfies Record<FutureGoalId, { area: FocusId } & Localized<string>>;

type FutureGoalsCopy = {
  title: { lead: string; accent: string; end: string };
  hint: string;
  submit: string;
  notice: string;
  selected: (count: number) => string;
  planTitle: string;
  options: Record<FutureGoalId, { label: string; firstStep: string }>;
};

export const FUTURE_GOALS_COPY = {
  th: {
    title: { lead: 'คุณมี', accent: 'เป้าหมาย', end: 'อะไรในอนาคตบ้าง?' },
    submit: 'สร้างรายงานฟรี',
    notice: 'เมื่อกด “สร้างรายงานฟรี” คุณยินยอมให้ใช้ข้อมูลเกิดและคำตอบเพื่อจัดทำรายงานดวงของคุณ',
    hint: `เลือกได้สูงสุด ${MAX_FUTURE_GOALS} ข้อ`,
    selected: (count: number) => `เลือกแล้ว ${count} ข้อ`,
    planTitle: 'ก้าวแรกสู่เป้าหมายของคุณ',
    options: {
      family: { label: 'ครอบครัวอบอุ่น', firstStep: 'นัดกินข้าวกับคนในครอบครัวสักมื้อ แล้วชวนกันเล่าเรื่องเล็ก ๆ ที่ทำให้ยิ้มในช่วงนี้' },
      career: { label: 'ก้าวหน้าในงาน', firstStep: 'เลือกโอกาสในงานที่คุณสนใจ จดทักษะที่ต้องใช้หนึ่งอย่าง แล้วหาเวลาลองฝึกในสัปดาห์นี้' },
      health: { label: 'สุขภาพแข็งแรง', firstStep: 'เลือกช่วงเวลาสั้น ๆ ในสัปดาห์นี้ไว้เดินเล่น หรือกินอาหารสักมื้อโดยไม่ต้องรีบ' },
      marriage: { label: 'แต่งงาน', firstStep: 'เขียนหนึ่งสิ่งที่คุณให้ความสำคัญในชีวิตคู่ แล้วลองนึกว่าสิ่งนั้นจะเป็นอย่างไรในวันธรรมดา' },
      travel: { label: 'เที่ยวรอบโลก', firstStep: 'ปักหมุดเมืองที่อยากไปหนึ่งแห่ง ลองดูเส้นทาง และจดเดือนที่คุณอยากออกเดินทาง' },
      education: { label: 'เรียนต่อ', firstStep: 'เลือกวิชาที่อยากลองเรียน แล้วกันเวลาครึ่งชั่วโมงให้บทเรียนแรก' },
      friends: { label: 'หาเพื่อนใหม่', firstStep: 'ลองชวนคนที่สนใจเรื่องเดียวกันไปทำกิจกรรมเล็ก ๆ ที่ทั้งคู่ชอบ' },
      children: { label: 'เลี้ยงดูลูก', firstStep: 'นึกถึงสิ่งหนึ่งที่คุณอยากแบ่งปันกับลูก แล้วจดว่าคุณอยากได้ความช่วยเหลือเรื่องไหนในการเลี้ยงดู' },
    },
  },
  'zh-CN': {
    title: { lead: '你对', accent: '未来', end: '有什么目标？' },
    submit: '生成免费报告',
    notice: '点击「生成免费报告」即同意使用出生资料和问卷答案生成星盘报告。',
    hint: `最多可选 ${MAX_FUTURE_GOALS} 项`,
    selected: (count: number) => `已选 ${count} 项`,
    planTitle: '我的目标与下一步',
    options: {
      family: { label: '家庭和睦', firstStep: '约个家人都方便的时间，一起吃顿饭，聊聊最近让彼此开心的小事。' },
      career: { label: '事业发展', firstStep: '挑一个想争取的工作机会，写下它需要的一项技能，这周找个机会练一练。' },
      health: { label: '身体健康', firstStep: '在这周的日历里，给散步或从容吃一顿饭留出一段时间。' },
      marriage: { label: '步入婚姻', firstStep: '写下你在共同生活里最看重的一件事，想想它在普通的一天里会是什么样子。' },
      travel: { label: '环游世界', firstStep: '在地图上标出一座想去的城市，查一段路线，记下你想出发的月份。' },
      education: { label: '继续深造', firstStep: '挑一门感兴趣的课，留半小时试听第一节。' },
      friends: { label: '结交新朋友', firstStep: '邀请一位想多了解的朋友或同好，一起做件你们都喜欢的小事。' },
      children: { label: '养育孩子', firstStep: '想一件你希望和孩子分享的小事，再记下养育过程中你希望得到的支持。' },
    },
  },
} satisfies Localized<FutureGoalsCopy>;
