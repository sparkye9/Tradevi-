import assert from 'node:assert/strict';
import type {ScanReport,ScanRow} from '../app/api/options/callouts/route';
import type {PlanBar,PlannedTrade} from '../lib/tradePlan';
import type {TradierContract} from '../lib/tradier';
import {decideDesk,deskFeed,deskWatchContract,rankDesk} from '../lib/signalDesk';
const at=new Date('2026-12-23T11:30:15-05:00'),ms=at.getTime();
const iso=(offset=0)=>new Date(ms+offset).toISOString();
const now=at;
const plan:PlannedTrade={id:'p',side:'call',strategy:'Opening range breakout',kind:'structure',entryType:'breakout',entry:100.01,stop:99.3,target1:102,target2:103,exitBy:'15:50 ET',reasons:[],footprint:{volumeX:2,vwap:99.8,priceVsVwapPct:.2},createdAt:iso(-120000),status:'ENTERED',active:true,events:[{type:'ENTRY',at:iso(-15000),price:100.01,note:'model entry'}],exitPrice:null,resultR:null};
const contract:TradierContract={symbol:'SPY261224C00101000',expiration:'2026-12-24',strike:101,type:'call',delta:.3,gamma:.05,theta:-.05,vega:.02,iv:.2,volume:800,openInterest:2000,bid:.19,ask:.20,bidTime:iso(-5000),askTime:iso(-5000),greeksUpdated:iso(-30000)};
const flow:NonNullable<ScanRow['smartFlowV4']>={status:'TRIGGERED',reason:'Closed structure',observedAt:ms-15000,plan:{side:'LONG',kind:'COMPRESSION',trigger:100.01,stop:99.3,preparedAt:ms-120000,triggeredAt:ms-15000},floor:99.3,ceiling:100.01,volumeX:2,bias:1};
const row:ScanRow={symbol:'SPY',price:100.05,quoteTime:iso(-5000),completedBarTime:iso(-15000),fresh:true,reason:'fixture',tape:null,activity:null,trades:[plan],powerTrades:[],contracts:{call:[contract],put:[]},optionsOpen:true,smartFlowV4:flow};
const report:ScanReport={schema:'tradevi.trade-plans.v2',status:'LIVE',session:'REGULAR',optionsOpen:true,refreshSec:30,maxDataAgeSec:45,sessionDate:'2026-12-23',sessionLabel:'Regular',message:'',asOf:iso(-15000),source:'Tradier',rows:[row]};
const decide=(r:Partial<ScanRow>={},rp:Partial<ScanReport>={},budget=25,mode:'all'|'0dte'|'1dte'|'next-session'='all',time=now)=>decideDesk({...row,...r},{...report,...rp},time,budget,mode);
const good=decide();
assert.equal(good.state,'TRIGGERED',good.reason);
assert.equal(good.contract?.symbol,contract.symbol);
assert.ok(good.premium?.t1?.profitable);
assert.ok(good.checks.every(c=>c.pass===true));
assert.equal(decide({trades:[{...plan,status:'SETUP',events:[]}]}).state,'READY');
assert.equal(decide({smartFlowV4:{...flow,volumeX:null}}).state,'PREPARE');
assert.equal(decide({smartFlowV4:{...flow,volumeX:1.1}}).state,'PREPARE');
assert.equal(decide({smartFlowV4:{...flow,bias:0}}).state,'PREPARE');
assert.equal(decide({smartFlowV4:{...flow,status:'PREPARE'}}).state,'PREPARE');
assert.equal(decide({smartFlowV4:{...flow,observedAt:ms+1000}}).state,'PREPARE');
assert.equal(decide({smartFlowV4:{...flow,plan:{...flow.plan!,side:'SHORT'},bias:-1}}).state,'WAIT');
assert.equal(decide({trades:[plan,{...plan,id:'short',side:'put',entry:100,stop:101,target1:98,target2:97}]}).state,'WAIT');
assert.equal(decide({trades:[{...plan,events:[{...plan.events[0],at:iso(3000)}]}]}).state,'WAIT');
assert.equal(decide({quoteTime:iso(-46000)}).state,'WAIT');
assert.equal(decide({completedBarTime:iso(1000)}).state,'WAIT');
assert.equal(decide({completedBarTime:undefined}).state,'WAIT');
assert.equal(decide({}, {asOf:iso(-91000)}).state,'WAIT');
assert.equal(decide({}, {sessionDate:'2026-12-22'}).state,'WAIT');
assert.equal(decide({contracts:{call:[{...contract,askTime:iso(-61000)}],put:[]}}).state,'PREPARE');
assert.equal(decide({contracts:{call:[{...contract,bidTime:iso(3000)}],put:[]}}).state,'PREPARE');
assert.equal(decide({contracts:{call:[{...contract,symbol:'SPY1261224C00101000'}],put:[]}}).state,'PREPARE');
assert.equal(decide({contracts:{call:[{...contract,delta:-.3}],put:[]}}).state,'PREPARE');
assert.equal(decide({}, {},20).state,'PREPARE'); // fees included
assert.equal(decide({}, {},25,'0dte').state,'PREPARE');
assert.equal(decide({}, {},25,'1dte').state,'TRIGGERED');
assert.equal(decide({trades:[{...plan,target1:100.10,target2:100.2}]}).state,'PREPARE'); // negative/unknown premium under stress
assert.equal(decide({price:100.3}).state,'MANAGE');
assert.equal(decide({price:99.1}).state,'EXIT');
assert.equal(decide({trades:[{...plan,events:[{...plan.events[0],at:iso(-121000)}]}]}).state,'MANAGE');
assert.equal(decide({trades:[{...plan,exitBy:'11:30 ET'}]}).state,'PREPARE'); // no active eligible plan, early flow only
assert.equal(decide({trades:[]}).state,'PREPARE');
assert.equal(decide({trades:[],smartFlowV4:undefined}).state,'WAIT');
assert.equal(decide({trades:[{...plan,status:'STOPPED',active:false,events:[...plan.events,{type:'STOP',at:iso(-15000),price:99.3,note:'model stop'}]}]}).state,'EXIT');
const sunday=new Date('2026-12-27T18:00:00-05:00');
assert.equal(deskFeed(report,sunday).feed,'CLOSED');
assert.equal(decide({}, {},25,'all',sunday).state,'WAIT');
assert.equal(deskFeed(null,now).feed,'LOADING');
assert.equal(deskFeed(null,now,true).feed,'UNAVAILABLE');
const power=new Date('2026-12-23T14:45:15-05:00'),pm=power.getTime(),ps=(x:number)=>new Date(pm+x).toISOString();
const pp={...plan,createdAt:ps(-60000),events:[{...plan.events[0],at:ps(-15000)}],exitBy:'15:20 ET'};
const pc={...contract,bidTime:ps(-5000),askTime:ps(-5000)};
const pr={...report,asOf:ps(-15000)};
const chart=(entryAt:string,up=true):PlanBar[]=>{const end=Date.parse(entryAt)/1000;return Array.from({length:40},(_,i)=>{const k=99.6+i*.01,d=up?1:-1,m=(n:number)=>up?n:200-n;return {time:end-(40-i)*60,open:m(k),close:m(k+.06),high:up?k+.08:200-(k-.02),low:up?k-.02:200-(k+.08),volume:i===39?2000:1000}})};
const prow={...row,chartBars:chart(pp.events[0].at),quoteTime:ps(-5000),completedBarTime:ps(-15000),trades:[pp],powerTrades:[],contracts:{call:[pc],put:[]},smartFlowV4:{...flow,observedAt:pm-15000}};
assert.equal(deskFeed(pr,power).session,'POWER');
assert.notEqual(decideDesk(prow,pr,power,25,'all').state,'TRIGGERED'); // no ordinary plan substitution
assert.notEqual(decideDesk({...prow,powerTrades:[pp],chartBars:[]},pr,power,25,'all').state,'TRIGGERED'); // no independent bar confirmation when gamma unavailable
assert.equal(decideDesk({...prow,powerTrades:[pp]},pr,power,25,'all').state,'TRIGGERED'); // both held-volume close and independent Smart Flow agree despite no unsigned GEX
assert.notEqual(decideDesk({...prow,powerTrades:[pp],smartFlowV4:undefined},pr,power,25,'all').state,'TRIGGERED');
const gex:NonNullable<ScanRow['gex']>={expiration:'2026-12-23',asOf:ps(-15000),status:'CONFIRMED',reason:'fixture',side:'call',calls:10,puts:2,ratio:5,coverage:1,levels:[{strike:102,call:10,put:1,untouchedCall:true,untouchedPut:true},{strike:99,call:1,put:5,untouchedCall:true,untouchedPut:true}],trigger:100,invalidation:99,nearest:102,target:103,volumeRatio:2,checks:{imbalance:true,breakout:true,volume:true,target:true,data:true}};
assert.equal(decideDesk({...prow,powerTrades:[pp],gex},pr,power,25,'all').state,'TRIGGERED');
assert.notEqual(decideDesk({...prow,powerTrades:[pp],gex:{...gex,side:'put'}},pr,power,25,'all').state,'TRIGGERED');
assert.equal(rankDesk([decide({trades:[]}),good])[0].state,'TRIGGERED');
assert.equal(good.checks.length,6);
console.log('Signal Desk: 40+ causal, pricing, conflict, budget, liquidity, expiration, session, premium stress and Power Hour assertions passed.');

