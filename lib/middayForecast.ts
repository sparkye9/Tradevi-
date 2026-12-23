import {etWallClock,etDaytimeMs,isEquityTradingDay,regularCloseMinutes} from './marketData/session';
export const SYMBOLS=['SPY','QQQ','IWM'] as const;
export const MODEL='midday-v1';
export const SIGNAL=690, DEADLINE=930;
export type Bar={time:number;open:number;high:number;low:number;close:number;volume:number};
export type Plan={side:'UP'|'DOWN';entry:number;target:number;stop:number;vwap:number;volumeRatio:number};
const round=(n:number)=>Math.round(n*100)/100;
export function sessionBars(bars:Bar[],date:string){
 const start=etDaytimeMs(date,570)/1000,end=etDaytimeMs(date,regularCloseMinutes(date))/1000;
 const map=new Map<number,Bar>();
 for(const b of bars)if(b.time>=start&&b.time<end&&b.time%300===0&&[b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)&&b.low>0&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close)&&b.volume>0)map.set(b.time,b);
 return Array.from(map.values()).sort((a,b)=>a.time-b.time);
}
export function complete(bars:Bar[],date:string,from:number,to:number){
 const start=etDaytimeMs(date,from)/1000,end=etDaytimeMs(date,to)/1000;
 const rows=bars.filter(b=>b.time>=start&&b.time<end);
 return rows.length===(to-from)/5&&rows.every((b,i)=>b.time===start+i*300)?rows:null;
}
export function forecast(bars:Bar[],date:string,asOf:number):{plan:Plan|null;reason:string}{
 if(!isEquityTradingDay(date)||regularCloseMinutes(date)!==960)return {plan:null,reason:'Full regular session required; early closes excluded.'};
 if(asOf<etDaytimeMs(date,SIGNAL))return {plan:null,reason:'Forecast opens at 11:30 AM ET.'};
 const morning=complete(sessionBars(bars,date),date,570,SIGNAL);
 if(!morning)return {plan:null,reason:'Missing completed 5-minute morning bars.'};
 const last=morning[23],price=last.close;
 const vwap=morning.reduce((s,b)=>s+(b.high+b.low+b.close)/3*b.volume,0)/morning.reduce((s,b)=>s+b.volume,0);
 const recent=morning.slice(-6),prior=morning.slice(-12,-6);
 const mean=(a:Bar[])=>a.reduce((s,b)=>s+b.volume,0)/a.length;
 const volumeRatio=mean(recent)/mean(prior);
 const range=Math.max(...morning.map(b=>b.high))-Math.min(...morning.map(b=>b.low));
 const momentum=price-morning[17].close;
 const side=price>vwap&&momentum>range*.12?'UP':price<vwap&&momentum< -range*.12?'DOWN':null;
 if(!side||volumeRatio<.8||range/price<.001)return {plan:null,reason:'VWAP, momentum, range or relative volume not aligned.'};
 const d=side==='UP'?1:-1,risk=Math.max(range*.25,price*.001);
 if(Math.abs(price-vwap)>range*.8)return {plan:null,reason:'Extended from VWAP; no chase.'};
 return {plan:{side,entry:round(price),target:round(price+d*risk*1.5),stop:round(price-d*risk),vwap:round(vwap),volumeRatio},reason:'11:30 completed-bar VWAP and momentum align.'};
}
export function evaluate(bars:Bar[],date:string,plan:Plan,asOf:number){
 const until=Math.min(DEADLINE,Math.floor(etWallClock(new Date(asOf)).minutes/5)*5);
 if(etWallClock(new Date(asOf)).ymd>date){return evaluate(bars,date,plan,etDaytimeMs(date,DEADLINE));}
 if(until<=SIGNAL)return 'PENDING' as const;
 const after=complete(sessionBars(bars,date),date,SIGNAL,until);
 if(!after)return 'MISSING' as const;
 for(const b of after){
  if(plan.side==='UP'?b.low<=plan.stop:b.high>=plan.stop)return 'STOP' as const;
  if(plan.side==='UP'?b.high>=plan.target:b.low<=plan.target)return 'TARGET' as const;
 }
 return until===DEADLINE?'TIMEOUT' as const:'PENDING' as const;
}
export function replay(bars:Bar[],today:string,side:Plan['side']|null){
 const dates=Array.from(new Set(bars.map(b=>etWallClock(new Date(b.time*1000)).ymd))).filter(d=>d<today&&isEquityTradingDay(d)&&regularCloseMinutes(d)===960).sort();
 let hits=0,stops=0,timeouts=0,skips=0,missing=0;
 for(const date of dates){
  const all=sessionBars(bars,date);
  if(!complete(all,date,570,DEADLINE)){missing++;continue;}
  const p=forecast(all,date,etDaytimeMs(date,SIGNAL)).plan;
  if(!p||side&&p.side!==side){skips++;continue;}
  const result=evaluate(all,date,p,etDaytimeMs(date,DEADLINE));
  if(result==='TARGET')hits++;else if(result==='STOP')stops++;else if(result==='TIMEOUT')timeouts++;else missing++;
 }
 const n=hits+stops+timeouts;
 return {n,hits,stops,timeouts,skips,missing,from:dates[0]??null,to:dates.at(-1)??null,rate:n>=20?hits/n:null,side};
}
