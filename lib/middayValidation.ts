/** Independently replayed Tradier aggregate baseline, frozen Dec 23, 2026.
 * Source: private preview research/midday-heavy-replay, commit de7a142.
 * This is a dated exploratory report, not a live win probability.
 */
import type {SYMBOLS} from './middayForecast';
type Symbol=typeof SYMBOLS[number];
export const MIDDAY_VALIDATION={from:'2026-11-14',through:'2026-12-22',days:25,oneMinuteDays:13,model:'opening-range/690/930/atr/1',source:'Tradier historical Time & Sales',results:{
 SPY:{trades:4,hits:3,stops:0,timeouts:1,sumR:2.89,stress3:2.76,lateTrades:2,lateHits:2,lateR:1.94},
 QQQ:{trades:7,hits:3,stops:3,timeouts:1,sumR:-.41,stress3:-.53,lateTrades:4,lateHits:2,lateR:-.57},
 IWM:{trades:11,hits:7,stops:4,timeouts:0,sumR:2.67,stress3:1.90,lateTrades:7,lateHits:4,lateR:.83}
 } satisfies Record<Symbol,{trades:number;hits:number;stops:number;timeouts:number;sumR:number;stress3:number;lateTrades:number;lateHits:number;lateR:number}>};
export function signedR(n:number){return (n>0?'+':'')+n.toFixed(2)+'R';}

/** Restrict negative historical candidates without declaring positive small samples profitable.
 * Snapshot evidence is dated and exploratory, not option returns.
 */
export function middayEvidence(symbol:string){
 const v=MIDDAY_VALIDATION.results[symbol as Symbol];
 const restricted=!v||v.sumR<=0||v.stress3<=0||v.lateR<=0;
 return {restricted,reason:restricted?'Research only — historical underlying replay was negative or evidence unavailable.':'Experimental review only — positive underlying replay, small sample; option profitability unverified.'};
}
