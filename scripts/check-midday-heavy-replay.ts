import assert from 'node:assert/strict';
import {deskPlan,deskSnapshot,SETTLE_MS} from '../lib/middayDesk';
import {heavyReport,parseHistory,delayedTrade} from '../lib/middayHeavyReplay';
import {etDaytimeMs} from '../lib/marketData/session';
import {type Bar} from '../lib/middayForecast';
const date='2026-12-22',today='2026-12-23',start=etDaytimeMs(date,570)/1000,at=etDaytimeMs(date,690);
let seed=0x12345678;function rnd(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
let checks=0,plans=0;
for(let n=0;n<1000;n++){
 const d=n%2===0?1:-1;
 let price=100+rnd()*600;
 const a:Bar[]=Array.from({length:72},(_,i)=>{const open=price;price+=d*(rnd()-.15)*.09;return {time:start+i*300,open,close:price,high:Math.max(open,price)+.02+rnd()*.06,low:Math.min(open,price)-.02-rnd()*.06,volume:1000+Math.floor(rnd()*1000)}});
 const p=deskPlan(a,date,at).plan,pre=a.slice(0,24);if(p)plans++;
 const future=a.map((x,i)=>i<24?x:{...x,open:x.open*1.1,close:x.close*1.1,high:x.high*1.1,low:x.low*1.1,volume:x.volume*100});
 assert.deepEqual(deskPlan(future,date,at).plan,p);
 assert.deepEqual(deskPlan(pre,date,at).plan,p);
 assert.equal(deskPlan(pre.filter((_,i)=>i!==n%24),date,at).plan,null);
 assert.equal(deskPlan(a,date,at-1).plan,null);
 assert.notEqual(deskSnapshot(a,date,at+SETTLE_MS,at,'yahoo').status,'REVIEW');
 assert.notEqual(deskSnapshot(a,date,at+300000,at,'tradier').status,'REVIEW');
 checks+=6;
}
assert.ok(plans>0);
const a:Bar[]=Array.from({length:72},(_,i)=>{const c=100+Math.min(i,23)*.05;return {time:start+i*300,open:c-.01,high:c+.08,low:c-.08,close:c,volume:100}});
const p=deskPlan(a,date,at).plan!;
const b:Bar[]=Array.from({length:360},(_,i)=>({time:start+i*60,open:p.entry,close:p.entry,high:p.entry+.01,low:p.entry-.01,volume:100}));
assert.equal(delayedTrade(b,date,p,1)?.outcome,'timeout');
assert.equal(delayedTrade(b,date,p,5)?.outcome,'timeout');
const pre=b.map((x,i)=>i===120?{...x,high:p.target+.1}:x);
assert.equal(delayedTrade(pre,date,p,1),null);
const both=b.map((x,i)=>i===121?{...x,high:p.target+.1,low:p.stop-.1}:x);
assert.equal(delayedTrade(both,date,p,1)?.outcome,'stop');
assert.equal(delayedTrade(b.filter((_,i)=>i!==123),date,p,1),null);
assert.equal(parseHistory({series:{data:b.map(x=>({...x,timestamp:x.time}))}},1).length,360);
assert.equal(parseHistory({series:{data:b.map(x=>({...x,timestamp:x.time}))}},5).length,72);
const out=heavyReport(a,b,a,today);assert.equal(out.window.complete,1);assert.equal(out.window.oneMinuteComplete,1);assert.equal(out.causality.failures,0);assert.equal(out.cross.bothSameDirection,1);assert.equal(heavyReport(a,b,a,date).base.days,0);
console.log('HEAVY_FIXTURES '+JSON.stringify({checks,randomizedSessions:1000,qualifyingPlans:plans,lateFillFixtures:9}));