// Direction symmetry and late-day or holiday safeguards.
const putPlan:PlannedTrade={...plan,id:'put',side:'put',entry:99.99,stop:100.7,target1:98,target2:97,events:[{...plan.events[0],price:99.99}]};
const putContract:TradierContract={...contract,symbol:'SPY261224P00099000',strike:99,type:'put',delta:-.3};
const putFlow:NonNullable<ScanRow['smartFlowV4']>={...flow,bias:-1,plan:{...flow.plan!,side:'SHORT',trigger:99.99,stop:100.7}};
const putResult=decide({price:99.95,trades:[putPlan],contracts:{call:[],put:[putContract]},smartFlowV4:putFlow});
assert.equal(putResult.state,'TRIGGERED',putResult.reason);
assert.equal(putResult.side,'put');
assert.ok(putResult.premium?.t1?.profitable);
assert.equal(decide({trades:[{...plan,target2:101.5}]}).state,'PREPARE'); 
const pre=new Date('2026-12-23T08:30:15-05:00'),preMs=pre.getTime(),preStamp=(x:number)=>new Date(preMs+x).toISOString();
const preReport:ScanReport={...report,session:'PREMARKET',asOf:preStamp(-15000),maxDataAgeSec:300,optionsOpen:true};
const preRow:ScanRow={...row,quoteTime:preStamp(-5000),completedBarTime:preStamp(-15000),smartFlowV4:{...flow,observedAt:preMs-15000}};
const preResult=decideDesk(preRow,preReport,pre,25,'all');
assert.equal(preResult.state,'PREPARE');assert.equal(preResult.contract,null);
const late=new Date('2026-12-23T15:10:15-05:00'),lm=late.getTime(),ls=(x:number)=>new Date(lm+x).toISOString();
const latePlan={...pp,createdAt:ls(-60000),events:[{...pp.events[0],at:ls(-15000)}]};
const lateGex={...gex,asOf:ls(-15000)};
const sameDay={...contract,expiration:'2026-12-23',symbol:'SPY261223C00101000',delta:.3,bidTime:ls(-5000),askTime:ls(-5000)};
const lateRow={...prow,powerTrades:[latePlan],quoteTime:ls(-5000),completedBarTime:ls(-15000),chartBars:chart(latePlan.events[0].at),smartFlowV4:{...flow,observedAt:lm-15000},gex:lateGex,contracts:{call:[sameDay],put:[]}};
assert.notEqual(decideDesk(lateRow,{...report,asOf:ls(-15000)},late,25,'0dte').state,'TRIGGERED');
assert.equal(deskFeed(report,new Date('2026-12-25T11:30:00-05:00')).feed,'CLOSED');
console.log('Additional put symmetry, extended-hours research, 0DTE cutoff and holiday checks passed.');

