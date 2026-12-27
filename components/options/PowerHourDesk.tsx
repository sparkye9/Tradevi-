'use client';
import {useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import type {ScanReport,ScanRow} from '@/app/api/options/callouts/route';
import {decidePowerHour,powerReportFresh,powerWindow,POWER_CORE,type PowerDecision} from '@/lib/powerConviction';
import {contractForBudget,expiryCandidates,type ExpiryMode} from '@/lib/optionPicks';
import {etWallClock} from '@/lib/marketData/session';
import GexCallout from './GexCallout';
import OptionExitTargets from './OptionExitTargets';

const money=(n:number|null|undefined)=>n==null?'—':'$'+n.toFixed(2);
const time=(s:string)=>new Date(s).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'});
const ranks={TRIGGERED:0,SETUP:1,MANAGE:2,WATCH:3,WAIT:4};
const sideName=(d:PowerDecision)=>d.side==='call'?'CALLS':d.side==='put'?'PUTS':'';
const chips=['25','35','50','100'];
function DecisionCard({row,d,report,budget,mode,now}:{row:ScanRow;d:PowerDecision;report:ScanReport;budget:number;mode:ExpiryMode;now:Date}){
  const plan=d.plan;
  const gate={now,maxAgeSec:60};
  const c=d.confirmed&&d.side?contractForBudget(expiryCandidates(row.contracts[d.side],mode,gate),budget,etWallClock(now).ymd):null;
  const blocked=d.confirmed&&!c;
  const actionable=d.confirmed&&!!c;
  const title=blocked?'WATCH · no qualified contract':d.state==='SETUP'?'STRONG SETUP · '+sideName(d):d.state==='TRIGGERED'?'ALIGNED TRIGGER · '+sideName(d):d.state==='MANAGE'?'MANAGE ONLY · '+sideName(d):d.state==='WATCH'?'WATCH · '+sideName(d):'WAIT';
  const color=actionable?(d.side==='call'?'text-emerald-300 border-emerald-600/60':'text-rose-300 border-rose-600/60'):'text-amber-200 border-tv-border';
  const showLevels=plan&&(d.confirmed||d.state==='MANAGE');
  return <article className={'card min-w-0 space-y-3 border '+color}>
    <div className="flex items-start justify-between gap-2">
      <div><Link href={'/options?symbol='+row.symbol} className="font-bold text-lg text-white">{row.symbol}</Link><p className="font-bold text-sm mt-1">{title}</p></div>
      <div className="text-right"><p className="font-mono text-lg text-white">{money(row.price)}</p><p className="text-[11px] text-gray-400">{row.quoteTime?time(row.quoteTime)+' ET':'No quote time'}</p></div>
    </div>
    <p className="text-gray-200 text-sm">{blocked?'Underlying filters align, but no fresh liquid contract meets the budget and expiration filter. Do not substitute a low-quality contract.':d.reason}</p>
    {showLevels&&<><div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-gray-400">
      {([['Trigger',plan.entry],['Stop',plan.stop],['Target 1',plan.target1],['Target 2',plan.target2]] as const).map(([label,n])=><div key={label} className="rounded-lg bg-black/25 p-2"><p>{label}</p><b className={'block text-base font-mono '+(label==='Stop'?'text-rose-300':'text-white')}>{money(n)}</b></div>)}
    </div><p className="text-xs text-gray-300">{d.state==='SETUP'?(plan.entryType==='breakout'?'Wait for price to cross the trigger in the '+sideName(d).toLowerCase()+' direction.':'Wait for a retest of the trigger level.'):'Underlying plan levels; not the option premium.'} Exit by {plan.exitBy}.</p></>}
    {c&&plan&&<div className="rounded-xl bg-tv-bg/70 p-3 text-sm space-y-2 text-gray-200">
      <div className="flex flex-wrap justify-between gap-2"><b>{money(c.strike)} {c.type.toUpperCase()} · {c.expiration}</b><b>{money(c.ask! * 100)} / contract</b></div>
      <p className="text-xs text-gray-400">Bid {money(c.bid)} · Ask {money(c.ask)} · Delta {c.delta?.toFixed(2)} · Volume {c.volume??'—'}</p>
      <details><summary className="cursor-pointer min-h-[44px] flex items-center text-sky-300">Estimated sell limits &amp; risk</summary><OptionExitTargets key={c.symbol+plan.id} c={c} spot={row.price} levels={{entry:plan.entry,stop:plan.stop,target1:plan.target1,target2:plan.target2,exitBy:plan.exitBy}} nowMs={now.getTime()} confirmed={d.state==='TRIGGERED'}/></details>
    </div>}
    <details className="border-t border-tv-border pt-2 text-xs text-gray-400">
      <summary className="cursor-pointer min-h-[36px] flex items-center text-gray-300">Why this verdict</summary>
      <p>Smart Flow: {d.flow}</p><p>Gamma: {d.gamma}</p><p>{row.timeMatchedVolume?'Time-matched volume: '+row.timeMatchedVolume.ratio.toFixed(2)+'×':'Time-matched volume unavailable'}</p>
      {plan&&<p>Setup: {plan.strategy} · {time(plan.createdAt)} ET</p>}
      <p className="mt-1">Gross gamma is a strike concentration, not the direction of dealer hedging. A conflict blocks a new callout.</p>
      {row.gex&&powerReportFresh(report,now)&&row.fresh&&d.gamma!=='Not verified'&&d.gamma!=='Unavailable or unverified'&&<div className="mt-2"><GexCallout symbol={row.symbol} g={row.gex}/></div>}
    </details>
  </article>;
}

export default function PowerHourDesk(){
 const [report,setReport]=useState<ScanReport|null>(null);
 const [nowMs,setNow]=useState(Date.now());
 const [loading,setLoading]=useState(true),[error,setError]=useState('');
 const [budget,setBudget]=useState('25'),[mode,setMode]=useState<ExpiryMode>('all');
 useEffect(()=>{try{const v=localStorage.getItem('tradevi.optionBudget');if(v&&Number(v)>0)setBudget(v);}catch{}},[]);
 const changeBudget=(v:string)=>{setBudget(v);try{if(Number(v)>0)localStorage.setItem('tradevi.optionBudget',v)}catch{}};
 const load=useCallback(async(signal:AbortSignal,force=false)=>{
   setLoading(true);
   try{const r=await fetch('/api/options/callouts'+(force?'?refresh=1':''),{cache:'no-store',signal});
     if(!r.ok)throw new Error('Scan unavailable ('+r.status+').');
     const data=await r.json() as ScanReport;if(!Array.isArray(data.rows))throw new Error('Invalid scan.');
     if(!signal.aborted){setReport(data);setError('');setNow(Date.now());}
   }catch(e){if(!signal.aborted){setError(e instanceof Error?e.message:'Scan unavailable.');setReport(null);}}
   finally{if(!signal.aborted)setLoading(false);}
 },[]);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{const abort=new AbortController();let busy=false;const run=async(force=false)=>{if(busy)return;busy=true;try{await load(abort.signal,force)}finally{busy=false}};void run(refresh>0);const poll=setInterval(()=>void run(),30000);const clock=setInterval(()=>setNow(Date.now()),5000);return()=>{abort.abort();clearInterval(poll);clearInterval(clock)}},[load,refresh]);
 const now=new Date(nowMs),phase=powerWindow(now),fresh=powerReportFresh(report,now);
 const budgetN=Number(budget)>0?Number(budget):0;
 const decisions=report?report.rows.map(row=>({row,d:decidePowerHour(row,report,now)})).sort((a,b)=>ranks[a.d.state]-ranks[b.d.state]||(POWER_CORE.includes(a.row.symbol)?POWER_CORE.indexOf(a.row.symbol):99)-(POWER_CORE.includes(b.row.symbol)?POWER_CORE.indexOf(b.row.symbol):99)):[];
 const qualified=decisions.filter(({row,d})=>d.confirmed&&d.side&&contractForBudget(expiryCandidates(row.contracts[d.side],mode,{now,maxAgeSec:60}),budgetN,etWallClock(now).ymd));
 const focus=decisions.filter(({row,d})=>POWER_CORE.includes(row.symbol)||d.state!=='WAIT');
 const rest=decisions.filter(x=>!focus.includes(x));
 const counts={call:qualified.filter(x=>x.d.side==='call').length,put:qualified.filter(x=>x.d.side==='put').length};
 const headline=phase==='closed'?'WAIT · regular session closed':!fresh?'WAIT · live scan unavailable':phase==='before'?'PREPARE · entry window not open':phase!=='open'?'WAIT · no new Power Hour entries':counts.call&&counts.put?'SELECTIVE · directions differ by ticker':counts.call?'CALL SETUPS ONLY':counts.put?'PUT SETUPS ONLY':'WAIT · no qualified aligned setup';
 return <section className="space-y-4 min-w-0 max-w-6xl">
   <header><h1 className="text-2xl sm:text-3xl font-bold">Power Hour</h1><p className="text-sm text-gray-400 mt-1">2:38 PM entries · 3:20 PM exit · Eastern time</p><Link href="/command-center" className="btn min-h-[44px] mt-3">Signal Desk · stricter shortlist →</Link></header>
   <section className="card space-y-3" aria-live="polite">
     <div className="flex flex-wrap justify-between gap-2"><div><p className="text-xs text-gray-400">Current desk verdict</p><h2 className={'text-xl sm:text-2xl font-bold mt-1 '+(counts.call&&!counts.put?'text-emerald-300':counts.put&&!counts.call?'text-rose-300':'text-amber-200')}>{loading&&!report?'Scanning…':headline}</h2></div><button className="btn min-h-[44px]" disabled={loading} onClick={()=>setRefresh(x=>x+1)}>{loading?'Scanning…':'Refresh'}</button></div>
     <p className="text-sm text-gray-300">{error||(phase==='closed'?'Power Hour requires a full regular session. No new entries.':!fresh?(report?.message||'Waiting for fresh regular-session data.'):counts.call&&counts.put?'Different tickers have different setups; no single market-wide direction is established.':qualified.length?'Only aligned, budget-qualified setups appear as strong or triggered. A setup is not an executed entry.':'No trade is better than a conflicting or unverified callout.')}</p>
     <p className="text-xs text-gray-400">{report?time(report.asOf)+' ET · '+report.source+' · '+report.rows.length+' scanned':'No scan yet'}{report?.quarterlyExpiration?' · Quarterly expiration: auction flows may distort volume.':''}</p>
   </section>
   <div className="card space-y-2">
     <div className="flex flex-wrap items-end gap-3"><div><label className="label" htmlFor="power-budget">Budget per contract (before fees)</label><div className="flex flex-wrap gap-1 mt-1">{chips.map(n=><button key={n} aria-pressed={budget===n} onClick={()=>changeBudget(n)} className={'btn min-h-[44px] '+(budget===n?'border-sky-500 text-sky-300':'')}>{'$'+n}</button>)}<input id="power-budget" aria-label="Budget dollars" className="input !w-24 min-h-[44px]" inputMode="decimal" value={budget} onChange={e=>changeBudget(e.target.value.replace(/[^0-9.]/g,''))}/></div></div>
     <label className="text-xs text-gray-400">Expiration<select className="input block min-h-[44px]" value={mode} onChange={e=>setMode(e.target.value as ExpiryMode)}><option value="all">All eligible</option><option value="0dte">0DTE</option><option value="1dte">1DTE</option><option value="next-session">Next trading day</option></select></label></div>
     <p className="text-xs text-gray-400">Same-day options are excluded with under 60 minutes left by the existing safety filter. Strong means rule alignment, not a win probability.</p>
   </div>
   {focus.length>0&&report&&<div className="grid gap-3 lg:grid-cols-2">{focus.map(({row,d})=><DecisionCard key={row.symbol} row={row} d={d} report={report} budget={budgetN} mode={mode} now={now}/>)}</div>}
   {rest.length>0&&report&&<details className="card"><summary className="cursor-pointer font-semibold min-h-[44px] flex items-center">Other scanned tickers ({rest.length})</summary><div className="grid gap-3 lg:grid-cols-2">{rest.map(({row,d})=><DecisionCard key={row.symbol} row={row} d={d} report={report} budget={budgetN} mode={mode} now={now}/>)}</div></details>}
   <p className="text-xs text-gray-400">Core ETFs require verified same-day gamma, price and volume alignment; other symbols require fresh Smart Flow structure, momentum-trigger and volume. Levels are underlying prices. Options can lose the entire premium. No trades are placed and no fill or return is guaranteed.</p>
 </section>;
}
