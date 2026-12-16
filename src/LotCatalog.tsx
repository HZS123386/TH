import { ChevronDown, ChevronRight, LayoutGrid, Search, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { catalogHref, findLots } from './catalog';
import { interpretationFor, lotCount, lotRanks, type Lot } from './fortune';
import { FortunePaper, GuidanceList, LotStory } from './LotContent';
import { RitualIcon } from './RitualIcon';

export function CatalogLink({ disabled = false }: { disabled?: boolean }) {
  return (
    <a data-track="catalog" href={disabled ? undefined : catalogHref} aria-disabled={disabled || undefined} className="catalog-link inline-flex items-center justify-center gap-2">
      <LayoutGrid size={16} strokeWidth={1.6} aria-hidden="true" />
      百签全览
    </a>
  );
}

export function DrawLink() {
  return (
    <a data-track="home" data-page="catalog" href="#/" className="catalog-draw inline-flex items-center justify-center gap-2">
      <RitualIcon name="vessel" size={18} />
      自己求一签
    </a>
  );
}

function Grade({ lot }: { lot: Lot }) {
  return <span className="catalog-grade shrink-0" data-rank={lotRanks[lot.grade]}>{lot.grade}</span>;
}

function LotDetail({ lot }: { lot: Lot }) {
  const interpretation = interpretationFor(lot);
  return (
    <article data-page="lot" className="catalog-detail mx-auto min-w-0" aria-labelledby="catalog-title">
      <header className="flex flex-col items-center text-center">
        <span aria-hidden="true" className="reading-seal grid place-items-center font-serif">{lot.number}</span>
        <p className="mt-5 text-sm tracking-wider text-[#d1ae79]">第 {lot.number} 签 / 共 {lotCount} 签</p>
        <h1 id="catalog-title" tabIndex={-1} className="mt-1 mb-3 text-balance font-serif">{lot.title}</h1>
        <Grade lot={lot} />
      </header>

      <div className="mt-7 grid items-center gap-7 md:grid-cols-[minmax(0,1fr)_232px] md:gap-10">
        <section aria-label="白话签意" className="catalog-meaning text-balance font-serif">{interpretation.jie}</section>
        <FortunePaper lot={lot} />
      </div>
      <div className="catalog-divider my-7 flex items-center gap-3" aria-hidden="true">
        <span className="size-2 rotate-45 bg-[#deb359]" />
      </div>
      <section className="grid gap-5">
        <div>
          <h2>摘要</h2>
          <p className="text-[17px] leading-[1.85] font-medium text-[#f1e1c8]">{interpretation.yunshi.整体}</p>
        </div>
        <div>
          <h2>签题与典故</h2>
          <LotStory text={interpretation.diangu} />
        </div>
      </section>
      <details open className="catalog-guidance group mt-6">
        <summary data-track="toggle_guidance" className="flex min-h-13 cursor-pointer list-none items-center justify-between gap-2 text-[#e4ceb0]">
          其他方面的指引
          <ChevronDown size={17} aria-hidden="true" className="transition-transform group-open:rotate-180" />
        </summary>
        <GuidanceList interpretation={interpretation} catalog />
      </details>
      <div className="mt-7 flex justify-center">
        <DrawLink />
      </div>
    </article>
  );
}

export function LotCatalog({ page }: { page: 'catalog' | Lot }) {
  const [query, setQuery] = useState('');
  const [grade, setGrade] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const lastVisit = useRef<{ number: number; top: number }>();

  useLayoutEffect(() => {
    const back = page === 'catalog' ? lastVisit.current : undefined;
    const target = back && document.getElementById(`lot-${back.number}`);
    (target || document.getElementById('catalog-title'))?.focus({ preventScroll: true });
    window.scrollTo(0, back?.top ?? 0);
  }, [page]);

  if (page !== 'catalog') return <LotDetail key={page.number} lot={page} />;
  const matches = findLots(query, grade);
  return (
    <section data-page="catalog" className="catalog-list mx-auto min-w-0" aria-labelledby="catalog-title">
      <h1 className="font-serif" id="catalog-title" tabIndex={-1}>百签全览</h1>
      <p className="mt-3 max-w-md text-pretty text-sm leading-[1.85] text-[#ddc7ad] sm:text-base">
        共 {lotCount} 支灵签，点开可读签诗、签意与典故。
      </p>

      <div className="mt-6 flex items-stretch gap-2.5 sm:gap-3" role="search" aria-label="查找灵签">
        <div className="catalog-search flex min-w-0 flex-1 items-center gap-2.5 pl-3.5">
          <Search className="shrink-0" size={17} aria-hidden="true" />
          <input
            ref={search}
            type="search"
            aria-label="搜索签号、签名或诗句"
            placeholder="签号、签名或诗句"
            value={query}
            onChange={event => setQuery(event.target.value)}
            className="h-full min-w-0 flex-1 text-base text-cream placeholder:text-[#bfaa98]"
          />
          {query && (
            <button type="button" data-track="clear_search" aria-label="清空搜索" className="grid size-11 shrink-0 place-items-center"
              onClick={() => { setQuery(''); search.current?.focus(); }}>
              <X size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="relative shrink-0">
          <select
            data-track="filter_grade" aria-label="按签级筛选"
            value={grade}
            onChange={event => setGrade(event.target.value)}
            className="catalog-filter h-full cursor-pointer appearance-none pr-8 pl-3"
          >
            <option value="">全部签级</option>
            {Object.keys(lotRanks).map(name => <option key={name} value={name}>{name}签</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-gold" size={15} aria-hidden="true" />
        </div>
      </div>
      <p role="status" className="mt-5 mb-3 flex items-center gap-3 text-xs tracking-wider text-[#dcb882] after:h-px after:flex-1 after:bg-[#dcb88242]">
        {matches.length === lotCount ? '全部签文' : `找到 ${matches.length} 支签`}
      </p>
      <ol className="grid gap-2.5 sm:grid-cols-2 sm:gap-3 min-[900px]:grid-cols-3 xl:grid-cols-4">
        {matches.map(lot => (
          <li key={lot.number}>
            <a
              id={`lot-${lot.number}`}
              data-track="open_lot" className="catalog-card group flex items-center gap-3"
              href={`${catalogHref}/${lot.number}`}
              onClick={() => { lastVisit.current = { number: lot.number, top: window.scrollY }; }}
            >
              <div className="min-w-0 flex-1">
                <span className="block text-xs tracking-wider text-[#d7ad6b]">第 {lot.number} 签</span>
                <span className="mt-1 block font-serif text-xl font-semibold tracking-wide text-cream">{lot.title}</span>
              </div>
              <Grade lot={lot} />
              <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-[#ba9366] transition-transform group-hover:translate-x-0.5" />
            </a>
          </li>
        ))}
      </ol>
      {matches.length === 0 && (
        <div className="py-12 text-center">
          <p className="mb-4 text-[#ddc7ad]">没有匹配的签文，试试其他签号或签名。</p>
          <button data-track="clear_filter" className="catalog-link" type="button" onClick={() => { setQuery(''); setGrade(''); }}>查看全部签文</button>
        </div>
      )}
    </section>
  );
}
