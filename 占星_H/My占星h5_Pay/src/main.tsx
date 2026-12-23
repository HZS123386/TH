import '@fontsource-variable/noto-sans-thai';
import '@fontsource-variable/space-grotesk';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startCampaign } from './campaign';
import { readContinuation } from './wallet';
import { continueReportPayment } from './reportService';
import { saveEntry } from './session';
import './index.css';
import './journeys.css';

const root = createRoot(document.getElementById('root')!);
function start(wallet?: string) {
  startCampaign();
  root.render(<StrictMode><App continuedWallet={wallet} /></StrictMode>);
}

// Redeem once, outside React's render lifecycle and before loading any pixels.
const incoming = readContinuation();
if (!incoming) start();
else {
  const {id, ticket, language} = incoming;
  const th = language === 'th';
  document.documentElement.lang = language;
  root.render(<main className="mx-auto max-w-sm px-6 pt-28 text-center text-cream" role="status">
    {th ? 'กำลังเปิดรายการชำระเงินเดิม…' : '正在恢复原订单…'}
  </main>);
  continueReportPayment(id, ticket, language).then(wallet => {
    saveEntry('lunamu-visit', null);
    saveEntry('lunamu-outbox', null);
    start(wallet);
  }, () => {
    root.render(<main className="mx-auto max-w-sm space-y-4 px-6 pt-28 text-center text-cream">
      <h1 className="text-2xl font-bold">{th ? 'เปิดลิงก์นี้ไม่ได้' : '暂时无法使用这个链接'}</h1>
      <p className="text-mist">{th ? 'กลับไปยังหน้าเดิมเพื่อคัดลอกลิงก์ใหม่ หากชำระแล้ว ให้ตรวจสอบสถานะการชำระเงิน ไม่ต้องจ่ายซ้ำ'
        : '请回到原页面获取新链接。如果已经付款，请在原页面查询付款状态，无需再次支付。'}</p>
    </main>);
  });
}
