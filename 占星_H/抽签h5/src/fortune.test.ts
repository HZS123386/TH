import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import interpretations from './data/lingqian-interpretations.json';
import review from './data/lingqian-review.json';
import { drawLot, lotNumber, topics } from './fortune';

const first = () => 0;
const reviewedDigests: Readonly<Record<string, string>> = review;

describe('黄大仙百签', () => {
  it('100 支签各有一份按签号和签名匹配的已校对解读', () => {
    const numbers = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(interpretations.map(({ number }) => number).sort((a, b) => a - b)).toEqual(numbers);
    expect(Object.keys(reviewedDigests).map(Number).sort((a, b) => a - b)).toEqual(numbers);
    const readings = numbers.map((number) => drawLot('', 'auto', undefined, () => (number - 0.5) / 100));
    expect(readings.map(({ lot }) => lot.number)).toEqual(numbers);
    const gradeCounts = { 上上: 0, 上吉: 0, 中吉: 0, 中平: 0, 下下: 0 };
    for (const { lot, interpretation } of readings) {
      expect(interpretation.number).toBe(lot.number);
      expect(interpretation.title).toBe(lot.title);
      expect(lot.poem).toHaveLength(4);
      expect(lot.poem.every((line) => line.trim().length > 0)).toBe(true);
      expect(interpretation.jie).toMatch(/\S/);
      expect(interpretation.diangu).toMatch(/\S/);
      const outlooks = Object.entries(interpretation.yunshi);
      expect(outlooks.map(([label]) => label)).toEqual(['整体', '事业', '健康', '财运', '婚姻']);
      expect(outlooks.every(([, outlook]) => outlook.trim().length > 0)).toBe(true);

      const content = [lot.number, lot.title, lot.grade, lot.poem, interpretation.jie, interpretation.diangu, outlooks, interpretation.focus];
      const digest = createHash('sha256').update(JSON.stringify(content)).digest('hex');
      expect(digest, `第 ${lot.number} 签「${lot.title}」的内容有变更，请对照原签校对后更新校对记录`).toBe(reviewedDigests[lot.number]);
      gradeCounts[lot.grade] += 1;
    }
    expect(gradeCounts).toEqual({ 上上: 3, 上吉: 10, 中吉: 29, 中平: 40, 下下: 18 });
  });

  it('百签各有独立的故事、以「得此签者」起句的解签和典故背景', () => {
    const sections = interpretations.map(({ number, diangu }) => {
      const parts = diangu.split('\n');
      expect(parts, `第 ${number} 签`).toHaveLength(3);
      expect(parts.every(part => part.trim().length > 0)).toBe(true);
      expect(parts[1]).toMatch(/^得此签者。.+/u);
      return parts;
    });
    for (const index of [0, 1, 2]) {
      expect(new Set(sections.map(parts => parts[index])).size).toBe(100);
    }
  });

  it('按签号匹配典故和摘要', () => {
    const baijuyi = drawLot('', 'auto', undefined, () => 0.275).interpretation;
    const guifei = drawLot('', 'auto', undefined, () => 0.295).interpretation;
    expect(baijuyi.diangu).toContain('浔阳');
    expect(baijuyi.yunshi.整体).toContain('浔阳江上的客船');
    expect(guifei.diangu).toContain('马嵬');
    expect(guifei.yunshi.整体).toContain('一时的宠爱难保长久');
  });

  it.each([
    [4, '燕子教飞', '燕诗示刘叟', '姜子牙'],
    [14, '陶渊明醉酒', '陶渊明', '苏东坡'],
    [17, '月光圆满', '月光', '萧何'],
    [29, '王羲之赏菊', '王羲之', '张翰'],
    [36, '陶渊明归家', '陶渊明', '薛平贵'],
    [37, '王羲之钓鱼', '王羲之', '苏东坡'],
    [79, '苏秦封相', '六国相印', '张良'],
  ])('第 %i 签「%s」显示本签典故', (number, title, expected, unrelated) => {
    const { lot, interpretation } = drawLot('', 'auto', undefined, () => (number - 0.5) / 100);
    expect(lot.title).toBe(title);
    expect(interpretation.diangu).toContain(expected);
    expect(interpretation.diangu).not.toContain(unrelated);
  });

  it.each([
    [1, '姜公封相', '上上', '灵签求得第一枝'],
    [28, '白司马被贬', '中平', '船泊浔阳月夜天'],
    [30, '贵妃受劫', '下下', '倾国倾城媚百生'],
    [100, '百花开放', '中吉', '百花竞放贺阳春'],
  ])('按签谱显示第 %i 签', (number, title, grade, firstLine) => {
    const { lot } = drawLot('', 'auto', undefined, () => (number - 0.5) / 100);
    expect(lot).toMatchObject({ number, title, grade });
    expect(lot.poem[0]).toBe(firstLine);
  });

  it('连续抽签避开刚抽到的签', () => {
    const initial = drawLot('', 'auto', undefined, first);
    const repeated = drawLot('', 'auto', initial.lot.number, first);
    expect(initial.lot.number).toBe(1);
    expect(repeated.lot.number).toBe(2);
  });
});

