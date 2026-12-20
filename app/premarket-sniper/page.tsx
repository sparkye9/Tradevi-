'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import MarketWatch from '@/components/options/MarketWatch';
import { TapeMetrics } from '@/components/options/ActivityMetrics';
import type { TapeActivity } from '@/lib/activity';
import SmartFlowV4Panel from '@/components/options/SmartFlowV4Panel';
import type { V4Read } from '@/lib/smartFlowV4';
import type { FlowRead } from '@/lib/smartFlow';

type Callout = {
  id:string; symbol:string; kind:'QUICK_SCALP'|'HOLD_INTO_OPEN'; direction:'LONG'|'SHORT';
  status:'WATCH'|'PREPARE'|'INVALIDATED'; entry:number;stop:number;target1:number;target2:number;
  observedPrice:number;observedAt:string;expiresAt:string;rationale:string[];
  score:number;riskReward:number;dataState:'fresh'|'delayed';executable:false;confidenceLabel:string; tape?:TapeActivity|null;
};
type Report = {
  schema:string;asOf:string;mode:string;feed:string;session:string;
  callouts:Callout[];watchlist:{symbol:string;name:string}[];
  errors?:{symbol:string;error:string}[];notes:string[];market?:{symbol:string;name:string;price:number|null;quoteTime:string|null;fresh:boolean;status:string;reason:string;smartFlow?:FlowRead;smartFlowV4?:V4Read}[];
};
type Filter='ALL'|'QUICK_SCALP'|'HOLD_INTO_OPEN';
const money=(n:number)=>Number.isFinite(n)?'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const et=(date:string)=>new Date(date).toLocaleString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',hour12:true});
function CalloutCard({c,budget,riskPct}:{c:Callout;budget:number;riskPct:number}){
  const distance=Math.abs(c.entry-c.stop);
  const shares=Math.min(Math.floor(budget/c.entry),distance>0?Math.floor((budget*riskPct/100)/distance):0);
  const affordable=shares>0&&c.direction==='LONG';
  return <article className="rounded-xl border border-tv-border p-4 space-y-3 bg-white/[0.02]">
    <div className="flex gap-2 items-start justify-between flex-wrap">
      <div><h3 className="text-lg font-bold">{c.symbol} <span className={c.direction==='LONG'?'text-emerald-400':'text-rose-400'}>{c.direction}</span></h3><p className="text-xs text-gray-400">{c.kind==='QUICK_SCALP'?'Quick scalp · review by session deadline':'Small starter · conditional hold into open'}</p></div>
      <span className="rounded-lg border border-amber-500/30 text-amber-300 px-2 py-1 text-xs">{c.status} · {c.dataState==='fresh'?'FRESH QUOTE':'DELAYED DATA'}</span>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
      <div><p className="text-xs text-gray-500">Proposed limit area</p><b>{money(c.entry)}</b></div>
      <div><p className="text-xs text-gray-500">Invalidation / stop</p><b className="text-rose-400">{money(c.stop)}</b></div>
      <div><p className="text-xs text-gray-500">Target 1</p><b className="text-emerald-400">{money(c.target1)}</b></div>
      <div><p className="text-xs text-gray-500">Target 2</p><b className="text-emerald-400">{money(c.target2)}</b></div>
      <div><p className="text-xs text-gray-500">Last observed price</p><b>{money(c.observedPrice)}</b></div>
      <div><p className="text-xs text-gray-500">Observed at · ET</p><b>{et(c.observedAt)}</b></div>
      <div><p className="text-xs text-gray-500">Review deadline</p><b>{c.expiresAt}</b></div>
      <div><p className="text-xs text-gray-500">Research score</p><b>{c.score}/100</b></div>
    </div>
    <div className="rounded-lg bg-black/25 p-3 text-xs text-gray-300 space-y-1">
      <p className="font-semibold">Why TradeV flagged this setup</p>
      <ul className="list-disc pl-4 space-y-1">{c.rationale.map(r=><li key={r}>{r}</li>)}</ul>
      <p className="pt-2 text-gray-400">Hypothetical account sizing (shares, not options): {affordable?shares+' share(s)':'No long-stock sizing available within cash/risk limits; short setups are directional research only.'} No short-sale margin assumptions included.</p>
    </div>
    <details className="rounded-xl border border-tv-border p-3"><summary className="text-sm font-semibold cursor-pointer">Unusual tape activity</summary><div className="mt-3"><TapeMetrics tape={c.tape??null}/></div></details>
    <p className="text-xs text-amber-300">PREPARE is not a confirmed entry. Verify current bid/ask, market hours and broker eligibility.</p>
  </article>;
}

