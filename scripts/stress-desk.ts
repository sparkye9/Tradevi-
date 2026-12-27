import {writeFileSync} from 'node:fs';
import {decideDesk,deskFeed,rankDesk} from '../lib/signalDesk';
import {decidePowerHour,powerWindow} from '../lib/powerConviction';
import {scanSmartFlowV4,replaySmartFlowV4} from '../lib/smartFlowV4';
import {planTrades,LIVE_PLAN} from '../lib/tradePlan';
import {pickContracts,expiryCandidates,contractForBudget} from '../lib/optionPicks';
import {optionExitTargets} from '../lib/optionExitTargets';
import {optionResearch} from '../lib/intradayOptionResearch';
import {gexRead} from '../lib/gexCallouts';
import {radarNews,radarPressure} from '../lib/marketRadar';
import {discoverRadar} from '../lib/radarDiscovery';
import {moonRead,moonContract,rotateMoonSymbols,standardMoonRoot} from '../lib/moonshot';
import {MODELS,modelPlan} from '../lib/middayModels';
import {VARIANTS,researchPlan,simulate} from '../lib/directionResearch';
import {deskSnapshot,deskPlan,track,SETTLE_MS} from '../lib/middayDesk';
import {etDaytimeMs,equitySession,isEquityTradingDay} from '../lib/marketData/session';
import {calloutSession,boatsCalloutSession,inCalloutSession} from '../lib/overnightSession';
import {scanPaused} from '../lib/scanHours';
import {robinhoodRow} from '../lib/robinhoodOvernight';
import {monitorPosition} from '../lib/overnightSwing/monitor';
import {entryWindow} from '../lib/overnightSwing/hours';
import {evaluateContract as swingContract} from '../lib/overnightSwing/contracts';
import {blackScholes,americanPrice,yearsToExpiry} from '../lib/crash/pricing';
import {evaluateContract as crashContract} from '../lib/crash/contracts';
import {SHORT_TERM_FILTERS} from '../lib/crash/config';
import {sizePosition} from '../lib/crash/sizing';
import {screenOption,shareSizing} from '../lib/premarket/smallAccount';
import {DEFAULT_CONFIG} from '../lib/premarket/config';
import {tagEt,buildDay} from '../lib/premarket/levels';
import {runScalp,runHold} from '../lib/premarket/engine';
import {parseFinnhubNews} from '../lib/finnhubNews';
import {parseBoatsSnapshots,parseTiingoBars} from '../lib/marketData/tiingo';

