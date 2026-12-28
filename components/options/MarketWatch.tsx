'use client';
import { useCallback,useEffect,useState } from 'react';
import Link from 'next/link';
import type { FinvizQuote,FinvizResult } from '@/lib/finviz';
import type { TradierQuotesResult } from '@/lib/tradier';
const symbols=['SPY','QQQ','IWM','XLF','NVDA','TSLA','AMD','AAPL','META','AMZN','MSFT','IBIT','MARA','RIOT','CLSK'];
type Row={symbol:string;price:number|null;change:number|null;rvol:number|null;source:string;at:string|null;timeKind:string};
const fmt=(n:number|null,d=2)=>n==null||!Number.isFinite(n)?'—':n.toFixed(d);
export default function MarketWatch({side}:{side?:'call'|'put'}){
  const [rows,setRows]=useState<Row[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const load=useCallback(async(signal:AbortSignal)=>{
    setLoading(true);
    const params=symbols.join(',');
    const read=async<T,>(url:string,ms:number):Promise<T|null>=>{
      if(signal.aborted)return null;
      const c=new AbortController(),abort=()=>c.abort();
      signal.addEventListener('abort',abort,{once:true});
      const timeout=setTimeout(abort,ms);
      try{const r=await fetch(url,{cache:'no-store',signal:c.signal});return r.ok?await r.json() as T:null;}
      catch{return null;}finally{clearTimeout(timeout);signal.removeEventListener('abort',abort);}
    };
    let t:TradierQuotesResult|null=null,f:FinvizResult<FinvizQuote>|null=null;
    let completed=0;
    const publish=()=>{
    if(signal.aborted)return;
    const list=symbols.map(symbol=>{
      const q=t?.quotes?.find(x=>x.symbol===symbol),s=f?.data?.find(x=>x.symbol===symbol);
      const tradier=q?.price!=null&&Number.isFinite(q.price);
      return {symbol,price:tradier?q!.price:s?.price??null,change:tradier?q!.changePercent:s?.changePercent??null,rvol:s?.rvol??null,source:tradier?'Tradier':s?.priceSource??f?.source??'Unavailable',at:tradier?q!.quoteTime:s?.quoteTime??null,timeKind:tradier?'Last trade':'Provider update'};
    });
    if(list.some(r=>r.price!=null)||completed===2)setRows(list);
    const hasPrices=list.some(r=>r.price!=null);
    if(completed===2){setError(!hasPrices?(t?.sourceError||f?.sourceError||'Market feeds unavailable or timed out.'):(!t?.quotes?.some(q=>q.price!=null)?'Tradier quotes unavailable; showing fallback observations, not live entry prices.':''));setLoading(false);}
    else if(hasPrices)setError('');
    };
    await Promise.all([
      read<TradierQuotesResult>('/api/tradier/quotes?symbols='+params,8000).then(v=>{t=v;completed++;publish();}),
      read<FinvizResult<FinvizQuote>>('/api/finviz/screener?tickers='+params,18000).then(v=>{f=v;completed++;publish();}),
    ]);
  },[]);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{const c=new AbortController();void load(c.signal);const timer=setInterval(()=>void load(c.signal),90_000);return()=>{c.abort();clearInterval(timer);};},[load,refresh]);
  const sorted=[...rows].sort((a,b)=>side==='put'?(a.change??Infinity)-(b.change??Infinity):side==='call'?(b.change??-Infinity)-(a.change??-Infinity):0);
  return <section className="card space-y-3 min-w-0"><div className="flex flex-wrap justify-between items-center gap-2"><div><h2 className="font-bold">Market watch · {side==='call'?'upside movers':side==='put'?'downside movers':'watchlist'}</h2><p className="text-xs text-gray-400">Original market feeds, independent of entry filters. Movers are observations, not trade signals.</p></div><button type="button" className="btn min-h-[44px]" disabled={loading} onClick={()=>setRefresh(x=>x+1)}>{loading?'Updating…':'Refresh prices'}</button></div>
    {error&&<p role="alert" className="text-sm text-amber-300">{error}</p>}
    <div className="grid gap-2 md:hidden">{sorted.map(r=><div key={r.symbol} className="rounded-lg border border-tv-border bg-tv-bg/50 px-3 py-2 space-y-1">
      <div className="flex items-center justify-between gap-2"><Link href={'/options?symbol='+r.symbol} className="font-bold text-sky-300 min-h-[44px] inline-flex items-center">{r.symbol}</Link><div className="text-right"><p className="font-mono font-semibold">{r.price==null?'—':'$'+fmt(r.price)}</p><p className={'text-xs '+(r.change==null?'text-gray-400':r.change>=0?'text-emerald-400':'text-rose-400')}>{r.change==null?'—':fmt(r.change)+'%'}</p></div></div>
      <div className="flex flex-wrap justify-between gap-1 text-xs text-gray-400"><span>RVOL {fmt(r.rvol,1)}</span><span>{r.source} · {r.at&&Number.isFinite(Date.parse(r.at))?new Date(r.at).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Time unavailable'} ET</span></div>
    </div>)}</div>
    <div className="hidden md:block overflow-x-auto"><table className="w-full text-xs text-left whitespace-nowrap"><thead className="text-gray-400"><tr><th className="p-2">Ticker</th><th>Price</th><th>Change</th><th>RVOL</th><th>Source / time (ET)</th><th>Research</th></tr></thead><tbody>{sorted.map(r=><tr key={r.symbol} className="border-t border-tv-border"><td className="p-2 font-bold">{r.symbol}</td><td>{r.price==null?'—':'$'+fmt(r.price)}</td><td className={r.change==null?'text-gray-400':r.change>=0?'text-emerald-400':'text-rose-400'}>{r.change==null?'—':fmt(r.change)+'%'}</td><td>{fmt(r.rvol,1)}</td><td className="py-2 pr-3"><span>{r.source}</span><span className="block text-[10px] text-gray-400">{r.at&&Number.isFinite(Date.parse(r.at))?r.timeKind+' '+new Date(r.at).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Timestamp unavailable'}</span></td><td><Link className="text-tv-purple underline" href={'/options?symbol='+r.symbol}>Chain</Link></td></tr>)}</tbody></table></div>
    <p className="text-[11px] text-gray-400">Finviz/Yahoo may be delayed; last trade can be from an earlier session. Screener update time is not a verified quote timestamp. No order eligibility is inferred.</p>
  </section>;
}

