'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import type {MiddayReport} from '@/app/api/midday-forecast/route';
import {SYMBOLS} from '@/lib/middayForecast';
import {MIDDAY_VALIDATION,signedR,middayEvidence} from '@/lib/middayValidation';
const money=(n:number|undefined)=>n==null?'—':'$'+n.toFixed(2);
const et=(s:string|null|undefined)=>s?new Date(s).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'Unavailable';
const outcomeLabel:Record<string,string>={PENDING:'Target not yet confirmed',TARGET:'Target reached',STOP:'Invalidation reached',TIMEOUT:'Deadline reached',MISSING:'Incomplete tracking data',SKIPPED:'Entry moved too far — skipped'};
export default function Midday(){
 const [symbol,setSymbol]=useState<typeof SYMBOLS[number]>('SPY'),[report,setReport]=useState<MiddayReport|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(true),[refresh,setRefresh]=useState(0),[now,setNow]=useState(Date.now());
 useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(id)},[]);
 useEffect(()=>{const ctl=new AbortController();let running=false;setReport(null);setError('');async function load(){if(running)return;running=true;setBusy(true);try{const res=await fetch('/api/midday-forecast?history=0&symbol='+symbol,{signal:ctl.signal,cache:'no-store'});const j=await res.json();if(!res.ok)throw Error(j.error??'Feed unavailable');if(!ctl.signal.aborted){setReport(j);setError('')}}catch(e){if(!ctl.signal.aborted){setReport(null);setError(e instanceof Error?e.message:'Feed unavailable')}}finally{running=false;if(!ctl.signal.aborted)setBusy(false)}}void load();const timer=setInterval(()=>{if(document.visibilityState==='visible')void load()},30000);return()=>{ctl.abort();clearInterval(timer)}},[symbol,refresh]);
 const r=report?.symbol===symbol?report:null,p=r?.plan,v=MIDDAY_VALIDATION.results[symbol];
 const band=p?{low:Math.ceil((p.entry-Math.abs(p.entry-p.stop)*.25)*100)/100,high:Math.floor((p.entry+Math.abs(p.entry-p.stop)*.25)*100)/100}:null;
 const evidence=middayEvidence(symbol),restricted=evidence.restricted;
 const review=!restricted&&r?.status==='REVIEW'&&now<r.signalAt+5*60000&&r.lastBar!==null&&now-Date.parse(r.lastBar)<=6*60000;
 const state=restricted?'RESEARCH ONLY':review?'REVIEW SETUP':r?.status==='FINISHED'?'FINISHED':p?'TRACK ONLY':'WAIT';
 const direction=p?(p.side==='UP'?'CALL BIAS':'PUT BIAS'):'NO SETUP';
 return <section className="max-w-4xl space-y-4"><header className="flex items-start justify-between gap-3 flex-wrap"><div><h1 className="text-3xl font-black">11:30 Direction Desk</h1><p className="text-sm text-gray-400">11:30 AM ET snapshot · 3:30 PM ET deadline</p></div><button className="btn" disabled={busy} onClick={()=>setRefresh(x=>x+1)}>{busy?'Checking…':'Refresh'}</button></header>
 <div className="flex flex-wrap gap-2">{SYMBOLS.map(s=><button key={s} className={'btn min-h-[44px] '+(s===symbol?'border-sky-500 text-sky-300':'')} aria-pressed={s===symbol} onClick={()=>setSymbol(s)}>{s}{middayEvidence(s).restricted?' · research':''}</button>)}</div>
 <div className="card space-y-4"><div className="flex justify-between flex-wrap gap-2"><b>{symbol} · {r?.date??'Today'}</b><span className={'text-xs font-bold '+(review?'text-sky-300':'text-amber-300')}>{state} · experimental</span></div>
 <div><p className={'text-3xl sm:text-4xl font-black '+(restricted?'text-amber-300':p?(p.side==='UP'?'text-emerald-300':'text-rose-300'):'text-amber-300')}>{restricted?'NO ENTRY RECOMMENDATION':direction}</p><p className="mt-1 text-sm text-gray-300">{error||(restricted?evidence.reason:undefined)||(r?.status==='REVIEW'&&!review?'Entry window closed or data stale — original snapshot only.':r?.reason)||'Checking completed bars…'}</p></div>
 {!restricted&&<div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{[['11:30 reference',money(p?.entry)],['Underlying target',money(p?.target)],['Invalidation',money(p?.stop)]].map(([label,value])=><div key={label} className="rounded-xl border border-tv-border bg-black/20 p-4 min-w-0"><p className="text-xs text-gray-400">{label}</p><p className="text-lg sm:text-2xl font-bold mt-1 break-words">{value}</p></div>)}</div>}
 {!restricted&&p&&band&&<p className="text-sm text-gray-300">Modeled entry band: <b>{money(band.low)}–{money(band.high)}</b> · beyond this range the replay skips the fill.</p>}
 {p&&<p className="text-sm font-semibold">{restricted?'Research replay outcome':'Observed outcome'}: {outcomeLabel[r?.outcome??'PENDING']??'Unknown'}</p>}
 {r&&<p className="text-xs text-gray-400">{r.source} · latest completed bar: {et(r.lastBar)}. {r.feed==='yahoo'?'Delayed, not an entry signal.':r.feed==='tradier'&&!r.fresh?'Not currently fresh.':''} Price levels refer to the underlying, not option premium.</p>}</div>
 <div className="card space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold">Historical evidence · Tradier</h2><span className="text-xs text-gray-400">Through Dec 22, 2026</span></div>
 <p className="text-lg font-bold">{v.hits} / {v.trades} target hits · <span className={v.sumR<0?'text-rose-300':'text-emerald-300'}>{signedR(v.sumR)}</span></p>
 <p className="text-sm text-gray-300">{MIDDAY_VALIDATION.days} complete sessions · {v.stops} stopped · {v.timeouts} timed out · 3× costs: {signedR(v.stress3)}</p>
 <p className="text-sm">11:31 simulated entry: <b>{v.lateHits}/{v.lateTrades}</b> target hits · {signedR(v.lateR)} ({MIDDAY_VALIDATION.oneMinuteDays} complete one-minute sessions).</p>
 <p className="text-sm text-amber-300">{v.sumR<0||v.lateR<0?'Negative result in this test — weak historical evidence.':'Too few trades for a reliable future hit-rate estimate.'}</p>
 <p className="text-xs text-gray-400">Frozen Nov 14–Dec 22 test, both directions, not automatically refreshed. Full Tradier coverage replaces the incomplete Yahoo sample in this display. Model costs and gap-aware fills; no options premiums or guaranteed future return.</p></div>
 <Link href="/calls" className="btn inline-block">Existing option scanner</Link>
 <details className="card text-xs text-gray-400"><summary className="cursor-pointer">How this model works</summary><p className="mt-2">Frozen opening-range candidate: 9:30–10:00 range, breakout beyond that range by 11:30, VWAP alignment, relative volume and anti-chase filter. Stop distance is greater of twice recent 5-minute ATR or 0.07% of price; target equals one risk unit. Only completed bars; fresh Tradier data may be reviewed from 11:30:45 to 11:35. No late entry calls, no GEX/news or true order imbalance in this experimental model, no automated order. Verify price and contract quotes independently. Early closes excluded.</p></details></section>
}
