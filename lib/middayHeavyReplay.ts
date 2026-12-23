/** Isolated, read-only research. Production desk is unchanged. No raw bars in response. */
import {deskPlan,DESK_CONFIG,deskSnapshot,SETTLE_MS} from './middayDesk';
import {sessionBars,complete,SIGNAL,DEADLINE,type Bar,type Plan} from './middayForecast';
import {researchPlan,VARIANTS,simulate,type Trade} from './directionResearch';
import {etDaytimeMs,isEquityTradingDay,regularCloseMinutes,etWallClock} from './marketData/session';
const round=(x:number)=>Math.round(x*100)/100;
export function dateShift(date:string,n:number){return new Date(Date.parse(date+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);}
export function expectedDates(today:string,calendarDays:number){return Array.from({length:calendarDays},(_,i)=>dateShift(today,i-calendarDays)).filter(d=>isEquityTradingDay(d)&&regularCloseMinutes(d)===960);}
export function parseHistory(payload:unknown,interval:1|5):Bar[]{
 const raw=(payload as {series?:{data?:unknown}}|null)?.series?.data;
 const rows=Array.isArray(raw)?raw:raw?[raw]:[];
 const map=new Map<number,Bar>();
 for(const row of rows){
  if(!row||typeof row!=='object')continue;
  const r=row as Record<string,unknown>;
  if(typeof r.timestamp!=='number'||!Number.isFinite(r.timestamp))continue;
  const time=r.timestamp>=1e12?r.timestamp/1000:r.timestamp;
  if(time%(interval*60)!==0)continue;
  const x=[r.open,r.high,r.low,r.close,r.volume];
  if(!x.every(v=>typeof v==='number'&&Number.isFinite(v)))continue;
  const [open,high,low,close,volume]=x as number[];
  if(low<=0||low>Math.min(open,close)||high<Math.max(open,close)||volume<=0)continue;
  map.set(time,{time,open,high,low,close,volume});
 }
 return Array.from(map.values()).sort((a,b)=>a.time-b.time);
}
export function exact(bars:Bar[],date:string,from:number,to:number,interval:1|5){
 const start=etDaytimeMs(date,from)/1000,end=etDaytimeMs(date,to)/1000;
 const a=bars.filter(b=>b.time>=start&&b.time<end);
 return a.length===(to-from)/interval&&a.every((b,i)=>b.time===start+i*interval*60)?a:null;
}
function hit(b:Bar,p:Plan){
 return p.side==='UP'?b.low<=p.stop||b.high>=p.target:b.high>=p.stop||b.low<=p.target;
}
/** Model built from 5m bars; simulated fill on 1m open after a realistic review delay.
 * No fill if target/stop was already touched before the entry or price moved >25% of risk.
 */
export function delayedTrade(bars:Bar[],date:string,p:Plan,delay:1|5,cost=1):Trade|null{
 const a=exact(bars,date,SIGNAL,DEADLINE,1);
 if(!a||a.slice(0,delay).some(b=>hit(b,p)))return null;
 const d=p.side==='UP'?1:-1,slip=.01*cost,entry=a[delay].open+d*slip,risk=d*(entry-p.stop);
 if(risk<=0||d*(p.target-entry)<=0||Math.abs(entry-p.entry)>.25*Math.abs(p.entry-p.stop))return null;
 let exit=a[a.length-1].close-d*slip,outcome:Trade['outcome']='timeout',adverse=0;
 for(const b of a.slice(delay)){
  if(d*(b.open-p.stop)<=0){exit=b.open-d*slip;outcome='stop';break;}
  if(d*(b.open-p.target)>=0){exit=p.target;outcome='target';break;}
  if(p.side==='UP'?b.low<=p.stop:b.high>=p.stop){exit=p.stop-d*slip;outcome='stop';break;}
  if(p.side==='UP'?b.high>=p.target:b.low<=p.target){exit=p.target;outcome='target';break;}
  adverse=Math.max(adverse,d*(entry-(d>0?b.low:b.high))/risk);
 }
 const r=(d*(exit-entry)-.01*cost)/risk;
 return {r,outcome,win:r>0,adverse};
}
type Row={date:string;p:Plan|null;t:Trade|null};
function stats(rows:Row[]){
 const fills=rows.filter(x=>x.t!==null),trades=fills.map(x=>x.t!);
 let equity=0,peak=0,maxDD=0,worst=0;
 for(const t of trades){equity+=t.r;peak=Math.max(peak,equity);maxDD=Math.max(maxDD,peak-equity);worst=Math.min(worst,t.r)}
 const n=trades.length,k=trades.filter(t=>t.outcome==='target').length,p=n?k/n:0,z=1.96,denom=1+z*z/Math.max(n,1);
 const center=(p+z*z/(2*Math.max(n,1)))/denom,half=z*Math.sqrt(p*(1-p)/Math.max(n,1)+z*z/(4*Math.max(n,1)**2))/denom;
 return {days:rows.length,setups:rows.filter(x=>x.p).length,trades:n,targets:k,stops:trades.filter(t=>t.outcome==='stop').length,timeouts:trades.filter(t=>t.outcome==='timeout').length,wins:trades.filter(t=>t.win).length,skippedFills:rows.filter(x=>x.p&&!x.t).length,sumR:round(equity),meanR:n?round(equity/n):null,maxDrawdownR:round(maxDD),worstR:round(worst),targetRate:n?round(100*k/n):null,wilson95:n?[round(100*Math.max(0,center-half)),round(100*Math.min(1,center+half))]:null};
}
export function heavyReport(five:Bar[],one:Bar[],yahoo:Bar[],today:string){
 const expected=expectedDates(today,39),expected1=expectedDates(today,19);
 const days=expected.map(date=>({date,bars:sessionBars(five,date)})).filter(x=>complete(x.bars,x.date,570,DEADLINE));
 const minuteDays=days.filter(x=>expected1.includes(x.date)&&exact(one,x.date,570,DEADLINE,1));
 const plans=days.map(x=>({...x,p:deskPlan(x.bars,x.date,etDaytimeMs(x.date,SIGNAL)).plan}));
 const normal=(cost:number)=>plans.map(x=>({date:x.date,p:x.p,t:x.p?simulate(DESK_CONFIG,x.date,x.bars,x.p,cost):null}));
 const primary=normal(1);
 const minutePlans=plans.filter(x=>minuteDays.some(y=>y.date===x.date));
 const late=(delay:1|5,cost:number)=>minutePlans.map(x=>({date:x.date,p:x.p,t:x.p?delayedTrade(one,x.date,x.p,delay,cost):null}));
 const configs=VARIANTS.filter(c=>c.at===SIGNAL&&c.until===DEADLINE&&c.model!=='cross-market');
 const comparisons=configs.map(c=>({id:c.id,...stats(days.map(x=>{const p=researchPlan(c,x.date,x.bars,[],days.filter(y=>y.date<x.date),etDaytimeMs(x.date,SIGNAL)).plan;return {date:x.date,p,t:p?simulate(c,x.date,x.bars,p):null}}))}));
 const cross={matchedDays:0,bothNoSetup:0,bothSameDirection:0,oppositeDirections:0,onlyTradier:0,onlyYahoo:0};
 let checks=0,failures=0;
 for(const x of plans){
  const at=etDaytimeMs(x.date,SIGNAL),pre=x.bars.filter(b=>(b.time+300)*1000<=at);
  const p=x.p;
  const invariant=JSON.stringify(deskPlan(pre,x.date,at).plan)===JSON.stringify(p);
  const missing=deskPlan(pre.filter((_,i)=>i!==10),x.date,at).plan===null;
  const early=deskPlan(pre,x.date,at-1).plan===null;
  const delayed=deskSnapshot(pre,x.date,at+SETTLE_MS,at,'yahoo').status!=='REVIEW';
  const lateGate=deskSnapshot(pre,x.date,at+300000,at,'tradier').status!=='REVIEW';
  const fresh=deskSnapshot(pre,x.date,at+SETTLE_MS,at,'tradier').status===(p?'REVIEW':'WAIT');
  for(const ok of [invariant,missing,early,delayed,lateGate,fresh]){checks++;if(!ok)failures++;}
  const y=sessionBars(yahoo,x.date);if(!complete(y,x.date,570,DEADLINE))continue;
  cross.matchedDays++;
  const q=deskPlan(y,x.date,at).plan;
  if(!p&&!q)cross.bothNoSetup++;else if(p&&!q)cross.onlyTradier++;else if(!p&&q)cross.onlyYahoo++;else if(p?.side===q?.side)cross.bothSameDirection++;else cross.oppositeDirections++;
 }
 return {model:DESK_CONFIG.id,window:{from:dateShift(today,-39),to:dateShift(today,-1),expected:expected.length,complete:days.length,missing:expected.length-days.length,oneMinuteExpected:expected1.length,oneMinuteComplete:minuteDays.length},causality:{checks,failures},base:stats(primary),stress3:stats(normal(3)),stress5:stats(normal(5)),stress10:stats(normal(10)),wed:stats(primary.filter(x=>new Date(x.date+'T12:00:00Z').getUTCDay()===3)),recent:stats(primary.filter(x=>x.date>='2026-12-01')),calls:stats(primary.filter(x=>x.p?.side==='UP')),puts:stats(primary.filter(x=>x.p?.side==='DOWN')),matched5m:stats(normal(1).filter(x=>minuteDays.some(y=>y.date===x.date))),late1m:stats(late(1,1)),late1mStress3:stats(late(1,3)),late5m:stats(late(5,1)),comparisons,cross};
}
