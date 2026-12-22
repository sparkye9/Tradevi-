import type { GexRead } from '@/lib/gexCallouts';
const dollars=(n:number)=>'$'+(n>=1e9?(n/1e9).toFixed(2)+'B':n>=1e6?(n/1e6).toFixed(2)+'M':(n/1e3).toFixed(1)+'K');
const price=(n:number|null)=>n===null?'—':n.toFixed(2);
export default function GexCallout({symbol,g}:{symbol:string;g:GexRead}){
  const ready=g.status==='CONFIRMED';
  const direction=g.side==='call'?'Upper strikes':g.side==='put'?'Lower strikes':'No dominance';
  const labels={imbalance:'Gamma imbalance',breakout:'Price break',volume:'Volume',target:'Target available',data:'Data verified'};
  const top=[...g.levels].filter(l=>l.call+l.put>0).sort((a,b)=>(b.call+b.put)-(a.call+a.put)).slice(0,12).sort((a,b)=>b.strike-a.strike);
  const max=Math.max(1,...top.flatMap(l=>[l.call,l.put]));
  return <article className="rounded-xl border border-tv-border p-3 space-y-3 min-w-0">
    <header className="flex flex-wrap items-center justify-between gap-2"><b>{symbol} · 0DTE</b><span className={'text-xs font-bold '+(ready?'text-emerald-300':'text-amber-300')}>{ready?'Price / volume filters aligned':g.status==='WATCH'?'Wait for confirmation':'Data unavailable'}</span></header>
    <div className="flex items-center justify-between gap-2"><strong className={g.side==='call'?'text-emerald-300':g.side==='put'?'text-rose-300':'text-gray-300'}>{direction} · gross gamma</strong><span className="text-xs text-gray-400">{new Date(g.asOf).toLocaleTimeString('en-US',{timeZone:'America/New_York'})} ET</span></div>
    {g.levels.length>0&&<><div className="grid grid-cols-2 gap-3 text-xs font-mono"><div>Confirm {g.side==='call'?'above':g.side==='put'?'below':'break'} <b className="block text-lg">{price(g.trigger)}</b></div><div>Scenario invalidated past <b className="block text-lg">{price(g.invalidation)}</b></div><div>Scenario · nearest <b className="block text-lg">{price(g.nearest)}</b></div><div>Scenario · strongest <b className="block text-lg text-tv-purple">{price(g.target)}</b></div></div>
    <div className="flex flex-wrap gap-2 text-[11px]">{Object.entries(g.checks).map(([k,v])=><span key={k} className={v?'text-emerald-300':'text-gray-400'}>{v?'✓':'○'} {labels[k as keyof typeof labels]}</span>)}</div>
    <p className="text-xs text-gray-400">Relative volume: {g.volumeRatio===null?'unavailable':g.volumeRatio.toFixed(2)+'×'} · Imbalance: {g.ratio===null?'unavailable':g.ratio.toFixed(2)+'×'}</p>
    <details><summary className="text-xs cursor-pointer">Gamma chart &amp; data details</summary><p className="text-xs text-gray-400 mt-2">Untouched calls {dollars(g.calls)} · puts {dollars(g.puts)} · {Math.round(g.coverage*100)}% side coverage · {g.expiration}. Faded bars are touched or ineligible. Gross gamma proxy, not signed dealer exposure or a directional forecast.</p><div className="space-y-1 mt-2">{top.map(l=><div key={l.strike} className="grid grid-cols-[1fr_60px_1fr] gap-1 items-center text-[10px] font-mono"><div title={dollars(l.call)} className="flex justify-end"><span className={'h-2 bg-emerald-500 '+(l.untouchedCall?'':'opacity-30')} style={{width:(l.call/max*100)+'%'}}/></div><span className="text-center">{price(l.strike)}</span><div title={dollars(l.put)}><div className={'h-2 bg-rose-500 '+(l.untouchedPut?'':'opacity-30')} style={{width:(l.put/max*100)+'%'}}/></div></div>)}</div></details></>}
    <p className="text-xs text-gray-400">{g.reason}</p>
  </article>;
}
