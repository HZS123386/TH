import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight, BookOpen, ChartNoAxesCombined, ChevronsDown, Eye, EyeOff, FileText, Filter,
  KeyRound, LogOut, MessageCircle, MousePointerClick, RefreshCw, UserRound, Wallet,
} from 'lucide-react';
import { LotDashboard } from './LotDashboard';
import { ClaimLookup } from './ClaimLookup';
import type { Report, View } from './metrics';
import './shell.css';

const menu = {
  overview: ['数据看板', ChartNoAxesCombined], funnel: ['转化漏斗', Filter],
  fortunes: ['百签分析', BookOpen], orders: ['订单与支付', Wallet],
  reports: ['解签报告', FileText], line: ['LINE 转化', MessageCircle], sources: ['来源与按钮', MousePointerClick],
} as const;

function selectedView(): View {
  const key = location.hash.match(/^#lots\/([a-z]+)$/)?.[1];
  return key && Object.hasOwn(menu, key) ? key as View : 'overview';
}

const endpoint = '/api/admin/';
const access: RequestInit = { credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
const submit = (name: 'login' | 'logout', data: Record<string, string>) =>
  fetch(endpoint + name, { ...access, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });

function Brand() {
  return <div className="brand lot:flex lot:items-center lot:gap-3">
    <img width="40" height="40" alt="" src="/assets/fortune-seal.svg"/>
    <div><strong>黄大仙灵签</strong><small>抽签运营后台</small></div>
  </div>;
}

function Login({ enter, notice }: { enter: (name: string) => void; notice: string }) {
  const [visible, reveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, warn] = useState(notice);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    warn('');
    try {
      const r = await submit('login', { username: String(form.get('username')).trim(), password: String(form.get('password')) });
      if (r.ok) enter((await r.json()).username);
      else warn(r.status === 401 ? '账号或密码不正确，请重新输入。' : r.status === 429
        ? '尝试次数较多，请稍后再试。' : '登录未完成，请从本站重新打开后台。');
    } catch { warn('暂时无法连接后台，请检查网络后重试。'); }
    finally { setBusy(false); }
  }
  return <main className="entrance lot:grid lot:place-items-center">
    <section className="passage lot:grid">
      <div className="scene" style={{backgroundImage:"url('/assets/temple-courtyard-mobile.webp')"}}><Brand/><img src="/assets/lot-vessel.webp" className="vessel" alt=""/></div>
      <form onSubmit={login} className="login-form">
        <h1>管理员登录</h1><p>使用抽签后台的管理员账号登录</p>
        <label htmlFor="username">管理员账号</label>
        <div className="field"><UserRound size={18}/>
          <input id="username" name="username" autoComplete="username" placeholder="请输入账号" required maxLength={512}/></div>
        <label htmlFor="password">密码</label>
        <div className="field"><KeyRound size={18}/>
          <input id="password" name="password" type={visible ? 'text' : 'password'}
            autoComplete="current-password" placeholder="请输入密码" required maxLength={512}/>
          <button type="button" onClick={() => reveal(v => !v)} aria-label={visible ? '隐藏密码' : '显示密码'}>
            {visible ? <EyeOff size={18}/> : <Eye size={18}/>}</button></div>
        <div className="login-error" role="alert">{message}</div>
        <button type="submit" className="enter lot:flex lot:items-center lot:justify-center lot:gap-3" disabled={busy}>
          {busy ? '正在验证…' : '登录后台'} <ArrowRight size={17}/></button>
      </form>
    </section>
  </main>;
}

function Workspace({ user, leave }: { user: string; leave: (message: string) => void }) {
  const [view, change] = useState(selectedView);
  const [expanded, expand] = useState(true);
  const [stamp, updated] = useState('');
  const [sequence, refresh] = useState(0);
  const [failure, warn] = useState('');
  const expired = useCallback(() => leave('登录已过期，请重新登录。'), [leave]);
  const api = useCallback(async (path: string): Promise<Report> => {
    const r = await fetch(endpoint + 'lots' + path, {...access, signal: AbortSignal.timeout(30000)});
    if (r.status === 401) expired();
    if (!r.ok) throw Error('Stats unavailable');
    return r.json();
  }, [expired]);
  useEffect(() => {
    const route = () => { change(selectedView()); updated(''); window.scrollTo(0,0); };
    window.addEventListener('hashchange',route);
    return () => window.removeEventListener('hashchange',route);
  }, []);
  useEffect(() => {
    document.title = menu[view][0] + ' · 黄大仙灵签运营后台';
    document.querySelector('[aria-current="page"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }, [view]);
  async function logout() {
    try {
      const r = await submit('logout',{});
      if (!r.ok) throw Error();
      leave('');
    } catch { warn('退出未完成，请检查网络后重试。'); }
  }
  return <div className="workbench lot:grid">
    <aside className="rail lot:flex lot:flex-col">
      <Brand/>
      <button type="button" className="rail-label lot:flex lot:justify-between" aria-expanded={expanded}
        aria-controls="lot-sections" onClick={() => expand(value => !value)}>抽签 <ChevronsDown size={15}/></button>
      <nav id="lot-sections" aria-label="抽签统计">
        {(Object.keys(menu) as View[]).map(key => {
          const [title, Icon] = menu[key];
          return <a href={'#lots/' + key} key={key} aria-current={key === view ? 'page' : undefined}
            className="lot:flex lot:items-center lot:gap-3"><Icon size={18}/>{title}</a>;
        })}
      </nav>
      <div className="who lot:flex lot:items-center lot:gap-3">
        <UserRound size={18}/><span>{user}</span>
        <button aria-label="退出登录" title="退出登录" onClick={logout}><LogOut size={18}/></button>
      </div>
    </aside>
    <main className="workspace">
      <header className="lot:flex lot:items-center lot:justify-between lot:gap-3">
        <div><h1>{menu[view][0]}</h1><p>北京时间 UTC+8{stamp && '　·　更新于 ' + stamp}</p></div>
        <button type="button" className="refresh lot:flex lot:items-center lot:gap-2" onClick={() => {
          updated(''); refresh(n => n + 1);
        }}><RefreshCw size={15}/>刷新</button>
      </header>
      {failure && <p className="login-error" role="alert">{failure}</p>}
      {(view === 'line' || view === 'orders') && <ClaimLookup key={'claim'+view+sequence} expired={expired}/>}
      <LotDashboard key={view + sequence} view={view} api={api} updated={updated} expired={expired}/>
    </main>
  </div>;
}

function AdminApp() {
  const [user, set] = useState<string>();
  const [message, warn] = useState('');
  const leave = useCallback((reason: string) => {
    set(''); warn(reason);
    document.title = '黄大仙灵签 · 运营后台';
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    async function current() {
      try {
        const r = await fetch(endpoint + 'session', {...access, signal:abort.signal});
        if (r.status === 401) leave('');
        else if (r.ok) set((await r.json()).username);
        else throw Error();
      } catch { if (!abort.signal.aborted) leave('无法读取登录状态，请检查网络后重试。'); }
    }
    void current();
    const restore = (e: PageTransitionEvent) => { if (e.persisted) { set(undefined); void current(); } };
    window.addEventListener('pageshow',restore);
    return () => { abort.abort(); window.removeEventListener('pageshow',restore); };
  }, [leave]);
  if (user === undefined) return <div className="entrance lot:grid lot:place-items-center" role="status">正在核对登录状态…</div>;
  return user ? <Workspace user={user} leave={leave}/> : <Login enter={set} notice={message}/>;
}

createRoot(document.getElementById('admin-root')!).render(<AdminApp/>);
