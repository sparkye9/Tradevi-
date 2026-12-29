'use client';
import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {Activity,ArrowDownRight,ArrowRight,ArrowUpRight,Check,CircleAlert,Clock3,RefreshCw,SlidersHorizontal} from 'lucide-react';
import type {ScanReport,ScanRow} from '@/app/api/options/callouts/route';
import {decideDesk,deskFeed,deskWatchContract,deskResearchChain,rankDesk,DESK_CORE,type DeskDecision,type DeskState} from '@/lib/signalDesk';
import {expiryLabel,type ExpiryMode} from '@/lib/optionPicks';
import {etWallClock} from '@/lib/marketData/session';
import OptionExitTargets from './OptionExitTargets';
import DeskTickerChart from './DeskTickerChart';
import PremiumGoalCalculator from './PremiumGoalCalculator';
import {activeDeskWindow,SETUP_WINDOWS,timedPhase,type DeskWindow} from '@/lib/sessionDesk';
import {researchIdeas,type ResearchIdea} from '@/lib/watchResearch';
import type {TradierContract} from '@/lib/tradier';

const money=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?'$'+n.toFixed(2):'—';
const time=(s:string|null|undefined)=>s&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'}):'—';
const sessionName={REGULAR:'Regular session',POWER:'Power Hour',PREMARKET:'Pre-market',AFTER_HOURS:'After hours',OVERNIGHT:'Overnight',CLOSED:'Market closed'};
const stateName:Record<DeskState,string>={TRIGGERED:'CONFIRMED OPTION SIGNAL',READY:'WATCH · WAIT FOR TRIGGER',PREPARE:'PREPARE',MANAGE:'MODEL MANAGEMENT',EXIT:'MODEL EXIT',WAIT:'WAIT'};
const stateTone=(d:DeskDecision)=>d.state==='TRIGGERED'?(d.side==='call'?'text-emerald-300 bg-emerald-500/10 border-emerald-500/35':'text-rose-300 bg-rose-500/10 border-rose-500/35'):d.state==='WAIT'?'text-slate-400 bg-white/5 border-tv-border':'text-amber-200 bg-amber-500/10 border-amber-500/30';
const direction=(d:DeskDecision)=>d.side==='call'?'CALL':d.side==='put'?'PUT':'—';
function Evidence({d}:{d:DeskDecision}){
 return <details className="border-t border-tv-border pt-2 text-xs text-gray-400"><summary className="cursor-pointer flex items-center gap-2 min-h-[44px] font-semibold text-gray-200">Confirmation and data <span className="ml-auto font-mono text-gray-400">{d.checks.filter(c=>c.pass===true).length}/{d.checks.length}</span></summary>
  <ul className="space-y-2 mt-2">{d.checks.map(c=><li key={c.label} className="flex gap-2 items-start"><span className={c.pass?'text-emerald-300':'text-amber-300'}>{c.pass?<Check size={15}/>:<CircleAlert size={15}/>}</span><span><b className="text-gray-200">{c.label}</b><span className="block">{c.detail}</span></span></li>)}</ul>
  <p className="mt-3">{d.gamma}</p><p className="mt-2">Checks are rule alignment, not a win probability. Candle structure and volume are not signed order flow.</p>
 </details>;
}
function QualifiedCard({d,now,row,source}:{d:DeskDecision;now:number;row?:ScanRow;source?:string}){
 const c=d.contract!,l=d.levels!,prem=d.premium,upper=d.side==='call',today=etWallClock(new Date(now)).ymd;
 return <article className={'relative min-w-0 rounded-2xl border bg-tv-surface p-4 sm:p-5 space-y-4 '+(upper?'border-emerald-600/40':'border-rose-600/40')}>
  <header className="flex items-start justify-between gap-3"><div className="min-w-0"><span className={'inline-flex rounded-md px-2 py-1 border text-[11px] font-bold '+stateTone(d)}>{stateName[d.state]}</span><h3 className="text-3xl tracking-tight font-black mt-2"><DeskTickerChart symbol={d.symbol} bars={row?.chartBars} levels={l} source={source} current>{d.symbol}</DeskTickerChart> <span className={'text-xl '+(upper?'text-emerald-300':'text-rose-300')}>{direction(d)}</span></h3><p className="text-xs mt-1 text-gray-400">{d.plan?.strategy} · {d.window&&d.window!=='regular'?SETUP_WINDOWS[d.window].label:sessionName[d.session]}</p></div><div className="text-right shrink-0"><p className="font-mono text-lg text-white">{money(d.price)}</p><p className="text-[11px] text-gray-400 mt-1">{time(d.quoteTime)} ET</p>{upper?<ArrowUpRight className="ml-auto mt-2 text-emerald-300" size={25}/>:<ArrowDownRight className="ml-auto mt-2 text-rose-300" size={25}/>}</div></header>
  <p className="text-sm text-gray-300">{d.reason}</p>
  <div className="rounded-xl border border-tv-border bg-tv-bg/60 grid grid-cols-2 sm:grid-cols-4 divide-tv-border gap-0">
  {([['Entry',l.entry],['Exit / stop',l.stop],['T1',l.target1],['T2',l.target2]] as const).map(([label,v],i)=><div key={label} className={'p-3 min-w-0 '+(i%2?'border-l border-tv-border':'')+(i>=2?' border-t border-tv-border sm:border-t-0 sm:border-l':'')}><p className="text-[11px] text-gray-400">{label}</p><p className={'font-mono font-bold text-lg mt-1 '+(label==='Exit / stop'?'text-rose-300':'text-white')}>{money(v)}</p></div>)}</div>
  <p className="text-xs text-gray-400">{d.plan?.entryType==='retest'?'Retest trigger':'Breakout trigger'} · underlying levels · model exit by {l.exitBy}</p>
  <div className="rounded-xl border border-tv-border bg-black/20 p-3 space-y-2">
   <div className="flex items-start justify-between gap-2"><div><b className="text-sm">{money(c.strike)} {c.type.toUpperCase()} · {expiryLabel(today,c.expiration)}</b><p className="text-xs text-gray-400">{c.expiration} · bid {money(c.bid)} / ask {money(c.ask)}</p></div><div className="text-right"><p className="font-mono text-lg font-bold">{money(c.ask!*100)}</p><p className="text-[11px] text-gray-400">ask × 100</p></div></div>
   <p className="text-[11px] text-gray-400">Bid {time(c.bidTime)} · ask {time(c.askTime)} ET</p><div className="grid grid-cols-3 gap-2 text-xs text-gray-400"><span>Delta <b className="text-gray-200">{c.delta?.toFixed(2)}</b></span><span>Volume <b className="text-gray-200">{c.volume}</b></span><span>OI <b className="text-gray-200">{c.openInterest}</b></span></div>

   <OptionExitTargets key={c.symbol+d.plan?.id} c={c} spot={d.price} levels={l} nowMs={now} initialMinutes={prem?.minutes??15} confirmed={d.state==='TRIGGERED'}/>
  </div>
  <Evidence d={d}/>
  <Link href={d.window==='power'&&d.session!=='POWER'?'/power-hour':d.side==='call'?'/calls':'/puts'} className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-sky-300">View source scanner <ArrowRight size={16}/></Link>
 </article>;
}
function WatchRow({d,c,row,source}:{d:DeskDecision;c?:TradierContract|null;row?:ScanRow;source?:string}){
 return <article className="min-w-0 border-b border-tv-border last:border-b-0 py-3 px-1 sm:px-3">
  <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-3"><DeskTickerChart symbol={d.symbol} bars={row?.chartBars} levels={d.levels} source={source} current={d.checks[0]?.pass===true}/><span className={'rounded-md border px-2 py-1 font-semibold text-[10px] '+stateTone(d)}>{stateName[d.state]}{d.side?' · '+direction(d):''}</span></div><div className="font-mono text-sm text-gray-300">{money(d.price)} <span className="text-[10px] text-gray-400">{time(d.quoteTime)} ET</span></div></div>
  {d.state==='READY'&&d.contract&&<p className="text-xs text-sky-200 mt-2">Watch contract {money(d.contract.strike)} {d.contract.type.toUpperCase()} · {d.contract.expiration} · {money(d.contract.bid)} / {money(d.contract.ask)} · wait for trigger.</p>}{d.observedEntry&&<p className="text-xs font-bold text-sky-300 mt-2">UNDERLYING TRIGGER · {time(d.observedEntry)} ET · not a qualified option entry</p>}<p className="text-sm text-gray-400 mt-2">{d.reason}</p>{d.watch&&<p className="mt-1 text-xs text-amber-200">Research watch level {money(d.watch.trigger)} · invalidation {money(d.watch.stop)} · not an entry</p>}
  {c&&<p className="text-xs text-sky-200 mt-2">Contract to research: {money(c.strike)} {c.type.toUpperCase()} · {c.expiration} · bid {money(c.bid)} / ask {money(c.ask)} ({money(c.ask!*100+.10)} est. total). Quote {time(c.bidTime)} / {time(c.askTime)} ET. Watch only; wait for confirmation.</p>}
  {d.levels&&<p className="mt-1 text-xs text-gray-300">Entry {money(d.levels.entry)} · Stop {money(d.levels.stop)} · T1 {money(d.levels.target1)} · T2 {money(d.levels.target2)} · exit by {d.levels.exitBy} · no new buy</p>}
  {d.checks.length>1&&<Evidence d={d}/>}
 </article>;
}
// Market observations are independent of option budget and entry qualification.
function currentPatterns(rows:ScanRow[],decisions:DeskDecision[],now:number){
 const by=new Map(decisions.map(d=>[d.symbol,d]));
 return rows.flatMap(r=>by.get(r.symbol)?.checks[0]?.pass===true?(r.gr?.signals??[]).filter(g=>{
  const age=now-Date.parse(g.stageAt),d=g.side==='call'?1:-1;
  return ['DEVELOPING','READY','CONFIRMED'].includes(g.stage)&&Number.isFinite(age)&&age>=0&&age<=(g.stage==='CONFIRMED'?120000:1800000)&&[g.entry,g.stop,g.target].every(n=>Number.isFinite(n)&&n>0)&&d*(g.entry-g.stop)>0&&d*(g.target-g.entry)>0&&r.price!=null&&d*(r.price-g.stop)>0&&d*(g.target-r.price)>0;
 }).map(g=>({r,g})):[]).sort((a,b)=>Number(b.g.stage==='CONFIRMED')-Number(a.g.stage==='CONFIRMED')||Number(b.g.stage==='READY')-Number(a.g.stage==='READY')||Date.parse(b.g.stageAt)-Date.parse(a.g.stageAt));
}
function currentFlowTriggers(rows:ScanRow[],decisions:DeskDecision[],now:number){
 const by=new Map(decisions.map(d=>[d.symbol,d]));
 return rows.flatMap(r=>{
  const f=r.smartFlowV4,p=f?.plan,d=p?.side==='LONG'?1:-1;
  if(by.get(r.symbol)?.checks[0]?.pass!==true||!f||!p||!['TRIGGERED','MANAGE'].includes(f.status)||f.observedAt==null||now-f.observedAt<0||now-f.observedAt>90000||p.triggeredAt==null||now-p.triggeredAt<0||now-p.triggeredAt>120000||f.volumeX==null||f.volumeX<1.2||f.bias!==d||r.price==null||p.entry==null||p.target==null||![p.entry,p.stop,p.target,p.trigger,r.price].every(n=>Number.isFinite(n)&&n>0)||d*(p.entry-p.stop)<=0||d*(p.target-p.entry)<=0||d*(r.price-p.stop)<=0||d*(p.target-r.price)<=0)return [];
  return [{r,p,f,side:d===1?'call':'put',at:new Date(p.triggeredAt).toISOString()}];
 });
}
function MarketObservations({rows,decisions,now,source}:{rows:ScanRow[];decisions:DeskDecision[];now:number;source?:string}){
 const by=new Map(decisions.map(d=>[d.symbol,d]));
 const sorted=[...rows].sort((a,b)=>(DESK_CORE.includes(a.symbol)?DESK_CORE.indexOf(a.symbol):99)-(DESK_CORE.includes(b.symbol)?DESK_CORE.indexOf(b.symbol):99));
 const fresh=(r:ScanRow)=>by.get(r.symbol)?.checks[0]?.pass===true;
 const candidates=currentPatterns(rows,decisions,now);
 const rejected=sorted.flatMap(r=>fresh(r)?(r.gr?.signals??[]).filter(g=>['INVALIDATED','MISSED','EXPIRED'].includes(g.stage)&&now-Date.parse(g.stageAt)>=0&&now-Date.parse(g.stageAt)<=20*60000&&[g.entry,g.stop,g.target].every(n=>Number.isFinite(n)&&n>0)).map(g=>({r,g})):[]).sort((a,b)=>Date.parse(b.g.stageAt)-Date.parse(a.g.stageAt)).slice(0,8);
 const ratio=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?n.toFixed(2)+'×':'—';
 return <section className="card space-y-3">
  <div><h2 className="text-lg font-bold">Market activity &amp; setup radar</h2><p className="text-xs text-gray-400">Independent of budget and trade filters. Price, structure and volume observations are not entry signals.</p></div>
  {sorted.length===0?<p className="text-sm text-amber-200">Awaiting scanner data. Independent market watch is available below.</p>:<div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{sorted.map(r=>{
   const current=fresh(r),trend=current?r.gr?.trend5:undefined,rv=current?r.timeMatchedVolume?.ratio??r.tape?.relativeVolume:null;
   return <div key={r.symbol} className="rounded-xl border border-tv-border p-3 min-w-0">
    <div className="flex justify-between gap-1 flex-wrap"><DeskTickerChart symbol={r.symbol} bars={r.chartBars} levels={by.get(r.symbol)?.levels} source={source} current={current}/><span className={'text-[10px] '+(current?'text-emerald-300':'text-amber-200')}>{current?'Current':r.price!=null?'Reference':'Unavailable'}</span></div>
    <p className="text-lg font-mono font-bold">{money(r.price)}</p><p className="text-[10px] text-gray-400">{time(r.quoteTime)} ET</p>
    <p className="text-xs mt-2">5m <b className={trend==='bullish'?'text-emerald-300':trend==='bearish'?'text-rose-300':'text-gray-300'}>{trend??'—'}</b> · 15m {current?r.gr?.trend15??'—':'—'}</p>
    <p className="text-xs text-gray-400">{current&&r.timeMatchedVolume?.ratio!=null?'Time-matched volume':'Recent volume'} {ratio(rv)}</p>
    <p className="text-xs text-gray-400">VWAP {money(current?r.tape?.vwap:null)}</p>
    {current&&r.activity&&<p className="text-xs text-gray-400">Put/call volume {r.activity.putCallRatio?.toFixed(2)??'—'}</p>}
    {current&&by.get(r.symbol)?.gamma&&<p className="text-[10px] text-gray-400 mt-1">{by.get(r.symbol)?.gamma}</p>}
   </div>;
  })}</div>}
  <div className="border-t border-tv-border pt-3"><h3 className="font-semibold">Live structure events · research only ({candidates.length})</h3><p className="text-xs text-gray-400">Underlying watch levels, not option orders or qualified signals. Both directions remain visible.</p></div>
  {candidates.length===0?<p className="text-sm text-gray-400">No current developing pattern in the sampled universe; market observations remain visible.</p>:<div className="grid gap-2 md:grid-cols-2">{candidates.slice(0,12).map(({r,g})=><article key={r.symbol+g.id} className="rounded-lg border border-tv-border p-3">
   <div className="flex justify-between gap-2"><b><DeskTickerChart symbol={r.symbol} bars={r.chartBars} levels={by.get(r.symbol)?.levels} source={source} current/> <span className={g.side==='call'?'text-emerald-300':'text-rose-300'}>{g.side.toUpperCase()} BIAS</span></b><span className="text-xs text-amber-200">{g.stage==='CONFIRMED'?'Observed closed-bar trigger':g.stage==='READY'?'WATCH':g.stage}</span></div>
   <p className="text-sm text-gray-300">{g.pattern} · {time(g.stageAt)} ET</p><p className="text-xs text-gray-400 mt-1">Entry level {money(g.entry)} · invalidation {money(g.stop)} · theoretical target {money(g.target)}</p>{g.stage==='CONFIRMED'&&<p className="text-xs text-amber-200 mt-1">{by.get(r.symbol)?.state==='TRIGGERED'?'Qualified option decision shown separately above.':'No qualified option entry: '+(by.get(r.symbol)?.reason??'Contract/price confirmation pending.')}</p>}
   <p className="text-xs text-gray-400">Pattern volume {ratio(g.volumeRatio)} · 5m {g.trend5} · 15m {g.trend15}</p>
  </article>)}</div>}
  {candidates.length>12&&<p className="text-xs text-gray-400">Showing 12 most recent/advanced patterns of {candidates.length}.</p>}
  {rejected.length>0&&<details className="border-t border-tv-border pt-2"><summary className="cursor-pointer min-h-[44px] flex items-center text-sm font-semibold text-gray-300">Recently invalidated / missed patterns ({rejected.length}) · no entry</summary>{rejected.map(({r,g})=><div key={r.symbol+g.id} className="text-xs border-b border-tv-border py-2"><DeskTickerChart symbol={r.symbol} bars={r.chartBars} source={source} current/> <b className="text-amber-200">{g.stage}</b> · {time(g.stageAt)} ET · {g.pattern}<p>Former entry {money(g.entry)} · stop {money(g.stop)} · target {money(g.target)}. No new option order.</p></div>)}</details>}
 </section>;
}
type ResearchCard={idea:ResearchIdea;row:ScanRow;chain:ReturnType<typeof deskResearchChain>;reason:string};
function NearWatch({cards,budget,windowClosed,source,current}:{cards:ResearchCard[];budget:number;windowClosed:boolean;source?:string;current:boolean}){
 const [all,setAll]=useState(false);
 const affordable=cards.filter(x=>x.chain.contract).length;
 return <section id="live-watchlist" className="card space-y-3 scroll-mt-3" aria-label="Live setup watchlist">
 <div className="flex flex-wrap justify-between gap-2 items-center"><div><h2 className="text-xl font-bold">Live setup watchlist</h2><p className="text-xs text-gray-400">{current?cards.length+' directional reads · '+affordable+' fresh affordable watch quotes':'Awaiting fresh scan'} · budget {money(budget)}</p></div><a className="text-xs text-sky-300 underline min-h-[44px] flex items-center" href="#desk-filters">Adjust budget / expiry</a></div>
 <p className="text-xs text-amber-200">{windowClosed?'Entry cutoff / window closed — monitor only, no new buy. ':'Watch only — wait for a qualified timed trigger, not just a price touch. '}Actual near structure (within one original risk unit of its level) or recent observed closed-bar trigger. Quotes are research candidates, not order recommendations.</p>
 {current&&cards.length>0?<div className="grid gap-2 md:grid-cols-2">{cards.slice(0,all?cards.length:4).map(({idea,row,chain,reason})=>{
  const c=chain.contract,tone=idea.side==='call'?'text-emerald-300':'text-rose-300';
  return <article key={idea.symbol+':'+idea.side} className="rounded-xl border border-tv-border bg-black/20 p-3 space-y-2 min-w-0">
  <div className="flex justify-between items-start gap-1"><div><DeskTickerChart symbol={row.symbol} bars={row.chartBars} source={source} current/><span className={'ml-2 text-sm font-bold '+tone}>{idea.side.toUpperCase()} BIAS</span></div><div className="text-right"><span className="text-xs text-amber-200 font-semibold">{idea.stage==='OBSERVED'?'OBSERVED TRIGGER':idea.stage==='WATCH'?'NEAR LEVEL':'DEVELOPING'}</span><p className="text-[10px] text-gray-400">{time(idea.at)} ET</p></div></div>
  <p className="text-sm text-gray-300">{idea.source} · {idea.pattern}</p>
  <div className="grid grid-cols-3 gap-1 text-xs"><span>Underlying level<b className="block font-mono text-white">{money(idea.trigger)}</b></span><span>Invalidation<b className="block font-mono text-rose-300">{money(idea.stop)}</b></span><span>Pattern target<b className="block font-mono text-emerald-300">{money(idea.target)}</b></span></div>
  <p className="text-xs text-gray-400">Spot {money(row.price)} · {idea.distanceR.toFixed(2)}R from level · {idea.volume===null?'volume unavailable':idea.volume.toFixed(2)+'× pattern volume'}{windowClosed?' · monitor only; no new entry.':idea.stage!=='OBSERVED'?' · await a completed bar confirming '+(idea.side==='call'?'above':'below')+' the level.':' · observed underlying only; no qualified option order.'}</p>
  {c?<div className="rounded-lg bg-sky-500/5 border border-sky-700/40 p-2"><b className="text-sm text-sky-200">Watch quote · {money(c.strike)} {c.type.toUpperCase()}</b><p className="text-xs text-gray-300">{c.expiration} · bid {money(c.bid)} / ask {money(c.ask)} · {money(c.ask!*100+.10)} est. total</p><p className="text-xs text-gray-400">Δ {c.delta?.toFixed(2)} · volume {c.volume} · OI {c.openInterest} · bid/ask {time(c.bidTime)} / {time(c.askTime)} ET</p></div>:<p className="text-xs text-gray-400 border border-tv-border rounded-lg p-2">{chain.reason}</p>}
  {c&&chain.reason.includes('partial')&&<p className="text-xs text-gray-400">{chain.reason}</p>}
  <p className="text-xs text-amber-200">{reason}</p>
  </article>;
 })}</div>:<p className="text-sm text-gray-400">{current?'No current near levels or recent confirmed underlying event. No watch quote is shown without a qualifying structure observation.':'No stale or unavailable quote will be displayed as a watch candidate.'}</p>}
 {cards.length>4&&<button className="btn min-h-[44px] w-full" onClick={()=>setAll(x=>!x)}>{all?'Show top four':'Show all '+cards.length+' watch ideas'}</button>}
 </section>;
}
export default function SignalDesk({initialWindow='auto'}:{initialWindow?:DeskWindow}){
 const [windowMode,setWindowMode]=useState<DeskWindow>(initialWindow);
 const [report,setReport]=useState<ScanReport|null>(null),[now,setNow]=useState(0),[busy,setBusy]=useState(true),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 const [budget,setBudget]=useState('25'),[expiry,setExpiry]=useState<ExpiryMode>('all'),[filter,setFilter]=useState<'all'|'call'|'put'>('all'),[more,setMore]=useState(false);
 useEffect(()=>{setNow(Date.now());try{const b=localStorage.getItem('tradevi.optionBudget');if(b&&Number(b)>0&&Number.isFinite(Number(b)))setBudget(b);const e=localStorage.getItem('tradevi.deskExpiry');if(e&&['all','0dte','1dte','next-session'].includes(e))setExpiry(e as ExpiryMode)}catch{}const t=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(t)},[]);
 const updateBudget=(v:string)=>{setBudget(v);try{if(Number(v)>0&&Number.isFinite(Number(v)))localStorage.setItem('tradevi.optionBudget',v)}catch{}};
 const updateExpiry=(v:ExpiryMode)=>{setExpiry(v);try{localStorage.setItem('tradevi.deskExpiry',v)}catch{}};
 useEffect(()=>{
  const ctl=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined,running=false,cadence=30000,last=0;
  const schedule=()=>{if(!ctl.signal.aborted)timer=setTimeout(()=>void load(),cadence);};
  async function load(){
   if(ctl.signal.aborted||running)return;
   if(timer)clearTimeout(timer);
   if(document.visibilityState==='hidden'){schedule();return;}
   running=true;last=Date.now();setBusy(true);
   try{const res=await fetch('/api/options/callouts',{cache:'no-store',signal:ctl.signal});if(!res.ok)throw Error('Signal scanner unavailable ('+res.status+').');const j=await res.json() as ScanReport;if(j.schema!=='tradevi.trade-plans.v2'||!Array.isArray(j.rows))throw Error('Invalid scanner response.');if(!ctl.signal.aborted){setReport(j);setError('');setNow(Date.now());cadence=Number.isFinite(j.refreshSec)?Math.max(30000,j.refreshSec*1000):30000;}}
   catch(e){if(!ctl.signal.aborted){setError(e instanceof Error?e.message:'Signal scanner unavailable.');}}
   finally{running=false;if(!ctl.signal.aborted){setBusy(false);schedule();}}
  }
  const visible=()=>{if(document.visibilityState==='visible'&&Date.now()-last>=cadence)void load()};
  document.addEventListener('visibilitychange',visible);void load();return()=>{ctl.abort();if(timer)clearTimeout(timer);document.removeEventListener('visibilitychange',visible)};
 },[refresh]);
 const budgetN=Number.isFinite(Number(budget))&&Number(budget)>0?Number(budget):0;
 const context=now?deskFeed(report,new Date(now),!!error):{feed:'LOADING' as const,session:'CLOSED' as const,reason:'Awaiting the current scanner response.'};
 const windowName=windowMode==='auto'?(now?activeDeskWindow(new Date(now)):'regular'):windowMode;
 const selectedPhase=windowName==='regular'?null:timedPhase(windowName,new Date(now));
 const decisions=useMemo(()=>report&&!error?rankDesk(report.rows.map(row=>decideDesk(row,report,new Date(now),budgetN,expiry,windowMode))):[],[report,error,now,budgetN,expiry,windowMode]);
 const qualified=decisions.filter(d=>d.state==='TRIGGERED');
 const freshCount=decisions.filter(d=>d.checks[0]?.pass===true).length;
 const triggered=qualified.filter(d=>d.state==='TRIGGERED').length;
 const calls=qualified.filter(d=>d.side==='call').length,puts=qualified.filter(d=>d.side==='put').length;
 const preparing=decisions.filter(d=>d.state==='PREPARE'||d.state==='READY').length;
 const patternReads=report&&!error?currentPatterns(report.rows,decisions,now):[];
 const qualifiedSymbols=new Set(qualified.map(d=>d.symbol));
 const flowReads=report&&!error?currentFlowTriggers(report.rows,decisions,now):[];
 const researchCards:ResearchCard[]=report&&!error&&context.feed==='CURRENT'?report.rows.flatMap(row=>{const d=decisions.find(x=>x.symbol===row.symbol);if(d?.checks[0]?.pass!==true)return [];return researchIdeas(row,new Date(now)).filter(i=>filter==='all'||filter===i.side).map(idea=>({idea,row,chain:deskResearchChain(row,report,new Date(now),budgetN,expiry,idea.side),reason:d.reason||'No qualified option entry.'}));}).sort((a,b)=>Number(b.idea.stage==='OBSERVED')-Number(a.idea.stage==='OBSERVED')||Number(!!b.chain.contract)-Number(!!a.chain.contract)||a.idea.distanceR-b.idea.distanceR):[];
 const near=researchCards.length,affordable=researchCards.filter(x=>x.chain.contract).length;
 const observed=new Set([...decisions.filter(d=>d.observedEntry&&d.state!=='TRIGGERED').map(d=>d.symbol),...patternReads.filter(x=>x.g.stage==='CONFIRMED'&&!qualifiedSymbols.has(x.r.symbol)).map(x=>x.r.symbol),...flowReads.filter(x=>!qualifiedSymbols.has(x.r.symbol)).map(x=>x.r.symbol)]).size;
 const focus=qualified.filter(d=>filter==='all'||d.side===filter);
 const watch=decisions.filter(d=>d.state!=='TRIGGERED').filter(d=>filter==='all'||d.side===filter||d.side===null);
 const watchSorted=[...watch.filter(d=>d.observedEntry),...watch.filter(d=>!d.observedEntry&&d.state==='PREPARE'),...watch.filter(d=>!d.observedEntry&&d.state!=='PREPARE'&&d.state!=='WAIT'),...watch.filter(d=>!d.observedEntry&&d.state==='WAIT').sort((a,b)=>(DESK_CORE.includes(a.symbol)?DESK_CORE.indexOf(a.symbol):99)-(DESK_CORE.includes(b.symbol)?DESK_CORE.indexOf(b.symbol):99))];
 const developing=watchSorted.filter(d=>d.state!=='WAIT'||d.observedEntry);
 const waiting=watchSorted.filter(d=>d.state==='WAIT'&&!d.observedEntry);
 const watchContract=(d:DeskDecision)=>{const r=report?.rows.find(r=>r.symbol===d.symbol);return r&&report&&!error?deskWatchContract(r,report,new Date(now),budgetN,expiry,d):null;};
 const headline=context.feed==='CLOSED'?'Market closed':context.feed==='PAUSED'?'Scan paused':context.feed==='UNAVAILABLE'?'Feed unavailable':context.feed==='STALE'?'Waiting for fresh scan':context.feed==='LOADING'?'Connecting to scanner':selectedPhase==='before'?'Setup window not open yet':selectedPhase==='manage'?'Entry cutoff · live watch only':selectedPhase==='after'?'Setup window complete · live watch only':freshCount===0?'No fresh underlying quotes':qualified.length?(triggered+' confirmed option signal'+(triggered===1?'':'s')):observed?observed+' underlying trigger'+(observed===1?'':'s')+' · option filters pending':near?'No qualified entry · '+near+' live watch ideas':preparing?'Preparing · wait for confirmation':'No qualified setup';
 return <section className="min-w-0 space-y-4">
 <header className="flex flex-wrap items-center justify-between gap-3">
 <div className="min-w-0"><p className="text-xs font-medium text-slate-400 flex items-center gap-2"><Activity size={14} className="text-sky-300"/> {now?sessionName[context.session]:'Checking session'} · Eastern time</p><h1 className="mt-1 text-3xl sm:text-4xl font-black tracking-tight">{initialWindow==='power'?'Power Hour Signal Desk':initialWindow==='morning'?'10 AM Signal Desk':initialWindow==='afternoon'?'2 PM Signal Desk':'Signal Desk'}</h1></div>
 <div className="flex items-center gap-2"><div className="text-right"><p className="font-mono text-sm text-gray-200">{now?time(new Date(now).toISOString()):'—'} ET</p><p className="text-[11px] text-gray-400">{report?'Scan '+time(report.asOf):'Awaiting scan'}</p></div><button className="btn min-h-[44px] px-3" onClick={()=>setRefresh(x=>x+1)} disabled={busy} aria-label="Refresh signal scan"><RefreshCw size={16} className={busy?'animate-spin':''}/><span className="hidden sm:inline">{busy?'Scanning':'Refresh'}</span></button></div>
 </header>
 <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="group" aria-label="Setup window">{([['auto','Auto'],['morning','10 AM'],['afternoon','2 PM'],['power','Power Hour']] as const).map(([value,label])=><button key={value} aria-pressed={windowMode===value} className={'btn min-h-[44px] '+(windowMode===value?'btn-primary':'')} onClick={()=>{setWindowMode(value);setMore(false)}}>{label}</button>)}</div>
 {context.feed==='CURRENT'&&<a href="#live-watchlist" className="flex flex-wrap gap-2 items-center justify-between rounded-xl border border-sky-700/70 bg-sky-900/20 p-3 min-h-[44px] text-sky-200"><span className="font-bold text-sm">{focus.length} confirmed option {focus.length===1?'signal':'signals'} · {near} live watch {near===1?'idea':'ideas'}</span><span className="text-xs font-semibold">{affordable} affordable · View watchlist ↓</span></a>}
 {windowName!=='regular'&&<div className="rounded-lg border border-sky-800 p-3 text-xs text-sky-200"><b>{SETUP_WINDOWS[windowName].label}</b> · {SETUP_WINDOWS[windowName].range} ET. {windowName==='power'?'Your scalp entry/exit window; full cash-market Power Hour is 3–4 PM ET, watchlist remains research-only until close after the entry cutoff. ':'Closed-bar research window. '}No guaranteed signal. Clock-specific performance is not independently validated.</div>}
 <section className="rounded-2xl border border-tv-border bg-gradient-to-br from-[#151c2a] via-[#10131c] to-[#10131c] p-4 sm:p-6 space-y-4" aria-live="polite">
 <div className="flex flex-wrap gap-3 justify-between items-start"><div><span className={'inline-flex items-center gap-2 text-xs font-semibold '+(context.feed==='CURRENT'?'text-emerald-300':'text-amber-200')}><span className={'w-2 h-2 rounded-full '+(context.feed==='CURRENT'?'bg-emerald-400':'bg-amber-300')}/>{context.feed==='CURRENT'?'Current scan':context.feed.toLowerCase().replace(/^./,x=>x.toUpperCase())}</span><h2 className="text-2xl sm:text-3xl font-black tracking-tight mt-1">{headline}</h2><p className="text-sm text-gray-300 mt-2 max-w-2xl">{error?error+' No entry recommendations.':context.reason}</p></div><span className="text-xs text-gray-400 border border-tv-border rounded-lg px-3 py-2">{context.feed==='CURRENT'?`${freshCount}/${report?.rows.length??0} fresh underlying quotes`:`${report?.rows.length??0} core symbols checked`}</span></div>
 <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
 {([['Qualified calls',calls,'text-emerald-300'],['Qualified puts',puts,'text-rose-300'],['Live watch ideas',near,'text-amber-200'],['Underlying triggers only',observed,'text-sky-300']] as const).map(([name,value,color])=><div key={name} className="rounded-xl border border-tv-border bg-black/20 p-3"><p className="text-xs text-gray-400">{name}</p><p className={'text-2xl font-bold font-mono mt-1 '+color}>{context.feed==='CURRENT'?value:'—'}</p></div>)}
 </div>
 {context.feed==='CURRENT'&&<p className="text-xs text-sky-200">{near} current watch ideas · {affordable} fit your selected budget and expiry. No option order is qualified unless labeled confirmed.</p>}<p className="text-xs text-gray-400">{report?.source??'Tradier core scan · BOATS when available'}{report?.quarterlyExpiration?' · Quarterly expiration: auction volume can distort signals.':''} · Research checks, not a proven options edge.</p>
 </section>
 {focus.length===0&&<NearWatch cards={researchCards} budget={budgetN} windowClosed={selectedPhase!==null&&selectedPhase!=='entry'} source={report?.source} current={context.feed==='CURRENT'}/>}
 <div className="flex gap-2 flex-wrap"><Link className="btn min-h-[44px]" href="/calls">Calls</Link><Link className="btn min-h-[44px]" href="/puts">Puts</Link><Link className="btn min-h-[44px]" href="/power-hour">Power Hour</Link><Link className="btn min-h-[44px]" href="/moonshot">Broad scanner</Link></div>
 <div id="desk-filters" className="rounded-xl border border-tv-border bg-tv-surface p-3 sm:p-4 flex flex-wrap gap-3 items-end">
 <div className="min-w-0 flex-1"><label className="text-xs font-semibold text-gray-400 flex items-center gap-1.5"><SlidersHorizontal size={13}/> Total contract budget</label><div className="mt-2 flex flex-wrap gap-2">{['25','35','50','100'].map(b=><button key={b} aria-pressed={budget===b} onClick={()=>updateBudget(b)} className={'btn min-h-[44px] px-3 '+(budget===b?'btn-primary':'')}>{'$'+b}</button>)}<label className="flex items-center gap-1"><span className="sr-only">Custom budget in dollars</span><input type="number" inputMode="decimal" min="1" step=".01" value={budget} onChange={e=>updateBudget(e.target.value)} className="input min-h-[44px] w-24" aria-label="Custom budget in dollars"/></label></div></div>
 <label className="block min-w-[132px] text-xs font-semibold text-gray-400">Expiration<select value={expiry} onChange={e=>updateExpiry(e.target.value as ExpiryMode)} className="input min-h-[44px] mt-2 font-sans"><option value="all">All sampled</option><option value="0dte">0DTE</option><option value="1dte">1DTE</option><option value="next-session">Next session</option></select></label>
 <label className="block min-w-[100px] text-xs font-semibold text-gray-400">Direction<select value={filter} onChange={e=>setFilter(e.target.value as typeof filter)} className="input min-h-[44px] mt-2 font-sans"><option value="all">Both</option><option value="call">Calls</option><option value="put">Puts</option></select></label>
 <p className="basis-full text-xs text-gray-400">Ask × 100 plus $0.10 estimated round-trip fees. No relaxed delta, liquidity or freshness rules to meet a budget.</p>
 </div>
 <PremiumGoalCalculator/>
 <div className="space-y-3"><div className="flex justify-between items-center"><h2 className="text-lg font-bold">Qualified signals</h2><span className="text-xs text-gray-400">{context.feed==='CURRENT'?focus.length+' matching':'No current entries'}</span></div>
 {context.feed==='CURRENT'&&focus.length>0?<div className="grid gap-3 xl:grid-cols-2">{focus.slice(0,more?focus.length:4).map(d=><QualifiedCard key={d.symbol+d.plan?.id} d={d} now={now} row={report?.rows.find(r=>r.symbol===d.symbol)} source={report?.source}/>)}</div>:<div className="rounded-xl border border-tv-border bg-tv-surface p-4 sm:p-5 flex items-start gap-3"><div className="rounded-lg bg-white/5 p-2 text-amber-200"><Clock3 size={19}/></div><div><h3 className="font-semibold">{context.feed==='CURRENT'?'WAIT — no matching qualified signal':'No entry callout'}</h3><p className="text-sm text-gray-400 mt-1">{context.feed==='CURRENT'?'A price plan, closed structure, volume, live contract and a viable conditional T1 premium must all agree. Review the developing setups below.':context.reason}</p></div></div>}
 {focus.length>4&&<button className="btn min-h-[44px] w-full" onClick={()=>setMore(v=>!v)}>{more?'Show top four':'Show all '+focus.length+' qualified signals'}</button>}
 </div>
 {focus.length>0&&<NearWatch cards={researchCards} budget={budgetN} windowClosed={selectedPhase!==null&&selectedPhase!=='entry'} source={report?.source} current={context.feed==='CURRENT'}/>}
 {context.feed==='CURRENT'&&(patternReads.some(x=>x.g.stage==='CONFIRMED'&&!qualifiedSymbols.has(x.r.symbol))||flowReads.some(x=>!qualifiedSymbols.has(x.r.symbol)))&&<section className="card space-y-2"><h2 className="text-lg font-bold text-sky-200">Observed underlying signals · options not qualified</h2><p className="text-xs text-gray-400">Actual closed-bar GR and Smart Flow structure triggers, independent of the selected timed trade plan. No order is suggested until the option filters pass.</p>{patternReads.filter(x=>x.g.stage==='CONFIRMED'&&!qualifiedSymbols.has(x.r.symbol)).slice(0,8).map(({r,g})=><article key={r.symbol+g.id} className="border-b border-tv-border last:border-0 pb-2"><div className="flex items-center justify-between gap-2"><DeskTickerChart symbol={r.symbol} bars={r.chartBars} source={report?.source} current/><b className={g.side==='call'?'text-emerald-300':'text-rose-300'}>{g.side.toUpperCase()} BIAS · {time(g.stageAt)} ET</b></div><p className="text-sm">{g.pattern} · entry {money(g.entry)} · stop {money(g.stop)} · theoretical target {money(g.target)}</p><p className="text-xs text-amber-200">{decisions.find(d=>d.symbol===r.symbol)?.reason??'Option qualification pending.'}</p></article>)}{flowReads.filter(x=>!qualifiedSymbols.has(x.r.symbol)).slice(0,8).map(({r,p,f,side,at})=><article key={r.symbol+at+'flow'} className="border-b border-tv-border last:border-0 pb-2"><div className="flex items-center justify-between gap-2"><DeskTickerChart symbol={r.symbol} bars={r.chartBars} source={report?.source} current/><b className={side==='call'?'text-emerald-300':'text-rose-300'}>{side.toUpperCase()} BIAS · {time(at)} ET</b></div><p className="text-sm">Smart Flow {p.kind.toLowerCase()} · modeled entry {money(p.entry)} · stop {money(p.stop)} · target {money(p.target)}</p><p className="text-xs text-gray-400">Closed structure · {f.volumeX?.toFixed(2)}× completed-minute median volume.</p><p className="text-xs text-amber-200">{decisions.find(d=>d.symbol===r.symbol)?.reason??'Option qualification pending.'}</p></article>)}</section>}
 {context.feed==='CURRENT'&&developing.length>0&&<section className="card space-y-2"><div className="flex justify-between items-center"><h2 className="text-lg font-bold">Underlying triggers, watch setups &amp; exits</h2><span className="text-xs text-gray-400">{developing.length} symbols</span></div><div>{developing.map(d=><WatchRow key={d.symbol} d={d} c={watchContract(d)} row={report?.rows.find(r=>r.symbol===d.symbol)} source={report?.source}/>)}</div></section>}
 <MarketObservations rows={report?.rows??[]} decisions={decisions} now={now} source={report?.source}/>
 {context.feed==='CURRENT'&&waiting.length>0&&<details className="card"><summary className="cursor-pointer min-h-[44px] flex items-center text-sm font-semibold">Why {waiting.length} symbols are waiting</summary>{waiting.map(d=><WatchRow key={d.symbol} d={d} row={report?.rows.find(r=>r.symbol===d.symbol)} source={report?.source}/>)}</details>}

 </section>;
}
