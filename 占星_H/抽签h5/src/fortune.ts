import sourceLots from './data/lingqian100.json';
import interpretations from './data/lingqian-interpretations.json';

export const topics = {
  general: '综合',
  career: '事业',
  relationship: '感情',
  money: '财运',
  study: '学业',
} as const;

export type Topic = keyof typeof topics;
export type TopicChoice = Topic | 'auto';

export const lotRanks = {
  上上: 'top',
  上吉: 'lucky',
  中吉: 'mild',
  中平: 'even',
  下下: 'lowest',
} as const;

export interface Lot {
  number: number;
  title: string;
  grade: keyof typeof lotRanks;
  poem: readonly string[];
}

export const lots = sourceLots as readonly Lot[];
export const lotCount = lots.length;
const interpretationsByNumber = new Map(interpretations.map((note) => [note.number, note] as const));

export function interpretationFor(lot: Lot) {
  const interpretation = interpretationsByNumber.get(lot.number);
  if (!interpretation || interpretation.title !== lot.title) {
    throw new Error(`第 ${lot.number} 签「${lot.title}」的解读缺失或签名不符`);
  }
  return interpretation;
}

interface Scenario {
  topic: Topic;
  keywords: RegExp;
  nextStep: string;
  cautionStep: string;
}

const scenarios: readonly Scenario[] = [
  {
    topic: 'study', keywords: /สอบเข้า|สอบผ่าน|สอบปลาย|สอบแข่งขัน|เตรียมสอบ|ข้อสอบ|考研|考公|高考|中考|期末|考试|备考|竞赛|刷题|雅思|托福|资格证|上岸|复习|\b(exam|test)\b/i,
    nextStep: '用一次限时练习找出失分最多的题型。本周只攻这一类，隔两天重做一次，看看丢掉的分能不能拿回来。',
    cautionStep: '先核对考试范围，选出最容易失分又必须掌握的一个知识点。暂停低优先级的题，留出两段时间补基础和重做。',
  },
  {
    topic: 'career', keywords: /งานใหม่|เปลี่ยนงาน|ลาออก|เปลี่ยนอาชีพ|new job|quit my job|跳槽|离职|辞职|入职|录用|新工作|换.{0,3}工作|接受.{0,8}工作|换岗|新岗位|转行|求职|职业选择|\boffer\b/i,
    nextStep: '把现状和新机会放在一起，分别写下工作内容、成长空间和生活成本。先弄清最影响决定的一项，再给自己一个答复期限。',
    cautionStep: '先核对新工作的书面条件，包括岗位职责、试用期和薪酬。把含糊的地方问清，再决定什么时候答复或离开现有岗位。',
  },
  {
    topic: 'career', keywords: /สมัครงาน|สัมภาษณ์งาน|เรซูเม่|面试|简历|投递|应聘|\binterview\b/i,
    nextStep: '从岗位要求里挑两项，用你亲手做过的事情证明。每个例子都说清当初的难点、你的行动和能验证的结果。',
    cautionStep: '从岗位要求里找出最不确定的一项，备好一个真实例子，也准备一个要向面试官核实的问题。等知道具体职责，再判断是否合适。',
  },
  {
    topic: 'career', keywords: /เลื่อนตำแหน่ง|ขึ้นเงินเดือน|promotion|pay raise|升职|加薪|转正|述职|晋升|竞聘|绩效/i,
    nextStep: '整理两三项能说明贡献的成果，约一次关于职责和预期的谈话。把对方给出的具体条件记下来，据此安排下一步。',
    cautionStep: '先核对评估标准与时间表，确认什么能算作实际贡献。把现有成果整理好，等条件明确再决定谈话的时机。',
  },
  {
    topic: 'relationship', keywords: /แฟนเก่า|กลับมาคบ|คืนดี|เลิกกัน|\bex\b|break.?up|back together|复合|前任|分手|挽回|断联|重新联系/i,
    nextStep: '写下当时分开的具体原因，以及现在有什么真实变化。若双方都愿意，可以先聊一个事实清楚的话题，观察边界能否得到尊重。',
    cautionStep: '回看当时分开的原因，记下一项真正发生的改变。给彼此一点时间，也把是否愿意重新联系的选择留给双方。',
  },
  {
    topic: 'relationship', keywords: /สารภาพรัก|แอบชอบ|คนคุย|เดต|表白|暗恋|脱单|相亲|约会|暧昧|追求|在一起/i,
    nextStep: '从一次轻松、容易接受或拒绝的邀约开始。留意对方是否有主动回应，也给自己时间弄清相处时的真实感受。',
    cautionStep: '缓一缓，回想最近几次互动里对方实际做了什么。你的热情、对方的主动和彼此相处时的舒适程度，都值得单独看一看。',
  },
  {
    topic: 'relationship', keywords: /ทะเลาะ|งอนกัน|吵架|冷战|和好|道歉|沟通|矛盾/i,
    nextStep: '选一个双方都平静的时刻，用一句具体发生的事开头，说清你的感受和请求，也听听对方期待怎样调整。',
    cautionStep: '感觉话越说越重时，先暂停这一轮讨论。等双方都愿意继续时，只谈这一次发生的事情和各自希望调整的一点。',
  },
  {
    topic: 'relationship', keywords: /รักทางไกล|long.distance|异地恋|异国恋|两地分居/,
    nextStep: '和对方聊聊，分隔两地时各自需要怎样的陪伴，再商量下一次能相聚的时间。',
    cautionStep: '先听听彼此对距离的顾虑，把能做到的联系和见面安排说清楚，给双方留出考虑的时间。',
  },
  {
    topic: 'money', keywords: /ลงทุน|กู้เงิน|ซื้อบ้าน|สินเชื่อ|หุ้น|กองทุน|投资|理财|股票|基金|创业投入|币圈|借钱|买房|贷款|\binvest/i,
    nextStep: '先写下这笔决定会占用的现金、时间及最坏情形，再核对合同或产品的实际条款。涉及较大金额时，可以向有资质的专业人士核实。',
    cautionStep: '把眼下可动用的现金和未来必须支付的账单逐项列清。核实合同中的费用和退出条件，必要时请有资质的专业人士一起确认。',
  },
  {
    topic: 'money', keywords: /เก็บเงิน|ค่าใช้จ่าย|รายได้|หนี้|เงินออม|การเงิน|budget|savings|debt|存钱|攒钱|付费|预算|开销|花钱|省钱|还债|还款|收入|奖金|财运|副业/i,
    nextStep: '先翻看一周的实际账目，把固定支出和可调整项分开。挑一项本周能改变的，约个日期回看效果。',
    cautionStep: '先确认最近到期的账单和必须预留的金额，再用实际账目找一项可以暂缓的支出。等这一轮结清后回看余量。',
  },
  {
    topic: 'study', keywords: /เรียนต่อ|เรียนจบ|มหาวิทยาลัย|ทุนการศึกษา|选专业|选课|留学|论文|学校|专业|学业|课程|毕业|学习方法/i,
    nextStep: '用半个小时试做目标方向里的一项真实任务，再找一个有经历的人问问日常是什么样。把亲手试出来的感受写下来。',
    cautionStep: '先问清必备要求和截止日期，写下最可能卡住的一项。找老师或同学看一遍你的计划，再判断需要补什么。',
  },
  {
    topic: 'general', keywords: /ย้ายบ้าน|ย้ายเมือง|เดินทาง|搬家|搬去|定居|出国|出行|旅行|换城市|异地生活|租房/i,
    nextStep: '先列出新环境会改变的三件日常小事。如果条件允许，做一次短住或实地走访，再回来看哪些顾虑能够验证。',
    cautionStep: '先核对住处、通勤、费用或行程里最难改变的一项。实地确认后再定日期，并给自己留一点调整空间。',
  },
];

