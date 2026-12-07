'use client';
import { useState } from 'react';
import Link from 'next/link';

type Row = { symbol: string; source: string; feed_status: string; features: Record<string, unknown>; flow: Record<string, unknown>; quality: Record<string, unknown>; radar: Record<string, unknown> };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown, digits = 2) => typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US', {maximumFractionDigits: digits}) : '—';
const pct = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? number(v*100, 1)+'%' : '—';

function parse(raw: unknown): {asof: number; rows: Row[]} {
  if (!record(raw) || raw.schema !== 'tradev.premarket.v1' || raw.status !== 'RESEARCH_ONLY' || typeof raw.asof_ms !== 'number' || !Number.isFinite(raw.asof_ms) || raw.asof_ms <= 0 || raw.asof_ms > 8640000000000000 || !Array.isArray(raw.symbols) || raw.symbols.length > 50) throw new Error('Not a supported research report.');
  const rows = raw.symbols.map((r: unknown): Row => {
    if (!record(r) || typeof r.symbol !== 'string' || !/^[A-Z0-9.-]{1,12}$/.test(r.symbol) || !record(r.features) || !record(r.flow)) throw new Error('Invalid symbol row.');
    return {symbol:r.symbol, source:typeof r.source==='string'?r.source.slice(0,80):'unknown', feed_status:r.feed_status==='delayed'?'delayed':'unverified', features:r.features, flow:r.flow, quality:record(r.quality)?r.quality:{}, radar:record(r.radar)?r.radar:{}};
  });
  return {asof:raw.asof_ms, rows};
}

export default function PremarketPage() {
  const [data,setData] = useState<{asof:number;rows:Row[]}|null>(null);
  const [error,setError] = useState('');
  async function load(file: File | undefined) {
    setData(null); setError('');
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error('Report exceeds 2 MB.');
      setData(parse(JSON.parse(await file.text())));
    } catch(e) { setError(e instanceof Error?e.message:'Unable to read report.'); }
  }
  return <section className="space-y-5 max-w-6xl">
    <header><h1 className="text-2xl font-bold">Premarket Intelligence</h1><p className="text-gray-400 mt-2">Research-only observation of early-session activity. No live feed or order connection.</p><Link href="/market-hours" className="text-sm text-tv-purple">Overnight & market hours</Link><p className="text-xs text-gray-400 mt-2">Imported reports cover premarket observations from 4 AM; overnight activity is a separate session and is not included in this volume.</p></header>
    <div className="rounded-xl border border-tv-border p-4 space-y-2">
      <label htmlFor="report" className="font-semibold block">Import a market-observation report</label>
      <input id="report" type="file" accept=".json,application/json" onChange={e=>void load(e.target.files?.[0])} className="text-sm max-w-full"/>
      <p className="text-sm text-gray-400">Generate using the bot's premarket_report module. File is read in this browser only. Do not import account data or credentials.</p>
      {error && <p role="alert" className="text-red-400">{error}</p>}
    </div>
    {data ? <><p className="text-sm text-gray-400">Observation time: {new Date(data.asof).toLocaleString('en-US',{timeZone:'America/New_York',timeZoneName:'short'})}. All feeds unverified or delayed.</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{data.rows.map((r,i)=><article key={r.symbol+'-'+i} className="rounded-xl border border-tv-border p-4 space-y-2">
        <h2 className="font-bold text-lg">{r.symbol}</h2><p className="text-xs text-gray-400">{r.source} · {r.feed_status}</p>
        {r.radar.status === 'RESEARCH_ONLY' && <p className="text-xs text-gray-300">Radar: {Array.isArray(r.radar.hypotheses) ? r.radar.hypotheses.filter((v): v is string => typeof v === 'string').slice(0,5).map(v=>v.replace(/_/g,' ').toLowerCase()).join(' · ') || 'No observed pattern' : 'Unavailable'}</p>}
        {r.quality.condition_or_correction_warning === true && <p className="text-sm text-amber-400">Trade condition or correction detected; coverage is unverified.</p>}
        {r.features.status !== 'RESEARCH_ONLY' && <p className="text-sm text-amber-400">Insufficient premarket bars</p>}
        <dl className="grid grid-cols-2 gap-2 text-sm">
          {([['Gap (%)',number(r.features.gap_pct)],['Relative volume (unverified if blank)',number(r.features.relative_volume)],['Observed volume / baseline',number(r.features.observed_relative_volume)],['Unique prints',number(r.quality.unique_prints,0)],['Disconnects',number(r.quality.disconnects,0)],['Receipt latency p95 (ms)',record(r.quality.event_to_receipt_ms)?number(r.quality.event_to_receipt_ms.p95,0):'—'],['High',number(r.features.premarket_high)],['Low',number(r.features.premarket_low)],['VWAP proxy',number(r.features.vwap_proxy)],['Baseline sessions',number(r.features.baseline_count,0)],['Large print share',pct(r.flow.large_print_share)],['Classified imbalance',pct(r.flow.classified_imbalance)]]).map(([k,v])=><div key={k}><dt className="text-gray-400 text-xs">{k}</dt><dd>{v}</dd></div>)}
        </dl>
      </article>)}</div></>:<p className="text-gray-400">No report loaded. No synthetic or live prices are displayed.</p>}
    <p className="text-sm text-gray-400">Large prints and approximate trade-side classifications do not identify institutions, opening/closing intent, or predict direction. These observations cannot authorize trades.</p>
  </section>;
}
