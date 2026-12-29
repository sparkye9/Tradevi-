/** Conservative Command shortlist. It consumes existing scanner outputs; does not
 * modify their models, execute orders or infer return probabilities. */
import type {ScanReport,ScanRow} from '../app/api/options/callouts/route';
import type {PlannedTrade,PlanSide} from './tradePlan';
import type {TradierContract} from './tradier';
import {canOpenPlan,expiryCandidates,pickContracts,type ExpiryMode} from './optionPicks';
import {optionExitTargets} from './optionExitTargets';
import {equitySession,etWallClock,regularCloseMinutes} from './marketData/session';
import {boatsCalloutSession,calloutSession,inCalloutSession} from './overnightSession';
import {scanPaused} from './scanHours';
import {decidePowerHour,powerWindow} from './powerConviction';
import {activeDeskWindow,timedPhase,closedEntryEvidence,SETUP_WINDOWS,type DeskWindow,type TimedDesk} from './sessionDesk';

export type DeskState='TRIGGERED'|'READY'|'PREPARE'|'MANAGE'|'EXIT'|'WAIT';
export type DeskSession='REGULAR'|'POWER'|'PREMARKET'|'AFTER_HOURS'|'OVERNIGHT'|'CLOSED';
export type DeskFeed='CURRENT'|'CLOSED'|'PAUSED'|'STALE'|'UNAVAILABLE'|'LOADING';
type Levels={entry:number;stop:number;target1:number;target2:number;exitBy?:string};
export type DeskCheck={label:string;pass:boolean|null;detail:string};
export type DeskDecision={symbol:string;state:DeskState;side:PlanSide|null;reason:string;price:number|null;quoteTime:string|null;plan:PlannedTrade|null;levels:Levels|null;contract:TradierContract|null;premium:ReturnType<typeof optionExitTargets>;checks:DeskCheck[];gamma:string;session:DeskSession;volume:number|null;watch:{trigger:number;stop:number}|null; observedEntry?:string; window?:TimedDesk|'regular'; };
export const DESK_CORE=['SPY','QQQ','IWM','XLF','NVDA','TSLA','AMD','AAPL'];
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const age=(stamp:number,now:number,max:number)=>Number.isFinite(stamp)&&now-stamp>=0&&now-stamp<=max;
const isoAge=(stamp:string|null|undefined,now:number,max:number)=>!!stamp&&age(Date.parse(stamp),now,max);
const levelOK=(p:Levels,side:PlanSide)=>{
 const d=side==='call'?1:-1;
 return [p.entry,p.stop,p.target1,p.target2].every(positive)&&d*(p.entry-p.stop)>0&&d*(p.target1-p.entry)>0&&d*(p.target2-p.target1)>=0;
};
const deadlineOK=(p:PlannedTrade,now:Date)=>{
 const m=/^(\d{2}):(\d{2})(?: ET)?$/.exec(p.exitBy);
 return !!m&&Number(m[1])<24&&Number(m[2])<60&&etWallClock(now).minutes<Number(m[1])*60+Number(m[2]);
};
function expected(report:ScanReport|null,now:Date){return report?.source?.includes('BOATS')?boatsCalloutSession(now):calloutSession(now);}
export function deskFeed(report:ScanReport|null,now:Date,error=false):{feed:DeskFeed;session:DeskSession;reason:string}{
 const s=expected(report,now),clock=etWallClock(now);
 const session:DeskSession=s.kind==='REGULAR'&&powerWindow(now)==='open'?'POWER':s.kind;
 if(s.kind==='CLOSED')return {feed:'CLOSED',session,reason:'Regular options entries are closed. Review the discovery radar and next-session research.'};
 const pause=scanPaused(s.kind,clock.minutes);
 if(pause)return {feed:'PAUSED',session,reason:pause};
 if(error||report?.status==='UNAVAILABLE')return {feed:'UNAVAILABLE',session,reason:report?.status==='UNAVAILABLE'&&report.message?report.message:'Live scanner unavailable. No entry recommendations.'};
 if(!report)return {feed:'LOADING',session,reason:'Awaiting the current scanner response.'};
 if(report.status!=='LIVE'||report.session!==s.kind||report.sessionDate!==s.tradingDate||!positive(report.refreshSec)||!isoAge(report.asOf,now.getTime(),(report.refreshSec+60)*1000))return {feed:'STALE',session,reason:'No current session scan. Wait for fresh data.'};
 return {feed:'CURRENT',session,reason:report.message||(session==='REGULAR'||session==='POWER'?'Fresh scanner response. Each symbol and option quote is independently checked.':'Underlying research only on this desk; dedicated extended-hours tools are separate.')};
}
function rowFresh(row:ScanRow,report:ScanReport,now:Date){
 const s=expected(report,now),ms=now.getTime(),regular=s.kind==='REGULAR';
 if(!positive(report.maxDataAgeSec)||!row.fresh||!positive(row.price)||!isoAge(row.quoteTime,ms,Math.min(report.maxDataAgeSec,regular?45:300)*1000)||!isoAge(row.completedBarTime,ms,regular?90000:600000))return false;
 return inCalloutSession(Date.parse(row.quoteTime!)/1000,s)&&inCalloutSession((Date.parse(row.completedBarTime!)-1)/1000,s);
}
function gammaContext(row:ScanRow,now:Date):string{
 const g=row.gex;if(!g||g.status==='UNAVAILABLE'||!g.checks.data||g.expiration!==etWallClock(now).ymd||!isoAge(g.asOf,now.getTime(),90000))return 'Gross gamma unavailable';
 const levels=g.levels.filter(x=>positive(x.strike)&&Number.isFinite(x.call)&&Number.isFinite(x.put)&&x.call>=0&&x.put>=0&&x.call+x.put>0);
 const side=(upper:boolean)=>levels.filter(x=>upper?x.strike>row.price!:x.strike<row.price!).sort((a,b)=>(b.call+b.put)-(a.call+a.put))[0];
 const u=side(true),l=side(false);
 return (u?'Upper $'+u.strike.toFixed(2):'Upper —')+' · '+(l?'Lower $'+l.strike.toFixed(2):'Lower —')+' · gross concentration, not direction';
}
/** Independently screen actual sampled watch quotes at display time. This
 * never alters a plan's qualified state and never substitutes for an entry. */