describe('摘要', () => {
  it('每签用一两句白话概括签意，与签意原段和典故分开', () => {
    const summaries = interpretations.map(({ yunshi: { 整体 }, jie, diangu }) => {
      expect(整体).toMatch(/^[^。\n]+。(?:[^。\n]+。)?$/u);
      expect(整体).not.toBe(jie);
      expect(整体).not.toBe(diangu);
      return 整体;
    });
    expect(new Set(summaries).size).toBe(100);
  });

  it('同一签换主题仍显示本签摘要，再抽一签时一并更新', () => {
    const pick = () => 0.575;
    const career = drawLot('打算换个工作', 'career', undefined, pick);
    const love = drawLot('能和好吗？', 'relationship', undefined, pick);
    expect(career.lot.title).toBe('秦穆公大败');
    expect(career.interpretation.yunshi.整体).toContain('诚恳的劝告');
    expect(love.interpretation.yunshi.整体).toBe(career.interpretation.yunshi.整体);
    const next = drawLot('', 'auto', love.lot.number, pick);
    expect(next.interpretation.yunshi.整体).not.toBe(love.interpretation.yunshi.整体);
  });
});

describe('其他方面的指引', () => {
  it('百签的四项指引逐签撰写，保留摘要和关注短解各自的内容', () => {
    const guidance = new Set<string>();
    for (const { yunshi, focus } of interpretations) {
      const { 整体, ...aspects } = yunshi;
      for (const line of Object.values(aspects)) {
        expect(line).toMatch(/^[^。！？\n]{10,}。$/u);
        expect(line).not.toBe(整体);
        expect(Object.values(focus)).not.toContain(line);
        guidance.add(line);
      }
    }
    expect(guidance.size).toBe(400);
  });

  it.each([
    [26, '水月镜花', '归期', '安家'],
    [79, '苏秦封相', '相印', '名位'],
    [94, '两虎相争', '各自做主', '各有天地'],
  ] as const)('第 %i 签「%s」的分项指引对应本签', (number, title, career, marriage) => {
    const { interpretation } = drawLot('', 'auto', undefined, () => (number - 0.5) / 100);
    expect(interpretation.title).toBe(title);
    expect(interpretation.yunshi.事业).toContain(career);
    expect(interpretation.yunshi.婚姻).toContain(marriage);
  });
});

describe('你的关注', () => {
  it('每支签的五个主题各有一句独立的短解，和摘要、白话签意分开', () => {
    const lines = new Set<string>();
    for (const { focus, jie, yunshi } of interpretations) {
      expect(Object.keys(focus).sort()).toEqual(Object.keys(topics).sort());
      for (const line of Object.values(focus)) {
        expect(line).toMatch(/^[^。！？\n]+。$/u);
        expect(line).not.toBe(jie);
        expect(Object.values(yunshi)).not.toContain(line);
        lines.add(line);
      }
    }
    expect(lines.size).toBe(100 * Object.keys(topics).length);
  });

  it.each([
    [26, '', 'auto', 'general', '早定归舟'],
    [26, '我和对象要异地恋吗？', 'auto', 'relationship', '相聚的日子'],
    [1, '什么时候能遇到正缘？', 'auto', 'relationship', '相知'],
    [26, '我该接受这份新工作吗？', 'relationship', 'relationship', '相聚的日子'],
    [79, '今年能升职吗？', 'auto', 'career', '卸下头衔'],
    [12, '这笔投资怎么样？', 'auto', 'money', '海市楼台'],
    [95, '怎么备考？', 'auto', 'study', '补漏如补天'],
    [70, '  ', 'study', 'study', '一回失分'],
  ] as const)('第 %i 签按问题「%s」和所选主题 %s 取本签短解', (number, question, choice, topic, image) => {
    const reading = drawLot(question, choice, undefined, () => (number - 0.5) / 100);
    expect(reading.topic).toBe(topic);
    expect(reading.interpretation.focus[reading.topic]).toContain(image);
    if (!question.trim()) expect(reading.nextStep).toBe('');
  });
});

describe('问题匹配', () => {
  it.each([
    ['我该接受这份新工作吗？', 'career', '新机会'],
    ['我和前任还有机会复合吗？', 'relationship', '分开'],
    ['这笔钱适合拿去投资吗？', 'money', '现金'],
    ['下个月考研，我可以先做什么？', 'study', '失分'],
    ['我该搬去别的城市吗？', 'general', '实地走访'],
  ])('给「%s」匹配情境和建议', (question, topic, step) => {
    const reading = drawLot(question, 'auto', undefined, first);
    expect(reading.question).toBe(question);
    expect(reading.topic).toBe(topic);
    expect(reading.nextStep).toContain(step);
  });

  it('同一支签按新工作和面试分别给出建议', () => {
    const switchJob = drawLot('我要不要换工作？', 'auto', undefined, first);
    const interview = drawLot('我怎么准备面试？', 'auto', undefined, first);
    expect(switchJob.lot.number).toBe(interview.lot.number);
    expect(switchJob.nextStep).toContain('新机会');
    expect(interview.nextStep).toContain('岗位要求');
  });

  it('按用户选择的主题解读', () => {
    const reading = drawLot('我和前任还有机会复合吗？', 'study', undefined, first);
    expect(reading.topic).toBe('study');
    expect(reading.nextStep).toContain('学习任务');
  });

  it('允许空白问题抽综合签', () => {
    const reading = drawLot('  ', 'auto', undefined, first);
    expect(reading.question).toBe('');
    expect(reading.topic).toBe('general');
  });

  it('给下下签提供针对原问题的审慎建议', () => {
    const reading = drawLot('我该接受这份新工作吗？', 'auto', undefined, () => 0.295);
    expect(reading.lot.grade).toBe('下下');
    expect(reading.nextStep).toContain('核对新工作的书面条件');
  });
});

it.each([[9, '九'], [10, '十'], [18, '十八'], [20, '二十'], [26, '二十六'], [100, '一百']])('正确显示第 %i 签的签号', (number, expected) => {
  expect(lotNumber(number)).toBe(expected);
});
