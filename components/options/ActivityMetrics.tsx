import type { ActivitySummary, TapeActivity } from '@/lib/activity';
const n=(v:number|null|undefined,d=0)=>v==null?'—':v.toLocaleString('en-US',{maximumFractionDigits:d});
export function ActivityMetrics({activity:a}:{activity:ActivitySummary|null}){
  if(!a||!a.contracts)return <p className="text-xs text-gray-400">Chain activity unavailable.</p>;
  return <div className="space-y-3">
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
      <div><p className="label">Call volume</p><b>{n(a.callVolume)}</b></div><div><p className="label">Put volume</p><b>{n(a.putVolume)}</b></div><div><p className="label">Put / call ratio</p><b>{n(a.putCallRatio,2)}</b></div>
      <div><p className="label">Est. call turnover*</p><b>{a.estimatedCallTurnover===null?'—':'$'+n(a.estimatedCallTurnover)}</b></div><div><p className="label">Est. put turnover*</p><b>{a.estimatedPutTurnover===null?'—':'$'+n(a.estimatedPutTurnover)}</b></div><div><p className="label">Contracts sampled</p><b>{a.contracts}</b></div>
    </div>
    <p className="text-xs text-gray-400">Expirations: {a.expirations.join(', ')} · volume coverage {a.volumeCoveredContracts}/{a.contracts} · turnover coverage {a.pricedContracts}/{a.contracts}</p>
    <div className="space-y-1"><p className="label">Unusual contract activity · volume / OI ≥ 2×</p>{a.unusual.length?a.unusual.map(r=><div key={r.expiration+r.side+r.strike} className="flex flex-wrap justify-between gap-2 border-b border-tv-border py-1 text-xs"><span>{r.expiration} · ${r.strike} {r.side.toUpperCase()}</span><b>{n(r.ratio,2)}× · {n(r.volume)} vol / {n(r.openInterest)} OI</b></div>):<p className="text-xs text-gray-400">No contract met the sample threshold.</p>}</div>
    <p className="text-[11px] text-gray-400">*Approximate cumulative turnover at snapshot midpoint × volume × 100, for standard contracts; not executed premium or signed flow. Volume includes buys and sells. Open interest can lag. No sweeps, whale identity, dark pool trades or dealer positioning inferred.</p>
  </div>;
}
export function TapeMetrics({tape:t}:{tape:TapeActivity|null}){
  if(!t)return <p className="text-xs text-gray-400">Completed-bar activity unavailable.</p>;
  return <div className="space-y-2"><div className="grid grid-cols-3 gap-2 text-sm"><div><p className="label">5-bar rel. volume</p><b>{n(t.relativeVolume,2)}×</b></div><div><p className="label">5-bar est. turnover</p><b>${n(t.recentDollarVolume)}</b></div><div><p className="label">Price vs VWAP</p><b>{n(t.priceVsVwapPct,2)}%</b></div></div><p className="text-[11px] text-gray-400">Relative to earlier bars in the same session, not a time-of-day historical baseline. Dollar turnover uses typical candle prices, not individual block trades. No participant identity inferred.</p></div>;
}
