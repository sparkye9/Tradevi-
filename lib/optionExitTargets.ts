/** Quote-derived conditional option premium targets. No orders, fill probabilities or assumed future prices. */
import {optionResearch} from './intradayOptionResearch';
import {equitySession,etDaytimeMs,regularCloseMinutes} from './marketData/session';
import type {TradierContract} from './tradier';
export type ExitLevels={entry:number;stop:number;target1:number;target2:number;exitBy?:string};
export type ExitHorizon=5|15|30;
export type ExitTick=.01|.05|.10;
export function optionExitTargets(c:TradierContract,spot:number,levels:ExitLevels,now:Date,minutes:ExitHorizon,tick:ExitTick=.01,fill?:number){
 const s=equitySession(now),sign=c.type==='call'?1:-1;
 if(![spot,levels.entry,levels.stop,levels.target1,levels.target2].every(Number.isFinite)||spot<=0||levels.stop<=0||levels.target1<=0||levels.target2<=0||sign*(levels.entry-levels.stop)<=0||sign*(levels.target1-levels.entry)<=0||sign*(levels.target2-levels.target1)<=0||sign*(spot-levels.stop)<=0)return null;
 if(s.session!=='REGULAR'||![5,15,30].includes(minutes)||![.01,.05,.10].includes(tick)||c.ask==null||!Number.isFinite(c.ask)||c.ask<=0)return null;
 const m=/^(\d{2}):(\d{2})/.exec(levels.exitBy??'');
 const close=regularCloseMinutes(s.todayEt);
 const deadline=Math.min(close-10,m?Number(m[1])*60+Number(m[2]):close-10);
 const deadlineMs=etDaytimeMs(s.todayEt,deadline);
 if(!Number.isFinite(deadlineMs)||now.getTime()+minutes*60000>deadlineMs)return null;
 const cost=fill===undefined?c.ask:fill;
 if(!Number.isFinite(cost)||cost<=0)return null;
 const cents=(x:number)=>Math.round(x*100)/100;
 const scenario=(target:number)=>optionResearch(c,spot,now,target)?.scenarios.find(x=>x.minutes===minutes&&x.label==='Underlying target + IV crush')??null;
 const target=(level:number)=>{
   if(sign*(level-spot)<=0)return null;
   const x=scenario(level);if(!x)return null;
   const limit=cents(Math.floor((x.exitBid+1e-9)/tick)*tick);
   if(limit<=0)return {level,limit:null,pnl:null,returnPct:null,profitable:false};
   const pnl=cents((limit-cost)*100-.10);
   return {level,limit,pnl,returnPct:cents(pnl/(cost*100+.10)*100),profitable:pnl>0};
 };
 const t1=target(levels.target1),t2=target(levels.target2),stop=scenario(levels.stop);
 if(!t1&&!t2)return null;
 return {t1,t2,stopBid:stop?.exitBid??null,stopPnl:stop?cents((stop.exitBid-cost)*100-.10):null,cost,minutes,tick,deadline:new Date(deadlineMs).toISOString(),asOf:now.toISOString(),maxPremiumLoss:cents(cost*100+.10)};
}

/** Arithmetic only: chosen gross profit goals from an actual paid premium.
 * Not a modeled future quote or a fill forecast. */
export function premiumGoals(fill:number,goal1:number,goal2:number,tick:ExitTick=.01,fees=.10){
 if(![fill,goal1,goal2,fees].every(Number.isFinite)||fill<=0||goal1<=0||goal2<goal1||fees<0||![.01,.05,.10].includes(tick))return null;
 const target=(goal:number)=>{
  const limit=Math.round(Math.ceil((fill*(1+goal/100)-1e-9)/tick)*tick*100)/100;
  return {goal,limit,net:Math.round(((limit-fill)*100-fees)*100)/100};
 };
 const t1=target(goal1),t2=target(goal2),cost=Math.round((fill*100+fees)*100)/100;
 return [t1.limit,t2.limit,t1.net,t2.net,cost].every(Number.isFinite)?{t1,t2,cost}:null;
}
