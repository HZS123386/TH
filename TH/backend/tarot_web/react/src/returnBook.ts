// A wallet may return in a different browser with no saved draw. Store only verified lookups.
type Receipt = {id:string; token:string; time:number};
const storageKey = 'fate-tarot-verified-returns-v1';

export function returnBook(): Receipt[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if(!Array.isArray(saved)) return [];
    const items = saved.filter(entry => entry && /^MIRA-[A-Z0-9-]{1,43}$/.test(entry.id)
      && /^[a-f0-9]{64}$/.test(entry.token) && Number.isFinite(entry.time)
      && entry.time > Date.now() - 3 * 86400000);
    if(items.length !== saved.length) localStorage.setItem(storageKey, JSON.stringify(items));
    return items;
  } catch { return [] }
}

export function rememberReturn(id:string,token:string) {
  try {
    const items=returnBook();
    if(!items.some(entry=>entry.id===id&&entry.token===token))
      localStorage.setItem(storageKey,JSON.stringify([{id,token,time:Date.now()},...items.filter(entry=>entry.id!==id)]));
    return true;
  } catch { return false }
}
