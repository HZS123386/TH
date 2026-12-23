import { describe, expect, it } from 'vitest';
import { catalogHref, findLots, pageForHash } from './catalog';
import { drawLot, interpretationFor, lots } from './fortune';

describe('百签全览', () => {
  it('目录按签号排列，全部详情与实际抽签使用相同的签诗和解读', () => {
    const all = findLots('', '');
    expect(all.map(lot => lot.number)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    for (const lot of all) {
      const detail = pageForHash(`${catalogHref}/${lot.number}`);
      const reading = drawLot('', 'auto', undefined, () => (lot.number - 0.5) / lots.length);
      expect(detail).toEqual(reading.lot);
      expect(interpretationFor(lot)).toEqual(reading.interpretation);
    }
  });

  it('直接查阅第 98 签的黄大仙签文', () => {
    expect(pageForHash('#/lots/98')).toMatchObject({ number: 98, title: '掘地寻金', grade: '中平' });
  });

  it.each(['', '#/', '#/other'])('首页地址 %s 不进入签谱', hash => {
    expect(pageForHash(hash)).toBe('home');
  });

  it.each(['#/lots', '#/lots/', '#/lots/0', '#/lots/101', '#/lots/98/extra', '#/lots/foo'])(
    '目录或无效签号 %s 返回百签全览', hash => {
      expect(pageForHash(hash)).toBe('catalog');
    },
  );

  it.each(['98', '第 ９８ 签', '第九十八签', '掘地寻金', '入山种玉'])('按「%s」查到同一签', query => {
    expect(findLots(query, '').map(lot => lot.number)).toEqual([98]);
  });

  it('按等级和关键字共同查找，可清空筛选查看全部', () => {
    expect(findLots('', '上上').map(lot => lot.number)).toEqual([1, 73, 91]);
    expect(findLots('掘地寻金', '上上')).toEqual([]);
    expect(findLots('掘地寻金', '中平')).toHaveLength(1);
    expect(findLots('  ', '')).toHaveLength(100);
  });
});
