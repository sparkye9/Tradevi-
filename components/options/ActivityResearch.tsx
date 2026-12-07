'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import type { ActivitySummary } from '@/lib/activity';
import { ActivityMetrics } from './ActivityMetrics';
type Report={symbol:string;activity:ActivitySummary;source:string;retrievedAt:string;scope:string};
export default function ActivityResearch({long=false}:{long?:boolean}){
  const [symbol,setSymbol]=useState('SPY'),[report,setReport]=useState<Report|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const req=useRef<AbortController|null>(null);
  useEffect(()=>()=>req.current?.abort(),[]);
  const scan=useCallback(async()=>{
    req.current?.abort();const controller=new AbortController();req.current=controller;
    setLoading(true);setReport(null);setError('');
    try{const res=await fetch('/api/options/activity?symbol='+symbol+'&horizon='+(long?'long':'near'),{signal:controller.signal,cache:'no-store'});const data=await res.json();if(!res.ok)throw new Error(data.error??'Research feed unavailable.');if(!controller.signal.aborted)setReport(data);}
    catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Research unavailable.');}
    finally{if(!controller.signal.aborted)setLoading(false);}
  },[symbol,long]);
  useEffect(()=>{void scan();return()=>req.current?.abort();},[scan]);
  return <section className="card space-y-3"><div><h2 className="font-bold">{long?'Long-dated options activity':'Options activity radar'}</h2><p className="text-xs text-gray-400">No paid flow service. Inspect {long?'the first available expiration at least 60 days out':'the nearest available expiration'} for selected ticker.</p></div>
    <div className="flex items-center gap-2 flex-wrap"><select aria-label="Activity ticker" className="input w-28" value={symbol} onChange={e=>{req.current?.abort();setSymbol(e.target.value);setReport(null);setError('');setLoading(false);}}>{['SPY','QQQ','IWM','NVDA','TSLA','AMD','AAPL'].map(s=><option key={s}>{s}</option>)}</select><button className="btn btn-primary" onClick={()=>void scan()} disabled={loading}>{loading?'Scanning…':'Scan activity'}</button><a className="btn" href="https://www.cboe.com/markets/us/options/market-statistics/daily" target="_blank" rel="noreferrer">Cboe market stats ↗</a></div>
    {error&&<p role="alert" className="text-sm text-amber-300">{error}</p>}{report&&<><p className="text-xs text-gray-400">{report.symbol} · {report.source} · retrieved {new Date(report.retrievedAt).toLocaleString('en-US',{timeZone:'America/New_York'})} ET · {report.scope}</p><ActivityMetrics activity={report.activity}/></>}
    <p className="text-[11px] text-gray-400">A snapshot, not live signed flow or confirmed hedging. Refresh manually. Yahoo fallback may be delayed or unavailable.</p>
  </section>;
}
