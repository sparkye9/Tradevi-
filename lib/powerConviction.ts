import type { ScanReport, ScanRow } from '../app/api/options/callouts/route';
import type { PlannedTrade, PlanSide } from './tradePlan';
import { canOpenPlan } from './optionPicks';
import {closedEntryEvidence,SETUP_WINDOWS} from './sessionDesk';
import { etWallClock, isEquityTradingDay, regularCloseMinutes } from './marketData/session';

export const POWER_CORE = ['SPY','QQQ','IWM','XLF'];
export const POWER_ENTRY_START = SETUP_WINDOWS.power.start;
export const POWER_EXIT = SETUP_WINDOWS.power.exit;
export type PowerDecision = {
  state: 'WAIT'|'WATCH'|'SETUP'|'TRIGGERED'|'MANAGE';
  side: PlanSide|null; reason: string; plan: PlannedTrade|null;
  gamma: string; flow: string; confirmed: boolean;
};
const ageOK=(stamp:number,now:number,limit:number)=>Number.isFinite(stamp)&&now-stamp>=-5000&&now-stamp<=limit;
const validPrice=(p:unknown):p is number=>typeof p==='number'&&Number.isFinite(p)&&p>0;
export function powerWindow(now:Date): 'before'|'open'|'after'|'closed' {
  const {ymd,minutes}=etWallClock(now);
  if(!isEquityTradingDay(ymd)||regularCloseMinutes(ymd)!==960||minutes<570||minutes>=960)return 'closed';
  return minutes<POWER_ENTRY_START?'before':minutes<POWER_EXIT?'open':'after';
}
export function powerReportFresh(report:ScanReport|null,now:Date):boolean {
  return !!report&&report.status==='LIVE'&&report.session==='REGULAR'&&report.sessionDate===etWallClock(now).ymd&&
    ageOK(Date.parse(report.asOf),now.getTime(),(report.refreshSec+60)*1000);
}
export function decidePowerHour(row:ScanRow,report:ScanReport,now:Date):PowerDecision {
  const blank:PowerDecision={state:'WAIT',side:null,reason:'',plan:null,gamma:'Not verified',flow:'Not verified',confirmed:false};
  const wait=(reason:string,extra:Partial<PowerDecision>={}):PowerDecision=>({...blank,reason,...extra});
  const ms=now.getTime(),day=etWallClock(now).ymd,window=powerWindow(now);
  if(window==='closed')return wait('Full regular session required.');
  if(!powerReportFresh(report,now)||!row.fresh||!validPrice(row.price)||!row.quoteTime||!ageOK(Date.parse(row.quoteTime),ms,Math.min(report.maxDataAgeSec,45)*1000)||!row.completedBarTime||!ageOK(Date.parse(row.completedBarTime),ms,90000))return wait('Fresh underlying quote and scan required.');
  const g=row.gex;
  const gammaValid=!!g&&g.status!=='UNAVAILABLE'&&g.expiration===day&&ageOK(Date.parse(g.asOf),ms,90000)&&g.checks.data;
  const gammaSide=gammaValid&&g!.checks.imbalance?g!.side:null;
  const gammaConfirmed=!!gammaSide&&g!.status==='CONFIRMED'&&Object.values(g!.checks).every(Boolean);
  const gamma=gammaValid?(gammaSide?(gammaSide==='call'?'Upper':'Lower')+' gross gamma concentration'+(gammaConfirmed?' · price/volume confirmed':' · not confirmed'):'No dominant untouched concentration'):'Unavailable or unverified';
  const f=row.smartFlowV4;
  const flowFresh=!!f&&f.observedAt!=null&&ageOK(f.observedAt,ms,90000)&&['PREPARE','TRIGGERED','MANAGE'].includes(f.status);
  const flowSide=flowFresh&&f!.plan?(f!.plan.side==='LONG'?'call':'put'):null;
  const flowConfirmed=!!flowSide&&['TRIGGERED','MANAGE'].includes(f!.status)&&
    f!.volumeX!=null&&f!.volumeX>=1.2&&f!.bias===(flowSide==='call'?1:-1);
  const flow=flowSide?(flowSide==='call'?'Bullish':'Bearish')+' · '+(flowConfirmed?'structure + volume aligned':f!.status.toLowerCase()):'No fresh directional setup';
  const context={gamma,flow};
  if(window==='after')return wait('Power Hour exit deadline passed; no new entries.',context);
  if(window==='before')return flowSide&&(!gammaSide||gammaSide===flowSide)?
    wait('Early watch only. Power Hour entries start at 2:38 PM ET.',{...context,state:'WATCH',side:flowSide}):
    wait(gammaSide&&flowSide?'Early signals disagree; wait.':'Entry window opens at 2:38 PM ET.',context);
  // Never substitute ordinary session trades on an empty powerTrades list.
  const plans=row.powerTrades.filter(t=>t.active&&['SETUP','ENTERED','T1 HIT'].includes(t.status)&&
    ageOK(Date.parse(t.createdAt),ms,(POWER_EXIT-POWER_ENTRY_START)*60000)&&etWallClock(new Date(t.createdAt)).ymd===day&&
    etWallClock(new Date(t.createdAt)).minutes>=POWER_ENTRY_START);
  const sides=new Set(plans.map(t=>t.side));
  if(sides.size>1)return wait('Active Power Hour plans conflict. No new entry.',context);
  const plan=[...plans].sort((a,b)=>Number(b.status!=='SETUP')-Number(a.status!=='SETUP')||Date.parse(b.createdAt)-Date.parse(a.createdAt))[0];
  if(!plan){
    if(flowSide&&gammaSide&&flowSide!==gammaSide)return wait('Flow and gross gamma point toward different sides. Wait.',context);
    return flowSide?wait('Early flow only; no Power Hour trade plan yet.',{...context,state:'WATCH',side:flowSide}):wait('No active Power Hour trade plan.',context);
  }
  const side=plan.side;
  const d=side==='call'?1:-1;
  if(![plan.entry,plan.stop,plan.target1,plan.target2].every(validPrice)||d*(plan.entry-plan.stop)<=0||d*(plan.target1-plan.entry)<=0||d*(plan.target2-plan.target1)<0)
    return wait('Invalid plan levels.',context);
  const conflict=!!gammaSide&&gammaSide!==side||!!flowSide&&flowSide!==side;
  if(plan.status==='T1 HIT'||(plan.status==='ENTERED'&&!canOpenPlan(plan,row.price,now)))
    return wait(conflict?'Model trade already entered; opposing evidence. Review existing position and stop, no new entry.':'Model trade already advanced; manage existing position only, do not chase.',{...context,state:'MANAGE',side,plan});
  if(conflict)return wait('Price plan conflicts with '+(gammaSide&&gammaSide!==side?'verified gross gamma concentration':'fresh Smart Flow')+'. Wait for alignment.',context);
  if(etWallClock(now).minutes>=SETUP_WINDOWS.power.entryEnd)return wait('Power Hour entry cutoff passed; manage any already-triggered model only.',{...context,state:plan.status==='SETUP'?'WATCH':'MANAGE',side,plan});
  if(!canOpenPlan(plan,row.price,now))return wait('Outside the entry zone or invalidated. Do not chase.',context);
  if(!row.optionsOpen)return wait('Options window is closed.',context);
  // Gamma is a level/context proxy, not signed dealer direction. For symbols
  // with a gamma feed require aligned verified price/volume confirmation.
  // Others need fresh v4 price, higher timeframe and volume confirmation.
  const supported=POWER_CORE.includes(row.symbol);
  const ownEntry=closedEntryEvidence(plan,row.chartBars,now);
  const corroborated=supported?gammaConfirmed&&gammaSide===side||!!ownEntry&&flowConfirmed&&flowSide===side:flowConfirmed&&flowSide===side||!!ownEntry;
  if(!corroborated)return wait(supported?'Price plan detected; awaiting verified gamma alignment or two agreeing closed-bar structure/volume checks.':'Price plan detected; waiting for fresh Smart Flow structure and volume.',{...context,state:'WATCH',side,plan});
  return {...context,state:plan.status==='ENTERED'?'TRIGGERED':'SETUP',side,plan,confirmed:true,
    reason:plan.status==='ENTERED'?'Closed-bar entry recorded and corroborating filters align. Verify live executable quotes.':'Filters align. Wait for the original price trigger; do not enter early.'};
}
