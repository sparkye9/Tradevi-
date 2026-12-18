'use client';
import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {ChevronDown, RefreshCw, ScanLine, ArrowRight} from 'lucide-react';
import {affordableDiscovery,discoveryQuoteStatus,DISCOVERY_GROUPS,type DiscoveryReport} from '@/lib/optionDiscovery';
import {expiryLabel,type ExpiryMode} from '@/lib/optionPicks';
import {etWallClock} from '@/lib/marketData/session';

const money=(n:number)=>'$'+n.toFixed(2);
const time=(iso:string|null|undefined)=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Unavailable';
const shared=new Map<string,{at:number;request:Promise<DiscoveryReport>}>();
const GROUP_REFRESH_MS=45_000;
function read(group:number,today:string){
  const key=today+':'+group;
  const hit=shared.get(key);
  if(hit&&Date.now()-hit.at<60_000)return hit.request;
  const request=fetch('/api/options/discovery?group='+group,{cache:'no-store'}).then(async r=>{
    const data=await r.json();
    if(!r.ok)throw Error(data.error??'Discovery unavailable ('+r.status+')');
    if(!Array.isArray(data.rows)||data.group!==group)throw Error('Invalid discovery response');
    return data as DiscoveryReport;
  });
  if(shared.size>18)shared.clear();
  shared.set(key,{at:Date.now(),request});
  request.catch(()=>{if(shared.get(key)?.request===request)shared.delete(key);});
  return request;
}
type Match=ReturnType<typeof affordableDiscovery>[number];

function ContractCard({match,today,now}:{match:Match;today:string;now:Date}){
  const {underlying,c,risk,fetchedAt}=match;
  const quoteStatus=discoveryQuoteStatus(c,now);
  return <article className="rounded-xl border border-tv-border bg-tv-bg/70 p-3 min-w-0 space-y-3">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <Link href={'/options?symbol='+encodeURIComponent(underlying)} className="text-base font-bold text-white hover:text-sky-300 focus-visible:underline break-words">{underlying} {money(c.strike)} <span className={c.type==='call'?'text-emerald-300':'text-rose-300'}>{c.type.toUpperCase()}</span></Link>
        <p className="text-xs text-gray-400 mt-1">{c.expiration} · {expiryLabel(today,c.expiration)}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="font-mono font-bold text-xl tabular-nums text-white">{money(c.ask!*100)}</p>
        <p className="text-[11px] text-gray-400">Last ask cost</p>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-y border-tv-border py-2.5">
      <div><p className="text-[11px] text-gray-400">Bid / ask</p><p className="text-sm font-mono tabular-nums">{money(c.bid!)} / {money(c.ask!)}</p></div>
      <div><p className="text-[11px] text-gray-400">Delta / spread</p><p className="text-sm font-mono tabular-nums">{c.delta?.toFixed(2)??'—'} / {(risk.spread*100).toFixed(0)}%</p></div>
      <div><p className="text-[11px] text-gray-400">Volume</p><p className="text-sm font-mono tabular-nums">{c.volume?.toLocaleString()??'—'}</p></div>
      <div><p className="text-[11px] text-gray-400">Open interest</p><p className="text-sm font-mono tabular-nums">{c.openInterest?.toLocaleString()??'—'}</p></div>
    </div>
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={'text-xs rounded-md px-2 py-1 font-semibold border '+(risk.tier===1?'text-emerald-300 bg-emerald-500/10 border-emerald-500/20':'text-amber-300 bg-amber-500/10 border-amber-500/20')}>{risk.label}</span>
      <span className="text-xs text-gray-400">{quoteStatus}</span>
    </div>
    <details className="text-xs text-gray-400">
      <summary className="cursor-pointer flex justify-between items-center min-h-[36px] gap-2 text-gray-300"><span>Quote timestamps (ET)</span><ChevronDown size={15} aria-hidden="true"/></summary>
      <div className="pt-1 space-y-1 leading-relaxed"><p>Bid: {time(c.bidTime)}</p><p>Ask: {time(c.askTime)}</p><p>Chain fetched: {time(fetchedAt)}</p></div>
    </details>
  </article>
}

