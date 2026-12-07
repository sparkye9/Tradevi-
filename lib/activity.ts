// Research-only activity indicators from chain snapshots and completed equity bars.
export type ActivityLeg={strike:number;side:'call'|'put';expiration:string;volume:number|null;openInterest:number|null;bid:number|null;ask:number|null};
export type ActivitySummary={contracts:number;expirations:string[];callVolume:number|null;putVolume:number|null;putCallRatio:number|null;estimatedCallTurnover:number|null;estimatedPutTurnover:number|null;pricedContracts:number;volumeCoveredContracts:number;unusual:{strike:number;side:'call'|'put';expiration:string;volume:number;openInterest:number;ratio:number}[]};
const valid=(n:number|null):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
export function summarizeActivity(legs:ActivityLeg[]):ActivitySummary{
  const unique=Array.from(new Map(legs.map(l=>[l.expiration+':'+l.side+':'+l.strike,l] as [string,ActivityLeg])).values());
  const calls=unique.filter(l=>l.side==='call'),puts=unique.filter(l=>l.side==='put');
  const total=(ls:ActivityLeg[])=>ls.length&&ls.every(l=>valid(l.volume))?ls.reduce((s,l)=>s+l.volume!,0):null;
  const priced=(l:ActivityLeg)=>valid(l.volume)&&valid(l.bid)&&valid(l.ask)&&l.ask>0&&l.ask>=l.bid;
  const turnover=(ls:ActivityLeg[])=>ls.length&&ls.some(priced)?Math.round(ls.filter(priced).reduce((s,l)=>s+l.volume!*(l.bid!+l.ask!)/2*100,0)):null;
  const callVolume=total(calls),putVolume=total(puts);
  const unusual=unique.filter(l=>valid(l.volume)&&valid(l.openInterest)&&l.openInterest>=100&&l.volume>=100&&l.volume/l.openInterest>=2).map(l=>({strike:l.strike,side:l.side,expiration:l.expiration,volume:l.volume!,openInterest:l.openInterest!,ratio:l.volume!/l.openInterest!})).sort((a,b)=>b.ratio-a.ratio||b.volume-a.volume).slice(0,5);
  return {contracts:unique.length,expirations:Array.from(new Set(unique.map(l=>l.expiration))).sort(),callVolume,putVolume,putCallRatio:callVolume!==null&&callVolume>0&&putVolume!==null?putVolume/callVolume:null,estimatedCallTurnover:turnover(calls),estimatedPutTurnover:turnover(puts),pricedContracts:unique.filter(priced).length,volumeCoveredContracts:unique.filter(l=>valid(l.volume)).length,unusual};
}
export type TapeActivity={relativeVolume:number|null;recentDollarVolume:number;vwap:number|null;priceVsVwapPct:number|null};
export function tapeActivity(bars:{high:number;low:number;close:number;volume:number}[]):TapeActivity|null{
  if(bars.length<12||bars.some(b=>!Object.values(b).every(Number.isFinite)||b.volume<0||b.low<=0||b.high<b.low||b.close<b.low||b.close>b.high))return null;
  const recent=bars.slice(-5),baseline=bars.slice(0,-5);
  const sum=(ls:typeof bars)=>ls.reduce((s,b)=>s+b.volume,0);
  const base=sum(baseline)/baseline.length,volume=sum(bars);
  const typical=(b:typeof bars[number])=>(b.high+b.low+b.close)/3;
  const vwap=volume>0?bars.reduce((s,b)=>s+typical(b)*b.volume,0)/volume:null;
  return {relativeVolume:base>0?(sum(recent)/recent.length)/base:null,recentDollarVolume:Math.round(recent.reduce((s,b)=>s+typical(b)*b.volume,0)),vwap,priceVsVwapPct:vwap!==null&&vwap>0?(bars[bars.length-1].close/vwap-1)*100:null};
}
