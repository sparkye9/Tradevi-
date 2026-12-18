'use client';
import {useMemo,useState} from 'react';
import Link from 'next/link';
import type {ScanReport} from '@/app/api/options/callouts/route';
import type {GRStage} from '@/lib/grStrategy';
import type {ExpiryMode} from '@/lib/optionPicks';
import {rankGRContracts,GR_ASSUMED_ROUND_TRIP_FEE} from '@/lib/grContracts';
import {etWallClock} from '@/lib/marketData/session';
const money=(n:number)=>'$'+n.toFixed(2);
const et=(s:string)=>new Date(s).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit'});
const stages:GRStage[]=['CONFIRMED','READY','DEVELOPING','MISSED','INVALIDATED'];
const style:Record<GRStage,string>={CONFIRMED:'text-emerald-300 border-emerald-700 bg-emerald-950/50',READY:'text-sky-300 border-sky-700 bg-sky-950/50',DEVELOPING:'text-amber-300 border-amber-700 bg-amber-950/50',MISSED:'text-gray-400 border-tv-border',INVALIDATED:'text-rose-300 border-rose-900'};
export default function GRStrategyPanel({report,side,budget,mode,nowMs,expired,power=false}:{report:ScanReport|null;side:'call'|'put';budget:number;mode:ExpiryMode;nowMs:number;expired:boolean;power?:boolean}){
  const [history,setHistory]=useState(false),[expanded,setExpanded]=useState(false);
  const ts=nowMs||Date.now();
  const items=useMemo(()=>(report?.rows??[]).flatMap(row=>{
    const fresh=report?.status==='LIVE'&&!expired&&row.fresh&&row.quoteTime!=null&&ts-Date.parse(row.quoteTime)<=report.maxDataAgeSec*1000&&ts-Date.parse(row.quoteTime)>=-5000;
    return (row.gr?.signals??[]).filter(s=>s.side===side&&(!power||s.powerHour)).map(signal=>{
      const activeFresh=fresh&&ts-Date.parse(signal.stageAt)>=-5000;
      const staleConfirmation=signal.stage==='CONFIRMED'&&ts-Date.parse(signal.stageAt)>120000;
      const sign=signal.side==='call'?1:-1,risk=Math.abs(signal.entry-signal.stop);
      const invalid=activeFresh&&row.price!=null&&sign*(row.price-signal.stop)<=0;
      const chased=signal.stage==='CONFIRMED'&&row.price!=null&&sign*(row.price-signal.entry)>risk*.35;
      const stage:GRStage=!activeFresh||staleConfirmation||chased?'MISSED':invalid?'INVALIDATED':signal.stage;
      return {row,signal,stage,fresh:activeFresh};
    });
  }).sort((a,b)=>stages.indexOf(a.stage)-stages.indexOf(b.stage)||b.signal.stageAt.localeCompare(a.signal.stageAt)),[report,side,power,ts,expired]);
  const active=items.filter(x=>stages.indexOf(x.stage)<3);
  const visible=(history?items:active).slice(0,expanded?24:6);
  const coverage=report?.rows.filter(x=>x.gr&&x.gr.bars>0).length??0;
  return <section aria-label="GR structure research" className="card min-w-0 space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-lg font-bold">GR Structure · {side==='call'?'Calls':'Puts'}</h2><p className="text-xs text-gray-400">Research alerts · experimental rules, not validated trade entries.</p></div><span className="pill text-sky-300 border-sky-800">Research</span></div>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {(['DEVELOPING','READY','CONFIRMED','MISSED'] as GRStage[]).map(s=><div key={s} className={'rounded-lg border p-2 '+style[s]}><p className="text-[10px] font-semibold">{s}</p><p className="text-xl font-bold">{items.filter(x=>x.stage===s).length}</p></div>)}
    </div>
    <p className="text-xs text-gray-400">Structure coverage {coverage}/{report?.rows.length??0} signal symbols · completed 1m, 5m, 15m bars · 8 AM/9:30 AM 15-minute ranges · power window 2:38–3:20 ET. Separate from 36-symbol chain discovery.</p>
    <div className="flex flex-wrap gap-2"><button className="btn min-h-[44px] flex-1" aria-pressed={!history} onClick={()=>setHistory(false)}>Active setups</button><button className="btn min-h-[44px] flex-1" aria-pressed={history} onClick={()=>setHistory(true)}>Include missed / invalidated</button></div>
    {!visible.length&&<p className="text-sm text-gray-400">{report?.status!=='LIVE'?'Waiting for a live session.':coverage===0?'Waiting for completed source bars.':'No developing or ready pattern in these sampled bars. Widening contract discovery will not fabricate a structure alert.'}</p>}
    <div className="grid gap-3 lg:grid-cols-2">{visible.map(({row,signal:s,stage,fresh})=><SignalCard key={row.symbol+s.id} row={row} s={s} stage={stage} fresh={fresh} budget={budget} mode={mode} ts={ts}/>)}</div>
    {(history?items:active).length>6&&<button className="btn w-full min-h-[44px]" onClick={()=>setExpanded(v=>!v)}>{expanded?'Show fewer':'Show more research alerts'}</button>}
    <details className="text-xs text-gray-400"><summary className="cursor-pointer min-h-[36px]">Structure coverage and session levels</summary>{(report?.rows??[]).map(r=><div className="py-1.5 border-t border-tv-border" key={r.symbol}>{r.symbol}: {r.gr?`${r.gr.bars} minutes · 5m ${r.gr.trend5} · 15m ${r.gr.trend15} · high ${r.gr.sessionHigh??'—'} · low ${r.gr.sessionLow??'—'} · equal H ${r.gr.equalHighs.join(', ')||'—'} / L ${r.gr.equalLows.join(', ')||'—'} · prior H/L ${r.gr.priorSession?money(r.gr.priorSession.high)+' / '+money(r.gr.priorSession.low):'unavailable'}`:r.reason}</div>)}</details>
    <p className="text-xs text-gray-500">Confirmation means the underlying rules passed at a completed bar, not that an option was filled or a profitable trade exists. New strategies have no validated historical options performance. Alerts update when this page scans; no background push or orders.</p>
  </section>
}
function SignalCard({row,s,stage,fresh,budget,mode,ts}:{row:ScanReport['rows'][number];s:NonNullable<ScanReport['rows'][number]['gr']>['signals'][number];stage:GRStage;fresh:boolean;budget:number;mode:ExpiryMode;ts:number}){
  const candidates=useMemo(()=>fresh&&row.optionsOpen&&row.price!=null&&['READY','CONFIRMED','DEVELOPING'].includes(stage)
    ?rankGRContracts(row.watchContracts?.[s.side]??[],s,row.price,budget,mode,{now:new Date(ts),maxAgeSec:60}):[],[row,s,budget,mode,ts,fresh,stage]);
  const best=candidates[0];
  return <article className="rounded-xl border border-tv-border bg-tv-bg/70 p-3 min-w-0 space-y-2.5">
    <div className="flex justify-between gap-2 items-start"><div className="min-w-0"><Link className="font-bold text-lg" href={'/options?symbol='+encodeURIComponent(row.symbol)}>{row.symbol}</Link><p className="text-sm text-gray-300">{s.pattern}</p></div><span className={'rounded-md border px-2 py-1 text-[11px] font-bold shrink-0 '+style[stage]}>{stage}</span></div>
    <p className="text-xs text-gray-400">Found {et(s.detectedAt)} · state {et(s.stageAt)} ET{!fresh?' · stale / unavailable':''}{s.powerHour?' · Power Hour':''}</p>
    <div className="grid grid-cols-3 gap-1 text-xs"><div><p className="text-gray-400">Trigger</p><b className="font-mono">{money(s.entry)}</b></div><div><p className="text-gray-400">Invalidation</p><b className="font-mono text-rose-300">{money(s.stop)}</b></div><div><p className="text-gray-400">2R scenario</p><b className="font-mono text-emerald-300">{money(s.target)}</b></div></div>
    <div className="flex flex-wrap gap-1 text-xs"><span className="pill">5m {s.trend5}</span><span className="pill">15m {s.trend15}</span><span className="pill">{s.volumeRatio?.toFixed(2)??'—'}× minute vol.</span></div>
    {s.zone&&<p className="text-xs text-gray-400">Zone {money(s.zone[0])}–{money(s.zone[1])}</p>}
    <div className="border-t border-tv-border pt-2">{best?<><p className="text-xs text-gray-400">Budget-matched research · {candidates.length} ranked (up to 10)</p><p className="font-semibold text-sm">{money(best.c.strike)} {s.side.toUpperCase()} · {best.c.expiration} · {best.dte}DTE</p><p className="text-sm font-mono">{money(best.cost)} est. incl. fees · Δ {best.c.delta?.toFixed(2)} · Γ {best.c.gamma?.toFixed(3)??'—'} · Θ {best.c.theta?.toFixed(3)??'—'}</p><p className="text-xs text-gray-400">Bid/ask {money(best.c.bid!)} / {money(best.c.ask!)} · Vol {best.c.volume??'—'} · OI {best.c.openInterest??'—'} · {(best.spread*100).toFixed(1)}% spread</p>{best.modelAvailable?<div className="grid grid-cols-3 gap-1 text-xs mt-2"><div><p className="text-gray-400">Target + IV crush</p><b>{best.target?money(best.target.pnlUsd):'—'}</b></div><div><p className="text-gray-400">Flat + IV crush</p><b>{best.flat?money(best.flat.pnlUsd):'—'}</b></div><div><p className="text-gray-400">Adverse</p><b>{best.adverse?money(best.adverse.pnlUsd):'—'}</b></div></div>:<p className="text-xs text-amber-300">Premium model unavailable for this quote.</p>}<p className="text-[11px] text-gray-500 mt-1">{best.horizon}m theoretical P/L scenarios, not forecasts or fills. Assumed round-trip fees {money(GR_ASSUMED_ROUND_TRIP_FEE)}.</p></>:<p className="text-xs text-gray-400">{!row.optionsOpen?'Options execution window not open for this symbol.':!fresh?'Underlying feed stale.':'No fresh matching contract at this budget and expiration yet.'}</p>}</div>
    <details className="text-xs text-gray-400"><summary className="cursor-pointer min-h-[36px]">Why this stage?</summary>{s.reasons.map((r,i)=><p key={i} className="mb-1">{r}</p>)}</details>
  </article>
}
