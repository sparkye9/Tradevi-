/** Prominent independent watch ideas, not timed trade plans or orders.
 * Provider observations are kept separate from the entry/eligibility engine. */
import type {ScanRow} from '../app/api/options/callouts/route';
import type {PlanSide} from './tradePlan';
const pos=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const age=(stamp:number,now:number,max:number)=>Number.isFinite(stamp)&&now-stamp>=0&&now-stamp<=max;
export type ResearchIdea={symbol:string;side:PlanSide;stage:'OBSERVED'|'WATCH'|'DEVELOPING';pattern:string;trigger:number;stop:number;target:number|null;at:string;distanceR:number;volume:number|null;source:'GR'|'Smart Flow';};
export function researchIdeas(row:ScanRow,now:Date):ResearchIdea[]{
 if(!row.fresh||!pos(row.price))return [];
 const ideas:ResearchIdea[]=[],ms=now.getTime(),spot=row.price;
 const add=(side:PlanSide,stage:ResearchIdea['stage'],pattern:string,trigger:number,stop:number,target:number|null,at:string,volume:number|null,source:ResearchIdea['source'])=>{
  const d=side==='call'?1:-1,risk=d*(trigger-stop);
  if(![trigger,stop].every(pos)||risk<=0||d*(spot-stop)<=0||target!==null&&(!pos(target)||d*(target-trigger)<=0||d*(target-spot)<=0))return;
  const distanceR=Math.abs(spot-trigger)/risk;
  // A watch is within one original risk unit of its actual underlying trigger.
  // This is a display proximity filter, never an entry qualification.
  if(stage!=='OBSERVED'&&distanceR>1)return;
  ideas.push({symbol:row.symbol,side,stage,pattern,trigger,stop,target,at,distanceR,volume:pos(volume)?volume:null,source});
 };
 for(const g of row.gr?.signals??[]){
  if(!['READY','CONFIRMED','DEVELOPING'].includes(g.stage)||!age(Date.parse(g.stageAt),ms,g.stage==='CONFIRMED'?120000:1800000))continue;
  add(g.side,g.stage==='CONFIRMED'?'OBSERVED':g.stage==='READY'?'WATCH':'DEVELOPING',g.pattern,g.entry,g.stop,g.target,g.stageAt,g.volumeRatio??null,'GR');
 }
 const f=row.smartFlowV4,p=f?.plan;
 if(f&&p&&f.observedAt!=null&&age(f.observedAt,ms,90000)){
  const side:PlanSide=p.side==='LONG'?'call':'put',sign=side==='call'?1:-1;
  if(f.status==='PREPARE'&&age(p.preparedAt,ms,360000))add(side,'WATCH',p.kind.toLowerCase(),p.trigger,p.stop,null,new Date(p.preparedAt).toISOString(),f.volumeX,'Smart Flow');
  if(['TRIGGERED','MANAGE'].includes(f.status)&&p.triggeredAt!=null&&age(p.triggeredAt,ms,120000)&&pos(f.volumeX)&&f.volumeX>=1.2&&f.bias===sign&&pos(p.entry)&&pos(p.target))
   add(side,'OBSERVED',p.kind.toLowerCase(),p.trigger,p.stop,p.target,new Date(p.triggeredAt).toISOString(),f.volumeX,'Smart Flow');
 }
 const rank={OBSERVED:0,WATCH:1,DEVELOPING:2};
 // One most advanced/nearest read per symbol + direction. Do not count the same
 // ticker twice as independent confirmation simply because two models detected it.
 return ideas.sort((a,b)=>rank[a.stage]-rank[b.stage]||a.distanceR-b.distanceR||Date.parse(b.at)-Date.parse(a.at)).filter((x,i,a)=>a.findIndex(y=>y.side===x.side)===i);
}