export function deskResearchChain(row:ScanRow,report:ScanReport,now:Date,budget:number,mode:ExpiryMode,side:PlanSide){
 const session=equitySession(now),ms=now.getTime();
 const empty=(reason:string,eligible=0,minCost:number|null=null)=>({contract:null as TradierContract|null,eligible,minCost,reason});
 if(!row.optionsOpen||!report.optionsOpen||session.session!=='REGULAR')return empty('Options window closed — research levels only.');
 if(deskFeed(report,now).feed!=='CURRENT'||!rowFresh(row,report,now))return empty('Underlying scan stale — no watch quote.');
 if(!positive(budget))return empty('Enter a positive contract budget.');
 if(!row.watchContracts||row.watchChain?.status==='UNAVAILABLE'||row.watchChain?.status==='STALE'||row.watchChain?.status==='CLOSED')return empty(row.watchChain?.reason??'Chain not sampled for this pattern yet; no verified quote.');
 const fresh={now,maxAgeSec:60},sign=side==='call'?1:-1;
 const candidates=expiryCandidates(pickContracts(row.watchContracts[side]??[],side,session.todayEt,(session.closeMin??session.minutesEt)-session.minutesEt,fresh),mode,fresh)
 .filter(c=>positive(c.strike)&&positive(c.ask)&&Number.isFinite(c.volume)&&Number.isFinite(c.openInterest)&&Number.isFinite(c.delta)&&sign*c.delta!>0&&isoAge(c.bidTime,ms,60000)&&isoAge(c.askTime,ms,60000)&&c.symbol===row.symbol+c.expiration.slice(2).replace(/-/g,'')+(side==='call'?'C':'P')+String(Math.round(c.strike*1000)).padStart(8,'0'));
 if(!candidates.length)return empty(row.watchChain?.status==='PARTIAL'?'Partial chain: no fresh liquid quote meets expiry, spread, volume and delta checks.':'No fresh liquid quote meets selected expiry, spread, volume and delta checks.');
 const minCost=Math.min(...candidates.map(c=>Math.round((c.ask!*100+.10)*100)/100));
 const fit=candidates.find(c=>c.ask!*100+.10<=budget+1e-8)??null;
 if(!fit)return empty('Cheapest eligible sampled quote costs $'+minCost.toFixed(2)+' incl. estimated fees — above your budget.',candidates.length,minCost);
 return {contract:fit,eligible:candidates.length,minCost,reason:row.watchChain?.status==='PARTIAL'?'Fresh affordable watch quote from returned portion; partial chain.':'Fresh affordable watch quote — not an entry.'};
}
/** Existing early plan watch, using the same quote gate. */
export function deskWatchContract(row:ScanRow,report:ScanReport,now:Date,budget:number,mode:ExpiryMode,decision:DeskDecision):TradierContract|null{
 if(decision.symbol!==row.symbol||decision.state!=='PREPARE'||!decision.side||!decision.watch)return null;
 return deskResearchChain(row,report,now,budget,mode,decision.side).contract;
}
export function decideDesk(row:ScanRow,report:ScanReport,now:Date,budget:number,mode:ExpiryMode,requested:DeskWindow='auto'):DeskDecision{
 const context=deskFeed(report,now),ms=now.getTime(),checks:DeskCheck[]=[];
 const chosen=requested==='auto'||requested==='regular'&&activeDeskWindow(now)==='power'?activeDeskWindow(now):requested;
 const timed=chosen!=='regular';
 const phase=timed?timedPhase(chosen,now):null;
 const power=chosen==='power';
 const base:DeskDecision={symbol:row.symbol,state:'WAIT',side:null,reason:'',price:row.price,quoteTime:row.quoteTime,plan:null,levels:null,contract:null,premium:null,checks,gamma:'Gross gamma unavailable',session:context.session,volume:null,watch:null,window:chosen};
 const out=(reason:string,extra:Partial<DeskDecision>={})=>({...base,reason,...extra});
 if(context.feed!=='CURRENT')return out(context.reason);
 const fresh=rowFresh(row,report,now);
 checks.push({label:'Fresh price & completed bar',pass:fresh,detail:fresh?'Current session, verified timestamps':'Missing, stale or out-of-session price/bar'});
 if(!fresh)return out('Underlying quote or closed candle is not fresh.');
 base.gamma=context.session==='REGULAR'||context.session==='POWER'?gammaContext(row,now):base.gamma;
 const regular=context.session==='REGULAR'||context.session==='POWER';
 if(timed&&phase==='closed')return out('Full regular session required for this timed setup.');
 if(timed&&phase==='before')return out(SETUP_WINDOWS[chosen].label+' opens at '+SETUP_WINDOWS[chosen].range.split(' · ')[0]+' ET; no early entry.');
 const f=row.smartFlowV4;
 const fFresh=!!f&&f.observedAt!=null&&age(f.observedAt,ms,90000);
 const fp=fFresh&&f?.plan&&['PREPARE','TRIGGERED','MANAGE'].includes(f.status)?f.plan:null;
 const fs=fp?fp.side==='LONG'?'call':'put':null;
 const flowAligned=!!fs&&f!.bias===(fs==='call'?1:-1);
 const flowVolume=fFresh&&positive(f?.volumeX)?f!.volumeX:null;
 base.volume=flowVolume;
 const early=()=>{if(!fp||!fs||!positive(fp.trigger)||!positive(fp.stop)|| (fs==='call'?fp.trigger<=fp.stop:fp.trigger>=fp.stop))return out('No current aligned price setup.');
  return out('Early '+fp.kind.toLowerCase()+' structure. Wait for closed-bar trigger and volume.',{state:'PREPARE',side:fs,watch:{trigger:fp.trigger,stop:fp.stop}});};
 if(!regular)return fp?out('Extended-session structure only; no new option entry on Command.',{state:'PREPARE',side:fs,watch:positive(fp.trigger)&&positive(fp.stop)?{trigger:fp.trigger,stop:fp.stop}:null}):out('Extended-session research. No current option entry.');
 const selectedPlans=chosen==='power'?row.powerTrades:chosen==='morning'?row.morningTrades??[]:chosen==='afternoon'?row.afternoonTrades??[]:row.trades;
 if(timed&&phase==='after'){
  const recap=selectedPlans.find(p=>isoAge(p.createdAt,ms,24*3600000)&&levelOK(p,p.side));
  return recap?out('Timed window complete · historical model '+recap.status+'; no new option entry.',{state:'EXIT',side:recap.side,plan:recap,levels:{entry:recap.entry,stop:recap.stop,target1:recap.target1,target2:recap.target2,exitBy:recap.exitBy}}):out('Timed window complete; no recorded setup.');
 }
 const plans=selectedPlans.filter(p=>p.active&&['SETUP','ENTERED','T1 HIT'].includes(p.status)&&isoAge(p.createdAt,ms,24*3600000)&&etWallClock(new Date(p.createdAt)).ymd===etWallClock(now).ymd&&deadlineOK(p,now)&&levelOK(p,p.side)&&(!timed||(etWallClock(new Date(p.createdAt)).minutes>=SETUP_WINDOWS[chosen].start&&p.exitBy===String(Math.floor(SETUP_WINDOWS[chosen].exit/60)).padStart(2,'0')+':'+String(SETUP_WINDOWS[chosen].exit%60).padStart(2,'0')+' ET')));
 const sides=new Set(plans.map(p=>p.side));
 if(sides.size>1)return out('Conflicting active call and put plans; no new entry.');
 const plan=[...plans].sort((a,b)=>Number(b.status!=='SETUP')-Number(a.status!=='SETUP')||Date.parse(b.createdAt)-Date.parse(a.createdAt))[0];
 if(!plan){
  const ended=selectedPlans.filter(p=>!p.active&&['TARGET HIT','STOPPED','BREAKEVEN','TIME EXIT'].includes(p.status)&&p.events.some(e=>['T2','STOP','BREAKEVEN','TIME EXIT'].includes(e.type)&&isoAge(e.at,ms,90000))).sort((a,b)=>Date.parse(b.events.at(-1)!.at)-Date.parse(a.events.at(-1)!.at))[0];
  return ended?out('Recent model exit: '+ended.status+'. Applies only to that model, not your broker holdings.',{state:'EXIT',side:ended.side,plan:ended,levels:{entry:ended.entry,stop:ended.stop,target1:ended.target1,target2:ended.target2,exitBy:ended.exitBy}}):timed?out(phase==='manage'?'Entry cutoff passed; no active timed plan.':'No aligned price plan in this timed window yet.'):early();
 }
 const side=plan.side,d=side==='call'?1:-1,spot=row.price!;
 const levels:Levels={entry:plan.entry,stop:plan.stop,target1:plan.target1,target2:plan.target2,exitBy:plan.exitBy};
 const hasEntry=plan.status==='ENTERED'||plan.status==='T1 HIT';
 const own=timed?closedEntryEvidence(plan,row.chartBars,now):null;
 if(hasEntry&&own)base.observedEntry=own.at;
 if(hasEntry&&!plan.events.some(e=>e.type==='ENTRY'&&isoAge(e.at,ms,24*3600000)))return out('Model entry timestamp missing or not yet observed.');
 if(d*(spot-plan.stop)<=0)return out('Underlying invalidation crossed; no new entry.',{state:hasEntry?'EXIT':'WAIT',side,plan,levels});
 if(timed&&phase==='manage')return out('New-entry cutoff passed; manage prior model only.',{state:hasEntry?'MANAGE':'WAIT',side,plan,levels});
 const entryOK=canOpenPlan(plan,spot,now)&&d*(plan.target1-spot)>0&&(!timed||!hasEntry||Math.abs(spot-plan.entry)<=Math.abs(plan.entry-plan.stop)*.25);
 checks.push({label:'Price plan / entry zone',pass:entryOK,detail:entryOK?'Original trigger and anti-chase zone intact':'Entry closed, invalidated or too far advanced'});
 if(!entryOK)return out(hasEntry?'Model trade already progressed. Manage only; do not chase.':'Original entry zone no longer valid.',{state:hasEntry?'MANAGE':'WAIT',side,plan:hasEntry?plan:null,levels:hasEntry?levels:null});
 if(fs&&fs!==side)return out('Fresh Smart Flow conflicts with the price plan; wait for alignment.',timed?{side,plan,levels}:{});
 const flowConfirmed=!!fs&&fs===side&&flowAligned&&f?.status!=='PREPARE'||!!own;
 const volumeOK=flowVolume!==null&&flowVolume>=1.2||!!own;
 if(own)base.volume=own.volumeX;
 checks.push({label:'Closed structure + direction',pass:flowConfirmed,detail:flowConfirmed?own?'Original entry candle held trigger with closed 5m structure':'Smart Flow and completed higher-timeframe structure agree':'Awaiting same-side closed-bar confirmation'});
 checks.push({label:'Volume confirmation',pass:volumeOK,detail:base.volume===null?'No verified relative minute volume':base.volume.toFixed(2)+'× recent completed-minute median'});
 if(power){
  const p=decidePowerHour(row,report,now);
  checks.push({label:'Power Hour rules',pass:p.confirmed,detail:p.reason});
  // Use the same plan, not a different ordinary-session trade.
  if(!p.confirmed||p.plan?.id!==plan.id)return out(p.reason,{state:p.state==='MANAGE'?'MANAGE':'PREPARE',side,plan,levels});
 }
 if(!flowConfirmed||!volumeOK)return out('Price plan detected; wait for same-side structure and volume confirmation.',{state:'PREPARE',side,plan,levels,watch:{trigger:plan.entry,stop:plan.stop}});
 if(!row.optionsOpen||!report.optionsOpen)return out('Underlying confirmed, but options window is not verified open.',{state:'PREPARE',side,plan,levels});
 const s=equitySession(now),freshness={now,maxAgeSec:60};
 const liquid=expiryCandidates(pickContracts(row.contracts[side],side,s.todayEt,(s.closeMin??s.minutesEt)-s.minutesEt,freshness),mode,freshness);
 // The contract must fit the entire displayed estimated budget; limit modeling
 // remains conditional, not a forecast. Bound calculations to six liquid fits.
 const fits=liquid.filter(c=>positive(c.strike)&&positive(c.ask)&&c.ask*100+.10<=budget+1e-8&&Number.isFinite(c.volume)&&Number.isFinite(c.openInterest)&&Number.isFinite(c.delta)&&d*c.delta!>0&&isoAge(c.bidTime,ms,60000)&&isoAge(c.askTime,ms,60000)&&c.symbol===row.symbol+c.expiration.slice(2).replace(/-/g,'')+(side==='call'?'C':'P')+String(Math.round(c.strike*1000)).padStart(8,'0')).sort((a,b)=>Number(a.expiration===s.todayEt)-Number(b.expiration===s.todayEt)).slice(0,6);
 checks.push({label:'Executable quote / budget',pass:fits.length>0,detail:fits.length?'Fresh two-sided quote; spread/volume/OI/delta and cost gates passed':'No sampled fresh liquid quote within budget and expiry'});
 if(!fits.length)return out('Direction aligns, but no fresh liquid contract meets this budget and expiry.',{state:'PREPARE',side,plan,levels});
 let match:{c:TradierContract;premium:NonNullable<ReturnType<typeof optionExitTargets>>}|null=null;
 const m=/^(\d{2}):(\d{2})/.exec(plan.exitBy)!;
 const remaining=Number(m[1])*60+Number(m[2])-etWallClock(now).minutes;
 const horizon=timed&&remaining<=15?5:15;
 for(const c of fits){const premium=optionExitTargets(c,spot,levels,now,horizon,.01);if(premium?.t1?.profitable&&premium.t1.limit!==null){match={c,premium};break;}}
 checks.push({label:'Conditional premium at T1',pass:!!match,detail:match?'Positive modeled exit after spread, fees and IV-crush assumption':'No positive verifiable '+horizon+'-minute T1 scenario in bounded sample'});
 if(!match)return out('Option target model unavailable or not positive under '+horizon+'-minute IV-crush stress. Research only.',{state:'PREPARE',side,plan,levels});
 if(hasEntry&&timed&&!own)return out('Model level touched; awaiting a recent held close, five-minute structure and trigger volume.',{state:'PREPARE',side,plan,levels});
 return out(hasEntry?'Fresh modeled entry; structure, volume, contract and conditional premium checks align.':'Qualified plan; wait for the original trigger, not an entry yet.',{state:hasEntry?'TRIGGERED':'READY',side,plan,levels,contract:match.c,premium:match.premium});
}
const ranks:Record<DeskState,number>={TRIGGERED:0,READY:1,MANAGE:2,EXIT:3,PREPARE:4,WAIT:5};
export function rankDesk(decisions:DeskDecision[]):DeskDecision[]{
 return [...decisions].sort((a,b)=>ranks[a.state]-ranks[b.state]||b.checks.filter(c=>c.pass===true).length-a.checks.filter(c=>c.pass===true).length||(b.volume??0)-(a.volume??0)||a.symbol.localeCompare(b.symbol));
}