// Feed diagnostics must remain visible without weakening the entry gate.
const failed:ScanReport={...report,status:'UNAVAILABLE',message:'Tradier quotes failed',rows:[]};
assert.deepEqual(deskFeed(failed,now),{feed:'UNAVAILABLE',session:'REGULAR',reason:'Tradier quotes failed'});
assert.equal(decideDesk(row,failed,now,25,'all').state,'WAIT');
const partial:ScanReport={...report,message:'Partial scan: 1/2 symbols have fresh price and bar data.'};
assert.equal(deskFeed(partial,now).reason,partial.message);
assert.equal(decideDesk(row,partial,now,25,'all').state,'TRIGGERED');
assert.equal(decideDesk({...row,fresh:false},partial,now,25,'all').state,'WAIT');
console.log('Provider error and partial-scan messages verified; stale or unavailable feeds cannot trigger entries.');

// Watchlist data remains research only, even when a contract fits the budget.
const watchRow={...row,trades:[],watchContracts:{call:[contract],put:[]}};
const watchReport={...report,rows:[watchRow]};
const watchRead=decideDesk(watchRow,watchReport,now,25,'1dte');
assert.equal(watchRead.state,'PREPARE');
assert.equal(watchRead.contract,null);
assert.equal(deskWatchContract(watchRow,watchReport,now,25,'1dte',watchRead)?.symbol,contract.symbol);
assert.equal(deskWatchContract(watchRow,watchReport,now,10,'1dte',watchRead),null);
assert.equal(deskWatchContract(watchRow,{...watchReport,status:'UNAVAILABLE'},now,25,'1dte',watchRead),null);
assert.equal(deskWatchContract({...watchRow,watchContracts:{call:[{...contract,bidTime:iso(-61000)}],put:[]}},watchReport,now,25,'1dte',watchRead),null);
assert.equal(deskWatchContract(watchRow,watchReport,now,25,'0dte',watchRead),null);
console.log('Early watch contract is budget- and quote-gated, never qualified as an entry.');

