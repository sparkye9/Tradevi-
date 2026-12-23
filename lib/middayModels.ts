import {forecast,complete,sessionBars,SIGNAL,DEADLINE,type Bar,type Plan} from './middayForecast';
import {etWallClock,etDaytimeMs,isEquityTradingDay,regularCloseMinutes} from './marketData/session';
export const MODELS=['always-up','vwap-momentum','opening-range','relative-volume','mean-reversion','ensemble'] as const;
export type Model=typeof MODELS[number];
const round=(n:number)=>Math.round(n*100)/100;
type Side=Plan['side'];
export function modelPlan(model:Model,bars:Bar[],date:string,asOf:number):Plan|null{
 if(!isEquityTradingDay(date)||regularCloseMinutes(date)!==960||asOf<etDaytimeMs(date,SIGNAL))return null;
 if(model==='vwap-momentum')return forecast(bars,date,asOf).plan;
 const a=complete(sessionBars(bars,date),date,570,SIGNAL);if(!a)return null;
 const price=a[23].close,range=Math.max(...a.map(b=>b.high))-Math.min(...a.map(b=>b.low));
 if(range/price<.001)return null;
 const vwap=a.reduce((s,b)=>s+(b.high+b.low+b.close)/3*b.volume,0)/a.reduce((s,b)=>s+b.volume,0);
 const vol=a.slice(-6).reduce((s,b)=>s+b.volume,0)/a.slice(-12,-6).reduce((s,b)=>s+b.volume,0);
 const momentum=price-a[17].close,orHigh=Math.max(...a.slice(0,6).map(b=>b.high)),orLow=Math.min(...a.slice(0,6).map(b=>b.low));
 const pressure=a.slice(-6).reduce((s,b)=>s+(b.high>b.low?(2*b.close-b.high-b.low)/(b.high-b.low):0)*b.volume,0)/a.slice(-6).reduce((s,b)=>s+b.volume,0);
 const notChase=Math.abs(price-vwap)<=range*.8;
 let side:Side|null=null;
 if(model==='always-up')side='UP';
 if(model==='opening-range'&&notChase&&vol>=.8)side=price>orHigh&&price>vwap?'UP':price<orLow&&price<vwap?'DOWN':null;
 if(model==='relative-volume'&&notChase&&vol>=1.2)side=pressure>.25&&momentum>range*.08&&price>vwap?'UP':pressure<-.25&&momentum< -range*.08&&price<vwap?'DOWN':null;
 if(model==='mean-reversion'){
  const prev=a[22],last=a[23],dist=(price-vwap)/range;
  side=dist<-.35&&last.close>last.open&&last.close>prev.close?'UP':dist>.35&&last.close<last.open&&last.close<prev.close?'DOWN':null;
 }
 if(model==='ensemble'){
  const votes=(['vwap-momentum','opening-range','relative-volume'] as const).map(m=>modelPlan(m,a,date,asOf)?.side);
  const up=votes.filter(v=>v==='UP').length,down=votes.filter(v=>v==='DOWN').length;
  side=up>=2&&down===0?'UP':down>=2&&up===0?'DOWN':null;
 }
 if(!side)return null;
 const risk=Math.max(range*.25,price*.001),d=side==='UP'?1:-1;
 return {side,entry:round(price),target:round(price+d*risk*1.5),stop:round(price-d*risk),vwap:round(vwap),volumeRatio:vol};
}
type Trade={outcome:'target'|'stop'|'timeout';r:number;directionCorrect:boolean};
function trade(b:Bar[],date:string,p:Plan):Trade|null{
 const a=complete(b,date,SIGNAL,DEADLINE);if(!a)return null;
 const d=p.side==='UP'?1:-1,slip=.01,entry=a[0].open+d*slip,risk=d*(entry-p.stop);
 // Next bar open, reject a gap beyond planned stop/target or >25% of planned risk.
 if(risk<=0||d*(p.target-entry)<=0||Math.abs(entry-p.entry)>.25*Math.abs(p.entry-p.stop))return null;
 let exit=a[a.length-1].close-d*slip,outcome:Trade['outcome']='timeout';
 for(const bar of a){
  if(d*(bar.open-p.stop)<=0){exit=bar.open-d*slip;outcome='stop';break;}
  if(d*(bar.open-p.target)>=0){exit=p.target;outcome='target';break;}
  if(p.side==='UP'?bar.low<=p.stop:bar.high>=p.stop){exit=p.stop-d*slip;outcome='stop';break;}
  if(p.side==='UP'?bar.high>=p.target:bar.low<=p.target){exit=p.target;outcome='target';break;}
 }
 return {outcome,r:(d*(exit-entry)-.01)/risk,directionCorrect:d*(a[a.length-1].close-p.entry)>0};
}
const empty=()=>({days:0,setups:0,trades:0,hits:0,stops:0,timeouts:0,skippedFills:0,directionCorrect:0,sumR:0});
type Stats=ReturnType<typeof empty>;
function update(s:Stats,plan:Plan|null,t:Trade|null){s.days++;if(!plan)return;s.setups++;if(!t){s.skippedFills++;return;}s.trades++;s.hits+=Number(t.outcome==='target');s.stops+=Number(t.outcome==='stop');s.timeouts+=Number(t.outcome==='timeout');s.directionCorrect+=Number(t.directionCorrect);s.sumR+=t.r;}
function summarize(s:Stats){return {...s,sumR:round(s.sumR),meanR:s.trades?round(s.sumR/s.trades):null,targetRate:s.trades?round(100*s.hits/s.trades):null,directionRate:s.trades?round(100*s.directionCorrect/s.trades):null,smallSample:s.trades<20};}
export function compareModels(bars:Bar[],today:string){
 const dates=Array.from(new Set(bars.map(b=>etWallClock(new Date(b.time*1000)).ymd))).filter(d=>d<today&&isEquityTradingDay(d)&&regularCloseMinutes(d)===960).sort();
 const sessions=dates.map(date=>({date,bars:sessionBars(bars,date)})).filter(s=>complete(s.bars,s.date,570,DEADLINE));
 const split=Math.floor(sessions.length*.6);
 const results=MODELS.map(model=>{
  const train=empty(),holdout=empty(),wed=empty(),all=empty();
  sessions.forEach((s,i)=>{
   const p=modelPlan(model,s.bars,s.date,etDaytimeMs(s.date,SIGNAL)),t=p?trade(s.bars,s.date,p):null;
   update(i<split?train:holdout,p,t);update(all,p,t);
   if(new Date(s.date+'T12:00:00Z').getUTCDay()===3)update(wed,p,t);
  });
  return {model,train:summarize(train),holdout:summarize(holdout),all:summarize(all),wednesday:summarize(wed)};
 });
 return {from:sessions[0]?.date??null,to:sessions[sessions.length-1]?.date??null,split:sessions[split]?.date??null,sessions:sessions.length,missing:dates.length-sessions.length,results};
}
