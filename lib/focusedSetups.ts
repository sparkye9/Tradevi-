// Closed-bar observations. No execution, fill, forecast or probability is asserted.
export type Bar={time:number;open:number;high:number;low:number;close:number;volume:number};
export type Side='call'|'put';
export type Setup={strategy:string;side:Side;entry:number;stop:number;target:number;reasons:string[];observedAt:string};
const round=(n:number)=>Math.round(n*100)/100;
export function setupFromBars(bars:Bar[],side:Side):Setup|null{
  if(bars.length<16||bars.some((b,i)=>!Object.values(b).every(Number.isFinite)||b.low<=0||b.high<b.low||b.volume<0||b.open<b.low||b.open>b.high||b.close<b.low||b.close>b.high||(i>0&&b.time-bars[i-1].time!==60)))return null;
  const last=bars[bars.length-1],prev=bars[bars.length-2],prior=bars.slice(0,-1),opening=bars.slice(0,15);
  const up=side==='call',sign=up?1:-1;
  const volume=bars.reduce((s,b)=>s+b.volume,0),priorVolume=prior.reduce((s,b)=>s+b.volume,0);
  if(volume<=0||priorVolume<=0)return null;
  const vwap=bars.reduce((s,b)=>s+(b.high+b.low+b.close)/3*b.volume,0)/volume;
  const previousVwap=prior.reduce((s,b)=>s+(b.high+b.low+b.close)/3*b.volume,0)/priorVolume;
  const high=Math.max(...opening.map(b=>b.high)),low=Math.min(...opening.map(b=>b.low));
  const recent=prior.slice(-10),extreme=up?Math.min(...recent.map(b=>b.low)):Math.max(...recent.map(b=>b.high));
  const rangeLevel=up?high:low;
  const directional=up?last.close>last.open:last.close<last.open;
  if(!directional||sign*(last.close-vwap)<=0)return null;
  let strategy='',entry=0,stop=0;
  if(sign*(last.close-rangeLevel)>0&&sign*(prev.close-rangeLevel)<=0){
    strategy='Opening range breakout';entry=rangeLevel;stop=up?Math.min(last.low,prev.low):Math.max(last.high,prev.high);
  }else if(sign*(last.close-vwap)>0&&sign*(prev.close-previousVwap)<=0){
    strategy=up?'VWAP reclaim':'VWAP rejection';entry=vwap;stop=up?Math.min(last.low,prev.low):Math.max(last.high,prev.high);
  }else if(sign*((up?last.low:last.high)-extreme)<0&&sign*(last.close-extreme)>0){
    strategy='Liquidity sweep and reclaim';entry=extreme;stop=up?last.low:last.high;
  }else return null;
  entry=round(entry);stop=round(stop);
  const risk=sign*(entry-stop);
  if(!(risk>=0.02)||sign*(last.close-entry)>risk*1.5)return null;
  const target=round(entry+sign*2*risk);
  if(target<=0)return null;
  return {strategy,side,entry,stop,target,observedAt:new Date((last.time+60)*1000).toISOString(),reasons:['Closed 1-minute candle confirms directional move','Price on matching side of session VWAP proxy','Retest and fresh quote required; do not chase']};
}