// Timed profiles never borrow ordinary-session plans, never count pending
// patterns as entries, and require a genuinely closed held trigger and volume.
for(const [window,time,exit,key] of [
 ['morning','2026-12-23T10:15:15-05:00','10:45 ET','morningTrades'],
 ['afternoon','2026-12-23T14:15:15-05:00','14:38 ET','afternoonTrades']
] as const){
 const t=new Date(time),at=t.getTime(),stamp=(x:number)=>new Date(at+x).toISOString();
 const p={...plan,createdAt:stamp(-60000),exitBy:exit,events:[{...plan.events[0],at:stamp(-15000)}]};
 const bars=chart(p.events[0].at),c={...contract,bidTime:stamp(-5000),askTime:stamp(-5000)};
 const rr={...row,[key]:[p],trades:[plan],chartBars:bars,quoteTime:stamp(-5000),completedBarTime:stamp(-15000),contracts:{call:[c],put:[]},smartFlowV4:undefined};
 const rp={...report,asOf:stamp(-15000)};
 const result=decideDesk(rr,rp,t,25,'all',window);
 assert.equal(result.state,'TRIGGERED',window+' '+result.reason);
 assert.ok(result.observedEntry);
 assert.equal(decideDesk(rr,rp,t,10,'all',window).state,'PREPARE');
 assert.ok(decideDesk(rr,rp,t,10,'all',window).observedEntry,'Underlying confirmation stays visible despite option budget');
 assert.notEqual(decideDesk({...rr,[key]:[]},rp,t,25,'all',window).state,'TRIGGERED');
 assert.notEqual(decideDesk({...rr,chartBars:[]},rp,t,25,'all',window).state,'TRIGGERED');
 assert.notEqual(decideDesk({...rr,chartBars:bars.map(b=>({...b,volume:1000}))},rp,t,25,'all',window).state,'TRIGGERED');
 assert.notEqual(decideDesk({...rr,chartBars:bars.slice(0,-1)},rp,t,25,'all',window).state,'TRIGGERED');
 assert.notEqual(decideDesk({...rr,chartBars:[...bars.slice(0,-2),bars.at(-1)!]},rp,t,25,'all',window).state,'TRIGGERED');
 assert.notEqual(decideDesk({...rr,price:99.4},rp,t,25,'all',window).state,'TRIGGERED');
 const other=window==='morning'?'afternoon':'morning';
 assert.equal(decideDesk(rr,rp,t,25,'all',other).state,'WAIT');
 assert.equal(decideDesk({...rr,fresh:false},rp,t,25,'all',window).state,'WAIT');
}
console.log('Timed desk checks: 10 AM and 2 PM actual close, missing/gapped/low-volume bar, budget, no ordinary fallback and no early/late entry.');