const N=Number(process.env.CASES??10000), seed=Number(process.env.SEED??20261227);
let x=seed>>>0; const rnd=()=>{x+=(0x6D2B79F5);let t=x;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;};
const int=(a:number,b:number)=>a+Math.floor(rnd()*(b-a+1)), choice=<T>(a:readonly T[])=>a[int(0,a.length-1)], round=(n:number)=>Math.round(n*100)/100;
const day='2026-12-23', now=new Date('2026-12-23T11:30:15-05:00'), ms=now.getTime(), iso=(off=0,t=ms)=>new Date(t+off).toISOString();
const check=(ok:unknown,msg:string)=>{if(!ok)throw Error(msg);};
const same=(a:unknown,b:unknown,msg:string)=>check(JSON.stringify(a)===JSON.stringify(b),msg);
const goodState=(d:any)=>['TRIGGERED','READY'].includes(d.state);
const results:any[]=[];
const totals:Record<string,number>={};
const count=(k:string)=>{totals[k]=(totals[k]??0)+1;};
const only=process.env.ONLY?.split(',');
function suite(name:string,f:(i:number)=>void){
 if(only&&!only.includes(name))return;
 x=(seed+name.split('').reduce((a,c)=>Math.imul(a,31)+c.charCodeAt(0),0))>>>0;
 let pass=0;const fail:Record<string,{count:number,examples:number[]}>={};const t=Date.now();
 for(let i=0;i<N;i++){try{f(i);pass++}catch(e){const msg=e instanceof Error?e.message:String(e);const k=fail[msg]??{count:0,examples:[]};k.count++;if(k.examples.length<4)k.examples.push(i);fail[msg]=k;}}
 const r={name,cases:N,pass,fail:N-pass,failures:fail,seconds:Math.round((Date.now()-t)/100)/10};results.push(r);console.log(JSON.stringify(r));if(process.env.OUT)writeFileSync(process.env.OUT,JSON.stringify({seed,results,totals},null,2));
}
function fixture(when=now,side:'call'|'put'=rnd()<.5?'call':'put'){
 const t=+when,d=side==='call'?1:-1,stamp=(o:number)=>iso(o,t),strike=100+d, root='SPY', exp='2026-12-24';
 const c:any={symbol:root+'261224'+(d===1?'C':'P')+String(strike*1000).padStart(8,'0'),expiration:exp,strike,type:side,delta:d*.3,gamma:.05,theta:-.05,vega:.02,iv:.2,volume:800,openInterest:2000,bid:.19,ask:.20,bidTime:stamp(-int(100,10000)),askTime:stamp(-int(100,10000)),greeksUpdated:stamp(-30000)};
 const p:any={id:'p',side,strategy:'Opening range breakout',kind:'structure',entryType:'breakout',entry:100+d*.01,stop:100-d*.7,target1:100+d*2,target2:100+d*3,exitBy:'15:50 ET',reasons:[],footprint:{volumeX:2,vwap:100-d*.2,priceVsVwapPct:d*.2},createdAt:stamp(-int(65000,120000)),status:'ENTERED',active:true,events:[{type:'ENTRY',at:stamp(-15000),price:100+d*.01,note:'model'}],exitPrice:null,resultR:null};
 const f:any={status:'TRIGGERED',reason:'fixture',observedAt:t-15000,plan:{side:d===1?'LONG':'SHORT',kind:'COMPRESSION',trigger:p.entry,stop:p.stop,preparedAt:t-120000,triggeredAt:t-15000},floor:99.3,ceiling:100.7,volumeX:1.2+rnd()*3,bias:d};
 const r:any={symbol:root,price:100+d*.05,quoteTime:stamp(-5000),completedBarTime:stamp(-15000),fresh:true,reason:'fixture',tape:null,activity:null,trades:[p],powerTrades:[],contracts:{call:side==='call'?[c]:[],put:side==='put'?[c]:[]},optionsOpen:true,smartFlowV4:f};
 const report:any={schema:'tradevi.trade-plans.v2',status:'LIVE',session:'REGULAR',optionsOpen:true,refreshSec:30,maxDataAgeSec:45,sessionDate:day,sessionLabel:'Regular',message:'',asOf:stamp(-15000),source:'Tradier',rows:[r]};
 return {c,p,f,r,report,d,side,stamp};
}
function bars(n:number,period=60,start=ms/1000-15-n*60,reg=int(0,5),mid=100){
 let price=mid; const d=rnd()<.5?1:-1; const out=[];
 for(let j=0;j<n;j++){const o=price, drift=reg===0?0:reg===1?d*.07:reg===2?d*.15:reg===3?Math.sin(j/3)*.1:reg===4?(j<n/2?d:-d)*.12:d*.02;
 const close=round(o+drift+(rnd()-.5)*(reg===2?.32:.13));const pad=.01+rnd()*(reg===2?.18:.06);
 out.push({time:Math.floor(start/period)*period+j*period,open:o,close,high:round(Math.max(o,close)+pad),low:round(Math.min(o,close)-pad),volume:int(30,300)*(reg===5&&j>n*.77?4:1)});price=close;}
 return out;
}
suite('Signal Desk',i=>{
 const {c,p,f,r,report,d,side,stamp}=fixture();const k=i%20;let budget=25,mode:any='all';
 if(k===1)r.quoteTime=stamp(-int(46000,1000000));
 if(k===2)r.completedBarTime=stamp(int(1,90000));
 if(k===3)report.asOf=stamp(-int(91000,2000000));
 if(k===4)r.optionsOpen=false;
 if(k===5)r.contracts[side]=[{...c,bidTime:stamp(-61000)}];
 if(k===6)r.contracts[side]=[{...c,symbol:'SPY1'+c.symbol.slice(3)}];
 if(k===7)r.contracts[side]=[{...c,delta:-c.delta}];
 if(k===8)budget=20;
 if(k===9)mode='0dte';
 if(k===10)r.smartFlowV4={...f,volumeX:rnd()*1.19};
 if(k===11)r.smartFlowV4={...f,bias:-d,plan:{...f.plan,side:d===1?'SHORT':'LONG'}};
 if(k===12)r.price=p.entry+d*(.18+rnd()*.3);
 if(k===13)r.price=p.stop-d*.03;
 if(k===14)r.trades=[{...p,target2:p.target1-d*.05}];
 if(k===15)r.trades=[{...p,events:[{...p.events[0],at:stamp(1000)}]}];
 if(k===16)r.trades=[{...p,status:'SETUP',events:[]}];
 if(k===17)r.trades=[{...p,status:'ENTERED',events:[{...p.events[0],at:stamp(-15000)}]}],r.price=p.entry-d*.45;
 if(k===18)r.trades=[{...p,createdAt:stamp(-60000),events:[{...p.events[0],at:stamp(-90000)}]}];
 if(k===19)r.smartFlowV4={...f,plan:{...f.plan,preparedAt:ms+60000,triggeredAt:ms+120000}};
 const z=decideDesk(r,report,now,budget,mode);count('desk '+z.state);
 if(k===0)check(z.state==='TRIGGERED','valid entry must qualify');
 else if(k===16)check(z.state==='READY','setup must be READY');
 else if(k===17)check(!goodState(z),'entered plan price retreated below trigger');
 else if(k===18)check(!goodState(z),'entry event precedes setup creation');
 else if(k===19)check(!goodState(z),'future internal flow timestamps');
 else check(!goodState(z),'blocked gate '+k+' yielded actionable state');
 if(goodState(z))check(z.checks.every(a=>a.pass===true)&&z.contract&&z.premium?.t1?.profitable,'qualified signal evidence incomplete');
});
suite('Smart Flow v4',i=>{
 const a=bars(int(28,66)),b=a.slice(0,int(16,a.length-1)),t=new Date((b.at(-1)!.time+60)*1000+100);
 const x=scanSmartFlowV4(b,t),y=scanSmartFlowV4(a,t);same(x,y,'future/unfinished bars alter read');
 const p=replaySmartFlowV4(a,.01),q=replaySmartFlowV4(b,.01);same(p.slice(0,b.length),q,'prefix causality');
 for(const v of p){count('flow '+v.status);if(v.plan){const d=v.plan.side==='LONG'?1:-1;check(d*(v.plan.trigger-v.plan.stop)>0,'nonpositive risk');if(v.status==='TRIGGERED')check(v.plan.triggeredAt!>v.plan.preparedAt&&v.plan.triggeredAt===v.observedAt,'setup and trigger ordering');}}
 if(i%3===0){const g=[...b];g.pop();check(scanSmartFlowV4(g,new Date(+t+90001)).status==='UNAVAILABLE','stale candles accepted');}
});
suite('Calls/Puts trade plans',i=>{
 const a=bars(int(40,90),60,Date.parse(day+'T14:30:00Z')/1000);
 const side=choice(['call','put'] as const),len=int(20,a.length-1),cut=(a[len-1].time+60)*1000;
 const opts={...LIVE_PLAN,exitMinute:950},prefix=planTrades(a.slice(0,len),side,opts),full=planTrades(a,side,opts);
 const snapshot=(v:any[])=>v.filter(p=>Date.parse(p.createdAt)<=cut).map(p=>({id:p.id,entry:p.entry,stop:p.stop,target1:p.target1,target2:p.target2,events:p.events.filter((e:any)=>Date.parse(e.at)<=cut)}));
 same(snapshot(prefix),snapshot(full),'future bars change historical setup or events');
 for(const p of full){count('core '+p.status);check(p.events.every((e,j)=>j===0||Date.parse(e.at)>=Date.parse(p.events[j-1].at)),'out-of-order events');check(p.events.filter(e=>e.type==='ENTRY').length<=1,'duplicate entries');}
});
suite('Option contract screen',i=>{
 const {c,side,d}=fixture();const k=i%14;
 if(k===1)c.bid=0;if(k===2)c.ask=.18;if(k===3)c.volume=49;if(k===4)c.openInterest=99;if(k===5)c.delta=d*.199;if(k===6)c.delta=d*.701;if(k===7)c.bidTime=iso(-61000);if(k===8)c.expiration='2026-12-22';if(k===9)c.delta=-d*.3;if(k===10)c.volume=NaN;if(k===11)c.openInterest=Infinity;if(k===12)c.expiration='2026-12-32';if(k===13)c.ask=NaN;
 const out=expiryCandidates(pickContracts([c],side,day,270,{now,maxAgeSec:60}),'all',{now,maxAgeSec:60});
 check(out.length===(k===0?1:0),'invalid contract passes case '+k);
});
suite('Premium exit targets',i=>{
 const {c,p,r,d}=fixture();const k=i%8;let spot=r.price, when=now;let tick=choice([.01,.05,.10] as const);
 if(k===1)c.bidTime=iso(-61000);if(k===2)c.askTime=iso(6000);if(k===3)c.bid=c.ask+.01;if(k===4)p.stop=spot+d*.2;if(k===5)p.target1=spot-d*.6;if(k===6)p.exitBy='11:35 ET';
 if(k===7){p.target1=100+d*(.5+rnd()*3);p.target2=p.target1+d*(.1+rnd()*3);}
 const z=optionExitTargets(c,spot,p,when,15,tick);
 if(k>=1&&k<=6)check(z===null,'invalid price scenario accepted '+k);
 else {check(z!==null,'valid scenario unavailable');if(z?.t1?.limit!=null){check(Math.abs(z.t1.limit/tick-Math.round(z.t1.limit/tick))<1e-7,'limit violates tick');check(z.t1.pnl===round((z.t1.limit-c.ask)*100-.1),'incorrect net P&L');}if(z?.t2?.limit!=null&&z.t1?.limit!=null)check(z.t2.limit>=z.t1.limit,'target2 lower premium than target1');}
});
suite('Power Hour',i=>{
 const power=new Date('2026-12-23T14:45:15-05:00'),{p,c,r,report,f,d,side,stamp}=fixture(power);
 p.exitBy='15:20 ET';r.powerTrades=[p];r.gex={expiration:day,asOf:stamp(-15000),status:'CONFIRMED',reason:'fixture',side,calls:d===1?10:2,puts:d===1?2:10,ratio:5,coverage:1,levels:[],trigger:100,invalidation:99,nearest:102,target:103,volumeRatio:2,checks:{imbalance:true,breakout:true,volume:true,target:true,data:true}};
 const k=i%9;
 if(k===1)r.powerTrades=[];if(k===2)r.gex.side=d===1?'put':'call';if(k===3)r.gex.asOf=stamp(-91000);if(k===4)r.gex.checks.volume=false;if(k===5)r.smartFlowV4={...f,plan:{...f.plan,side:d===1?'SHORT':'LONG'}};if(k===6)r.quoteTime=stamp(-61000);if(k===7)r.optionsOpen=false;if(k===8){r.smartFlowV4=undefined;}
 const z=decidePowerHour(r,report,power);const desk=decideDesk(r,report,power,25,'all');
 check(k===0||k===8?z.confirmed:!z.confirmed,'power gate '+k);
 check(k===0?desk.state==='TRIGGERED':!goodState(desk),'desk power gate '+k);
});
const gnow=new Date('2026-12-23T09:36:10-05:00'),gstart=Date.parse(day+'T14:30:00Z')/1000;
suite('GEX and opening range',i=>{
 const d=rnd()<.5?1:-1,spot=100+d*.3,ts=iso(-5000,+gnow);
 const a=Array.from({length:6},(_,j)=>({time:gstart+j*60,high:j===5?Math.max(100.12,spot+.01):100.1,low:j===5?Math.min(99.88,spot-.01):99.9,close:j===5?spot:100}));
 const l:any[]=[{strike:102,expiration:day,side:'call',gamma:.05,openInterest:d===1?1000:100,updatedAt:ts,multiplier:100},{strike:98,expiration:day,side:'put',gamma:.05,openInterest:d===1?100:1000,updatedAt:ts,multiplier:100}];
 const k=i%7;let vol=2,complete=true;
 if(k===1)a.splice(2,1);if(k===2)l[0].expiration='2026-12-24';if(k===3)l[1].updatedAt=iso(-1900000,+gnow);if(k===4)vol=1.19;if(k===5)complete=false;if(k===6){l[0].gamma=-1;}
 const z=gexRead(l,a,spot,gnow,vol,complete);
 check(k===0?z.status==='CONFIRMED'&&z.side===(d===1?'call':'put'):z.status!=='CONFIRMED','gamma confirmation gate '+k);
 check(z.levels.every(v=>v.call>=0&&v.put>=0),'negative gross gamma');
});
suite('Moonshot discovery',i=>{
 const a=bars(40),time=(a.at(-1)!.time+60)*1000+500,at=new Date(time),k=i%8;
 const q:any={symbol:'RKLB',price:a.at(-1)!.close,change:2,volume:500000,avgVolume:500000,quoteTime:iso(-500,time),type:'stock',exchange:'Q'};
 if(k===1)q.quoteTime=iso(-61000,time);if(k===2)q.quoteTime=iso(6000,time);if(k===3)q.type='etf';if(k===4)a.splice(a.length-3,1);if(k===5)q.change=13;
 const z=moonRead(q,a,null,time,1);count('moon '+z.state);
 if(k>=1&&k<=4)check(z.state==='WAIT','invalid data moonshot state '+k);
 if(k===5)check(z.state!=='TRIGGERED','chase accepted');
 const future={...a.at(-1)!,time:a.at(-1)!.time+60,high:a.at(-1)!.high+20};
 same(z,moonRead(q,[...a,future],null,time,1),'unfinished candle flips moonshot');
 const {c,side}=fixture(at);c.symbol=c.symbol.replace('SPY','RKLB');c.bidTime=c.askTime=at.toISOString();
 if(k===6)c.delta=-c.delta;
 if(k===7)c.openInterest=Infinity;
 const pick=moonContract([c],side,100,at,25,'all');
 if(k>=6)check(!pick,'invalid moonshot option gate '+k);
 if(pick)check(pick.ask!*100<=25&&standardMoonRoot(pick.symbol,'RKLB'),'moon budget/root');
});
suite('Market Radar and news',i=>{
 const a=bars(25),time=(a.at(-1)!.time+60)*1000,at=new Date(time),k=i%8;
 const q:any={symbol:'RKLB',price:20,change:2.5,volume:int(300000,900000),avgVolume:300000,quoteTime:iso(-5000,time),type:'stock',exchange:'Q'};
 const raw:any={headline:'RKLB announces contract',url:'https://example.test/news',datetime:time/1000-300,related:'RKLB,SPY',source:'test'};
 if(k===1)raw.datetime=time/1000+1;if(k===2)raw.datetime=time/1000-86401;if(k===3)raw.url='javascript:alert(1)';if(k===4)q.quoteTime=iso(1000,time);if(k===5)q.change=13;if(k===6)q.symbol='SPY';if(k===7)q.type='etf';
 const headlines=parseFinnhubNews([raw,raw],time);check(k>=1&&k<=3?headlines.length===0:headlines.length===1,'news freshness/dedup/exclusion');
 const out=discoverRadar([q],headlines,at,'fixture');check(k>=4?out.length===0:out.length===1,'radar filter '+k);
 const p=radarPressure(a,time);check(!p||Math.abs(p.pressure)<=1+1e-9&&p.volumeX>=0,'pressure bounds');
 same(p,radarPressure([...a,{...a.at(-1)!,time:a.at(-1)!.time+60}],time),'future candle alters pressure');
});
suite('11:30 forecasting and models',i=>{
 const start=Date.parse(day+'T14:30:00Z')/1000,a=bars(72,300,start),s=etDaytimeMs(day,690);
 const model=MODELS[i%MODELS.length],cfg=VARIANTS[i%VARIANTS.length],t=etDaytimeMs(day,cfg.at),cut=a.filter(b=>(b.time+300)*1000<=t);
 const f=modelPlan(model,a,day,s);same(f,modelPlan(model,a.slice(0,24),day,s),'six-model causal '+model);
 check(modelPlan(model,a,day,s-1)===null,'early forecast '+model);
 const plan=researchPlan(cfg,day,a,[a,a],[],t);
 same(plan,researchPlan(cfg,day,cut,[cut,cut],[],t),'variant causal '+cfg.id);
 check(researchPlan(cfg,day,a,[a,a],[],t-1).plan===null,'early variant '+cfg.id);
 const k=i%5,asOf=k===0?s-1:s;
 const data=k===1?a.filter((_,j)=>j!==7):a;
 const z=deskSnapshot(data,day,s+SETTLE_MS,asOf,k===2?'yahoo':'tradier');
 if(k<3)check(z.status!=='REVIEW','early/missing/delayed mid-day review '+k);
 const p=deskPlan(a,day,s).plan;if(p){count('midday setup '+p.side);const outcome=simulate({...VARIANTS[16]},day,a,p);if(outcome){check(Number.isFinite(outcome.r),'invalid midpoint replay R');count('midday simulated '+outcome.outcome);}}
});
suite('Session clocks, holidays and 0DTE',i=>{
 const cases=[['2026-12-23',960,true],['2026-12-24',780,true],['2026-12-25',0,false],['2026-12-27',0,false],['2026-07-06',960,true],['2027-11-26',780,true]] as const;
 const [date,close,trading]=cases[i%cases.length];const m=int(360,1080),d=new Date(etDaytimeMs(date,m)),z=equitySession(d);
 check(z.tradingDay===trading&&z.minutesEt===m&&z.todayEt===date,'calendar/DST mismatch');
 check((z.session==='REGULAR')===(trading&&m>=570&&m<close),'regular open vs oracle');
 check((powerWindow(d)==='open')===(trading&&close===960&&m>=878&&m<920),'power open window');
 const {c}=fixture(d);c.expiration=date;c.bidTime=c.askTime=d.toISOString();c.delta=.30;
 const out=expiryCandidates([c],'0dte',{now:d,maxAgeSec:60});check((out.length>0)===(trading&&m>=580&&m<=close-60),'0DTE cutoff');
 const s=calloutSession(d);check(s.kind==='CLOSED'||inCalloutSession(+d/1000,s),'session does not include current time');
});
suite('Robinhood BOATS',i=>{
 const nt=new Date('2026-12-23T01:30:00Z'),t=+nt,k=i%8;
 const q:any={symbol:'SOFI',price:20,quoteTime:'2026-12-22T21:00:00Z',high:21,low:19,changePercent:1};
 const b:any={ticker:'SOFI',last:20.2,lastSaleTimestamp:iso(-int(100,50000),t),bid:20.19,ask:20.2,quoteTimestamp:iso(-int(100,50000),t),prevClose:20,prevDate:'2026-12-22',volume:200,open:20,high:20.3,low:19.9};
 if(k===1)b.lastSaleTimestamp=iso(-61000,t);if(k===2)b.quoteTimestamp=iso(-61000,t);if(k===3)b.quoteTimestamp=iso(6000,t);if(k===4)b.ask=21;if(k===5)b.bid=21;if(k===6)b.lastSaleTimestamp=null;if(k===7)b.ticker='OTHER';
 const z=robinhoodRow('SOFI',q,b,nt);check(k===0?z.status==='WATCH':z.status!=='WATCH','BOATS verification '+k);
 if(k>=1&&k<=3)check(z.atsLast===null,'stale/future ATS appears live');
});
suite('Overnight swing contracts and monitoring',i=>{
 const t=ms,k=i%10;const side=choice(['put','call'] as const),d=side==='call'?1:-1;
 const ctx:any={underlying:'SPY',today:day,exitDate:'2026-12-24',now,budget:50,spot:100};
 const c:any={symbol:'SPY261228'+(d===1?'C':'P')+'00100000',option_type:side,expiration_date:'2026-12-28',strike:100,bid:.24,ask:.25,bid_date:t-1000,ask_date:t-1000,volume:1000,open_interest:1000,greeks:{delta:d*.3,theta:-.01,mid_iv:.3,gamma:.05}};
 if(k===1)c.ask=NaN;if(k===2)c.greeks.delta=NaN;if(k===3)c.volume=NaN;if(k===4)c.open_interest=Infinity;if(k===5)c.bid_date=t-181000;if(k===6)c.greeks.delta=-d*.3;if(k===7)c.expiration_date='2026-12-24';if(k===8)ctx.budget=10;
 const result=swingContract(c,side,ctx);check(k===0||k===9?!('reject'in result):'reject'in result,'swing contract rejection '+k);
 const pos:any={symbol:'SPY',side,strike:100,expiration:'2026-12-28',entryPrice:.25,entryUnderlying:100,invalidation:100-d,target:100+d,iv:.3,enteredAt:iso(-3600000)};
 const p={price:100+d*.1,time:k===9?iso(61000):iso(-5000),source:'synthetic'};
 const m=monitorPosition(pos,p,now);
 if(k===9)check(m.status==='STALE'||m.status==='NO DATA','future overnight print considered current');
});
suite('Crash pricing and risk',i=>{
 const S=50+rnd()*500,K=S*(.8+rnd()*.4),T=(2+rnd()*90)/365,sigma=.1+rnd()*.9,r=.04,q=.01;
 const input={S,K,T,sigma,r,q,type:'put' as const};const put=blackScholes(input),call=blackScholes({...input,type:'call'});
 check(put.price>=-1e-6&&call.price>=-1e-6&&Math.abs(call.price-put.price-S*Math.exp(-q*T)+K*Math.exp(-r*T))<.0001,'Black-Scholes parity');
 check(put.delta<=0&&call.delta>=0&&put.gamma>=0,'Greek signs');
 const am=americanPrice(input,50);check(am>=Math.max(K-S,0)-1e-6&&am<=K+.00001,'American price bounds');
 const budget=10+rnd()*100,fee=.05,ask=.05+rnd(),size=sizePosition(ask,{accountEquity:1000,maxRiskPerTrade:budget,feePerContract:fee});
 check(size.premiumAtRisk<=budget+1e-9&&size.affordable>=0,'risk sizing');
 const k=i%4,cc:any={symbol:'SPY',underlying:'SPY',type:'put',strike:K,expiration:'2027-01-22',dte:30,bid:.2,ask:.21,volume:1000,openInterest:1000,delta:-.3,gamma:.05,theta:-.01,vega:.05,iv:.2,greeksUpdatedAt:iso(-60000),source:'fixture'};
 if(k===1)cc.bid=0;if(k===2)cc.ask=NaN;if(k===3)cc.delta=NaN;
 const z=crashContract(cc,{underlyingPrice:S,realizedVol20:.2,atmIv:.2,sessionOpen:true,now},SHORT_TERM_FILTERS);if(k>0)check(!z.passes,'unsafe crash option accepted '+k);
 if(z.quality!==null)check(Number.isFinite(z.quality)&&z.quality>=0&&z.quality<=100,'quality out of bounds');
});
suite('Pre-Market Sniper',i=>{
 const c:any={symbol:'SPY',underlying:'SPY',type:'call',strike:100,expiration:'2026-12-24',dte:1,bid:.19,ask:.20,volume:1000,openInterest:1000,delta:.40};
 const cfg={...DEFAULT_CONFIG.small,balance:50,maxRiskUsd:35};const k=i%9;
 if(k===1)c.bid=0;if(k===2)c.bid=.30;if(k===3)c.ask=5;if(k===4)c.delta=NaN;if(k===5)c.dte=-1;if(k===6)c.openInterest=NaN;if(k===7)c.volume=NaN;if(k===8)c.delta=.001;
 const z=screenOption(c,cfg,480);
 const start=Date.parse(day+'T11:30:00Z')/1000, a=tagEt(bars(45,60,start)),cut=int(15,39),prefix=a.slice(0,cut);
 const at=prefix.at(-1)!.mins+1;
 const full=buildDay(a,day,at),partial=buildDay(prefix,day,at);
 const compact=(v:any[])=>v.map(p=>({id:p.id,events:p.events,createdAt:p.createdAt,filledAt:p.filledAt}));
 same(compact(runScalp('SPY',full,DEFAULT_CONFIG,()=> 'mixed')),compact(runScalp('SPY',partial,DEFAULT_CONFIG,()=> 'mixed')),'premarket scalp look-ahead');
 same(compact(runHold('SPY',full,DEFAULT_CONFIG,()=> 'mixed')),compact(runHold('SPY',partial,DEFAULT_CONFIG,()=> 'mixed')),'premarket hold look-ahead');
 check(k===0?z.ok:!z.ok,'premarket contract rejection '+k);
 const price=1+rnd()*150,stop=price*(.9+rnd()*.09),s=shareSizing(price,stop,cfg);check(s.costUsd<=cfg.balance+1e-8&&s.riskUsd<=cfg.maxRiskUsd+1e-8,'share risk bounds');
});
suite('Provider payload normalization',i=>{
 const k=i%7,t='2026-12-22T20:30:00Z';const raw:any={ticker:'SOFI',last:20,lastSaleTimestamp:t,bidPrice:19.99,askPrice:20,quoteTimestamp:t,prevClose:19,prevDate:'2026-12-22',volume:1000};
 if(k===1)raw.last=NaN;if(k===2)raw.bidPrice=Infinity;if(k===3)raw.askPrice='20';if(k===4)raw.volume=Infinity;if(k===5)raw.lastSaleTimestamp=null;if(k===6)raw.ticker='';
 const rows=parseBoatsSnapshots([raw]);for(const r of rows){check([r.last,r.bid,r.ask,r.volume].every(v=>v===null||Number.isFinite(v)),'nonfinite BOATS numeric');if(k===6)check(!!r.ticker,'missing ticker retained');}
 const q=radarNews([{title:'News',url:'https://example.com',tickers:['RKLB','SPY'],publishedDate:iso(-1000)}],ms);check(q.length===1&&q[0].symbol==='RKLB','news ticker quality');
});
console.log(JSON.stringify({summary:{cases:results.reduce((s,r)=>s+r.cases,0),pass:results.reduce((s,r)=>s+r.pass,0),fail:results.reduce((s,r)=>s+r.fail,0)},totals}));

if(results.some(r=>r.fail>0)) process.exitCode=1;
