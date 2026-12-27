/** Exploratory fixed variants and chronological walk-forward replay. No live signals. */
import {complete,sessionBars,type Bar,type Plan,SYMBOLS} from './middayForecast';
import {etDaytimeMs,etWallClock,isEquityTradingDay,regularCloseMinutes} from './marketData/session';
export type Symbol=typeof SYMBOLS[number];
export type Model='opening-range'|'trend-regime'|'sweep-reclaim'|'compression'|'cross-market'|'matched-volume'|'regime-switch';
export type Variant={id:string;model:Model;at:number;until:number;exit:'range'|'atr';reward:number};
const v=(model:Model,at=690,until=930,exit:Variant['exit']='atr',reward=1.5):Variant=>({id:[model,at,until,exit,reward].join('/'),model,at,until,exit,reward});
export const VARIANTS:Variant[]=[
 v('opening-range',690,930,'range'),
 v('opening-range'),v('trend-regime'),v('sweep-reclaim'),v('compression'),v('cross-market'),v('matched-volume'),v('regime-switch'),
 v('opening-range',630,750),v('opening-range',690,810),v('opening-range',810,930),v('opening-range',870,930),
 v('regime-switch',630,750),v('regime-switch',690,810),v('regime-switch',810,930),v('regime-switch',870,930),
 v('opening-range',690,930,'atr',1),v('opening-range',690,930,'atr',2),
];
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
const mean=(xs:number[])=>sum(xs)/xs.length;
const med=(xs:number[])=>{const a=xs.slice().sort((x,y)=>x-y);return a.length%2?a[Math.floor(a.length/2)]:(a[a.length/2-1]+a[a.length/2])/2};
const high=(a:Bar[])=>Math.max(...a.map(b=>b.high));
const low=(a:Bar[])=>Math.min(...a.map(b=>b.low));
const vw=(a:Bar[])=>sum(a.map(b=>(b.high+b.low+b.close)/3*b.volume))/sum(a.map(b=>b.volume));
const rnd=(x:number)=>Math.round(x*100)/100;
type Read={plan:Plan|null;reason:string;regime:'TREND'|'RANGE'|null};
type Day={date:string;bars:Bar[]};
const no=(reason:string,regime:Read['regime']=null):Read=>({plan:null,reason,regime});
/** Peers and prior-day histories are sliced independently at the decision timestamp. */
export function researchPlan(cfg:Variant,date:string,bars:Bar[],peers:Bar[][],prior:Day[],asOf:number):Read{
 if(!isEquityTradingDay(date)||regularCloseMinutes(date)!==960||cfg.at<630||cfg.until>930||cfg.until<=cfg.at||asOf<etDaytimeMs(date,cfg.at))return no('Unavailable session or decision time');
 const a=complete(sessionBars(bars,date),date,570,cfg.at);if(!a||a.length<12)return no('Missing completed bars');
 const last=a[a.length-1],price=last.close,range=high(a)-low(a),vwap=vw(a);
 const last6=a.slice(-6),prior6=a.slice(-12,-6),vol=sum(last6.map(b=>b.volume))/sum(prior6.map(b=>b.volume));
 const atr=mean(a.slice(-6).map((b,i)=>{const pc=a[a.length-7+i].close;return Math.max(b.high-b.low,Math.abs(b.high-pc),Math.abs(b.low-pc))}));
 if(!Number.isFinite(atr)||atr<=0||range/price<.001)return no('Insufficient volatility');
 const mom=price-a[a.length-7].close,orH=high(a.slice(0,6)),orL=low(a.slice(0,6));
 const er=Math.abs(price-a[0].open)/Math.max(.00001,Math.abs(a[0].close-a[0].open)+sum(a.slice(1).map((b,i)=>Math.abs(b.close-a[i].close))));
 const regime=er>=.35?'TREND':'RANGE',notChase=Math.abs(price-vwap)<=range*.8;
 const trend=notChase&&mom>range*.08&&price>vwap?1:notChase&&mom< -range*.08&&price<vwap?-1:0;
 const opening=notChase&&vol>=.8?(price>orH&&price>vwap?1:price<orL&&price<vwap?-1:0):0;
 // A completed sweep of the preceding range, followed by a reclaim and directional close.
 const before=a.slice(-11,-3),recent=a.slice(-3),floor=low(before),ceiling=high(before);
 const bull=recent.some(b=>b.low<floor&&b.close>floor&&(b.close-b.low)/Math.max(b.high-b.low,.01)>=.6)&&price>floor&&last.close>last.open&&price>a[a.length-2].close&&price-floor<=2*atr;
 const bear=recent.some(b=>b.high>ceiling&&b.close<ceiling&&(b.high-b.close)/Math.max(b.high-b.low,.01)>=.6)&&price<ceiling&&last.close<last.open&&price<a[a.length-2].close&&ceiling-price<=2*atr;
 const sweep=bull&&!bear?1:bear&&!bull?-1:0;
 const box=a.slice(-7,-1),boxH=high(box),boxL=low(box);
 const squeeze=(boxH-boxL)<=2.8*atr&&notChase&&last.volume>=mean(box.map(b=>b.volume));
 const breakout=squeeze?(price>boxH&&price>vwap?1:price<boxL&&price<vwap?-1:0):0;
 let d=0;
 switch(cfg.model){
  case 'opening-range':d=opening;break;
  case 'trend-regime':d=regime==='TREND'&&vol>=.8?trend:0;break;
  case 'sweep-reclaim':d=sweep;break;
  case 'compression':d=breakout;break;
  case 'regime-switch':d=regime==='TREND'?(opening||trend):sweep;break;
  case 'cross-market':{
   const p=peers.map(b=>complete(sessionBars(b,date),date,570,cfg.at));
   if(p.length!==2||p.some(x=>!x))return no('Missing peer bars',regime);
   const dirs=p.map(x=>{const b=x!;const c=b[b.length-1].close;return Math.sign(c-vw(b))===Math.sign(c-b[b.length-7].close)?Math.sign(c-vw(b)):0});
   d=trend!==0&&dirs.every(x=>x===trend)?trend:0;break;
  }
  case 'matched-volume':{
   // Each baseline observation must be a distinct prior full trading session.
   const unique=new Map<string,Day>();
   for(const s of prior)if(s.date<date&&isEquityTradingDay(s.date)&&regularCloseMinutes(s.date)===960&&!unique.has(s.date))unique.set(s.date,s);
   const history=Array.from(unique.values()).sort((x,y)=>x.date.localeCompare(y.date)).slice(-15).map(s=>complete(sessionBars(s.bars,s.date),s.date,cfg.at-30,cfg.at)).filter((b):b is Bar[]=>b!==null);
   if(history.length<5)return no('Insufficient prior matched-clock volume',regime);
   const baseline=med(history.map(b=>sum(b.map(x=>x.volume))));
   d=baseline>0&&sum(last6.map(b=>b.volume))/baseline>=1.15?trend:0;break;
  }
 }
 if(!d)return no('No aligned setup',regime);
 const risk=cfg.exit==='range'?Math.max(range*.25,price*.001):Math.max(2*atr,price*.0007);
 const entry=rnd(price),stop=rnd(price-d*risk),target=rnd(price+d*risk*cfg.reward);
 if(d*(entry-stop)<=0||d*(target-entry)<=0)return no('Invalid rounded levels',regime);
 return {plan:{side:d>0?'UP':'DOWN',entry,stop,target,vwap:rnd(vwap),volumeRatio:vol},reason:cfg.model,regime};
}
export type Trade={r:number;outcome:'target'|'stop'|'timeout';win:boolean;adverse:number};
export function simulate(cfg:Variant,date:string,bars:Bar[],p:Plan,costMultiplier=1):Trade|null{
 const a=complete(sessionBars(bars,date),date,cfg.at,cfg.until);if(!a)return null;
 const d=p.side==='UP'?1:-1,slip=.01*costMultiplier,entry=a[0].open+d*slip,risk=d*(entry-p.stop);
 if(risk<=0||d*(p.target-entry)<=0||Math.abs(entry-p.entry)>.25*Math.abs(p.entry-p.stop))return null;
 let exit=a[a.length-1].close-d*slip,outcome:Trade['outcome']='timeout',adverse=0;
 for(const b of a){
  if(d*(b.open-p.stop)<=0){exit=b.open-d*slip;adverse=Math.max(adverse,d*(entry-exit)/risk);outcome='stop';break}
  if(d*(b.open-p.target)>=0){exit=p.target;outcome='target';break}
  if(p.side==='UP'?b.low<=p.stop:b.high>=p.stop){exit=p.stop-d*slip;adverse=Math.max(adverse,d*(entry-exit)/risk);outcome='stop';break}
  if(p.side==='UP'?b.high>=p.target:b.low<=p.target){exit=p.target;outcome='target';break}
  adverse=Math.max(adverse,d*(entry-(d>0?b.low:b.high))/risk);
 }
 const r=(d*(exit-entry)-.01*costMultiplier)/risk;
 return {r,outcome,win:r>0,adverse};
}
type Stats={days:number;setups:number;trades:number;targets:number;wins:number;stops:number;timeouts:number;sumR:number;maxDD:number;equity:number;peak:number;stressTrades:number;stressR:number};
const empty=():Stats=>({days:0,setups:0,trades:0,targets:0,wins:0,stops:0,timeouts:0,sumR:0,maxDD:0,equity:0,peak:0,stressTrades:0,stressR:0});
type Observation={plan:Plan|null;trade:Trade|null;stress:Trade|null};
function add(s:Stats,x:Observation){s.days++;if(x.plan)s.setups++;if(x.stress){s.stressTrades++;s.stressR+=x.stress.r}if(!x.trade)return;const t=x.trade;s.trades++;s.targets+=Number(t.outcome==='target');s.wins+=Number(t.win);s.stops+=Number(t.outcome==='stop');s.timeouts+=Number(t.outcome==='timeout');s.sumR+=t.r;s.equity+=t.r;s.peak=Math.max(s.peak,s.equity);s.maxDD=Math.max(s.maxDD,s.peak-s.equity)}
function summary(s:Stats){return {days:s.days,setups:s.setups,trades:s.trades,targets:s.targets,wins:s.wins,stops:s.stops,timeouts:s.timeouts,sumR:rnd(s.sumR),meanR:s.trades?rnd(s.sumR/s.trades):null,rPerDay:s.days?rnd(s.sumR/s.days):null,maxDD:rnd(s.maxDD),stressTrades:s.stressTrades,stressR:rnd(s.stressR),smallSample:s.trades<20}}
/** Selection strictly on earlier sessions: no tuning on the day's eventual outcomes. */
export function chooseVariant(history:Stats[]):number{
 let best=-1,score=0;
 history.forEach((s,i)=>{
  if(s.trades<8||s.sumR<=0||s.stressR<=0)return;
  // Shrink sparse strategies and reward daily expectancy, not a high hit rate alone.
  const x=(s.sumR/(s.days+10))*s.trades/(s.trades+8);
  if(x>score){score=x;best=i}
 });
 return best;
}
export function researchReplay(data:Record<Symbol,Bar[]>,today:string){
 const dates=Array.from(new Set(SYMBOLS.flatMap(s=>data[s].map(b=>etWallClock(new Date(b.time*1000)).ymd)))).filter(d=>d<today&&isEquityTradingDay(d)&&regularCloseMinutes(d)===960).sort();
 const by=Object.fromEntries(SYMBOLS.map(s=>[s,new Map(dates.map(date=>[date,sessionBars(data[s],date)]))])) as Record<Symbol,Map<string,Bar[]>>;
 const report=SYMBOLS.map(symbol=>{
  const hist=VARIANTS.map(empty),test=VARIANTS.map(empty),all=VARIANTS.map(empty),walk=empty(),walkTest=empty(),selections:Record<string,number>={};
  const eligible=dates.filter(d=>!!complete(by[symbol].get(d)!,d,570,930));
  for(const date of eligible){
   const bars=by[symbol].get(date)!,peers=SYMBOLS.filter(s=>s!==symbol).map(s=>by[s].get(date)!);
   const prior=dates.filter(d=>d<date).map(d=>({date:d,bars:by[symbol].get(d)!}));
   const choice=chooseVariant(hist);
   const obs=VARIANTS.map(cfg=>{const p=researchPlan(cfg,date,bars,peers,prior,etDaytimeMs(date,cfg.at)).plan;return {plan:p,trade:p?simulate(cfg,date,bars,p):null,stress:p?simulate(cfg,date,bars,p,3):null}});
   const picked=choice>=0?obs[choice]:{plan:null,trade:null,stress:null};
   if(choice>=0)selections[VARIANTS[choice].id]=(selections[VARIANTS[choice].id]??0)+1;
   add(walk,picked);if(date>='2026-12-01')add(walkTest,picked);
   obs.forEach((o,i)=>{add(all[i],o);if(date>='2026-12-01')add(test[i],o);add(hist[i],o)});
  }
  return {symbol,sessions:eligible.length,missing:dates.length-eligible.length,results:VARIANTS.map((cfg,i)=>({id:cfg.id,all:summary(all[i]),recent:summary(test[i])})),walkForward:summary(walk),walkRecent:summary(walkTest),selections};
 });
 return {from:dates[0]??null,to:dates[dates.length-1]??null,distinctDays:dates.length,reusedRecentFrom:'2026-12-01',variants:VARIANTS.length,report};
}

