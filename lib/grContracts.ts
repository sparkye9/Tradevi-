import type { TradierContract } from './tradier';
import { expiryCandidates, calendarDte, type ExpiryMode, type ContractFreshness } from './optionPicks';
import { etWallClock } from './marketData/session';
import { optionResearch } from './intradayOptionResearch';
import type { GRSignal } from './grStrategy';
export const GR_ASSUMED_ROUND_TRIP_FEE=.10;
export function rankGRContracts(contracts:readonly TradierContract[],signal:GRSignal,spot:number,budget:number,mode:ExpiryMode,fresh:ContractFreshness){
  if(!Number.isFinite(spot)||spot<=0||!Number.isFinite(budget)||budget<=0)return [];
  const today=etWallClock(fresh.now).ymd;
  const base=expiryCandidates(contracts,mode,fresh).filter(c=>{
    if(c.type!==signal.side||c.ask==null||c.bid==null||c.bid<=0||c.ask<c.bid||c.delta==null||!Number.isFinite(c.delta)||!Number.isFinite(c.ask)||!Number.isFinite(c.bid))return false;
    return Math.round(c.ask*10000)/100+GR_ASSUMED_ROUND_TRIP_FEE<=budget+1e-8;
  }).map(c=>{
    const dte=calendarDte(today,c.expiration),spread=(c.ask!-c.bid!)/c.ask!;
    const distance=Math.abs(spot-c.strike)/spot, delta=Math.abs(c.delta!);
    // Heuristic ordering, never a probability. Same-day favors tighter spread/gamma.
    const gamma=Number.isFinite(c.gamma)?Math.min(.3,Math.max(0,c.gamma!)):0;
    const theta=Number.isFinite(c.theta)?Math.abs(c.theta!)/c.ask!:0;
    return {c,cost:Math.round((c.ask!*100+GR_ASSUMED_ROUND_TRIP_FEE)*100)/100,dte,spread,distance,score:delta*2-spread*(dte===0?3:2)-distance*10+Math.log1p(c.volume??0)*.025+Math.log1p(c.openInterest??0)*.015+(dte===0?gamma*.4:-Math.min(theta,2)*.1)};
  }).sort((a,b)=>b.score-a.score).slice(0,10);
  return base.map(x=>{
    const model=optionResearch(x.c,spot,fresh.now,signal.target);
    const horizon=x.dte===0?15:30;
    const target=model?.scenarios.find(s=>s.minutes===horizon&&s.label==='Underlying target + IV crush')??null;
    const adverse=model?.scenarios.find(s=>s.minutes===horizon&&s.label==='Adverse 1σ')??null;
    const flat=model?.scenarios.find(s=>s.minutes===horizon&&s.label==='Flat + IV crush')??null;
    return {...x,horizon,target,adverse,flat,modelAvailable:!!model,score:x.score+(target?target.pnlUsd>0?.4:-.4:0)};
  }).sort((a,b)=>b.score-a.score);
}
