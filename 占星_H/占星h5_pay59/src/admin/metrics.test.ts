import { afterEach, describe, expect, it, vi } from 'vitest';
import { beijingToday, csvValue, defaults, move, mediaBatches, parseMedia, query, series, type TrendPoint } from './metrics';

describe('Pay59 reporting', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('uses the Beijing calendar and skips nonexistent dates when moving between months', () => {
    vi.useFakeTimers().setSystemTime(new Date('2025-12-31T16:00:00Z'));
    expect(beijingToday()).toBe('2026-01-01');
    expect(move('2024-01-31','month',1)).toBe('2024-02-01');
    expect(move('2024-02-29','year',1)).toBe('2025-01-01');
    expect(move('2026-01-01','week',-1)).toBe('2025-12-25');
  });

  it('fills gaps including leap day and begins weeks on Monday', () => {
    const trend=[{bucket:'2024-02-29T00:00:00',visitors:2}] as TrendPoint[];
    const input={start:'2024-02-28',end:'2024-03-01',trend};
    expect(series({...input,grain:'day'},'visitors').map(r=>r.value)).toEqual([0,2,0]);
    expect(series({...input,grain:'week'},'visitors').map(r=>r.label)).toEqual(['02-26']);
  });

  it('does not suggest zero traffic for hours that have not started', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-02-16T18:23:00Z'));
    expect(series({start:'2026-02-17',end:'2026-02-17',trend:[],grain:'hour'},'views')
      .map(r=>r.label)).toEqual(['00:00','01:00','02:00']);
  });

  it('keeps export and on-screen traffic filters in sync', () => {
    const filters={...defaults(),browser:'instagram',region:'th',utm_source:'facebook',utm_campaign:'แคมเปญ 1'};
    const {monitor,journey}=query(filters,'content',2);
    const params=new URLSearchParams(monitor);
    expect(params.get('utm_campaign')).toBe('แคมเปญ 1');
    expect(params.get('region')).toBe('TH');
    expect(params.get('browser')).toBe('instagram');
    params.delete('grain');params.delete('dimension');
    expect(params.toString()).toBe(journey);
  });

  it('parses spreadsheet rows in baht, rejects duplicates and invalid dates', () => {
    const line='2024-02-29,facebook,活动 A,1500,20,59.95';
    expect(parseMedia(line.replaceAll(',','\t'))[0].spend_minor).toBe(5995);
    expect(()=>parseMedia(line+'\n'+line)).toThrow('重复');
    expect(()=>parseMedia(line.replace('02-29','02-30'))).toThrow('第 1 行');
    expect(()=>parseMedia(line.replace('59.95','59.955'))).toThrow('第 1 行');
  });

  it('uses calendar days if an hourly custom range expands and limits Chinese/Thai ad batches by byte size', () => {
    const filters = {...defaults(),period:'custom' as const,grain:'hour' as const,start_date:'2026-01-01',end_date:'2026-01-31'};
    expect(new URLSearchParams(query(filters,'source',1).monitor).get('grain')).toBe('day');
    const input=Array.from({length:150},(_,i)=>['2024-02-29','投'.repeat(64),'ส'.repeat(60)+i,240,3,'1.00'].join(','));
    const groups=mediaBatches(parseMedia(input.join('\n')));
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.flat()).toHaveLength(150);
    for(const rows of groups)expect(new TextEncoder().encode(JSON.stringify({rows})).length).toBeLessThan(65536);
  });

  it('quotes CSV cells and prevents campaign names from becoming formulas', () => {
    expect(csvValue('  =1+2')).toBe('"\'  =1+2"');
    expect(csvValue('a"b')).toBe('"a""b"');
  });
});