const topicSignals: Readonly<Record<Exclude<Topic, 'general'>, RegExp>> = {
  career: /ทำงาน|ที่ทำงาน|หน้าที่การงาน|การงาน|หางาน|ได้งาน|เรื่องงาน|^งาน(?!แต่ง)|อาชีพ|หัวหน้า|เพื่อนร่วมงาน|ธุรกิจ|บริษัท|\bwork\b|工作|事业|同事|客户|公司|项目|职业|创业|老板|职场|\b(job|career)\b/i,
  relationship: /ความรัก|งานแต่ง|แต่งงาน|แฟน|รักกัน|คนรัก|ความสัมพันธ์|คู่ครอง|เนื้อคู่|เขารัก|ชอบฉัน|คู่ชีวิต|โสด|\b(dating|marriage|marry|partner|boyfriend|girlfriend)\b|感情|恋爱|爱情|对象|伴侣|婚|姻缘|正缘|桃花运|另一半|男友|女友|男朋友|女朋友|人缘|喜欢|冷淡|爱我|\b(love|relationship)\b/i,
  money: /เงิน|โชคลาภ|รายจ่าย|财务|花费|钱包|支出|挣.{0,2}钱|赚.{0,2}钱|亏|收益|现金|基金|薪水|\b(money|cash)\b/i,
  study: /เรียน|ศึกษา|โรงเรียน|สอบ|คะแนน|university|college|读书|读研|学校|上课|导师|读博|学业|升学|分数|成绩|学习|\b(study|school)\b/i,
};

