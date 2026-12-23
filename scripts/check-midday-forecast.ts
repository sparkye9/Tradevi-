import assert from 'node:assert/strict';
import {forecast,evaluate,replay,type Bar} from '../lib/middayForecast';
import {etDaytimeMs} from '../lib/marketData/session';
const day='2026-12-22',start=etDaytimeMs(day,570)/1000,signal=etDaytimeMs(day,690),deadline=etDaytimeMs(day,930);
const bars:Bar[]=Array.from({length:72},(_,i)=>{const c=100+Math.min(i,23)*.05;return {time:start+i*300,open:c-.01,high:c+.08,low:c-.08,close:c,volume:100}});
assert.equal(forecast(bars,day,signal-1).plan,null);
const f=forecast(bars,day,signal);assert.equal(f.plan?.side,'UP');
assert.deepEqual(forecast(bars.slice(0,24),day,signal),f);
assert.equal(forecast(bars.filter((_,i)=>i!==5),day,signal).plan,null);
const p=f.plan!;
const after=bars.map((b,i)=>i===24?{...b,high:p.target+.01,low:p.stop-.01}:b);
assert.equal(evaluate(after,day,p,deadline),'STOP');
const target=bars.map((b,i)=>i===24?{...b,high:p.target+.01,low:p.entry-.01}:b);
assert.equal(evaluate(target,day,p,deadline),'TARGET');
assert.equal(evaluate(target.slice(0,25),day,p,deadline),'MISSING');
assert.equal(replay(target,'2026-12-23','UP').n,1);
assert.equal(replay(target,'2026-12-23','UP').rate,null);
assert.equal(replay(target,day,'UP').n,0);
console.log('Midday forecast: causal morning bars, stop-first, missing data and small-sample gates passed.');

import {MODELS,modelPlan,compareModels} from '../lib/middayModels';
for(const model of MODELS){
 assert.deepEqual(modelPlan(model,bars,day,signal),modelPlan(model,bars.slice(0,24),day,signal),'future bars cannot change '+model);
 assert.equal(modelPlan(model,bars,day,signal-1),null);
 assert.equal(modelPlan(model,bars.filter((_,i)=>i!==5),day,signal),null);
 assert.equal(modelPlan(model,bars,'2026-12-24',signal+86400000),null);
}
assert.equal(modelPlan('ensemble',bars,day,signal)?.side,'UP');
assert.equal(modelPlan('mean-reversion',bars,day,signal),null);
const reversed=bars.map(b=>({...b,open:200-b.open,close:200-b.close,high:200-b.low,low:200-b.high}));
assert.equal(modelPlan('vwap-momentum',reversed,day,signal)?.side,'DOWN');
assert.equal(modelPlan('ensemble',reversed,day,signal)?.side,'DOWN');
const cmp=compareModels(after,'2026-12-23');
assert.equal(cmp.sessions,1);assert.equal(cmp.results.length,6);
assert.equal(cmp.results.find(x=>x.model==='vwap-momentum')?.holdout.stops,1);
assert.equal(cmp.results.find(x=>x.model==='vwap-momentum')?.holdout.smallSample,true);
assert.equal(compareModels(after,day).sessions,0);
assert.equal(compareModels(after.slice(0,70),'2026-12-23').missing,1);
console.log('Six midday model fixture comparisons: causal, bullish/bearish, stop-first, sample and date gates passed.');

import {VARIANTS,researchPlan,simulate,researchReplay} from '../lib/directionResearch';
for(const cfg of VARIANTS){
 const at=etDaytimeMs(day,cfg.at);
 const pre=bars.filter(b=>(b.time+300)*1000<=at);
 assert.deepEqual(researchPlan(cfg,day,bars,[bars,bars],[],at),researchPlan(cfg,day,pre,[pre,pre],[],at),'causal '+cfg.id);
 assert.equal(researchPlan(cfg,day,bars,[bars,bars],[],at-1).plan,null);
}
const anchor=VARIANTS[0];
const anchorP=researchPlan(anchor,day,bars,[],[],signal).plan!;
assert.equal(anchorP.side,'UP');
const sameBar=bars.map((b,i)=>i===24?{...b,high:anchorP.target+.01,low:anchorP.stop-.01}:b);
assert.equal(simulate(anchor,day,sameBar,anchorP)?.outcome,'stop');
assert.equal(simulate(anchor,day,bars.slice(0,25),anchorP),null);
const lab=researchReplay({SPY:bars,QQQ:bars,IWM:bars},'2026-12-23');
assert.equal(lab.variants,18);
assert.equal(lab.report[0].walkForward.trades,0,'no same-day training');
assert.equal(lab.report[0].sessions,1);
assert.equal(researchReplay({SPY:bars,QQQ:bars,IWM:bars},day).report[0].sessions,0);
console.log('Direction research: 18 fixed variants, causal windows, conservative fills and walk-forward exclusion passed.');
