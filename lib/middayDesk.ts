/** Frozen prospective 11:30 opening-range candidate; underlying research, not options execution. */
import {complete,sessionBars,SIGNAL,DEADLINE,type Bar,type Plan} from './middayForecast';
import {researchPlan,simulate,type Variant} from './directionResearch';
import {etDaytimeMs,etWallClock,isEquityTradingDay,regularCloseMinutes} from './marketData/session';
export const DESK_MODEL='opening-range-1130-atr1-v1';
export const DESK_CONFIG:Variant={id:'opening-range/690/930/atr/1',model:'opening-range',at:SIGNAL,until:DEADLINE,exit:'atr',reward:1};
export const SETTLE_MS=45000;
export function deskPlan(bars:Bar[],date:string,asOf:number){
 return researchPlan(DESK_CONFIG,date,bars,[],[],asOf);
}
/** Strict timestamps, numeric OHLCV; provider timestamps are interval starts. */
export function parseTimesales(payload:unknown,date:string):Bar[]{
 const raw=(payload as {series?:{data?:unknown}}|null)?.series?.data;
 const rows=Array.isArray(raw)?raw:raw?[raw]:[];
 const bars:Bar[]=[];
 for(const row of rows){
  if(!row||typeof row!=='object')continue;
  const r=row as Record<string,unknown>,ts=r.timestamp;
  if(typeof ts!=='number'||!Number.isFinite(ts))continue;
  const time=ts>=1e12?ts/1000:ts;
  const values=[r.open,r.high,r.low,r.close,r.volume];
  if(!values.every(v=>typeof v==='number'&&Number.isFinite(v)))continue;
  bars.push({time,open:r.open as number,high:r.high as number,low:r.low as number,close:r.close as number,volume:r.volume as number});
 }
 return sessionBars(bars,date);
}
export function closedBars(bars:Bar[],date:string,asOf:number){
 return sessionBars(bars,date).filter(b=>(b.time+300)*1000<=asOf);
}
export function lastEnd(bars:Bar[]){return bars.length?(bars[bars.length-1].time+300)*1000:null;}
export function track(bars:Bar[],date:string,p:Plan,asOf:number){
 const end=Math.min(DEADLINE,Math.floor(etWallClock(new Date(asOf)).minutes/5)*5);
 if(end<=SIGNAL)return 'PENDING' as const;
 const a=complete(closedBars(bars,date,asOf),date,SIGNAL,end);
 if(!a)return 'MISSING' as const;
 const d=p.side==='UP'?1:-1,entry=a[0].open+d*.01,risk=d*(entry-p.stop);
 if(risk<=0||d*(p.target-entry)<=0||Math.abs(entry-p.entry)>.25*Math.abs(p.entry-p.stop))return 'SKIPPED' as const;
 for(const b of a){
  if(d*(b.open-p.stop)<=0)return 'STOP' as const;
  if(d*(b.open-p.target)>=0)return 'TARGET' as const;
  if(p.side==='UP'?b.low<=p.stop:b.high>=p.stop)return 'STOP' as const;
  if(p.side==='UP'?b.high>=p.target:b.low<=p.target)return 'TARGET' as const;
 }
 return end===DEADLINE?'TIMEOUT' as const:'PENDING' as const;
}
export function deskSnapshot(bars:Bar[],date:string,now:number,asOf:number,source:'tradier'|'yahoo'|'unavailable'){
 const signalAt=etDaytimeMs(date,SIGNAL),deadlineAt=etDaytimeMs(date,DEADLINE);
 const a=closedBars(bars,date,asOf),lastBar=lastEnd(a);
 const fresh=source==='tradier'&&lastBar!==null&&now-lastBar<=6*60000&&lastBar<=now;
 const model=deskPlan(a,date,asOf),p=model.plan;
 const outcome=p?track(a,date,p,Math.min(asOf,deadlineAt)):null;
 let status:'WAIT'|'REVIEW'|'TRACKING'|'FINISHED'='WAIT',reason=model.reason;
 if(!isEquityTradingDay(date)||regularCloseMinutes(date)!==960)reason='Full regular session required; early closes excluded.';
 else if(now<signalAt+SETTLE_MS)reason='Waiting for the completed 11:25–11:30 ET candle.';
 else if(!p&&source==='unavailable')reason='Market bars unavailable — no forecast.';
 else if(!p)reason=asOf<signalAt?'Delayed data: waiting for the 11:30 snapshot.':model.reason==='No aligned setup'?'No opening-range breakout with VWAP and volume confirmation.':model.reason;
 else if(now>=deadlineAt||outcome==='TARGET'||outcome==='STOP'||outcome==='SKIPPED'||outcome==='TIMEOUT'){status='FINISHED';reason='Original snapshot only; entry window closed.';}
 else if(now<signalAt+5*60000&&fresh&&asOf>=signalAt){status='REVIEW';reason='Opening-range breakout, VWAP and volume agree. Verify current price and spread before acting.';}
 else {status='TRACKING';reason=source!=='tradier'||!fresh?'Delayed or stale data — original research snapshot only.':'Entry window closed; monitoring the original forecast only.';}
 return {plan:p,outcome,status,reason,lastBar:lastBar===null?null:new Date(lastBar).toISOString(),fresh,signalAt,deadlineAt};
}
export function deskHistory(bars:Bar[],today:string,side:Plan['side']|null){
 const dates=Array.from(new Set(bars.map(b=>etWallClock(new Date(b.time*1000)).ymd))).filter(d=>d<today&&isEquityTradingDay(d)&&regularCloseMinutes(d)===960).sort();
 let hits=0,stops=0,timeouts=0,wins=0,skips=0,missing=0,skippedFills=0,sumR=0,stressR=0,stressN=0;
 for(const date of dates){
  const a=sessionBars(bars,date);
  if(!complete(a,date,570,DEADLINE)){missing++;continue;}
  const p=deskPlan(a,date,etDaytimeMs(date,SIGNAL)).plan;
  if(!p||(side&&p.side!==side)){skips++;continue;}
  const t=simulate(DESK_CONFIG,date,a,p),stress=simulate(DESK_CONFIG,date,a,p,3);
  if(stress){stressN++;stressR+=stress.r;}
  if(!t){skippedFills++;continue;}
  hits+=Number(t.outcome==='target');stops+=Number(t.outcome==='stop');timeouts+=Number(t.outcome==='timeout');wins+=Number(t.win);sumR+=t.r;
 }
 const n=hits+stops+timeouts;
 return {n,hits,stops,timeouts,wins,skips,missing,skippedFills,sumR:Math.round(sumR*100)/100,stressR:Math.round(stressR*100)/100,stressN,from:dates[0]??null,to:dates.at(-1)??null,rate:n>=20?hits/n:null,side};
}