const topicSteps: Readonly<Record<Topic, string>> = {
  general: '先把这件事拆成你能掌握的一小步，以及需要继续观察的部分。今天做一件能核实情况的小事，再记录实际发生了什么。',
  career: '写下你希望改变的一个工作条件，找一个熟悉情况的人问问它能否落地。用得到的事实为接下来的沟通或选择做准备。',
  relationship: '把这件事里你知道的事实、你猜测的原因和你想表达的感受各写一句。选择一句具体而诚恳的话开始沟通。',
  money: '把眼前最需要弄清的一笔钱写下来，标出金额、时间，以及它对日常开支的影响。先解决信息不明确的地方。',
  study: '挑最不确定的一项学习任务，定一个二十五分钟的小练习。完成后写下还不会的一点，下次就从那里开始。',
};

const cautionSteps: Readonly<Record<Topic, string>> = {
  general: '写下最需要确认的一个事实，找一种可行的办法核实。等弄清它以后，再决定要不要往前走。',
  career: '把这件事里已经答应的条件和还没确认的条件列开。先问清会影响工作安排的一项，再谈接下来的承诺。',
  relationship: '先把对方实际做过的事和自己的猜测分开。想清什么让你觉得不舒服，再决定是否需要说清一条边界。',
  money: '先对一遍账目，确认近期的必要支出和实际能动用的金额。把尚未核实的费用或义务逐项标出来。',
  study: '把事情按截止时间和重要程度排一下。先处理一件能完成的任务，顺手记下最需要别人帮助的一点。',
};

export interface Reading {
  question: string;
  topic: Topic;
  lot: Lot;
  interpretation: (typeof interpretations)[number];
  nextStep: string;
}

function generalStep(question: string) {
  if (/什么时候|多久|何时|时机|现在.{0,5}适合/.test(question)) {
    return '写下一件你能观察的信号，以及愿意等到的日期。到那一天时，带着新得到的事实再看要不要行动。';
  }
  if (/要不要|该不该|是否|还是|如何选|怎么选|选择|纠结/.test(question)) {
    return '把两个可选方向分别写下来。圈出你最在意的一项条件，再找一个不用立刻承诺的办法验证它。';
  }
  return topicSteps.general;
}

export function drawLot(question: string, choice: TopicChoice, previousLot?: number, random = Math.random): Reading {
  const availableLots = previousLot === undefined ? lots : lots.filter((lot) => lot.number !== previousLot);
  const lot = availableLots[Math.floor(random() * availableLots.length)];
  return readingFor(lot, question, choice);
}

export function readingFor(lot: Lot, question: string, choice: TopicChoice): Reading {
  const interpretation = interpretationFor(lot);
  const trimmed = question.trim();
  if (!trimmed) {
    return { question: '', topic: choice === 'auto' ? 'general' : choice, lot, interpretation, nextStep: '' };
  }
  const normalized = trimmed.normalize('NFKC');
  const scenario = scenarios.find((candidate) =>
    (choice === 'auto' || candidate.topic === choice) && candidate.keywords.test(normalized),
  );
  const detectedTopic = (Object.keys(topicSignals) as (keyof typeof topicSignals)[])
    .find((topic) => topicSignals[topic].test(normalized));
  const topic = choice === 'auto' ? scenario?.topic ?? detectedTopic ?? 'general' : choice;
  const nextStep = lot.grade === '下下'
    ? scenario?.cautionStep ?? cautionSteps[topic]
    : scenario?.nextStep ?? (topic === 'general' ? generalStep(normalized) : topicSteps[topic]);
  return { question: trimmed, topic, lot, interpretation, nextStep };
}

export function lotNumber(number: number) {
  if (number === 100) return '一百';
  const digits = '〇一二三四五六七八九';
  const tens = Math.floor(number / 10);
  const ones = number % 10;
  if (tens === 0) return digits[ones];
  return `${tens === 1 ? '' : digits[tens]}十${ones === 0 ? '' : digits[ones]}`;
}