export default function OptionDiscovery({side,budget,mode,nowMs,auto}:{side:'call'|'put';budget:number;mode:ExpiryMode;nowMs:number;auto:boolean}){
  const [group,setGroup]=useState(0);
  const [reports,setReports]=useState<DiscoveryReport[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [quality,setQuality]=useState<'screened'|'all'>('screened');
  const [showMore,setShowMore]=useState(false);
  const timestamp=nowMs||Date.now();
  const now=new Date(timestamp);
  const today=etWallClock(now).ymd;
  useEffect(()=>{
    let cancelled=false;
    setLoading(true);setError('');
    read(group,today).then(data=>{
      if(!cancelled)setReports(old=>old.filter(r=>r.group!==group).concat(data));
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'Discovery unavailable');})
    .finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[group,retry,today]);
  useEffect(()=>{
    if(!auto||loading)return;
    const timer=setTimeout(()=>setGroup(g=>(g+1)%DISCOVERY_GROUPS.length),GROUP_REFRESH_MS);
    return()=>clearTimeout(timer);
  },[auto,loading,group,retry]);
  useEffect(()=>{setShowMore(false);},[side,budget,mode,quality]);

  const current=useMemo(()=>reports.filter(r=>etWallClock(new Date(r.fetchedAt)).ymd===today),[reports,today]);
  const matches=useMemo(()=>affordableDiscovery(current,side,budget,mode,new Date(timestamp)),[current,side,budget,mode,timestamp]);
  const screened=matches.filter(m=>m.risk.tier===1);
  const ranked=quality==='screened'?screened:matches;
  const firstBySymbol=ranked.filter((m,i,list)=>list.findIndex(x=>x.underlying===m.underlying)===i);
  const visible=showMore?ranked.slice(0,40):firstBySymbol.slice(0,12);
  const rows=current.flatMap(r=>r.rows);
  const scanned=rows.filter(r=>!r.error&&r.expirations.length>0&&r.failures.length<r.expirations.length);
  const total=DISCOVERY_GROUPS.reduce((n,g)=>n+g.length,0);
  const failures=rows.filter(r=>r.error||r.failures.length);
  return <section className="card space-y-4 min-w-0" aria-label="Broad contract discovery">
    <div className="flex flex-wrap justify-between gap-3 items-start">
      <div className="min-w-0">
        <div className="flex items-center gap-2"><ScanLine size={19} className="text-tv-purple shrink-0" aria-hidden="true"/><h2 className="text-lg font-bold">Contract discovery · {side==='call'?'Calls':'Puts'}</h2></div>
        <p className="text-xs text-gray-400 mt-1">Affordable contracts before entry confirmation. Verify quotes at your broker.</p>
      </div>
      <div className="flex flex-wrap gap-2 w-full sm:w-auto">
        <button disabled={loading} className="btn min-h-[44px] flex-1 sm:flex-none" onClick={()=>setGroup(g=>(g+1)%DISCOVERY_GROUPS.length)}><ArrowRight size={15} aria-hidden="true"/>Next group</button>
        <button disabled={loading} className="btn min-h-[44px] flex-1 sm:flex-none" onClick={()=>setRetry(r=>r+1)}><RefreshCw size={15} aria-hidden="true" className={loading?'animate-spin':''}/>Refresh</button>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[['Coverage',rows.length+'/'+total],['Chains returned',scanned.length+'/'+rows.length],['Budget matches',matches.length.toLocaleString()],['Liquidity screened',screened.length.toLocaleString()]].map(([label,value],i)=><div key={label} className="rounded-lg border border-tv-border bg-tv-panel/60 px-3 py-2 min-w-0"><p className="text-[11px] text-gray-400 leading-tight">{label}</p><p className={'text-lg font-bold mt-1 tabular-nums '+(i===3?'text-emerald-300':'text-white')}>{value}</p></div>)}
    </div>
    <div className="space-y-1.5">
      <div className="h-1.5 rounded-full bg-tv-border overflow-hidden"><div className="h-full bg-tv-purple transition-all duration-300" style={{width:rows.length/total*100+'%'}}/></div>
      <div className="flex flex-wrap justify-between gap-1 text-xs text-gray-400"><span>Group {group+1}/{DISCOVERY_GROUPS.length} · {loading?'Scanning…':auto?'Auto sweep · 45s':'Paused'}</span><span>Tradier · 2 nearest expiries</span></div>
      <p className="text-xs break-words text-gray-400">{DISCOVERY_GROUPS[group].join(', ')}</p>
    </div>
    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Discovery quality">
      <button aria-pressed={quality==='screened'} onClick={()=>setQuality('screened')} className={'rounded-lg border min-h-[44px] px-2 py-2 text-xs font-semibold '+(quality==='screened'?'bg-emerald-500/10 text-emerald-300 border-emerald-500/35':'bg-tv-panel border-tv-border text-gray-300')}>Liquidity screened ({screened.length})</button>
      <button aria-pressed={quality==='all'} onClick={()=>setQuality('all')} className={'rounded-lg border min-h-[44px] px-2 py-2 text-xs font-semibold '+(quality==='all'?'bg-sky-500/10 text-sky-300 border-sky-500/35':'bg-tv-panel border-tv-border text-gray-300')}>All budget matches ({matches.length})</button>
    </div>
    {error&&<p role="alert" className="text-sm text-amber-300 break-words">{error}. Refresh this group or continue to the next.</p>}
    {failures.length>0&&<details className="text-xs text-amber-300"><summary className="cursor-pointer min-h-[36px]">{failures.length} symbols had partial or failed chain requests</summary>{failures.map(r=><p className="break-words" key={r.symbol}>{r.symbol}: {r.error??r.failures.join('; ')}</p>)}</details>}
    {!visible.length&&!loading&&<div className="rounded-xl border border-tv-border bg-tv-panel/40 p-3 space-y-2"><p className="text-sm text-gray-300">{quality==='screened'&&matches.length>0?'No liquidity-screened matches yet. Other budget matches include speculative or illiquid contracts.':'No budget matches in these sampled chains for the selected expiration.'}</p>
      {quality==='screened'&&matches.length>0&&<button className="btn min-h-[44px] w-full sm:w-auto" onClick={()=>setQuality('all')}>View all research matches</button>}
      {rows.length<total&&<p className="text-xs text-gray-400">More symbols will be scanned as the sweep progresses.</p>}
    </div>}
    {visible.length>0&&<div className="grid gap-3" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 17rem),1fr))'}}>{visible.map(match=><ContractCard key={match.c.symbol} match={match} today={today} now={now}/>)}</div>}
    {(ranked.length>visible.length||showMore)&&<button className="btn min-h-[44px] w-full sm:w-auto" onClick={()=>setShowMore(v=>!v)}>{showMore?'Show best per symbol':'Show up to 40 ranked matches'}</button>}
    <details className="text-xs text-gray-400"><summary className="cursor-pointer min-h-[36px]">Chain coverage and exclusions</summary><div className="mt-2 space-y-1 break-words">{rows.map(r=><p key={r.symbol}>{r.symbol}: {r.count} returned · {r.contracts.length} standard contracts with valid quote and ask ≤ $500 · expirations {r.expirations.join(', ')||'none'}</p>)}</div></details>
    <p className="text-xs text-gray-400 leading-relaxed">Research only. Last quotes require repricing. Greek values can be delayed; small premiums, low delta and wide spreads can still lose the entire premium. Ask × 100 excludes fees. No orders are placed.</p>
  </section>;
}
