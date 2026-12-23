import { useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { clock, type Host } from './metrics';

type Connection = {
  available:boolean;
  connected:boolean;
  account:string|null;
  timezone:string|null;
  campaigns:{campaign_id:string;source:string;campaign:string}[];
  last:null|{attempted_at:number;succeeded_at:number|null;message:string;updated:number;skipped:number};
};

export function MetaSync({host,reload}:{host:Host;reload:()=>void}){
  const [connection,setConnection]=useState<Connection>();
  const [busy,setBusy]=useState(false);
  const [version,setVersion]=useState(0);
  const [message,setMessage]=useState('');
  const [edit,setEdit]=useState(false);
  const [confirm,setConfirm]=useState(false);
  useEffect(()=>{
    let active=true;
    host.api('/monitor/meta').then(value=>{if(active)setConnection(value as Connection)})
      .catch((e:Error)=>{if(active)setMessage(e.message)});
    return ()=>{active=false};
  },[host,version]);

  async function post(path:string,body:unknown){
    setBusy(true);setMessage('');
    try{
      const counts=await host.api('/monitor/meta'+path,{method:'POST',body}) as {updated:number;skipped:number};
      setMessage(path==='/disconnect'?'已断开连接，历史日报保留。':
        '同步完成。更新 '+counts.updated+' 行，保留手动数据 '+counts.skipped+' 行。');
      setEdit(false);setConfirm(false);reload();
    }catch(e){setMessage((e as Error).message)}
    finally{setBusy(false);setVersion(n=>n+1)}
  }
  function connect(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget;
    const input=new FormData(form);
    const get=(key:string)=>String(input.get(key)||'').trim();
    const campaigns=get('campaigns').split(/\r?\n/).filter(s=>s.trim()).map(row=>{
      const [campaign_id,source,campaign,...extra]=row.split(/[\t,]/).map(s=>s.trim());
      return {campaign_id,source,campaign,extra};
    });
    if(!campaigns.length||campaigns.length>50||campaigns.some(m=>!/^\d{4,30}$/.test(m.campaign_id)||m.extra.length||!m.source||!m.campaign)
      ||new Set(campaigns.map(m=>m.campaign_id)).size!==campaigns.length){
      setMessage('请填写 1 至 50 行有效映射，广告系列 ID 不能重复。');return;
    }
    const token=get('token');
    (form.elements.namedItem('token') as HTMLInputElement).value='';
    void post('',{account:get('account').replace(/^act_/,''),token,
      campaigns:campaigns.map(({campaign_id,source,campaign})=>({campaign_id,source,campaign}))});
  }
  const last=connection?.last;
  return <section className="panel grid gap-3 p-4">
    <div className="bar justify-between">
      <h2>Meta 广告日报 · THB</h2>
      <div className="bar">
        <span className={connection?.connected&&last?.message==='ok'?'text-emerald-700':'text-slate-500'}>
          {!connection?'读取连接状态中':!connection.available?'当前环境未启用授权':!connection.connected?'未连接':
            last?.message==='ok'?'自动同步中':'同步异常'}</span>
        {connection?.connected&&<button className="action" disabled={busy} onClick={()=>void post('/sync',{})}>
          <RefreshCw size={14} className={busy?'animate-spin':''}/>立即同步</button>}
        {connection?.available&&<button className="action" disabled={busy} onClick={()=>{setEdit(!edit);setConfirm(false)}}>
          {edit?'取消':connection.connected?'更新连接':'连接 Meta'}</button>}
      </div>
    </div>
    {connection?.connected?<div className="grid gap-1">
      <p>广告账户 {connection.account}　{connection.timezone}　已映射 {connection.campaigns.length} 个广告系列</p>
      <p className="note">最近成功同步 {last?.succeeded_at?clock(last.succeeded_at):'暂无'}　更新 {last?.updated??0} 行，保留手动数据 {last?.skipped??0} 行。</p>
      {last&&last.message!=='ok'&&<p role="alert" className="text-amber-800">最近同步失败，已保留上次数据。请检查账户权限、币种及令牌有效性后重试。</p>}
      <div className="bar">
        {confirm?<><span>停止同步并移除服务器上的令牌，保留已录入数据。</span>
          <button className="action" disabled={busy} onClick={()=>void post('/disconnect',{})}>确认断开</button>
          <button className="textlink" onClick={()=>setConfirm(false)}>取消</button></>:
          <button className="textlink" disabled={busy} onClick={()=>{setConfirm(true);setEdit(false)}}>断开连接</button>}
      </div>
    </div>:<p className="note">站内归因自动采集。连接后可同步指定广告系列的展示量、链接点击量和泰铢花费。未授权时可在下方录入日报。</p>}
    {edit&&connection&&<form autoComplete="off" onSubmit={connect} className="grid gap-3 border-t border-slate-100 pt-3">
      <p className="note">仅用于读取 Meta Insights，使用有 ads_read 权限的令牌。令牌保存在服务器私有目录，页面不回显。首次拉取近 28 天，之后每小时重算近 7 天，按北京时间归日。手工录入优先。</p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="label">Meta 广告账户 ID<input name="account" required pattern="(act_)?[0-9]{4,30}" defaultValue={connection.account||''} placeholder="act_123456789"/></label>
        <label className="label">只读访问令牌<input type="password" name="token" autoComplete="off" required minLength={12} maxLength={4096} placeholder="请在此输入 Meta 访问令牌"/></label>
      </div>
      <label className="label">广告系列 ID、utm_source、utm_campaign
        <textarea rows={3} required name="campaigns" placeholder="123456789,facebook,launch_th"
          defaultValue={connection.campaigns.map(m=>[m.campaign_id,m.source,m.campaign].join(',')).join('\n')}/>
      </label>
      <p className="note">每行一个系列，用英文逗号或制表符分隔。仅同步列出的系列，来源和活动须与落地页链接完全一致。一个系列对应一组固定标签，多个系列使用相同标签将合并。请勿把同一系列内不同版位当作独立来源重复录入。</p>
      <div><button className="action primary" disabled={busy}>{busy?'正在验证并同步…':'验证并启用自动同步'}</button></div>
    </form>}
    {message&&<p role="status" className="text-sm text-indigo-800">{message}</p>}
  </section>;
}
