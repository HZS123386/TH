import { useState, type FormEvent } from 'react';
import { TicketCheck } from 'lucide-react';

interface PaidClaim {
  order: string;
  amount: number;
  paidAt: string;
  number: number;
  title: string;
}

export function ClaimLookup({ expired }: { expired: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, show] = useState<PaidClaim>();
  const [message, warn] = useState('');
  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    show(undefined);
    const value = code.trim().toUpperCase();
    if (!/^C[0-9]{8}$/.test(value)) return warn('请输入 C 开头、后接 8 位数字的领取码。');
    setBusy(true);
    warn('');
    try {
      const response = await fetch('/api/admin/lots/claim', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({code:value}),
        signal: AbortSignal.timeout(12000),
      });
      if (response.status === 401) return expired();
      if (response.status === 404) return warn('没有找到对应的已付订单，请核对领取码。');
      if (!response.ok) throw Error();
      show(await response.json());
    } catch { warn('暂时无法查询，请稍后重试。'); }
    finally { setBusy(false); }
  }
  return <form className="claim-lookup" onSubmit={lookup}>
    <div className="lot:flex lot:flex-wrap lot:items-center lot:gap-3">
      <label className="lot:flex lot:items-center lot:gap-2" htmlFor="claim-code">
        <TicketCheck size={18}/> LINE 赠礼领取码
      </label>
      <input name="claim-code" id="claim-code" autoComplete="off" autoCapitalize="characters" spellCheck={false}
        placeholder="C + 8 位数字" value={code} disabled={busy} maxLength={16}
        onChange={e => { setCode(e.target.value); show(undefined); warn(''); }}/>
      <button type="submit" disabled={busy}>{busy ? '查询中…' : '核对订单'}</button>
    </div>
    {message && <p role="alert">{message}</p>}
    {result && <p role="status" className="lot:flex lot:flex-wrap lot:gap-x-4 lot:gap-y-1">
      <b>已支付 ฿{result.amount.toFixed(2)}</b><span>第 {result.number} 签 · {result.title}</span>
      <span>订单前缀 {result.order}</span><span>到账时间 {result.paidAt}</span>
    </p>}
  </form>;
}
