/** Research only. Scenario values are not quotes, probabilities, or execution instructions. */
import { blackScholes, yearsToExpiry } from './crash/pricing';
import { etWallClock, regularCloseMinutes, isEquityTradingDay } from './marketData/session';
import type { TradierContract } from './tradier';
import type { PlanBar } from './tradePlan';
export type Scenario = { minutes:number; spot:number; iv:number; exitBid:number; pnlUsd:number; label:string };
export type IntradayResearch = { modelIv:number; expectedMove30:number; scenarios:Scenario[]; asOf:string; cost:number };
const round = (n:number) => Math.round(n*100)/100;
const finite = (x:unknown):x is number => typeof x==='number'&&Number.isFinite(x);
const R=0.04;
export function optionResearch(c:TradierContract, spot:number, now:Date, target?:number):IntradayResearch|null {
  const {bid,ask,strike,type}=c;
  if(!finite(spot)||spot<=0||!finite(strike)||strike<=0||!finite(bid)||!finite(ask)||bid<=0||ask<bid) return null;
  const age=(v:string|null|undefined)=>v?(now.getTime()-Date.parse(v))/1000:NaN;
  if(![age(c.bidTime),age(c.askTime)].every(a=>finite(a)&&a>=-5&&a<=60)) return null;
  const T=yearsToExpiry(c.expiration,now), mid=(ask+bid)/2;
  if(!(T>0))return null;
  const px=(S:number,t:number,iv:number)=>blackScholes({type,S,K:strike,T:t,r:R,q:0,sigma:iv}).price;
  // Fit IV to the current quoted midpoint, never use an old provider IV as if live.
  let lo=.001,hi=5;
  if(mid<px(spot,T,lo)-.0001||mid>px(spot,T,hi))return null;
  for(let i=0;i<45;i++){const m=(lo+hi)/2;if(px(spot,T,m)>mid)hi=m;else lo=m;}
  const iv=(lo+hi)/2;
  if(!(iv>=.01&&iv<=3))return null;
  const {ymd,minutes}=etWallClock(now);
  const remaining=regularCloseMinutes(ymd)-minutes;
  const horizons=[5,15,30].filter(n=>n<remaining&&n/(365*1440)<T);
  const sign=type==='call'?1:-1,spread=ask-bid;
  const scenarios:Scenario[]=[];
  for(const n of horizons){
    const dt=n/(365*1440),t=T-dt,move=spot*iv*Math.sqrt(dt);
    const cases=[{label:'Adverse 1σ',S:spot-sign*move,v:iv},{label:'Flat',S:spot,v:iv},{label:'Favorable 1σ',S:spot+sign*move,v:iv},{label:'Favorable + IV crush',S:spot+sign*move,v:iv*.75},{label:'Flat + IV crush',S:spot,v:iv*.75}];
    if(finite(target)&&target>0)cases.push({label:'Underlying target + IV crush',S:target,v:iv*.75});
    for(const k of cases){
      if(k.S<=0)continue;
      // Approximate sale at theoretical value less half current spread; no fill guarantee.
      const exitBid=Math.max(0,px(k.S,t,k.v)-spread/2);
      scenarios.push({minutes:n,spot:round(k.S),iv:round(k.v*100)/100,exitBid:round(exitBid),pnlUsd:round((exitBid-ask)*100-.10),label:k.label});
    }
  }
  return {modelIv:iv,expectedMove30:spot*iv*Math.sqrt(30/(365*1440)),scenarios,asOf:now.toISOString(),cost:round(ask*100+.05)};
}
export type GammaLeg={strike:number;expiration:string;side:'call'|'put';gamma:number|null;openInterest:number|null;updatedAt?:string|null;multiplier?:number};
export type GammaLevel={strike:number;call:number;put:number;gross:number};
export type GammaResearch={expiration:string;coverage:number;covered:number;total:number;levels:GammaLevel[]};
/** Gross gamma sensitivity by strike for a 1% move, in dollars. Dealer sign is unknown. */
export function gammaConcentration(legs:GammaLeg[],spot:number):GammaResearch[]{
  if(!finite(spot)||spot<=0)return [];
  const unique=Array.from(new Map(legs.map(l=>[l.expiration+':'+l.side+':'+l.strike,l] as const)).values());
  return Array.from(new Set(unique.map(l=>l.expiration))).sort().map(expiration=>{
    const all=unique.filter(l=>l.expiration===expiration);
    const valid=all.filter(l=>finite(l.strike)&&l.strike>0&&finite(l.gamma)&&l.gamma>=0&&finite(l.openInterest)&&l.openInterest>=0);
    const groups=new Map<number,GammaLevel>();
    for(const l of valid){const g=groups.get(l.strike)??{strike:l.strike,call:0,put:0,gross:0};const x=l.gamma!*l.openInterest!*100*spot*spot*.01;g[l.side]+=x;g.gross+=x;groups.set(l.strike,g);}
    return {expiration,coverage:all.length?valid.length/all.length:0,covered:valid.length,total:all.length,levels:Array.from(groups.values()).filter(g=>g.gross>0).sort((a,b)=>b.gross-a.gross).slice(0,5)};
  });
}
export type VolumeBar={time:number;volume:number};
export type TimeMatchedVolume={ratio:number;priorSessions:number;bucketStart:number;currentVolume:number;baseline:number};
/** Latest complete five-minute bucket compared with the same ET bucket on >=3 prior regular sessions. */
export function timeMatchedVolume(current:VolumeBar[],history:VolumeBar[],now:Date):TimeMatchedVolume|null{
  const {ymd,minutes}=etWallClock(now),bucket=Math.floor(minutes/5)*5-5;
  if(!isEquityTradingDay(ymd)||bucket<570||bucket+5>regularCloseMinutes(ymd))return null;
  const today=new Map<number,number>();
  for(const b of current){if(!finite(b.time)||!finite(b.volume)||b.volume<0)continue;const t=etWallClock(new Date(b.time*1000));if(t.ymd===ymd&&t.minutes>=bucket&&t.minutes<bucket+5&&b.time*1000+60000<=now.getTime())today.set(t.minutes,b.volume);}
  if(today.size!==5)return null;
  const prior=new Map<string,number>();
  for(const b of history){if(!finite(b.time)||!finite(b.volume)||b.volume<0)continue;const t=etWallClock(new Date(b.time*1000));if(t.ymd<ymd&&isEquityTradingDay(t.ymd)&&t.minutes===bucket&&bucket+5<=regularCloseMinutes(t.ymd))prior.set(t.ymd,b.volume);}
  const values=Array.from(prior.entries()).sort((a,b)=>b[0].localeCompare(a[0])).slice(0,5).map(x=>x[1]);
  if(values.length<3)return null;
  const baseline=values.reduce((a,b)=>a+b,0)/values.length,currentVolume=Array.from(today.values()).reduce((a,b)=>a+b,0);
  if(baseline<=0)return null;
  return {ratio:currentVolume/baseline,priorSessions:values.length,bucketStart:bucket,currentVolume,baseline};
}

