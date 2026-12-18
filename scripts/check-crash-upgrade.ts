import assert from 'node:assert/strict';
import {qualityGate,putTerminalOdds} from '../lib/crash/liveGuards';
import type {PutContract} from '../lib/crash/contracts';
const now=Date.parse('2026-12-18T15:00:00Z'),stamp=new Date(now).toISOString();const c={bid:.18,ask:.2,bidTime:stamp,askTime:stamp,greeksUpdatedAt:stamp,volume:100,openInterest:100} as PutContract;
assert.equal(qualityGate(c,stamp,now,true),null);assert.ok(qualityGate({...c,bidTime:null},stamp,now,true));assert.ok(qualityGate(c,stamp,now+61000,true));assert.ok(qualityGate(c,stamp,now,false));assert.ok(qualityGate({...c,bid:.05},stamp,now,true));const p=putTerminalOdds(100,95,.5,.1,.2,.04,.01)!;assert.ok(p.profit<1-p.worthless);assert.equal(putTerminalOdds(100,95,.5,0,.2,.04,.01),null);console.log('Crash freshness and terminal odds checks passed');

import {empiricalDeclines} from '../lib/crash/empiricalDeclines';
const bars=Array.from({length:6500},(_,i)=>({date:new Date(Date.UTC(2000,0,1+i)).toISOString().slice(0,10),close:100}));const rates=empiricalDeclines(bars,bars.at(-1)!.date);assert.equal(rates.cells.length,12);assert.ok(rates.cells.every(x=>x.k===0&&x.base===0));assert.ok(rates.cells.every(x=>x.interval&&x.interval[1]>0));assert.ok(empiricalDeclines(bars.slice(0,20),bars[19].date).cells.every(x=>x.base===null));
