'use client';
import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import type {BattleReport} from '@/app/api/options/battle-plan/route';
import type {ScanReport} from '@/app/api/options/callouts/route';
import {pivotState} from '@/lib/dailyBattlePlan';
import {viewGRStage} from '@/lib/grAlertView';
import {affordableDiscovery,discoveryQuoteStatus} from '@/lib/optionDiscovery';
import {optionResearch} from '@/lib/intradayOptionResearch';
import {etWallClock,equitySession,nextTradingDay} from '@/lib/marketData/session';
import {expiryLabel,type ExpiryMode} from '@/lib/optionPicks';
const symbols=['SPY','QQQ','IWM','XSP','NVDA','TSLA','XLF','AMD','AAPL','MARA','IBIT','BITO'];
const money=(v:number|null|undefined)=>v==null?'—':'$'+v.toFixed(2);
const time=(v:string|null|undefined)=>v?new Date(v).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' ET':'Unavailable';
const shared=new Map<string,{at:number;promise:Promise<BattleReport>}>();
function read(symbol:string,mode:ExpiryMode,day:string,force=false){
 const key=[symbol,mode,day].join(':'),hit=shared.get(key);
 if(!force&&hit&&Date.now()-hit.at<60000)return hit.promise;
 const promise=fetch('/api/options/battle-plan?'+new URLSearchParams({symbol,mode}),{cache:'no-store'}).then(async r=>{const x=await r.json();if(!r.ok||x.symbol!==symbol||x.mode!==mode||!Array.isArray(x.contracts))throw Error(x.error??'Battle plan unavailable');return x as BattleReport;});
 if(shared.size>40)shared.clear();shared.set(key,{at:Date.now(),promise});promise.catch(()=>{if(shared.get(key)?.promise===promise)shared.delete(key);});return promise;
}
export default function DailyBattlePlan({report,side,budget,mode,nowMs,auto}:{report:ScanReport|null;side:'call'|'put';budget:number;mode:ExpiryMode;nowMs:number;auto:boolean}){
 const [symbol,setSymbol]=useState('SPY'),[data,setData]=useState<BattleReport|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[refresh,setRefresh]=useState(0);
 const now=new Date(nowMs||Date.now()),s=equitySession(now),day=s.todayEt+':'+s.lastCompletedSession+':'+s.session;
 useEffect(()=>{let cancelled=false;const load=(force=false)=>{setLoading(true);setError('');read(symbol,mode,day,force).then(d=>{if(!cancelled)setData(d);}).catch(e=>{if(!cancelled)setError(String(e.message??e));}).finally(()=>{if(!cancelled)setLoading(false);});};load(refresh>0);const timer=auto?setInterval(()=>load(),90000):null;return()=>{cancelled=true;if(timer)clearInterval(timer);};},[symbol,mode,day,auto,refresh]);
 const planDate=s.tradingDay&&s.minutesEt<(s.closeMin??0)?s.todayEt:nextTradingDay(s.todayEt);
 const d=data?.symbol===symbol&&data.mode===mode&&data.referenceDate===s.lastCompletedSession&&data.planDate===planDate&&etWallClock(new Date(data.asOf)).ymd===s.todayEt?data:null;
 const levels=d?.levels,row=report?.rows.find(r=>r.symbol===symbol);
 const ts=now.getTime(),quoteAge=row?.quoteTime?ts-Date.parse(row.quoteTime):Infinity;
 const reportAge=report?ts-Date.parse(report.asOf):Infinity;
 const fresh=Boolean(report?.status==='LIVE'&&row?.fresh&&quoteAge>=-5000&&quoteAge<=(report.maxDataAgeSec??45)*1000&&reportAge>=-5000&&reportAge<=(report.refreshSec+60)*1000&&d?.planDate===s.todayEt);
 const state=levels?.support&&fresh?pivotState(row?.gr?.recent5m??[],levels.support.price,levels.zoneWidth,ts):'Waiting for live plan-session bars';
 const alerts=fresh?(row?.gr?.signals??[]).map(a=>({...a,stage:viewGRStage(a,row?.price??null,fresh,ts)})).filter(a=>a.side===side&&['READY','DEVELOPING','CONFIRMED'].includes(a.stage)):[];
 const matches=useMemo(()=>d?affordableDiscovery([{group:0,source:'Tradier',fetchedAt:d.asOf,rows:[{symbol:d.symbol,count:d.contracts.length,contracts:d.contracts,expirations:d.expiry?[d.expiry]:[],error:d.chainError,failures:[]}]}],side,budget,mode,new Date(ts)).filter(m=>m.c.ask!*100+.10<=budget+1e-8).slice(0,3):[],[d,side,budget,mode,ts]);
 const spotAge=d?.spotAt?ts-Date.parse(d.spotAt):Infinity;
 const move=d?.move&&s.session==='REGULAR'&&ts-Date.parse(d.move.asOf)>=-5000&&ts-Date.parse(d.move.asOf)<=60000&&spotAge>=-5000&&spotAge<=60000?d.move:null;
 const model=matches[0]&&d?.spot!=null&&spotAge>=-5000&&spotAge<=60000&&s.session==='REGULAR'?optionResearch(matches[0].c,d.spot,now,side==='call'?levels?.resistance?.price:levels?.lower[1]?.price):null;
 return <section aria-label="Daily Battle Plan" className="card min-w-0 space-y-3">
 <div className="flex flex-wrap justify-between gap-2"><div><h2 className="text-lg font-bold">Daily Battle Plan</h2><p className="text-xs text-gray-400">Higher-timeframe levels · conditional GR research, not a trade call.</p></div><button className="btn min-h-[44px]" disabled={loading} onClick={()=>setRefresh(v=>v+1)}>{loading?'Loading…':'Refresh plan'}</button></div>
 <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5" role="group" aria-label="Battle plan symbol">{symbols.map(x=><button key={x} aria-pressed={symbol===x} onClick={()=>setSymbol(x)} className={'min-h-[44px] rounded-lg border text-xs font-semibold '+(symbol===x?'border-sky-500 text-sky-300 bg-sky-500/10':'border-tv-border text-gray-300')}>{x}</button>)}</div>
 {error&&<p role="alert" className="text-xs text-amber-300 break-words">{error}</p>}
 {d&&<><p className="text-xs text-gray-400">Plan {d.planDate} · completed history through {d.referenceDate} · fetched {time(d.asOf)}. {d.quarterly?'Quarterly expiration session.':''}</p>
 {levels?<><div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{[['Daily bias',levels.trend],['Prior close',money(levels.reference)],['8 EMA',money(levels.ema8)],['21 EMA',money(levels.ema21)]].map(([label,value])=><div key={label} className="border border-tv-border rounded-lg p-2 min-w-0"><p className="text-[11px] text-gray-400">{label}</p><p className="font-bold text-sm break-words">{value}</p></div>)}</div>
 <div className="grid gap-2 sm:grid-cols-2"><div className="rounded-xl border border-tv-border p-3"><p className="text-xs text-gray-400">Above / resistance</p><p className="font-bold text-lg">{money(levels.resistance?.price)}</p><p className="text-xs text-gray-400">{levels.resistance?.label??'No verified level'}</p><p className="text-xs mt-2">Above pivot + confirmed bullish structure: watch next resistance.</p></div><div className="rounded-xl border border-tv-border p-3"><p className="text-xs text-gray-400">Decision pivot / support</p><p className="font-bold text-lg">{money(levels.support?.price)}</p><p className="text-xs text-gray-400">{levels.support?.label??'No verified level'} · zone ±{money(levels.zoneWidth)}</p><p className="text-xs mt-2">Below pivot + failed reclaim: watch lower support. {state}.</p></div></div>
 <div className="grid grid-cols-2 gap-2 text-xs"><div><p className="text-gray-400">Higher levels</p>{levels.upper.map(l=><p key={l.price}>{money(l.price)} · {l.label}</p>)}</div><div><p className="text-gray-400">Lower levels</p>{levels.lower.map(l=><p key={l.price}>{money(l.price)} · {l.label}</p>)}</div></div>
 <p className="text-xs text-gray-400">20-day average high-low range {money(levels.averageRange)} (historical, not implied). Completed 1h bars {levels.hourlyBars}; 4h blocks {levels.fourHourBars}. 4h blocks use the first four full cash-session hours; swing levels require two later completed bars.</p></>:<p className="text-xs text-amber-300">{d.levelError}</p>}
 <div className="rounded-lg border border-tv-border p-2 text-xs"><p className="font-semibold">Live GR alignment</p><p>{fresh?state:'No fresh same-session GR coverage for this symbol.'}</p>{alerts.map(a=><p key={a.id}>{a.stage} · {a.pattern} · trigger {money(a.entry)} · invalidation {money(a.stop)}{state==='Holding above'&&side==='call'||state==='Holding below'&&side==='put'?' · pivot aligned':''}</p>)}<p className="text-gray-400">Two contiguous completed 5m closes outside the pivot zone define a hold. This does not override GR confirmation.</p></div>
 <div className="rounded-lg border border-tv-border p-2 text-xs"><p className="font-semibold">Options-implied move proxy</p><p>{move?money(move.premium)+' ATM straddle midpoint · strike '+money(move.strike)+' · expires '+move.expiry:'Unavailable — requires fresh underlying and both ATM option quotes during regular hours.'}</p><p className="text-gray-400">Premium through listed expiration, not a guaranteed range or daily forecast. Underlying quote {money(d.spot)} · {time(d.spotAt)}</p></div>
 <div className="space-y-2"><h3 className="font-semibold text-sm">Budget watchlist · {side.toUpperCase()} · {d.expiry??'No expiry'}</h3><p className="text-xs text-gray-400">Selected expiration filter; nearest listed date in All mode. Ask ×100 + assumed $0.10 fees. Research only.</p>{d.chainError&&<p className="text-xs text-amber-300 break-words">{d.chainError}</p>}{!matches.length&&<p className="text-xs text-gray-400">No budget matches for this symbol and expiration.</p>}{matches.map(m=><div key={m.c.symbol} className="rounded-lg border border-tv-border p-2 text-xs"><div className="flex flex-wrap justify-between gap-1"><b>{money(m.c.strike)} {side.toUpperCase()} · {expiryLabel(s.todayEt,m.c.expiration)}</b><b>{money(m.c.ask!*100+.10)}</b></div><p>Bid / ask {money(m.c.bid)} / {money(m.c.ask)} · Δ {m.c.delta?.toFixed(2)??'—'} · Vol {m.c.volume??'—'} · OI {m.c.openInterest??'—'}</p><p className="text-gray-400">{m.risk.label} · {discoveryQuoteStatus(m.c,now)}</p></div>)}
 {model&&<details className="text-xs"><summary className="min-h-[44px] cursor-pointer">First contract: 15-minute premium scenarios</summary>{model.scenarios.filter(x=>x.minutes===15).map(x=><p key={x.label}>{x.label}: {money(x.exitBid)} estimated bid · {money(x.pnlUsd)} P/L</p>)}<p className="text-gray-400">Model only; not executable quotes.</p></details>}
 <Link className="btn min-h-[44px] w-full sm:w-auto" href={'/options?symbol='+symbol}>Inspect full chain</Link></div></>}
 <p className="text-[11px] text-gray-400">Daily and higher-timeframe history: Yahoo delayed. Options: Tradier snapshots. No automatic orders, no validated profitability, and missing data is not a signal.</p>
 </section>;
}