// Independent near-level research must not become a qualifying trade or bypass quote gates.
import {researchIdeas} from '../lib/watchResearch';
import {deskResearchChain} from '../lib/signalDesk';
const readyGR={signals:[{id:'watch',side:'call',stage:'READY',pattern:'Structure + FVG',entry:100.01,stop:99.3,target:102,stageAt:iso(-15000),volumeRatio:1.5}]} as NonNullable<ScanRow['gr']>;
const independent={...row,trades:[],gr:readyGR,smartFlowV4:undefined,watchContracts:{call:[contract],put:[]},watchChain:{status:'SAMPLED' as const,reason:'verified sample'}};
const ideas=researchIdeas(independent,now);
assert.equal(ideas.length,1);assert.equal(ideas[0].stage,'WATCH');assert.equal(ideas[0].trigger,100.01);
assert.equal(decideDesk(independent,report,now,25,'all').state,'WAIT');
assert.equal(deskResearchChain(independent,report,now,25,'all','call').contract?.symbol,contract.symbol);
assert.equal(deskResearchChain(independent,report,now,10,'all','call').contract,null);
assert.match(deskResearchChain(independent,report,now,10,'all','call').reason,/above your budget/);
assert.equal(deskResearchChain(independent,report,now,25,'0dte','call').contract,null);
assert.equal(deskResearchChain({...independent,watchContracts:{call:[{...contract,bidTime:iso(-61000)}],put:[]}},report,now,25,'all','call').contract,null);
assert.equal(deskResearchChain({...independent,watchContracts:{call:[{...contract,ask:.30,bid:.05}],put:[]}},report,now,50,'all','call').contract,null);
assert.equal(deskResearchChain({...independent,watchContracts:{call:[{...contract,delta:-.3}],put:[]}},report,now,50,'all','call').contract,null);
assert.equal(deskResearchChain({...independent,watchContracts:{call:[{...contract,symbol:'QQQ261224C00101000'}],put:[]}},report,now,50,'all','call').contract,null);
assert.equal(deskResearchChain({...independent,fresh:false},report,now,25,'all','call').contract,null);
assert.match(deskResearchChain({...independent,watchContracts:undefined,watchChain:{status:'UNAVAILABLE',reason:'Provider chain unavailable'}},report,now,25,'all','call').reason,/Provider chain unavailable/);
assert.equal(researchIdeas({...independent,price:101.5},now).length,0,'watch beyond one risk unit ignored');
assert.equal(researchIdeas({...independent,price:99.2},now).length,0,'invalidated watch ignored');
assert.equal(researchIdeas({...independent,gr:{...readyGR,signals:readyGR.signals.map(g=>({...g,stageAt:iso(-1800001)}))}},now).length,0);
const v4Read={...row.smartFlowV4!,status:'TRIGGERED' as const,plan:{...row.smartFlowV4!.plan!,entry:100.01,target:102,triggeredAt:ms-15000}};
assert.equal(researchIdeas({...independent,gr:undefined,smartFlowV4:v4Read},now)[0]?.stage,'OBSERVED','recent V4 trigger drives independent watch sampling');
assert.equal(researchIdeas({...independent,gr:undefined,smartFlowV4:{...v4Read,volumeX:1.1}},now).length,0);
assert.equal(researchIdeas({...independent,gr:undefined,smartFlowV4:{...v4Read,bias:-1}},now).length,0);
assert.equal(researchIdeas({...independent,gr:undefined,smartFlowV4:{...v4Read,plan:{...v4Read.plan,triggeredAt:ms-120001}}},now).length,0);
console.log('Independent near watch ideas, V4 chain sampling, expiry/liquidity/spread/identity/budget/stale gates, and provider-specific reasons passed.');