export default function PremarketSniperPage(){
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [filter,setFilter]=useState<Filter>('ALL');
  const [budget,setBudget]=useState(35);
  const [riskPct,setRiskPct]=useState(2);
  const [auto,setAuto]=useState(true);
  const load=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const res=await fetch('/api/premarket/callouts',{cache:'no-store'});
      if(!res.ok)throw new Error('Market callout feed is unavailable ('+res.status+').');
      const data:Report=await res.json();
      if(data.schema!=='tradev.premarket.callouts.v1'||!Array.isArray(data.callouts))throw new Error('Unexpected callout response.');
      setReport(data);
    }catch(e){setReport(null);setError(e instanceof Error?e.message:'Could not load observations.');}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{if(!auto)return;const timer=setInterval(()=>void load(),15000);return()=>clearInterval(timer);},[auto,load]);
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(t);},[]);
  const flow=(report?.market??[]).flatMap(m=>{
    const f=m.smartFlow?.signal;
    if(!f||!m.fresh||m.price==null||!m.quoteTime||!report||report.session==='CLOSED'||now-Date.parse(m.quoteTime)>90000||now-Date.parse(f.observedAt)>90000||now<Date.parse(f.observedAt))return [];
    const d=f.side==='call'?1:-1;
    return d*(m.price-f.stop)>0&&d*(m.price-f.entry)<=Math.abs(f.entry-f.stop)*.75?[{m,f}]:[];
  });
  const visible=(report?.callouts||[]).filter(c=>filter==='ALL'||c.kind===filter);
  return <section className="space-y-5 max-w-6xl">
    <header className="space-y-2">
      <p className="text-xs uppercase tracking-widest text-tv-amber">TradeV · Market preparation</p>
      <h1 className="text-2xl font-bold">Pre-Market Sniper</h1>
      <p className="text-gray-400">Find early-session price levels for quick scalps or holds into the open. Select a callout type and review the entry, stop and targets.</p>
      <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-200">
        Watch = setup forming. Prepare = filters aligned, not an entry confirmation. Stock levels only; check live quotes and broker eligibility.
      </div>
    </header>

    <div className="rounded-xl border border-tv-border p-4 flex flex-wrap gap-3 items-center justify-between">
      <div><p className="text-sm font-semibold">Market scan</p><p className="text-xs text-gray-400">{report?'Last response '+et(report.asOf)+' ET · '+report.feed:'Waiting for a market response'}</p></div>
      <div className="flex items-center gap-3 flex-wrap">
        <label className="text-xs text-gray-400 flex items-center gap-2"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> Refresh every 15s</label>
        <button type="button" onClick={()=>void load()} disabled={loading} className="rounded-lg border border-tv-amber px-4 py-2 text-sm text-white disabled:opacity-50">{loading?'Scanning…':'Refresh scan'}</button>
      </div>
    </div>

    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {[['Candidates',String(report?.callouts.length??0)],['Quick scalps',String(report?.callouts.filter(c=>c.kind==='QUICK_SCALP').length??0)],['Hold into open',String(report?.callouts.filter(c=>c.kind==='HOLD_INTO_OPEN').length??0)],['Session',report?.session??'Loading']].map(([label,value])=>
        <div key={label} className="rounded-xl border border-tv-border p-3"><p className="text-xs text-gray-400">{label}</p><p className="text-lg font-bold">{value}</p></div>)}
    </div>

    <div className="rounded-xl border border-tv-border p-4 space-y-3">
      <h2 className="font-semibold">Small-account filter</h2>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">Available capital ($)<input className="w-24 bg-transparent border border-tv-border rounded px-2 py-1" type="number" min="1" max="1000000" value={budget} onChange={e=>setBudget(Math.max(0,Number(e.target.value)||0))}/></label>
        <label className="flex items-center gap-2">Max planned risk (%)<input className="w-20 bg-transparent border border-tv-border rounded px-2 py-1" type="number" min="0.1" max="5" step="0.1" value={riskPct} onChange={e=>setRiskPct(Math.max(0.1,Math.min(5,Number(e.target.value)||0.1)))}/></label>
      </div>
      <p className="text-xs text-gray-400">Sizing is a conservative stock-only illustration; no leverage, fractional shares, buying-power assumptions or options premiums. Neither instrument eligibility nor order fills are verified.</p>
    </div>

    <div className="flex flex-wrap gap-2" role="group" aria-label="Callout type">
      {([['ALL','All callouts'],['QUICK_SCALP','Quick scalps'],['HOLD_INTO_OPEN','Hold into open']] as [Filter,string][]).map(([key,label])=><button type="button" key={key} onClick={()=>setFilter(key)} aria-pressed={filter===key} className={'rounded-lg border px-3 py-2 text-sm '+(filter===key?'border-tv-amber bg-white/10 text-white':'border-tv-border text-gray-400')}>{label}</button>)}
    </div>

    {error&&<div role="alert" className="rounded-xl border border-rose-500/40 p-4 text-rose-300">{error}</div>}
    {report?.session==='CLOSED'&&<div className="rounded-xl border border-tv-border p-4 text-gray-400">Market closed (weekend, exchange holiday or the 8–9 PM pause). Callouts resume with the next session. No previous-session callouts are shown as active.</div>}
    {report&&!visible.length&&report.session!=='CLOSED'&&<div className="rounded-xl border border-tv-border p-5 space-y-2"><h2 className="font-semibold">No qualifying observations right now</h2><p className="text-sm text-gray-400">No qualifying fresh setup or the data provider lacks timely session quotes/bars. See each ticker's feed and setup status below. This is an intentional no-trade state — no synthetic prices or invented opportunities.</p></div>}
    <div className="grid gap-4 lg:grid-cols-2">{visible.map(c=><CalloutCard key={c.id} c={c} budget={budget} riskPct={riskPct}/>)}</div>
    <section className="rounded-xl border border-tv-border p-4 space-y-3">
      <h2 className="font-semibold">Smart Flow · early watch</h2><p className="text-xs text-gray-400">Experimental volume/price-response proxy. Underlying levels only; wait for a retest and verify liquidity. GEX and options eligibility are not assumed outside their supported sessions.</p>
      {!flow.length&&<p className="text-sm text-gray-400">WAIT · no fresh qualifying flow setup.</p>}
      {flow.map(({m,f})=><div key={m.symbol} className="border-t border-tv-border pt-3 space-y-2">
        <b>{m.symbol} · {f.side==='call'?'LONG':'SHORT'} · {f.kind==='AGG'?'Continuation':'Possible reversal'}</b><span className="text-xs text-amber-300 ml-2">WATCH</span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">{[['Entry',f.entry],['Stop',f.stop],['T1',f.target1],['T2',f.target2]].map(([k,v])=><div key={String(k)}><p className="text-xs text-gray-400">{k}</p><b>{money(Number(v))}</b></div>)}</div>
        <p className="text-xs text-gray-400">{f.volumeX.toFixed(1)}× local median volume · {f.riskReward.toFixed(1)}R to T1 · {et(f.observedAt)} ET</p>
      </div>)}
    </section>
    <SmartFlowV4Panel rows={(report?.market??[]).map(m=>({...m,fresh:m.fresh&&!!m.quoteTime&&now>=Date.parse(m.quoteTime)&&now-Date.parse(m.quoteTime)<=90000}))} now={now} enabled={!!report&&report.session!=='CLOSED'}/>
    <MarketWatch />
    <details className="rounded-xl border border-tv-border p-3"><summary className="cursor-pointer text-sm font-semibold">Market scan diagnostics</summary><div className="mt-3">
    {report?.market&&<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{report.market.map(m=><div key={m.symbol} className="rounded-xl border border-tv-border p-3"><div className="flex justify-between"><b>{m.symbol}</b><span>{m.status}</span></div><p>{m.price===null?'No quote':money(m.price)} · {m.fresh?'Recent trade':'Unavailable / stale'}</p><p className="text-xs text-gray-400">{m.reason}</p></div>)}</div>}
    </div></details>
    {report?.errors&&report.errors.length>0&&<div className="rounded-xl border border-tv-border p-3 text-xs text-amber-300">Feed issues: {report.errors.map(e=>e.symbol+': '+e.error).join(' · ')}</div>}
    <div className="rounded-xl border border-tv-border p-4 space-y-2 text-sm">
      <h2 className="font-semibold">How to read a callout</h2>
      <p className="text-gray-400">Detect → WATCH → verify current quote and liquidity → independent confirmation → plan entry and stop → monitor → reassess before open. No entry, fill, partial profit, stop or exit is asserted without broker-confirmed execution data.</p>
      <p className="text-gray-400">Quick scalps have a review deadline 5 minutes before their session ends (3:55 AM overnight, 9:25 AM pre-market, 3:55 PM regular, 7:55 PM after-hours). Opening holds are a separate thesis and require a fresh opening-bell assessment, not an automatic extension of a losing scalp. Neither has automatic exit enforcement.</p>
      <p className="text-gray-400">The score describes rule alignment only, not historical win probability. Quote freshness is checked; provider entitlement, spread and execution must still be verified.</p>
      <Link href="/premarket" className="inline-block text-tv-amber underline">Open institutional activity research report</Link>
    </div>
    <p className="text-xs text-gray-500">Educational decision support, not financial advice. Verify prices, asset-specific trading hours and risks independently.</p>
  </section>;
}
