import assert from 'node:assert/strict';
import {scanSmartFlow,type FlowBar} from '../lib/smartFlow';
const start=1800000000,bar=(i:number,p=100):FlowBar=>({time:start+60*i,open:p,high:p+.2,low:p-.2,close:p,volume:100});
const now=(a:FlowBar[])=>new Date((a[a.length-1].time+60)*1000);
const mirror=(a:FlowBar[])=>a.map(b=>({...b,open:200-b.open,high:200-b.low,low:200-b.high,close:200-b.close}));
const agg=[...Array.from({length:20},(_,i)=>bar(i)),{...bar(20),high:100.5,low:99.9,close:100.45,volume:400},{...bar(21),open:100.3,high:100.45,low:100.21,close:100.32}];
const abs=[...Array.from({length:35},(_,i)=>bar(i,i<15?102:100)),{...bar(35),open:99.9,high:100.05,low:99.7,close:99.98,volume:400},{...bar(36),open:99.98,high:100.1,low:99.9,close:100.05}];
for(const [fixture,kind] of [[agg,'AGG'],[abs,'ABS']] as const)for(const [bars,side] of [[fixture,'call'],[mirror(fixture),'put']] as const){const r=scanSmartFlow(bars,now(bars));assert.equal(r.status,'WATCH');assert.equal(r.signal?.kind,kind);assert.equal(r.signal?.side,side);}
assert.deepEqual(scanSmartFlow([...agg,{...bar(22),volume:99999}],now(agg)),scanSmartFlow(agg,now(agg)));
assert.equal(scanSmartFlow(agg,new Date(now(agg).getTime()+91000)).status,'UNAVAILABLE');
assert.equal(scanSmartFlow(agg.filter((_,i)=>i!==3),now(agg)).status,'UNAVAILABLE');
assert.equal(scanSmartFlow(agg.map(b=>({...b,volume:100})),now(agg)).status,'WAIT');
assert.equal(scanSmartFlow(agg.map(b=>({...b,volume:0})),now(agg)).status,'UNAVAILABLE');
assert.equal(scanSmartFlow([...agg.slice(0,-1),{...bar(21),high:101.2,low:100.8,open:100.9,close:101}],now(agg)).status,'WAIT');
console.log('10 Smart Flow synthetic scenarios passed; not a historical profitability test.');
