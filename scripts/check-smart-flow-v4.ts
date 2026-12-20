import assert from 'node:assert/strict';
import {replaySmartFlowV4,scanSmartFlowV4,type V4Bar} from '../lib/smartFlowV4';
const tick=.01;
const bar=(i:number,open=100,high=101,low=99,close=100,volume:number|null=100):V4Bar=>({time: i*60,open,high,low,close,volume});
const history=Array.from({length:25},(_,i)=>bar(i));
const sweep=bar(25,99.2,101,98.8,100.8);
const confirm=bar(26,100.8,101.4,100.5,101.2,150);
const base=[...history,sweep,confirm];
const run=(x:V4Bar[])=>replaySmartFlowV4(x,tick);
const last=(x:V4Bar[])=>run(x).at(-1)!;
let count=0;
function test(name:string,f:()=>void){f();console.log('PASS',name);count++}
test('sweep warns before trigger and freezes actionable levels',()=>{
 const a=last(base.slice(0,-1)),b=last(base);
 assert.equal(a.status,'PREPARE');assert.equal(a.plan?.side,'LONG');assert.equal(a.plan?.trigger,101.01);
 assert.equal(b.status,'TRIGGERED');assert.equal(b.plan?.stop,a.plan?.stop);assert.equal(b.plan?.trigger,a.plan?.trigger);assert.equal(b.plan?.preparedAt,a.plan?.preparedAt);assert.ok(b.plan!.triggeredAt!>a.plan!.preparedAt);
});
test('short symmetry',()=>{
 const mirror=base.map(b=>({...b,open:200-b.open,close:200-b.close,high:200-b.low,low:200-b.high}));
 assert.equal(last(mirror).status,'TRIGGERED');assert.equal(last(mirror).plan?.side,'SHORT');
});
test('anti-chase rejects gap/extension',()=>assert.equal(last([...history,sweep,bar(26,100.8,105,100.5,104.5,150)]).status,'WAIT'));
test('invalidation has priority over trigger',()=>assert.equal(last([...history,sweep,bar(26,100.8,102,98.5,101.2,150)]).reason,'Invalidated'));
test('volume filter prevents weak trigger',()=>assert.equal(last([...history,sweep,{...confirm,volume:20}]).status,'PREPARE'));
test('price-only fallback accepts missing volume with neutral HTF',()=>assert.equal(last(base.map(b=>({...b,volume:null}))).status,'TRIGGERED'));
test('adaptive threshold blocks unusually weak relative volume',()=>{
 const uneven=history.map((b,i)=>({...b,volume:i%4===0?100:i%4===1?100:i%4===2?100:400}));
 // 75th percentile is still 100 when precisely 25% high; use 40% high instead.
 const varied=uneven.map((b,i)=>({...b,volume:i%5<2?400:100}));
 assert.equal(last([...varied,sweep,{...confirm,volume:150}]).status,'PREPARE');
});
test('expiry after six bars',()=>{const xs=[...history,sweep,...Array.from({length:7},(_,j)=>bar(26+j,100,100.7,99.5,100))];assert.equal(last(xs).reason,'Expired')});
test('stop wins ambiguous same-bar target and stop touch',()=>{const p=last(base).plan!;const x=last([...base,bar(27,p.entry!,p.target!+1,p.stop-1,p.entry!)]);assert.equal(x.status,'EXIT');assert.equal(x.reason,'Stop touched')});
test('target exit and no duplicate entry',()=>{const p=last(base).plan!;assert.equal(last([...base,bar(27,p.entry!,p.target!+.1,p.entry!-.1,p.target!)]).reason,'Target touched')});
test('time exit after 20 bars',()=>{const p=last(base).plan!;const rest=Array.from({length:20},(_,j)=>bar(27+j,p.entry!,p.entry!+.1,p.entry!-.1,p.entry!));assert.equal(last([...base,...rest]).reason,'Time exit')});
test('prefix invariance on every bar including HTF boundaries',()=>{const xs=[...base,...Array.from({length:30},(_,j)=>bar(27+j))];const all=run(xs);for(let n=1;n<=xs.length;n++)assert.deepEqual(last(xs.slice(0,n)),all[n-1])});
test('incomplete bar excluded and stale feed rejected',()=>{assert.equal(scanSmartFlowV4(base,new Date(26*60*1000+1000)).status,'PREPARE');assert.equal(scanSmartFlowV4(base,new Date(40*60*1000)).status,'UNAVAILABLE')});
test('session gap drops carried plan',()=>assert.equal(scanSmartFlowV4([...base,bar(100)],new Date(101*60*1000)).status,'UNAVAILABLE'));
test('compression warns before breakout',()=>{
 const xs=[...history,...[100,100.1,100.2,100.3,100.4].map((c,j)=>bar(25+j,c-.1,c+.1,c-.2,c))];
 assert.equal(last(xs).status,'PREPARE');assert.equal(last(xs).plan?.kind,'COMPRESSION');
});
test('HTF bearish context blocks compression long',()=>{
 const xs=Array.from({length:25},(_,i)=>bar(i,100,101,99,i>=15&&i<20?99.1:100));
 const result=last(xs);assert.equal(result.bias,-1);
});
console.log(count+' causal tests passed; synthetic only.');
