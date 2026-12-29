import fs from 'node:fs';
import path from 'node:path';
import {timedPlans,closedEntryEvidence,SETUP_WINDOWS,type TimedDesk} from '../lib/sessionDesk';
import {etWallClock,isEquityTradingDay,regularCloseMinutes} from '../lib/marketData/session';
import type {PlanBar} from '../lib/tradePlan';
const dir=process.argv[2];if(!dir)throw Error('Pass a private directory of {symbol}.json arrays of 1m OHLCV (epoch seconds).');
const stats=Object.fromEntries((Object.keys(SETUP_WINDOWS) as TimedDesk[]).map(w=>[w,{sessions:0,setups:0,entries:0,heldVolumeConfirmations:0,completed:0,totalR:0,stops:0,targets:0,skipped:0}])) as Record<TimedDesk,{sessions:number;setups:number;entries:number;heldVolumeConfirmations:number;completed:number;totalR:number;stops:number;targets:number;skipped:number}>;
const dates=new Set<string>();let missing=0;
for(const file of fs.readdirSync(dir).filter(f=>f.endsWith('.json'))){
 const bars=JSON.parse(fs.readFileSync(path.join(dir,file),'utf8')) as PlanBar[];
 const byDay=new Map<string,PlanBar[]>();
 for(const b of bars){const {ymd,minutes}=etWallClock(new Date(b.time*1000));if(!isEquityTradingDay(ymd)||regularCloseMinutes(ymd)!==960||minutes<570||minutes>=960||b.time%60!==0)continue;const d=byDay.get(ymd)??[];d.push(b);byDay.set(ymd,d);}
 for(const [ymd,input] of Array.from(byDay)){
  const day=Array.from(new Map(input.map(b=>[b.time,b])).values()).sort((a,b)=>a.time-b.time);
  if(day.length!==390||day.some((b,i)=>i>0&&b.time-day[i-1].time!==60)){missing++;continue;}
  dates.add(ymd);
  for(const w of Object.keys(SETUP_WINDOWS) as TimedDesk[]){
   const s=stats[w];s.sessions++;
   const plans=timedPlans(day,w);s.setups+=plans.length;
   for(const p of plans){
    const entry=p.events.find(e=>e.type==='ENTRY');
    if(!entry){s.skipped++;continue;}
    s.entries++;
    const index=day.findIndex(b=>(b.time+60)*1000===Date.parse(entry.at));let confirmed=false;
    for(let i=index;i<Math.min(index+3,day.length);i++){
     const end=new Date((day[i].time+60)*1000+1000);
     // Use only the plan as it was seen at that moment, not later lifecycle.
     const observed=timedPlans(day.slice(0,i+1),w).find(x=>x.id===p.id);
     if(observed&&observed.status==='ENTERED'&&closedEntryEvidence(observed,day.slice(Math.max(0,i-119),i+1),end)){confirmed=true;break;}
    }
    if(confirmed)s.heldVolumeConfirmations++;
    if(p.resultR!=null){s.completed++;s.totalR+=p.resultR;s.stops+=Number(p.status==='STOPPED');s.targets+=Number(p.status==='TARGET HIT');}
   }
  }
 }
}
console.log(JSON.stringify({source:'user-supplied/public delayed 1m underlying bars only; no options or quote execution replay',dates:Array.from(dates).sort(),incompleteTickerSessions:missing,stats},null,2));
