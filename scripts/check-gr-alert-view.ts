import assert from 'node:assert/strict';
import {viewGRStage} from '../lib/grAlertView';
import type {GRSignal} from '../lib/grStrategy';
type Seed=Pick<GRSignal,'side'|'stage'|'stageAt'|'detectedAt'|'entry'|'stop'>;
const seed:Seed={side:'call',stage:'CONFIRMED',stageAt:'2026-12-18T15:00:00Z',detectedAt:'2026-12-18T14:58:00Z',entry:100,stop:99};
const now=Date.parse('2026-12-18T15:00:30Z');
const cases:[Seed,number|null,boolean,number,GRSignal['stage']][]=[
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.2,true,1797606030000,"CONFIRMED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.36,true,1797606030000,"MISSED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},99.8,true,1797606030000,"MISSED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},98.9,true,1797606030000,"INVALIDATED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.2,false,1797606030000,"MISSED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.2,true,1797606150000,"MISSED"],
[{"side":"put","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":101},99.8,true,1797606030000,"CONFIRMED"],
[{"side":"put","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":101},99.5,true,1797606030000,"MISSED"],
[{"side":"call","stage":"READY","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.8,true,1797606030000,"MISSED"],
[{"side":"call","stage":"READY","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},99.8,true,1797606030000,"READY"],
[{"side":"call","stage":"READY","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},99.8,true,1797607830000,"MISSED"],
[{"side":"call","stage":"INVALIDATED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.2,false,1797606030000,"INVALIDATED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"2026-12-18T15:00:00Z","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},null,true,1797606030000,"MISSED"],
[{"side":"call","stage":"CONFIRMED","stageAt":"invalid","detectedAt":"2026-12-18T14:58:00Z","entry":100,"stop":99},100.2,true,1797606030000,"MISSED"]
];
for(const [s,p,f,t,w] of cases)assert.equal(viewGRStage(s,p,f,t),w);
console.log('14 shared GR display-time stage checks passed');
