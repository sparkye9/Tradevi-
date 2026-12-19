import type { GexRead } from '@/lib/gexCallouts';
const dollars=(n:number)=>'$'+(n>=1e9?(n/1e9).toFixed(2)+'B':n>=1e6?(n/1e6).toFixed(2)+'M':(n/1e3).toFixed(1)+'K');
const price=(n:number|null)=>n===null?'—':n.toFixed(2);
export default function GexCallout({symbol,g}:{symbol:string;g:GexRead}){
  const ready=g.status==='CONFIRMED';
  const top=[...g.levels].filter(l=>l.call+l.put>0).sort((a,b)=>(b.call+b.put)-(a.call+a.put)).slice(0,12).sort((a,b)=>b.strike-a.strike);
  const max=Math.max(1,...top.flatMap(l=>[l.call,l.put]));
  return <article className="rounded-xl border border-tv-border p-3 space-y-3 min-w-0">
    <header className="flex flex-wrap items-center justify-between gap-2"><b>{symbol} · 0DTE</b><span className={'text-xs font-bold '+(ready?'text-emerald-300':'text-amber-300')}>{ready?'CONFIRMED RESEARCH':g.status==='WATCH'?'WATCH / WAIT':'UNAVAILABLE'}</span></header>
    <div className="text-xs text-gray-400">{g.expiration} · {new Date(g.asOf).toLocaleTimeString('en-US',{timeZone:'America/New_York'})} ET · {Math.round(g.coverage*100)}% minimum side coverage</div>
    {g.levels.length>0&&<><div className="grid grid-cols-2 gap-2 text-sm"><div className="text-emerald-300">Untouched calls <b className="block text-lg">{dollars(g.calls)}</b></div><div className="text-rose-300">Untouched puts <b className="block text-lg">{dollars(g.puts)}</b></div></div>
    <p className="text-sm font-semibold">{g.side?g.side.toUpperCase()+' tilt':'No directional tilt'} · {g.ratio===null?'Ratio unavailable':g.ratio.toFixed(2)+'×'}</p>
    <div className="grid grid-cols-2 gap-2 text-xs font-mono"><div>Break / reclaim <b className="block text-lg">{price(g.trigger)}</b></div><div>Invalidation level <b className="block text-lg">{price(g.invalidation)}</b></div><div>Nearest untouched <b className="block text-lg">{price(g.nearest)}</b></div><div>Largest untouched <b className="block text-lg text-tv-purple">{price(g.target)}</b></div></div>
    <div className="flex flex-wrap gap-2 text-[11px]">{Object.entries(g.checks).map(([k,v])=><span key={k} className={v?'text-emerald-300':'text-gray-400'}>{v?'✓':'○'} {k}</span>)}</div>
    <p className="text-xs text-gray-400">Time-matched volume: {g.volumeRatio===null?'unavailable':g.volumeRatio.toFixed(2)+'×'}</p>
    <details><summary className="text-xs cursor-pointer">Top gross gamma strikes (including touched)</summary><div className="space-y-1 mt-2">{top.map(l=><div key={l.strike} className="grid grid-cols-[1fr_60px_1fr] gap-1 items-center text-[10px] font-mono"><div title={dollars(l.call)} className="flex justify-end"><span className={'h-2 bg-emerald-500 '+(l.untouchedCall?'':'opacity-30')} style={{width:(l.call/max*100)+'%'}}/></div><span className="text-center">{price(l.strike)}</span><div title={dollars(l.put)}><div className={'h-2 bg-rose-500 '+(l.untouchedPut?'':'opacity-30')} style={{width:(l.put/max*100)+'%'}}/></div></div>)}</div></details></>}
    <p className="text-xs text-gray-400">{g.reason}</p>
  </article>;
}
