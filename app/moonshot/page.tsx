'use client';
import {useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import type {MoonReport} from '@/app/api/moonshot/route';
import {catalystClass,moonContract,moonFresh} from '@/lib/moonshot';
import type {ExpiryMode} from '@/lib/optionPicks';
import OptionExitTargets from '@/components/options/OptionExitTargets';
type Mode=ExpiryMode|'weekly'|'monthly';
type Row=MoonReport['rows'][number];
const usd=(x:number|null|undefined)=>x==null||!Number.isFinite(x)?'—':'$'+x.toFixed(2);
const num=(x:number|null|undefined,d=1)=>x==null||!Number.isFinite(x)?'—':x.toFixed(d);
const et=(s:string|null)=>s&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'}):'No timestamp';
const chips=[25,35,50,100,250];
function Candidate({r,now,budget,mode}:{r:Row;now:Date;budget:number;mode:Mode}){
 const {quote:q,read:d}=r,ms=now.getTime(),p=d.plan;
 const age=q.quoteTime?ms-Date.parse(q.quoteTime):Infinity;
 const fresh=Number.isFinite(age)&&age>=-5000&&age<=60000;
 const current=fresh&&moonFresh(d,q,ms);
 const contract=current&&d.side?moonContract(r.contracts,d.side,q.price,now,budget,mode):null;
 const strong=!!contract&&current&&d.state==='TRIGGERED'&&d.score>=60;
 const watch=!!contract&&current&&d.state==='PRE-BREAKOUT';
 const side=d.side==='call'?'CALL':d.side==='put'?'PUT':'';
 const stage=!fresh||p&&!current?'WAIT · refresh':strong?'ALIGNED TRIGGER · '+side:watch?'PRE-BREAKOUT · '+side:d.state==='TRIGGERED'?'WATCH · trigger only':d.state+(d.side&&d.state!=='WAIT'?' · '+side:'');
 const tone=strong?(d.side==='call'?'text-emerald-300 border-emerald-500/50':'text-rose-300 border-rose-500/50'):watch?'text-sky-300 border-sky-500/40':'text-amber-200 border-tv-border';
 const cata=catalystClass(r.news,ms);
 return <article className={'card min-w-0 space-y-3 border '+tone}>
  <div className="flex items-start justify-between gap-3"><div><Link href={'/options?symbol='+q.symbol} className="text-2xl font-bold text-white">{q.symbol}</Link><p className="font-bold text-xs mt-1">{stage}</p></div><div className="text-right"><p className="font-mono text-xl text-white">{usd(q.price)}</p><p className={'text-xs '+((q.change??0)>=0?'text-emerald-300':'text-rose-300')}>{q.change==null?'—':num(q.change,2)+'%'} session</p></div></div>
  <div className="flex items-baseline justify-between gap-2"><p className="text-xs text-gray-400">Evidence score · snapshot</p><p className="font-mono text-2xl font-bold">{d.score}<span className="text-xs text-gray-400"> / 100</span></p></div>
  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden" aria-label={'Evidence score '+d.score+' out of 100'}><div className={'h-full rounded-full '+(strong?'bg-emerald-400':'bg-sky-500')} style={{width:d.score+'%'}}/></div>
  <p className="text-sm text-gray-200">{fresh?d.reason:'Underlying quote is stale; no current contract or entry is displayed.'}</p>
  <div className="grid grid-cols-2 gap-2 text-xs text-gray-400"><div>5m local volume<b className="block text-base text-white">{d.pressure?num(d.pressure.volumeX)+'×':'—'}</b></div><div>Candle pressure<b className="block text-base text-white">{d.pressure?num(d.pressure.pressure*100,0)+'%':'—'}</b></div></div>
  {r.news?<div className="rounded-lg border border-tv-border bg-black/20 p-3 space-y-1"><p className="text-xs text-gray-400">{cata?.category??'Headline'} · {r.news.source} · {et(r.news.publishedAt)} ET</p><a href={r.news.url} target="_blank" rel="noopener noreferrer" className="text-sm text-sky-300 underline break-words">{r.news.title}</a><p className="text-xs text-gray-400">Headline association only; catalyst direction and materiality unverified.</p></div>:<p className="text-xs text-gray-400">No verified recent headline in the connected feed.</p>}
  {p&&current&&<div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-gray-400">
    {([['Trigger',p.entry],['Invalidation',p.stop],['Target 1',p.target1],['Target 2',p.target2]] as const).map(([label,n])=><div key={label} className="rounded-lg bg-black/25 p-2"><p>{label}</p><b className={'font-mono block text-base '+(label==='Invalidation'?'text-rose-300':'text-white')}>{usd(n)}</b></div>)}</div>}
  {contract&&p?<div className="rounded-xl border border-tv-border bg-tv-bg/70 p-3 space-y-2 text-gray-200">
    <p className="text-xs">{strong?'Budget-qualified research trigger':'Contract watch · no entry instruction'}</p>
    <div className="flex gap-2 justify-between flex-wrap"><b>{usd(contract.strike)} {contract.type.toUpperCase()} · {contract.expiration}</b><b className="font-mono">{usd(contract.ask!*100)} / contract</b></div>
    <p className="text-xs text-gray-400">Bid {usd(contract.bid)} · ask {usd(contract.ask)} · delta {num(contract.delta,2)} · vol {contract.volume} · OI {contract.openInterest}</p>
    <p className="text-xs text-gray-400">Trigger and targets refer to the underlying. Quote is time-limited; Greeks are provider snapshots.</p>
    <details><summary className="cursor-pointer min-h-[44px] flex items-center text-sky-300 text-sm">Intraday modeled premium exits</summary><OptionExitTargets key={contract.symbol+p.observedAt} c={contract} spot={q.price} levels={{entry:p.entry,stop:p.stop,target1:p.target1,target2:p.target2}} nowMs={ms} confirmed={strong}/></details>
  </div>:<p className="text-xs text-gray-400">{!current?'No current entry plan.':r.chain.error??'No fresh liquid contract fits this budget / expiry and setup.'}</p>}
  <details className="border-t border-tv-border pt-2 text-xs text-gray-400"><summary className="cursor-pointer min-h-[40px] flex items-center text-gray-200">Evidence &amp; data details</summary>
    <div className="grid grid-cols-2 gap-1">{Object.entries(d.points).map(([k,v])=><p key={k}>{k}: {v}/{({catalyst:25,volume:20,structure:20,options:15,timing:10,market:10} as Record<string,number>)[k]}</p>)}</div>
    <p className="mt-2">Quote: {et(q.quoteTime)} ET · {r.origin}. Approximate day volume pace {num(r.pace)}× (linear elapsed time, not matched historical volume).</p>
    <p>Chain: {r.chain.count} standard contracts · {r.chain.expirations.join(', ')||'not sampled'} · {r.chain.failures} failed expirations.</p>
    <p>Unusual volume/OI: {r.unusual.count} strikes/contracts; {r.unusual.detail??'none measured'}; not signed buy flow.</p>
    {r.gamma.slice(0,2).map(g=><p key={g.expiration}>Gross gamma {g.expiration} · {Math.round(g.coverage*100)}% coverage · {g.levels.slice(0,3).map(l=>usd(l.strike)).join(', ')}. Direction unknown.</p>)}
    <p>Sector confirmation and exchange auction imbalance unavailable. Broad SPY comparison is only partial market context.</p>
  </details>
 </article>;
}
function ReferenceCandidate({r,now}:{r:Row;now:Date}){
 const q=r.quote,ref=r.reference!,headline=catalystClass(r.news,now.getTime())?r.news:null;
 return <article className="card min-w-0 space-y-3 border border-tv-border">
  <div className="flex justify-between gap-3"><div className="min-w-0"><Link href={'/options?symbol='+q.symbol} className="text-2xl font-bold text-white">{q.symbol}</Link><p className="text-xs text-gray-400 truncate">{q.name??q.symbol}</p></div><div className="text-right shrink-0"><p className="font-mono text-xl text-white">{usd(q.price)}</p><p className="text-xs text-gray-400">Last reported price</p></div></div>
  <div className="grid grid-cols-2 gap-2 rounded-lg bg-black/20 p-3 text-xs text-gray-400"><div>Reported volume / daily avg<b className="block text-lg font-mono text-white">{num(ref.volumeRatio,2)}×</b></div><div>Reported price change<b className={'block text-lg font-mono '+((q.change??0)>=0?'text-emerald-300':'text-rose-300')}>{q.change==null?'—':num(q.change,2)+'%'}</b></div></div>
  {headline?<div className="rounded-lg bg-black/20 p-3"><p className="text-xs text-gray-400">{headline.source} · {et(headline.publishedAt)} ET</p><a href={headline.url} target="_blank" rel="noopener noreferrer" className="text-sm text-sky-300 underline break-words">{headline.title}</a><p className="text-xs text-gray-400 mt-1">Headline association only; direction and materiality unverified.</p></div>:<p className="text-xs text-gray-400">No recent associated headline found.</p>}
  <p className="text-xs text-gray-400">Last trade: {et(q.quoteTime)} ET. Cumulative reported volume, not a time-adjusted relative-volume measure.</p>
  <p className="text-sm text-amber-200">{Math.abs(q.change??0)>12?'Already extended; no chase.':'Watch for fresh volume and structure before considering a setup.'}</p>
  <p className="text-xs text-gray-400">Reference only · no live trigger, option premium, or budget qualification.</p>
 </article>;
}
export default function MoonshotPage(){
 const [access,setAccess]=useState(''),[inputAccess,setInputAccess]=useState('');
 const [report,setReport]=useState<MoonReport|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[nowMs,setNow]=useState(Date.now()),[budget,setBudget]=useState('35'),[mode,setMode]=useState<Mode>('all'),[filter,setFilter]=useState('all'),[refresh,setRefresh]=useState(0);
 useEffect(()=>{try{const b=localStorage.getItem('tradevi.optionBudget');if(b&&Number(b)>0)setBudget(b)}catch{}},[]);
 const load=useCallback(async(signal:AbortSignal)=>{
   setLoading(true);
   try{const resp=await fetch('/api/moonshot',{cache:'no-store',signal,headers:access?{'X-Moonshot-Access':access}:undefined});const data=await resp.json();if(!resp.ok||!Array.isArray(data.rows))throw Error(data.error??'Invalid provider response');if(!signal.aborted){setReport(data);setError('');setNow(Date.now());}}
   catch(e){if(!signal.aborted){setReport(null);setError(e instanceof Error?e.message:'Scan failed')}}
   finally{if(!signal.aborted)setLoading(false)}
 },[access]);
 useEffect(()=>{const ctl=new AbortController();let busy=false;async function run(){if(busy)return;busy=true;try{await load(ctl.signal)}finally{busy=false}}void run();const poll=setInterval(()=>{if(document.visibilityState==='visible')void run()},60000);const clock=setInterval(()=>setNow(Date.now()),5000);return()=>{ctl.abort();clearInterval(poll);clearInterval(clock)}},[load,refresh]);
 const now=new Date(nowMs),amount=Number(budget)>0?Number(budget):0;
 const rows=(report?.rows??[]).filter(r=>!r.reference),references=(report?.rows??[]).filter(r=>!!r.reference);
 const sessionOpen=report?.session==='REGULAR';
 const qualified=rows.filter(r=>r.read.side&&moonFresh(r.read,r.quote,nowMs)&&moonContract(r.contracts,r.read.side,r.quote.price,now,amount,mode));
 const triggered=qualified.filter(r=>r.read.state==='TRIGGERED'&&r.read.score>=60);
 const filtered=rows.filter(r=>filter==='all'||filter==='early'&&['ACCUMULATING','PRE-BREAKOUT'].includes(r.read.state)||filter==='affordable'&&qualified.includes(r));
 return <section className="max-w-6xl space-y-4 min-w-0">
   <header className="flex items-start justify-between gap-3 flex-wrap"><div><h1 className="text-3xl sm:text-4xl font-black tracking-tight">Moonshot Radar</h1><p className="text-sm text-gray-400 mt-1">Discover developing moves before premiums expand.</p><Link href="/robinhood-overnight" className="inline-block mt-2 text-sm text-sky-300 underline">Robinhood overnight outlook →</Link></div><button type="button" className="btn min-h-[44px]" disabled={loading} onClick={()=>setRefresh(x=>x+1)}>{loading?'Scanning…':'Refresh scan'}</button></header>
   <section className="card space-y-3"><h2 className="text-xl font-bold">{loading&&!report?'Scanning market sample…':error?'Feed unavailable':report&&!sessionOpen?'Market research · options closed':references.length&&!rows.length?'Reference watchlist · no live triggers':triggered.length?triggered.length+' aligned trigger'+(triggered.length===1?'':'s'):qualified.length?qualified.length+' budget-qualified watch candidate'+(qualified.length===1?'':'s'):'WAIT · no budget-qualified trigger'}</h2><p className="text-sm text-gray-300">{error||report?.message||'Early setups are watch candidates until the trigger, volume, structure and contract filters align.'}</p>
    {report&&<><div className="grid grid-cols-2 sm:grid-cols-4 gap-3">{([['Directory',report.universe],['Quotes returned',report.received],['Eligible stocks',report.eligible],['Bar / chain checks',report.barChecks+' / '+report.chainChecks]] as const).map(([label,value])=><div key={label} className="rounded-lg bg-black/20 p-3"><p className="text-xs text-gray-400">{label}</p><b className="text-xl font-mono">{value}</b></div>)}</div><p className="text-xs text-gray-400">{report.directorySource} · {report.requested} requested in this rotation · {report.session} · {et(report.asOf)} ET</p></>}
   </section>
   {report?.directoryError&&<p className="card text-xs text-amber-300">{report.directoryError}. Using {report.directorySource}.</p>}
   {report&&<section className="card space-y-2"><div className="flex flex-wrap gap-2 justify-between items-center"><div><p className="font-bold text-sm">Private Finnhub news</p><p className="text-xs text-gray-400">{report.privateNews==='active'?report.siteProtected?'Connected · private site':'Unlocked for this visit · Finnhub selected':report.privateNews==='setup'?(report.newsSetup??'Check private news configuration in Vercel.')+' Enable Production and redeploy. Never enter your Finnhub API key here.':report.privateNews==='invalid'?'Access key invalid. Public backup news only.':'Unlock your private news feed with your Moonshot access key.'}</p></div>{!report.siteProtected&&report.privateNews==='active'&&<button className="btn" onClick={()=>{setReport(null);setInputAccess('');setAccess('')}}>Lock feed</button>}</div>
   {!report.siteProtected&&report.privateNews!=='active'&&report.privateNews!=='setup'&&<form className="flex gap-2 flex-wrap" onSubmit={e=>{e.preventDefault();setReport(null);if(access===inputAccess)setRefresh(x=>x+1);else setAccess(inputAccess);setInputAccess('')}}><input type="password" autoComplete="off" className="input !w-auto flex-1 min-w-0" aria-label="Moonshot private access key" value={inputAccess} onChange={e=>setInputAccess(e.target.value)} placeholder="Moonshot access key" required minLength={20} maxLength={512}/><button className="btn" disabled={loading}>Unlock</button></form>}
   {report.newsError?<p className="text-xs text-amber-300">{report.newsProvider??'News feed'}: {report.newsError}</p>:<p className="text-xs text-gray-400">{report.privateNews==='active'?'Finnhub market feed: '+report.newsCount+' recent ticker-associated headlines.':'Public ticker RSS backup · Finnhub is private.'}</p>}
   <p className="text-xs text-gray-400">Ticker-specific headlines: {report.fallbackNewsCount}; failed fallback requests: {report.fallbackNewsFailures}. Tiingo is reserved for BOATS overnight quotes.</p></section>}
   {!!report?.quoteFailures&&<p className="card text-xs text-amber-300">{report.quoteFailures} Tradier quote batches failed; coverage is partial.</p>}
   <section className="card space-y-3"><div className="flex flex-wrap items-end gap-3"><div><label htmlFor="moon-budget" className="label">Maximum cost per contract</label><div className="flex gap-1 flex-wrap mt-1">{chips.map(n=><button key={n} aria-pressed={Number(budget)===n} onClick={()=>setBudget(String(n))} className={'btn min-h-[44px] '+(Number(budget)===n?'border-sky-500 text-sky-300':'')}>{'$'+n}</button>)}<input id="moon-budget" className="input !w-24 min-h-[44px]" inputMode="decimal" value={budget} onChange={e=>setBudget(e.target.value.replace(/[^0-9.]/g,''))}/></div></div><label className="text-xs text-gray-400">Expiry<select value={mode} onChange={e=>setMode(e.target.value as Mode)} className="input block min-h-[44px]"><option value="all">All sampled</option><option value="0dte">0DTE</option><option value="1dte">1DTE</option><option value="weekly">2–14 DTE</option><option value="monthly">15–45 DTE</option></select></label></div>
   <div className="flex gap-2 flex-wrap">{([['all','All observations'],['early','Early setups'],['affordable','Budget-qualified']] as const).map(([v,t])=><button key={v} aria-pressed={filter===v} onClick={()=>setFilter(v)} className={'btn min-h-[40px] '+(filter===v?'border-sky-500 text-sky-300':'')}>{t}</button>)}</div><p className="text-xs text-gray-400">{report&&!sessionOpen?'Budget and expiry filters apply to fresh regular-session option quotes only. The watchlist below is not a contract recommendation.':'One option contract × 100 shares, before fees. Contract samples capped at $500. Existing strict 0DTE cutoff applies; no cheap illiquid substitutes.'}</p></section>
   {filtered.length?<><h2 className="text-lg font-bold">{sessionOpen?'Live stock observations':'Fresh stock-only observations'}</h2><div className="grid gap-3 lg:grid-cols-2">{filtered.map(r=><Candidate key={r.quote.symbol} r={r} now={now} budget={amount} mode={mode}/>)}</div></>:<div className="card text-sm text-gray-300">{error?'Scan unavailable: '+error:!report?'Scanning market sample…':!rows.length&&references.length?'No fresh stock setup was verified. Latest reference observations are shown below.':!sessionOpen&&filter==='affordable'?'Live contract qualification resumes during the regular session.':!rows.length?'Scan complete — no usable recent stock observations in this rotation.':filter==='all'?'No live observations.':filter==='early'?'No verified early setups in this rotation.':'No fresh setup and liquid contract match this budget / expiry.'}</div>}
   {references.length>0&&<section className="space-y-3"><div><h2 className="text-lg font-bold">{sessionOpen?'Reference observations':'Next-session research watchlist'}</h2><p className="text-sm text-gray-400">Ranked from recent reported stock volume and price activity, with associated news when available. These are not confirmed setups. All reference rows remain visible regardless of contract filters.</p></div><div className="grid gap-3 lg:grid-cols-2">{references.map(r=><ReferenceCandidate key={r.quote.symbol} r={r} now={now}/>)}</div></section>}
   <details className="card text-xs text-gray-400 space-y-2"><summary className="cursor-pointer font-semibold text-gray-200 min-h-[44px] flex items-center">Coverage and how conviction works</summary><p>Rotates up to 180 option-directory names plus up to 20 ticker-tagged headlines. Up to six stock observations are shown. Only fresh in-session stocks get intraday bar checks; up to four regular-session stocks get chains (up to four selected expirations). Reference-only rows never produce entries. This is not an exhaustive live sweep. Expirations are sampled, not all listed series.</p><p>Points are capped by observed data: catalyst 25, volume 20, structure 20, options liquidity/activity 15, timing 10, broader market 10. Unverified headlines, sector strength and auction imbalance do not receive full points. Candle pressure is estimated from OHLCV, not actual aggressive order flow. Score is not a win probability.</p><p>Current release uses minute-bar scenarios and conditional intraday option models; it does not predict multiday targets or provide validated option backtest returns. No executions. Options can lose the entire premium.</p></details>
 </section>;
}
