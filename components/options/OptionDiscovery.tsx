'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {affordableDiscovery,discoveryQuoteStatus,DISCOVERY_GROUPS,type DiscoveryReport} from '@/lib/optionDiscovery';
import {expiryLabel,type ExpiryMode} from '@/lib/optionPicks';
import {etWallClock} from '@/lib/marketData/session';

const money=(n:number)=>'$'+n.toFixed(2);
const time=(iso:string|null|undefined)=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Unavailable';
const shared=new Map<number,{at:number;request:Promise<DiscoveryReport>}>();
function read(group:number){
  const hit=shared.get(group);
  if(hit&&Date.now()-hit.at<60_000)return hit.request;
  const request=fetch('/api/options/discovery?group='+group,{cache:'no-store'}).then(async r=>{
    const data=await r.json();
    if(!r.ok)throw Error(data.error??'Discovery unavailable ('+r.status+')');
    if(!Array.isArray(data.rows))throw Error('Invalid discovery response');
    return data as DiscoveryReport;
  });
  shared.set(group,{at:Date.now(),request});
  request.catch(()=>{if(shared.get(group)?.request===request)shared.delete(group);});
  return request;
}
export default function OptionDiscovery({side,budget,mode,nowMs,auto}:{side:'call'|'put';budget:number;mode:ExpiryMode;nowMs:number;auto:boolean}){
  const [group,setGroup]=useState(0);
  const [reports,setReports]=useState<DiscoveryReport[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [showMore,setShowMore]=useState(false);
  useEffect(()=>{
    let cancelled=false;
    setLoading(true);setError('');
    read(group).then(data=>{
      if(!cancelled)setReports(old=>old.filter(r=>r.group!==group).concat(data));
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'Discovery unavailable');})
    .finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[group,retry]);
  useEffect(()=>{
    if(!auto||loading||group>=DISCOVERY_GROUPS.length-1)return;
    const timer=setTimeout(()=>setGroup(g=>Math.min(g+1,DISCOVERY_GROUPS.length-1)),45_000);
    return()=>clearTimeout(timer);
  },[auto,loading,group]);
  const now=new Date(nowMs||Date.now());
  const today=etWallClock(now).ymd;
  // No previous-day cached results masquerading as today's snapshots.
  const current=reports.filter(r=>etWallClock(new Date(r.fetchedAt)).ymd===today);
  const matches=affordableDiscovery(current,side,budget,mode,now);
  const firstBySymbol=matches.filter((m,i,list)=>list.findIndex(x=>x.underlying===m.underlying)===i);
  const visible=showMore?matches.slice(0,40):firstBySymbol.slice(0,12);
  const rows=current.flatMap(r=>r.rows);
  const scanned=rows.filter(r=>!r.error&&r.expirations.length>0&&r.failures.length<r.expirations.length);
  const total=DISCOVERY_GROUPS.reduce((n,g)=>n+g.length,0);
  const failures=rows.filter(r=>r.error||r.failures.length);
  return <section className="card space-y-3" aria-label="Broad contract discovery">
    <div className="flex flex-wrap justify-between gap-3 items-start">
      <div><h2 className="text-lg font-bold">Broad contract discovery · {side==='call'?'Calls':'Puts'}</h2>
        <p className="text-sm text-gray-300">Find affordable contracts before entry confirmation, even when stock option trading is closed. Last quotes are research only — not current buy prices or trade calls.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button disabled={loading||group>=DISCOVERY_GROUPS.length-1} className="btn" onClick={()=>setGroup(g=>g+1)}>Scan next group</button>
        <button disabled={loading} className="btn" onClick={()=>setRetry(r=>r+1)}>Refresh group</button>
        {group===DISCOVERY_GROUPS.length-1&&<button disabled={loading} className="btn" onClick={()=>setGroup(0)}>Start new sweep</button>}
      </div>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
      <div><p className="label">Universe sampled</p><b>{rows.length}/{total} symbols</b></div>
      <div><p className="label">Chains returned</p><b>{scanned.length}/{rows.length}</b></div>
      <div><p className="label">Budget matches</p><b>{matches.length}</b></div>
      <div><p className="label">Liquidity screen</p><b>{matches.filter(m=>m.risk.tier===1).length}</b></div>
    </div>
    <p className="text-xs text-gray-400">Group {group+1}/{DISCOVERY_GROUPS.length}: {DISCOVERY_GROUPS[group].join(', ')} · {loading?'Fetching chains…':'Two nearest listed expirations within 14 days per symbol.'} {auto&&group<DISCOVERY_GROUPS.length-1?'Next group in about 45 seconds.':''} Data source: Tradier.</p>
    {error&&<p role="alert" className="text-sm text-amber-300">{error}. Refresh this group or continue to the next.</p>}
    {failures.length>0&&<details className="text-xs text-amber-300"><summary>{failures.length} symbols had partial or failed chain requests</summary>{failures.map(r=><p key={r.symbol}>{r.symbol}: {r.error??r.failures.join('; ')}</p>)}</details>}
    {!visible.length&&!loading&&<p className="text-sm text-amber-300">No budget matches in the sampled chains for this expiration filter. {rows.length<total?'Scan more groups to widen coverage.':'Review the provider coverage and filter; no contract is invented.'}</p>}
    {visible.length>0&&<div className="overflow-x-auto"><table className="w-full text-left text-xs whitespace-nowrap">
      <thead className="text-gray-400"><tr><th className="p-2">Contract</th><th>Ask cost</th><th>Bid / ask</th><th>Δ</th><th>Volume / OI</th><th>Spread</th><th>Research status</th></tr></thead>
      <tbody>{visible.map(({underlying,c,risk,fetchedAt})=><tr key={c.symbol} className="border-t border-tv-border">
        <td className="p-2"><Link href={'/options?symbol='+underlying} className="font-bold text-sky-300 underline">{underlying} {money(c.strike)} {c.type}</Link><span className="block text-gray-400">{c.expiration} · {expiryLabel(today,c.expiration)}</span></td>
        <td className="font-semibold">{money(c.ask!*100)}</td><td>{money(c.bid!)} / {money(c.ask!)}</td><td>{c.delta?.toFixed(2)??'—'}</td>
        <td>{c.volume?.toLocaleString()??'—'} / {c.openInterest?.toLocaleString()??'—'}</td><td>{(risk.spread*100).toFixed(0)}%</td>
        <td className="py-2 pl-2"><span className={risk.tier===1?'text-emerald-300':'text-amber-300'}>{risk.label}</span><span className="block text-gray-400">{discoveryQuoteStatus(c,now)}</span><span className="block text-[10px] text-gray-400">Bid: {time(c.bidTime)} · Ask: {time(c.askTime)} ET</span><span className="block text-[10px] text-gray-400">Chain fetched {time(fetchedAt)} ET</span></td>
      </tr>)}</tbody>
    </table></div>}
    {matches.length>firstBySymbol.length&&<button className="text-xs underline text-sky-300" onClick={()=>setShowMore(v=>!v)}>{showMore?'One per symbol':'Show up to 40 ranked budget matches'}</button>}
    <details className="text-xs text-gray-400"><summary>Chain coverage and exclusions</summary><div className="mt-2 space-y-1">{rows.map(r=><p key={r.symbol}>{r.symbol}: {r.count} returned · {r.contracts.length} standard contracts with valid quote and ask ≤ $500 · expirations {r.expirations.join(', ')||'none'}</p>)}</div></details>
    <p className="text-xs text-gray-400">Ranked by liquidity risk, then absolute reported delta, spread and volume. Greeks may be delayed; cheap low-delta or wide-spread contracts can expire worthless. Budget uses ask × 100, not midpoint, before fees. No order is recommended or placed.</p>
  </section>;
}
