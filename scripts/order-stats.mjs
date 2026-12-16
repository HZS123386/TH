import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';

const folder = join(homedir(), '.huangdaxian-h5');
const files = existsSync(folder) ? readdirSync(folder).filter(file => /^live-[0-9a-f]+\.sqlite$/.test(file)) : [];
if (!files.length) console.log('尚无正式订单或埋点。');

for (const file of files) {
  const db = new DatabaseSync(join(folder, file), { readOnly: true });
  try {
    console.log('\n正式收款 · ' + file);
    console.table(db.prepare(`SELECT count(*) AS 预建订单, count(clicked_at) AS 点击支付的订单,
      count(paid_at) AS 已支付, count(report) AS 完成解签,
      round(coalesce(sum(CASE WHEN status='paid' THEN amount ELSE 0 END),0)/100.0,2) AS 已付泰铢 FROM orders`).all());
    console.table(db.prepare(`SELECT substr(id,1,10) AS 订单前缀, number AS 签号,
      CASE status WHEN 'paid' THEN '已支付' WHEN 'pending' THEN '待支付' ELSE '未支付' END AS 支付状态,
      amount/100.0 AS 泰铢, delivery AS 解签状态, attempts AS 生成次数,
      datetime(created_at/1000,'unixepoch','localtime') AS 预建时间,
      datetime(clicked_at/1000,'unixepoch','localtime') AS 首次点击,
      datetime(paid_at/1000,'unixepoch','localtime') AS 确认到账
      FROM orders ORDER BY created_at DESC LIMIT 25`).all());
    console.table(db.prepare(`SELECT page AS 页面, action AS 事件, count(*) AS 发生次数,
      count(DISTINCT visit) AS 访问次数, count(DISTINCT order_id) AS 关联订单
      FROM activities GROUP BY page,action ORDER BY page,action`).all());
  } finally { db.close(); }
}
