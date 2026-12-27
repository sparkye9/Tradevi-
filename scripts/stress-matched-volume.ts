import {researchPlan,VARIANTS} from '../lib/directionResearch';
import {etDaytimeMs} from '../lib/marketData/session';
const cfg=VARIANTS.find(v=>v.model==='matched-volume')!,date='2026-12-23',past=['2026-12-16','2026-12-17','2026-12-18','2026-12-21','2026-12-22'];
let seed=22261227;const rng=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
const make=(day:string,volume:number,dir:number,noise:number)=>{const start=etDaytimeMs(day,570)/1000;return Array.from({length:72},(_,i)=>{const c=100+dir*(Math.min(i,23)*.06)+(rng()-.5)*noise;return {time:start+i*300,open:c-dir*.01,high:c+.08,low:c-.08,close:c,volume};});};
let passed=0,signal=0,duplicates=0;const failed:Record<string,number>={};
const N=Number(process.env.CASES??10000);
for(let i=0;i<N;i++){
 const d=rng()<.5?-1:1,v=600+rng()*400,now=etDaytimeMs(date,cfg.at),current=make(date,v,d,.03),history=past.map(day=>({date:day,bars:make(day,v/(i%2===0?2:.85),d,.03)}));
 const p=researchPlan(cfg,date,current,[],history,now);
 if(p.plan)signal++;
 const future={date:'2026-12-24',bars:make('2026-12-24',1,d,.03)};
 const y=researchPlan(cfg,date,current,[],[...history,future],now);
 if(JSON.stringify(p)!==JSON.stringify(y)){failed.future=(failed.future??0)+1;continue;}
 if(i%2===1&&p.plan){failed.lowVolume=(failed.lowVolume??0)+1;continue;}
 if(i%2===0&&!p.plan){failed.highVolume=(failed.highVolume??0)+1;continue;}
 if(researchPlan(cfg,date,current,[],history.slice(0,4),now).plan){failed.insufficient=(failed.insufficient??0)+1;continue;}
 const repeat=Array(5).fill(history[0]);
 if(researchPlan(cfg,date,current,[],repeat,now).plan)duplicates++;
 passed++;
}
console.log(JSON.stringify({cases:N,passed,signal,failed,duplicateHistoryIncorrectlyQualifies:duplicates}));

if(passed!==N||duplicates!==0)process.exitCode=1;
