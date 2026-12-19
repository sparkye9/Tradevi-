import { etWallClock, isEquityTradingDay, regularCloseMinutes } from './marketData/session';
import type { GammaLeg } from './intradayOptionResearch';

export type GexLeg = GammaLeg & { updatedAt?: string | null; multiplier?: number };
type Bar = { time:number; high:number; low:number; close:number };
type Level = { strike:number; call:number; put:number; untouchedCall:boolean; untouchedPut:boolean };
export type GexRead = {
  expiration:string; asOf:string; status:'UNAVAILABLE'|'WATCH'|'CONFIRMED'; reason:string;
  side:'call'|'put'|null; calls:number; puts:number; ratio:number|null; coverage:number;
  levels:Level[]; trigger:number|null; invalidation:number|null; nearest:number|null; target:number|null;
  volumeRatio:number|null; checks:{ imbalance:boolean; breakout:boolean; volume:boolean; target:boolean; data:boolean };
};
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
/** A gross OI-weighted gamma proxy, not signed dealer positioning. Touched strikes
 * remain in the map; only the experimental target selection excludes them.
 * Regular-session 0DTE only, using the first five completed minutes as opening range.
 */
export function gexRead(legs:GexLeg[],bars:Bar[],spot:number,now:Date,volumeRatio:number|null,chainComplete=true):GexRead {
  const {ymd,minutes}=etWallClock(now);
  const out:GexRead={expiration:ymd,asOf:now.toISOString(),status:'UNAVAILABLE',reason:'',side:null,calls:0,puts:0,ratio:null,coverage:0,levels:[],trigger:null,invalidation:null,nearest:null,target:null,volumeRatio:finite(volumeRatio)?volumeRatio:null,checks:{imbalance:false,breakout:false,volume:false,target:false,data:false}};
  const fail=(reason:string)=>({...out,reason});
  if(!finite(spot)||spot<=0||!isEquityTradingDay(ymd)||minutes<575||minutes>=regularCloseMinutes(ymd))return fail('Wait for a completed regular-session opening range and a live 0DTE chain.');
  const byMinute=new Map<number,Bar>();
  for(const b of bars){
    if(![b.time,b.high,b.low,b.close].every(finite)||b.low<=0||b.high<b.low||b.close<b.low||b.close>b.high||b.time*1000+60000>now.getTime())continue;
    const t=etWallClock(new Date(b.time*1000));
    if(t.ymd===ymd&&t.minutes>=570&&t.minutes<minutes)byMinute.set(t.minutes,b);
  }
  const session=Array.from(byMinute.entries()).sort((a,b)=>a[0]-b[0]);
  if(session.length!==minutes-570||session.some(([m],i)=>m!==570+i))return fail('Incomplete regular-session minute history: untouched strikes cannot be verified.');
  const opening=session.slice(0,5).map(x=>x[1]);
  const openingHigh=Math.max(...opening.map(b=>b.high)),openingLow=Math.min(...opening.map(b=>b.low));
  const high=Math.max(spot,...session.map(x=>x[1].high)),low=Math.min(spot,...session.map(x=>x[1].low));
  const all=Array.from(new Map(legs.filter(l=>l.expiration===ymd&&l.multiplier===100).map(l=>[l.side+':'+l.strike,l] as const)).values());
  if(!all.length)return fail('No standard same-day options chain available; no next-expiry substitution.');
  const valid=all.filter(l=>finite(l.strike)&&l.strike>0&&finite(l.gamma)&&l.gamma>=0&&finite(l.openInterest)&&l.openInterest>=0);
  const coverage=(s:'call'|'put')=>{const n=all.filter(l=>l.side===s).length;return n?valid.filter(l=>l.side===s).length/n:0;};
  out.coverage=Math.min(coverage('call'),coverage('put'));
  const map=new Map<number,Level>();
  for(const l of valid){
    const x=map.get(l.strike)??{strike:l.strike,call:0,put:0,untouchedCall:l.strike>high,untouchedPut:l.strike<low};
    x[l.side]+=l.gamma!*l.openInterest!*100*spot*spot*.01;map.set(l.strike,x);
  }
  out.levels=Array.from(map.values()).sort((a,b)=>b.strike-a.strike);
  const calls=out.levels.filter(l=>l.untouchedCall&&l.call>0),puts=out.levels.filter(l=>l.untouchedPut&&l.put>0);
  out.calls=calls.reduce((s,l)=>s+l.call,0);out.puts=puts.reduce((s,l)=>s+l.put,0);
  const smaller=Math.min(out.calls,out.puts),larger=Math.max(out.calls,out.puts);
  out.ratio=smaller>0?larger/smaller:null;
  out.checks.imbalance=out.ratio!==null&&out.ratio>=2;
  out.side=out.checks.imbalance?(out.calls>out.puts?'call':'put'):null;
  // Provider timestamps must have an explicit zone. Never interpret an ambiguous wall time as UTC.
  const fresh=valid.filter(l=>{
    if(!l.updatedAt||!/(Z|[+-]\d{2}:?\d{2})$/i.test(l.updatedAt))return false;
    const age=(now.getTime()-Date.parse(l.updatedAt))/1000;
    return finite(age)&&age>=-5&&age<=1800;
  });
  const freshCoverage=(s:'call'|'put')=>{const n=all.filter(l=>l.side===s).length;return n?fresh.filter(l=>l.side===s).length/n:0;};
  out.checks.data=chainComplete&&out.coverage>=.8&&Math.min(freshCoverage('call'),freshCoverage('put'))>=.8;
  out.checks.volume=out.volumeRatio!==null&&out.volumeRatio>=1.2;
  if(out.side){
    const side=out.side,up=side==='call',levels=up?calls:puts;
    out.trigger=up?openingHigh:openingLow;out.invalidation=out.trigger;
    out.target=[...levels].sort((a,b)=>b[side]-a[side]||Math.abs(a.strike-spot)-Math.abs(b.strike-spot))[0]?.strike??null;
    out.nearest=[...levels].sort((a,b)=>Math.abs(a.strike-spot)-Math.abs(b.strike-spot))[0]?.strike??null;
    out.checks.target=out.target!==null;
    const last=session[session.length-1][1];
    out.checks.breakout=session.length>5&&(up?last.close>openingHigh&&spot>openingHigh:last.close<openingLow&&spot<openingLow);
  }
  out.status=Object.values(out.checks).every(Boolean)?'CONFIRMED':'WATCH';
  out.reason=out.status==='CONFIRMED'?'All research filters aligned; levels are scenarios, not predicted fills.':!out.checks.data?'Chain coverage, Greek timestamps or completeness unverified; levels are indicative only.':!out.checks.imbalance?'Waiting for a measurable 2:1 untouched gamma imbalance on two nonzero sides.':!out.checks.breakout?'Waiting for price to close and hold beyond the opening range.':!out.checks.volume?'Waiting for at least 1.2× time-matched volume.':'No untouched target remaining.';
  return out;
}
