import { Bookmark, BookmarkMinus, ChevronDown, ChevronRight, History, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLanguage } from './Language';
import { gradeName, lotLabel, lotTitle, topicName } from './localizedLot';
import { lots, lotRanks } from './fortune';
import type { DrawRecord, useReadingHistory } from './useReadingHistory';

type Book = ReturnType<typeof useReadingHistory>;
interface Props {
  book: Book;
  disabled: boolean;
  onOpen: (item: DrawRecord, trigger: HTMLButtonElement) => void;
  onRemove: (item: DrawRecord) => void;
}
function recordDate(locale: string) {
  return new Intl.DateTimeFormat(locale, {
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false,
  });
}

function RecordList({book, saved, disabled, onOpen, onRemove}: Props & {saved: boolean}) {
  const { text, language } = useLanguage();
  const locale = text('zh-CN', 'th-TH', 'en-GB');
  const dateTime = useMemo(() => recordDate(locale), [locale]);
  const entries = saved ? book.saved : book.items;
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState('');
  const Icon = saved ? Bookmark : History;
  const title = saved ? text('已保存的签文','ใบเซียมซีที่บันทึกไว้','Saved fortunes') : text('抽签记录','ประวัติการเสี่ยงเซียมซี','Draw history');
  const anchor = saved ? 'saved-readings' : 'recent-readings';
  const limit = 3;
  return (
    <section id={anchor} tabIndex={-1} className="draw-archive scroll-mt-5 rounded-2xl border px-4 py-5 sm:px-6" aria-labelledby={anchor+'-title'}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={anchor+'-title'} className="inline-flex items-center gap-2.5 text-base font-semibold text-[#f4e7d5]">
          <Icon size={18} strokeWidth={1.7} aria-hidden="true"/>{title}
        </h2>
        <span className="text-xs text-[#c3a47b]">{entries.length ? entries.length + text(saved ? ' 支' : ' 次', saved ? ' ใบ' : ' ครั้ง', '') : text('此浏览器','เบราว์เซอร์นี้','This browser')}</span>
      </div>
      {!entries.length ? <p className="mt-4 text-sm leading-6 text-[#b99e7e]">
        {saved ? text('点按「保存签文」，就能在这里重读这支签。','แตะ “บันทึก” เพื่อเก็บใบเซียมซีไว้อ่านที่นี่','Tap Save on a fortune to read it here later.') :
          text('抽签后，点开记录就能回看当时的问题与签文。','หลังเสี่ยงเซียมซี แตะรายการเพื่อดูคำถามและใบเซียมซีเดิม','After a draw, open a record to see the question and fortune again.')}
      </p> :
        <ul className="mt-3 divide-y divide-[#bd905134] border-t border-[#bd905134]">
          {(expanded ? entries : entries.slice(0,limit)).map(entry => {
            const lot = lots.find(item => item.number === entry.number)!;
            const name = lotLabel(lot.number, language) + ' · ' + lotTitle(lot, language);
            return <li key={entry.id}>
              <div className="flex items-center gap-1">
                <button data-track={saved ? 'open_saved_lot' : 'open_draw_record'} type="button" disabled={disabled}
                  className="group flex min-w-0 flex-1 items-center gap-3 py-3.5 text-left disabled:opacity-60"
                  onClick={event => onOpen(entry, event.currentTarget)}>
                  <span aria-hidden="true" className="archive-seal grid size-10 shrink-0 place-items-center rounded-full font-serif text-xl">{lot.number}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="sr-only">{lotLabel(lot.number, language)}</span>
                      <strong className="font-serif text-[17px] font-semibold text-[#fae7c9] group-hover:text-[#ffda88]">{lotTitle(lot, language)}</strong>
                      <span className="catalog-grade shrink-0" data-rank={lotRanks[lot.grade]}>{gradeName(lot.grade, language)}</span>
                      {!saved && entry.savedAt && <Bookmark size={13} fill="currentColor" className="text-[#e4b957]" aria-label={text('已保存','บันทึกแล้ว','Saved')}/>}
                    </span>
                    <span className="mt-1.5 flex flex-wrap gap-x-2 text-xs leading-5 text-[#c7aa89]">
                      <span>{topicName(entry.topic, language)}</span>
                      <time dateTime={new Date(entry.drawnAt).toISOString()}>{dateTime.format(entry.drawnAt)}</time>
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[#d6b27e]"/>
                </button>
                <button type="button" disabled={disabled} data-track={saved ? 'unsave_lot' : 'remove_record'}
                  aria-label={(saved ? text('取消保存','ยกเลิกการบันทึก ','Unsave ') : text('删除记录','ลบประวัติ ','Remove ')) + name}
                  onClick={() => saved ? book.toggle(entry) : setConfirm(confirm === entry.id ? '' : entry.id)}
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-[#c5a77e] hover:bg-[#dfa75612] hover:text-[#f6cf85]">
                  {saved ? <BookmarkMinus size={17} aria-hidden="true"/> : <Trash2 size={16} aria-hidden="true"/>}
                </button>
              </div>
              {!saved && confirm === entry.id && <div className="mb-3 rounded-xl bg-[#2b1a15] px-3 pt-3 text-sm leading-6 text-[#ead2b8]">
                <p>{entry.savedAt ? text('同时删除这条记录和已保存的签文？','ลบทั้งประวัติและใบที่บันทึกไว้ไหม','Remove this record and the saved fortune?') : text('删除这条抽签记录？','ลบประวัติรายการนี้ไหม','Remove this draw?')} {text('删除后将无法从此处找回。','เมื่อลบแล้วจะกู้คืนจากที่นี่ไม่ได้','This cannot be undone.')}</p>
                <div className="flex justify-end gap-4">
                  <button type="button" className="min-h-11 px-2" data-track="cancel_remove_record" onClick={() => setConfirm('')}>{text('取消','ยกเลิก','Cancel')}</button>
                  <button type="button" className="min-h-11 px-2 text-[#ffa48a]" data-track="confirm_remove_record"
                    disabled={disabled} onClick={() => {onRemove(entry); setConfirm('');}}>{text('确认删除','ยืนยันการลบ','Remove')}</button>
                </div>
              </div>}
            </li>;
          })}
        </ul>}
      {entries.length > limit && <button type="button" className="mx-auto flex min-h-11 items-center gap-2 px-3 text-sm text-[#ecca8d]"
        aria-expanded={expanded} data-track={saved ? 'toggle_saved_list' : 'toggle_history_list'} onClick={() => {
          if (expanded) document.getElementById(anchor)?.scrollIntoView({block:'start'});
          setExpanded(!expanded);
        }}>
        {expanded ? text('收起','ย่อรายการ','Show less') : text('查看全部' + title,'ดูทั้งหมด','Show all')}
        <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} aria-hidden="true"/>
      </button>}
    </section>
  );
}

export function ReadingHistory(props: Props) {
  const { text } = useLanguage();
  return <div className="site-width mx-auto mb-6 grid max-w-[826px] min-w-0 gap-4">
    <RecordList {...props} saved/>
    <RecordList {...props} saved={false}/>
    <p className="px-2 text-center text-xs leading-5 text-[#bea283]" role="status">
      {props.book.temporary ? text('浏览器存储不可用，记录暂存于当前页面，离开前请下载需要的签文。','เบราว์เซอร์เก็บข้อมูลไม่ได้ ประวัติจะอยู่แค่ในหน้านี้ กรุณาดาวน์โหลดก่อนออก','Browser storage is unavailable. Download any fortunes you want before leaving this page.') :
        text('此浏览器会保留最近 100 次抽签及所问的问题。清除浏览器数据会移除记录和已保存的签文。','เบราว์เซอร์นี้เก็บประวัติและคำถาม 100 ครั้งล่าสุด การล้างข้อมูลเบราว์เซอร์จะลบทั้งประวัติและใบที่บันทึกไว้','This browser keeps your last 100 draws and questions. Clearing its data removes your history and saved fortunes.')}
    </p>
  </div>;
}
