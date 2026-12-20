import type { V4Read } from '@/lib/smartFlowV4';

type Row = {symbol:string;fresh:boolean;price:number|null;smartFlowV4?:V4Read};
export default function SmartFlowV4Panel({rows,now,enabled,side}:{rows:Row[];now:number;enabled:boolean;side?:'call'|'put'}){
  const fresh=enabled?rows.filter(r=>r.fresh&&r.price!=null&&r.smartFlowV4?.observedAt!=null&&now>=r.smartFlowV4.observedAt&&now-r.smartFlowV4.observedAt<=90000):[];
  const plans=fresh.filter(r=>{
    const f=r.smartFlowV4!,p=f.plan;
    return p&&(!side||p.side===(side==='call'?'LONG':'SHORT'))&&['PREPARE','TRIGGERED','MANAGE','EXIT'].includes(f.status);
  });
  const fmt=(v:number|null|undefined)=>v==null?'—':v.toLocaleString('en-US',{maximumFractionDigits:4});
  return <section className="rounded-xl border border-tv-border p-4 space-y-3">
    <h2 className="font-semibold">Smart Flow v4 · early setups</h2>
    <p className="text-xs text-gray-400">Experimental underlying-price research. PREPARE is not an entry; triggered means a completed bar crossed the level. No contract picks or automatic orders.</p>
    {!plans.length&&<p className="text-sm text-gray-400">{fresh.length?'WAIT · no matching fresh setup':'WAIT · no fresh completed-bar research'}</p>}
    {plans.map(r=>{
      const f=r.smartFlowV4!,p=f.plan!,d=p.side==='LONG'?1:-1;
      const hit=r.price!=null&&(d*(r.price-p.stop)<=0||(p.target!=null&&d*(r.price-p.target)>=0));
      return <article key={r.symbol} className="border-t border-tv-border pt-3 space-y-2">
        <div className="flex flex-wrap justify-between gap-2"><b>{r.symbol} · {p.side}</b><span className="text-xs text-amber-300">{hit?'WAIT · level touched':f.status==='TRIGGERED'?'TRIGGERED · research':f.status}</span></div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">{[['Trigger',p.trigger],['Stop',p.stop],['Signal close',p.entry],['Target',p.target]].map(([k,v])=><div key={String(k)}><p className="text-xs text-gray-400">{k}</p><b>{fmt(typeof v==='number'?v:null)}</b></div>)}</div>
        <p className="text-xs text-gray-400">{p.kind} · {f.reason} · {f.volumeX==null?'price-only':fmt(f.volumeX)+'× median volume'} · 5m {f.bias>0?'bull':f.bias<0?'bear':'neutral'}</p>
      </article>
    })}
    {fresh.length>0&&<details><summary className="cursor-pointer text-xs text-gray-400">Floor, ceiling &amp; setup diagnostics ({fresh.length})</summary><div className="space-y-1 mt-2">{fresh.map(r=><p key={r.symbol} className="text-xs">{r.symbol} · floor {fmt(r.smartFlowV4!.floor)} · ceiling {fmt(r.smartFlowV4!.ceiling)} · {r.smartFlowV4!.reason}</p>)}</div></details>}
  </section>;
}
