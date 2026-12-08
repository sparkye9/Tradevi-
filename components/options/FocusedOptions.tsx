'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import MarketWatch from '@/components/options/MarketWatch';
import ChainViewer from '@/components/options/ChainViewer';
import { ActivityMetrics, TapeMetrics } from '@/components/options/ActivityMetrics';
import type { ActivitySummary, TapeActivity } from '@/lib/activity';
import type { Setup, Side } from '@/lib/focusedSetups';
import type { TradierContract } from '@/lib/tradier';
type Row={symbol:string;status:string;reason?:string;setup?:Setup;contract?:TradierContract;price?:number;quoteTime?:string;exitBy?:string;activity?:ActivitySummary|null;tape?:TapeActivity|null};
type Report={status:string;rows:Row[];message:string;asOf:string;source:string};
const money=(n:number)=>'$'+n.toFixed(2);
const et=(s:string)=>new Date(s).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'});
function TradeCard({row}:{row:Row}){
  const s=row.setup!,c=row.contract!,up=s.side==='call';
  return <article className="card space-y-4">
    <div className="flex justify-between items-start gap-2"><div><p className={'text-xs font-semibold uppercase '+(up?'text-emerald-400':'text-rose-400')}>{s.side} · {s.strategy}</p><h2 className="text-2xl font-bold mt-1">{row.symbol} <span className="text-gray-400 text-base">{money(c.strike)} · {c.expiration}</span></h2><p className="text-xs text-gray-400 break-all">{c.symbol}</p></div><span className="pill text-amber-300 border-amber-500/30">WATCH</span></div>
    <div className="grid grid-cols-3 gap-2 bg-black/20 rounded-xl p-3">
      <div><p className="label">Underlying entry</p><b className="text-lg font-mono">{money(s.entry)}</b></div>
      <div><p className="label">Target · 2R</p><b className="text-lg text-emerald-400 font-mono">{money(s.target)}</b></div>
      <div><p className="label">Invalidation</p><b className="text-lg text-rose-400 font-mono">{money(s.stop)}</b></div>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm"><div><p className="label">Ask ceiling*</p><b>{money(c.ask!)}</b></div><div><p className="label">Max premium risk*</p><b>{money(c.ask!*100)}</b></div><div><p className="label">Bid / ask</p><b>{money(c.bid!)} / {money(c.ask!)}</b></div><div><p className="label">Delta</p><b>{c.delta?.toFixed(2)}</b></div></div>
    <div className="rounded-xl border border-tv-border p-3 text-sm space-y-2"><p><b>Enter:</b> wait for a retest of {money(s.entry)} and a new closed candle moving {up?'up':'down'}; verify live contract quotes and spread at the broker.</p><p><b>Exit:</b> close the option if the underlying reaches {money(s.target)} or invalidates {money(s.stop)}, whichever occurs first; reassess and close no later than {row.exitBy}. No automatic exit.</p><p><b>Cancel:</b> stale quote, failed retest, price beyond planned range, or premium exceeds the ceiling.</p></div>
    <details className="rounded-xl border border-tv-border p-3"><summary className="cursor-pointer font-semibold text-sm">Unusual activity &amp; volume</summary><div className="mt-3 space-y-3"><ActivityMetrics activity={row.activity??null}/><TapeMetrics tape={row.tape??null}/></div></details>
    <details className="text-xs text-gray-400"><summary className="cursor-pointer font-semibold">Why this setup · liquidity &amp; data</summary><div className="space-y-1 mt-2">{s.reasons.map(r=><p key={r}>{r}</p>)}<p>Volume {c.volume} · OI {c.openInterest} · underlying {row.price===undefined?'—':money(row.price)} at {row.quoteTime?et(row.quoteTime):'—'} ET</p><p>Closed bar {et(s.observedAt)} ET. Contract quote timestamps unavailable; displayed premium is not a verified executable quote.</p></div></details>
    <p className="text-[11px] text-gray-500">*100-share standard contract assumption, excluding fees. Underlying 2R is not option-premium reward/risk. Stops may fail; total premium can be lost.</p>
  </article>;
}
export default function FocusedOptions({side,power=false}:{side:Side;power?:boolean}){
  const [budget,setBudget]=useState('50'),[report,setReport]=useState<Report|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const [auto,setAuto]=useState(true);
  const [now,setNow]=useState(0);
  const load=useCallback(async()=>{
    request.current?.abort();const controller=new AbortController();request.current=controller;const signal=controller.signal;
    setLoading(true);setError('');
    try{const r=await fetch('/api/options/callouts?side='+side+'&window='+(power?'power':'regular')+'&budget='+encodeURIComponent(budget),{cache:'no-store',signal});
      if(!r.ok)throw new Error('Scan unavailable ('+r.status+').');
      const data:Report=await r.json();if(!Array.isArray(data.rows))throw new Error('Invalid scan response.');
      if(!signal?.aborted)setReport(data);
    }catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:'Scan unavailable.');}
    finally{if(!signal?.aborted)setLoading(false);}
  },[side,power,budget]);
  useEffect(()=>{const t=setTimeout(()=>void load(),350);return()=>{clearTimeout(t);request.current?.abort();};},[load]);
  useEffect(()=>{if(!auto)return;const t=setInterval(()=>void load(),60_000);return()=>clearInterval(t);},[load,auto]);
  useEffect(()=>{setNow(Date.now());const t=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(t);},[]);
  const expired=!!report&&now-Date.parse(report.asOf)>90_000;
  const setups=expired||!!error?[]:(report?.rows??[]).filter(r=>r.setup&&r.contract&&!!r.quoteTime&&now-Date.parse(r.quoteTime)<=90_000),waiting=(report?.rows??[]).filter(r=>!r.setup);
  return <section className="max-w-6xl space-y-4">
    <header><p className="label">{power?'Power Hour · 14:38–15:20 ET':'Options signal desk · regular market session'}</p><h1 className="text-3xl font-bold mt-1">{side==='call'?'Calls':'Puts'}</h1><p className="text-sm text-gray-400 mt-1">Strategy first. Contract second. Conditional entries and defined exits.</p></header>
    <div className="card flex flex-wrap items-end justify-between gap-3"><div><p className="label">One-contract premium budget ($)</p><input aria-label="One-contract premium budget" type="number" className="input w-32 mt-1" min="1" max="100000" value={budget} onChange={e=>setBudget(e.target.value)}/></div><div><p className="label">Scan status</p><p className="font-semibold">{loading?'Scanning…':error?'Unavailable':expired?'STALE':report?.status??'Waiting'}</p><p className="text-xs text-gray-400">{report?et(report.asOf)+' ET · '+setups.length+' watch candidates':'No active callout'}</p></div><label className="flex items-center gap-2 text-xs text-gray-400"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> Auto refresh 60s</label><button className="btn btn-primary" disabled={loading} onClick={()=>void load()}>Refresh scan</button></div>
    <p className="text-xs text-amber-300">Manual research only. No verified contract quote timestamps or broker order execution. Regular equity/ETF options only; no overnight option signals.</p>
    {error&&<p role="alert" className="card text-rose-300">{error}</p>}
    {report&&!setups.length&&<div className="card"><h2 className="text-xl font-bold">NO VALID TRADE</h2><p className="text-sm text-gray-400 mt-1">{expired?'Report expired; refresh before considering any setup.':report.message||'No entry passed the strategy, freshness, budget and liquidity rules. Market research remains available below.'}</p></div>}
    <div className="grid gap-4 lg:grid-cols-2">{setups.map(row=><TradeCard key={row.symbol} row={row}/>)}</div>
    {!power&&<><MarketWatch side={side}/><section className="space-y-2"><h2 className="font-bold text-lg">Available options · {side==='call'?'Calls':'Puts'}</h2><p className="text-xs text-gray-400">Original chain viewer using Tradier and Yahoo fallback. These are research contracts, not approved entries.</p><ChainViewer picks={['SPY','QQQ','NVDA','TSLA','AMD','AAPL','IWM','META']} initialSide={side}/></section></>}
    <details className="card text-sm"><summary className="cursor-pointer font-semibold">Strategy playbook</summary><div className="space-y-2 mt-3 text-gray-300"><p><b>Opening range breakout:</b> wait for a close {side==='call'?'above the 15-minute high':'below the 15-minute low'} and a retest.</p><p><b>VWAP {side==='call'?'reclaim':'rejection'}:</b> require a closed candle on the matching side of the session VWAP proxy; wait for a retest.</p><p><b>Liquidity sweep:</b> observe a sweep of a recent {side==='call'?'low':'high'} and a directional reclaim; invalidate beyond the sweep.</p><p className="text-xs text-gray-400">Rules are unvalidated research, not win-rate estimates. The scan only evaluates the most recent completed bar.</p></div></details>
    {waiting.length>0&&<details className="card text-sm"><summary className="cursor-pointer font-semibold">Scan diagnostics · {waiting.length} waiting</summary><div className="mt-2 divide-y divide-tv-border">{waiting.map(r=><div className="py-2 flex gap-3" key={r.symbol}><b>{r.symbol}</b><span className="text-gray-400">{r.reason}</span></div>)}</div></details>}
    <Link className="btn" href="/options">Inspect full option chain</Link>
  </section>;
}
