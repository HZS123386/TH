import { ChevronDown, Globe2 } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { hasBook, loadBook } from './localizedLot';
import { isLanguage, localText, type Language } from './report';
import type { PageName } from './payment';

export const languageKey = 'huangdaxian.language.v1';

function initialLanguage(): Language {
  const params = new URLSearchParams(location.search);
  const requested = params.get('lang');
  const link = isLanguage(requested) ? requested : null;
  // The cashier return URL may have been reserved before the last language change.
  if (link && params.get('payment_return') !== '1') return link;
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      const saved = window[store].getItem(languageKey);
      if (isLanguage(saved)) return saved;
    } catch { /* Restricted WebView storage. */ }
  }
  return link ?? 'th';
}

const LanguageContext = createContext<{language: Language; change: (language: Language) => void; status?: string}>({
  language: 'th', change: () => {},
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage);
  const [requested, request] = useState(language);
  const [failure, failed] = useState(false);
  const [ready, setReady] = useState(() => hasBook(language));
  const text = localText(language);
  const status = failure ? text('语言加载失败，请检查网络后重试','โหลดภาษาไม่ได้ โปรดตรวจสอบเครือข่ายแล้วลองอีกครั้ง','Could not load this language. Check your connection.')
    : !ready || requested !== language ? text('正在加载签文…','กำลังโหลดใบเซียมซี…','Loading fortunes…') : '';
  useEffect(() => {
    let current = true;
    const commit = () => {
      if (!current) return;
      setReady(true);
      if (requested === language) return;
      setLanguage(requested);
      const url = new URL(location.href);
      if (url.searchParams.has('lang')) {
        url.searchParams.set('lang', requested);
        try { history.replaceState(history.state, '', url); } catch { /* History is optional. */ }
      }
    };
    if (hasBook(requested)) commit();
    else loadBook(requested).then(commit, () => {
      if (current) { failed(true); request(language); }
    });
    return () => { current = false; };
  }, [requested, language]);
  useLayoutEffect(() => {
    const thai = language === 'th';
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : language;
    document.querySelector('meta[name="description"]')?.setAttribute('content', thai
      ? 'ตั้งคำถามในใจ แตะกระบอกหรือเขย่าโทรศัพท์เพื่อเสี่ยงเซียมซีหว่องไทซิน พร้อมอ่านคำทำนายทั้ง 100 ใบ'
      : language === 'en' ? 'Ask a question, then tap the cup or shake your phone to draw one of the 100 Wong Tai Sin fortune sticks.'
      : '写下心里的问题，点签筒或摇动手机，从黄大仙百签中求一支签。');
    for (const store of ['localStorage', 'sessionStorage'] as const) {
      try {
        window[store].setItem(languageKey, language);
        if (window[store].getItem(languageKey) === language) break;
      } catch { /* Keep the choice in memory. */ }
    }
  }, [language]);

  function change(next: Language) {
    failed(false);
    request(next);
  }
  if (!ready) return <div className="book-start" role="status">
    <p>{status}</p>
    <button data-track="reload_book" onClick={() => location.reload()}>{text('重新加载','ลองอีกครั้ง','Reload')}</button>
    {failure && <button data-track="switch_language" onClick={() => change('zh')}>简体中文</button>}
  </div>;
  return <LanguageContext.Provider value={{ language, change, status }}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const { language, change, status } = useContext(LanguageContext);
  const thai = language === 'th';
  return { language, thai, change, status, text: localText(language) };
}

export function LanguageSwitch({ page, separateStatus = false }: { page: PageName; separateStatus?: boolean }) {
  const { language, change, text, status } = useLanguage();
  return (
    <label className="language-switch relative inline-flex shrink-0 items-center justify-center gap-1">
      <Globe2 size={15} strokeWidth={1.65} aria-hidden="true" />
      <span aria-hidden="true">{text('中文', 'ไทย', 'EN')}</span>
      <ChevronDown size={13} aria-hidden="true" />
      <select data-track="switch_language" data-page={page} value={language}
        aria-label={text('切换语言', 'เปลี่ยนภาษา', 'Change language')}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        onChange={event => { const value = event.target.value; if (isLanguage(value)) change(value); }}>
        <option lang="th" value="th">ไทย</option>
        <option lang="zh-CN" value="zh">简体中文</option>
        <option lang="en" value="en">English</option>
      </select>
      {status && !separateStatus && <span role="status" className="language-status">{status}</span>}
    </label>
  );
}
