import { useCallback, useEffect, useRef, useState } from 'react';
import { lots, readingFor, topics, type Reading, type Topic } from './fortune';
import { orderIdPattern } from './payment';
import { questionLimit } from './report';

const storageKey = 'huangdaxian.draws.v1';
const recentLimit = 100;
const byNumber = new Map(lots.map(lot => [lot.number, lot]));

// One public draw ID identifies a reading even if the same lot is drawn again.
// Never cache the wallet URL, owner key, payment status or generated report here.
export interface DrawRecord {
  id: string;
  number: number;
  question: string;
  topic: Topic;
  drawnAt: number;
  savedAt?: number;
}

export interface BookmarkAction {
  saved: boolean;
  temporary: boolean;
  toggle: () => void;
}

export function drawRecord(id: string, reading: Reading): DrawRecord {
  return {id, number: reading.lot.number, question: reading.question, topic: reading.topic, drawnAt: Date.now()};
}

export function previousReading(entry: DrawRecord) {
  return readingFor(byNumber.get(entry.number)!, entry.question, entry.topic);
}

const validTime = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n < 8640000000000000;

export function parseRecords(raw: string | null): DrawRecord[] {
  if (!raw) return [];
  let items: unknown;
  try { items = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const entries: DrawRecord[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const {id, number, topic, question, drawnAt, savedAt} = item;
    if (typeof id !== 'string' || !orderIdPattern.test(id) || seen.has(id) ||
      !byNumber.has(number) || typeof topic !== 'string' || !Object.prototype.hasOwnProperty.call(topics, topic) ||
      typeof question !== 'string' || question.length > questionLimit || !validTime(drawnAt)) continue;
    seen.add(id);
    entries.push({id, number, topic:topic as Topic, question, drawnAt, savedAt:validTime(savedAt) ? savedAt : undefined});
  }
  return entries.sort((a,b) => b.drawnAt - a.drawnAt);
}

function load() {
  try { return {items:parseRecords(localStorage.getItem(storageKey)), temporary:false}; }
  catch { return {items:[] as DrawRecord[], temporary:true}; }
}

export function useReadingHistory() {
  const [store, setStore] = useState(load);
  const current = useRef(store);
  useEffect(() => {
    function sync() {
      if (current.current.temporary) return;
      current.current = load();
      setStore(current.current);
    }
    function changed(e: StorageEvent) {
      if (!e.key || e.key === storageKey) sync();
    }
    window.addEventListener('storage', changed);
    window.addEventListener('pageshow', sync);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener('pageshow', sync);
    };
  }, []);

  const change = useCallback((edit: (items: DrawRecord[]) => DrawRecord[]) => {
    const latest = current.current.temporary ? current.current : load();
    const items = edit(latest.temporary ? current.current.items : latest.items)
      .sort((a,b) => b.drawnAt - a.drawnAt)
      .filter((entry,i) => i < recentLimit || entry.savedAt);
    let temporary = false;
    try {
      const encoded = items.length ? JSON.stringify(items) : null;
      if (encoded) localStorage.setItem(storageKey, encoded);
      else localStorage.removeItem(storageKey);
      // Some WebViews silently discard writes. Keep the in-memory copy in that case.
      temporary = localStorage.getItem(storageKey) !== encoded;
    } catch { temporary = true; }
    current.current = {items, temporary};
    setStore(current.current);
    return !temporary;
  }, []);

  const add = useCallback((entry: DrawRecord) => {
    change(items => items.some(x => x.id === entry.id) ? items : [entry, ...items]);
  }, [change]);
  function toggle(entry: DrawRecord) {
    let adding = false;
    const persisted = change(items => {
      const existing = items.find(x => x.id === entry.id);
      const savedAt = existing?.savedAt ? undefined : Date.now();
      adding = savedAt !== undefined;
      return [{...(existing || entry), savedAt}, ...items.filter(x => x.id !== entry.id)];
    });
    return adding && persisted;
  }

  return {
    add, toggle, remove: (id: string) => change(items => items.filter(x => x.id !== id)),
    items:store.items.slice(0,recentLimit),
    saved:store.items.filter(x => x.savedAt).sort((a,b) => b.savedAt! - a.savedAt!),
    temporary:store.temporary,
  };
}
