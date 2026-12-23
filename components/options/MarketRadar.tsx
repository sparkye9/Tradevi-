'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import type {RadarNews,radarPressure} from '@/lib/marketRadar';
import type {V4Read} from '@/lib/smartFlowV4';
type R={symbol:string;price:number|null;change:number|null;rvol:number|null;news:RadarNews|null;origin:string;quoteTime:string|null;fresh:boolean;pressure:ReturnType<typeof radarPressure>;flow:V4Read|null;detail:string|null};
type Report={asOf:string;session:string;discovered:number;eligible:number;rows:R[];coverage:string;privateNews?:'active'|'locked'|'invalid'|'setup';newsSetup?:string|null;sources:{finviz:{count:number;error:string|null}[];news:{provider?:string;count:number;error:string|null;failed?:number};quotesError:string|null}};
const fmt=(n:number|null|undefined,d=2)=>n==null||!Number.isFinite(n)?'—':n.toFixed(d);
const stamp=(s:string|null)=>s?new Date(s).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' ET':'Time unavailable';
export default function MarketRadar(){
 const [report,setReport]=useState<Report|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(true),[refresh,setRefresh]=useState(0),[now,setNow]=useState(0);
 const [access,setAccess]=useState(''),[inputAccess,setInputAccess]=useState('');
 const [mode,setMode]=useState<'ALL'|'NEWS'|'PRESSURE'>('ALL');
 useEffect(()=>{const c=new AbortController();const load=async()=>{setBusy(true);setError('');try{const r=await fetch('/api/market-radar',{cache:'no-store',signal:c.signal,headers:access?{'X-Moonshot-Access':access}:undefined});const j=await r.json();if(!r.ok||!Array.isArray(j.rows))throw Error(j.error??'Radar unavailable');if(!c.signal.aborted)setReport(j);}catch(e){if(!c.signal.aborted){setReport(null);setError(e instanceof Error?e.message:'Radar unavailable');}}finally{if(!c.signal.aborted)setBusy(false);}};void load();const t=setInterval(()=>void load(),60000);return()=>{c.abort();clearInterval(t);};},[refresh,access]);
 useEffect(()=>{setNow(Date.now());const t=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(t);},[]);
 const fresh=(r:R)=>r.fresh&&!!r.quoteTime&&now>=Date.parse(r.quoteTime)&&now-Date.parse(r.quoteTime)<=90000;
 const pressure=(r:R)=>fresh(r)&&r.pressure&&now-Date.parse(r.pressure.observedAt)<=90000?r.pressure:null;
 const rows=(report?.rows??[]).filter(r=>mode==='ALL'||(mode==='NEWS'?!!r.news:!!pressure(r)));
 return <section className="card min-w-0 space-y-4"><header className="flex flex-wrap gap-2 justify-between items-start"><div><h2 className="text-xl font-bold">Market Radar</h2><p className="text-sm text-gray-400">Discover names outside the usual watchlist. News, unusual volume and developing price pressure.</p></div><button className="btn min-h-[44px]" disabled={busy} onClick={()=>setRefresh(x=>x+1)}>{busy?'Scanning…':'Refresh'}</button></header>
 {error&&<p role="alert" className="text-amber-300 text-sm">{error}</p>}
 {report&&<p className="text-xs text-gray-400">{report.discovered} discovered · {report.eligible} passed initial screen · {report.session} · {stamp(report.asOf)}</p>}
 {report&&<div className="rounded-lg border border-tv-border p-3 space-y-2"><p className="text-sm font-semibold">{report.privateNews==='active'?'Finnhub unlocked':'News feed · '+(report.sources.news.provider??'Public ticker RSS')}</p><p className="text-xs text-gray-400">{report.privateNews==='setup'?(report.newsSetup??'Check Vercel configuration.')+' Public ticker RSS only.':report.privateNews==='invalid'?'Wrong access key. Public ticker RSS only.':report.privateNews==='active'?'Private Finnhub plus public ticker backup.':'Unlock Finnhub with your existing Moonshot access key.'}</p>{report.privateNews==='active'?<button className="btn" onClick={()=>{setReport(null);setAccess('');setInputAccess('')}}>Lock feed</button>:report.privateNews!=='setup'&&<form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();setReport(null);if(access===inputAccess)setRefresh(x=>x+1);else setAccess(inputAccess);setInputAccess('')}}><input className="input !w-auto flex-1 min-w-0" type="password" autoComplete="off" aria-label="Moonshot private access key" placeholder="Moonshot access key" required minLength={20} maxLength={512} value={inputAccess} onChange={e=>setInputAccess(e.target.value)}/><button className="btn" disabled={busy}>Unlock</button></form>}</div>}
 <div className="flex flex-wrap gap-2">{(['ALL','NEWS','PRESSURE'] as const).map(x=><button key={x} aria-pressed={mode===x} className={'btn min-h-[44px] '+(mode===x?'border-sky-400 text-sky-300':'')} onClick={()=>setMode(x)}>{x==='ALL'?'All discoveries':x==='NEWS'?'News catalysts':'Fresh pressure'}</button>)}</div>
 {!rows.length&&!busy&&!error&&<p className="text-sm text-gray-400">No matching observations from the available feeds. Check coverage below.</p>}
 <div className="grid gap-3 lg:grid-cols-2">{rows.map(r=>{const p=pressure(r),f=fresh(r)&&r.flow?.observedAt!=null&&now-r.flow.observedAt<=90000?r.flow:null;const plan=f?.plan;return <article key={r.symbol} className="rounded-xl border border-tv-border p-3 space-y-2 min-w-0">
 <div className="flex flex-wrap justify-between gap-2"><b className="text-xl">{r.symbol}</b><span className="font-mono">{r.price==null?'—':'$'+fmt(r.price)} · {fmt(r.change)}%</span></div>
 <p className="text-xs text-gray-400">{r.origin} · {fresh(r)?'Recent trade':'Research only / quote not fresh'} · {stamp(r.quoteTime)}</p>
 <p className="text-sm">Screener RVOL {fmt(r.rvol,1)}× {p?' · 5m volume '+fmt(p.volumeX,1)+'×':''}</p>
 <p className="text-sm">{p?'Candle pressure proxy '+(p.pressure>=0?'+':'')+fmt(p.pressure*100,0)+'% · '+(p.pressure>.2?'upward':p.pressure<-.2?'downward':'mixed'):'No fresh pressure estimate'}</p>
 {r.news&&<div className="border-t border-tv-border pt-2"><a href={r.news.url} target="_blank" rel="noopener noreferrer" className="text-sm text-sky-300 underline break-words">{r.news.title}</a><p className="text-xs text-gray-400">{r.news.source} · {stamp(r.news.publishedAt)} · relevance, not verified directional sentiment</p></div>}
 {plan&&f&&['PREPARE','TRIGGERED','MANAGE'].includes(f.status)&&<div className="text-xs space-y-1"><b>{f.status} · {plan.side} · research only</b><p>Trigger {fmt(plan.trigger)} · invalidation {fmt(plan.stop)} · target {fmt(plan.target)}</p></div>}
 <Link className="btn inline-flex min-h-[44px] items-center" href={'/options?symbol='+encodeURIComponent(r.symbol)}>Inspect option chain</Link>
 </article>;})}</div>
 {report&&<details className="text-xs text-gray-400"><summary className="cursor-pointer">Feed coverage &amp; limitations</summary><p className="mt-2">{report.coverage}</p>{report.sources.finviz.map((p,i)=><p key={i}>Finviz page {i+1}: {p.error??p.count+' rows'}</p>)}<p>News: {report.sources.news.error??report.sources.news.count+' ticker-linked headlines'} · {report.sources.news.failed??0} failed ticker requests</p>{report.sources.quotesError&&<p>{report.sources.quotesError}</p>}<p>Pressure is volume-weighted candle close location, not true bid/ask or auction imbalance. No automatic orders, verified attention metrics, or profitability claims.</p></details>}
 </section>;
}
