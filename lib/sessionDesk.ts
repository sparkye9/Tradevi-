/** Clock-bounded research profiles. Same causal plan engine and existing LIVE_PLAN;
 * historical validation of the broad engine does not validate the narrower clocks. */
import {etWallClock,isEquityTradingDay,regularCloseMinutes} from './marketData/session';
import {LIVE_PLAN,planTrades,sortTrades,type PlanBar,type PlannedTrade} from './tradePlan';
export const SETUP_WINDOWS={
 morning:{label:'10 AM setup',start:600,entryEnd:635,exit:645,range:'10:00–10:35 AM · exit 10:45 AM'},
 afternoon:{label:'2 PM setup',start:840,entryEnd:868,exit:878,range:'2:00–2:28 PM · exit 2:38 PM'},
 power:{label:'Power Hour',start:878,entryEnd:910,exit:920,range:'2:38–3:10 PM · exit 3:20 PM'},
} as const;
export type TimedDesk=keyof typeof SETUP_WINDOWS;
export type DeskWindow='auto'|'regular'|TimedDesk;
export function timedPhase(window:TimedDesk,now:Date):'closed'|'before'|'entry'|'manage'|'after'{
 const {ymd,minutes}=etWallClock(now),w=SETUP_WINDOWS[window];
 if(!isEquityTradingDay(ymd)||regularCloseMinutes(ymd)!==960||minutes<570||minutes>=960)return 'closed';
 return minutes<w.start?'before':minutes<w.entryEnd?'entry':minutes<w.exit?'manage':'after';
}
export function activeDeskWindow(now:Date):TimedDesk|'regular'{
 for(const w of ['morning','afternoon','power'] as const){
  const phase=timedPhase(w,now);
  if(phase==='entry'||phase==='manage'||w==='power'&&phase==='after')return w;
 }
 return 'regular';
}
export function timedPlans(bars:PlanBar[],window:TimedDesk):PlannedTrade[]{
 const w=SETUP_WINDOWS[window],o={...LIVE_PLAN,exitMinute:w.exit,earliestSetupMinute:w.start, maxBarsToEntry:window==='power'?8:12, preciseCloseClock:true};
 return sortTrades([...planTrades(bars,'call',o),...planTrades(bars,'put',o)]);
}
/** More precise than an intrabar wick touch. Use only the plan's actual,
 * recently completed entry minute or immediate follow-through. A closed
 * candle must hold the original trigger, align with the prior closed
 * 5-minute structure, and show ≥1.2x prior completed-minute median volume.
 * No missing/duplicate bars, future candles, or inferred trading direction. */
export function closedEntryEvidence(plan:PlannedTrade,bars:readonly PlanBar[]|undefined,now:Date){
 const event=plan.events.find(e=>e.type==='ENTRY'),ms=now.getTime(),entryAt=Date.parse(event?.at??''),d=plan.side==='call'?1:-1;
 if(!bars||!Number.isFinite(entryAt)||ms-entryAt<0||ms-entryAt>120000||!['ENTERED','T1 HIT'].includes(plan.status))return null;
 const sorted=bars.filter(b=>Number.isFinite(b.time)&&b.time*1000+60000<=ms).sort((a,b)=>a.time-b.time);
 if(sorted.some((b,i)=>i>0&&b.time===sorted[i-1].time))return null;
 let start=sorted.length-1;while(start>0&&sorted[start].time-sorted[start-1].time===60)start--;
 const usable=sorted.slice(Math.max(0,start));
 if(usable.length<25||usable.some((b,i)=>![b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||b.low<=0||b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||b.volume<0||i>0&&b.time-usable[i-1].time!==60))return null;
 const last=usable.at(-1)!;
 if(ms-(last.time+60)*1000>90000)return null;
 const entryIndex=usable.findIndex(b=>(b.time+60)*1000===entryAt);
 if(entryIndex<24)return null;
 for(let i=usable.length-1;i>=entryIndex;i--){
  const b=usable[i],closeAt=(b.time+60)*1000;
  if(closeAt-entryAt>120000||d*(b.close-plan.entry)<0||d*(b.close-plan.stop)<=0||d*(b.close-b.open)<=0)continue;
  const prior=usable.slice(i-20,i).map(x=>x.volume).sort((a,b)=>a-b),median=(prior[9]+prior[10])/2;
  if(!(median>0))continue;
  const volumeX=b.volume/median;
  if(volumeX<1.2)continue;
  const end=Math.floor(b.time/300)*300,prev=usable.filter(x=>x.time>=end-1200&&x.time<end-300),latest=usable.filter(x=>x.time>=end-300&&x.time<end);
  if(prev.length!==15||latest.length!==5||prev[0].time!==end-1200||latest[4].time!==end-60)continue;
  const midpoint=(Math.max(...prev.map(x=>x.high))+Math.min(...prev.map(x=>x.low)))/2;
  if(d*(latest[4].close-midpoint)<=0||d*(last.close-plan.entry)<0||d*(last.close-plan.stop)<=0)continue;
  return {at:new Date(closeAt).toISOString(),volumeX};
 }
 return null;
}
