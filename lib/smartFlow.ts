/** Smart Flow v1: completed 1-minute OHLCV research, not trade-level order flow. */
export type FlowBar={time:number;open:number;high:number;low:number;close:number;volume:number};
export type FlowSide='call'|'put';
export type FlowSignal={side:FlowSide;kind:'AGG'|'ABS';observedAt:string;entry:number;stop:number;target1:number;target2:number;volumeX:number;vwap:number;riskReward:number;reason:string};
export type FlowRead={status:'WAIT'|'WATCH'|'UNAVAILABLE';reason:string;signal:FlowSignal|null};
const finite=(n:number)=>Number.isFinite(n);
const valid=(b:FlowBar)=>[b.time,b.open,b.high,b.low,b.close,b.volume].every(finite)&&b.time%60===0&&b.low>0&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close)&&b.volume>=0;
const median=(a:number[])=>{const s=[...a].sort((x,y)=>x-y),i=Math.floor(s.length/2);return s.length%2?s[i]:(s[i-1]+s[i])/2;};
export function scanSmartFlow(input:FlowBar[],now:Date,maxAge=90,tick=.01):FlowRead{
 const none=(status:FlowRead['status'],reason:string):FlowRead=>({status,reason,signal:null});
 if(!finite(now.getTime())||!finite(tick)||tick<=0)return none('UNAVAILABLE','Invalid clock or tick size');
 const bars=input.filter(b=>b.time+60<=now.getTime()/1000).sort((a,b)=>a.time-b.time);
 if(bars.length<22)return none('UNAVAILABLE','Need 22 completed session bars');
 if(bars.some((b,i)=>!valid(b)||(i>0&&b.time-bars[i-1].time!==60)))return none('UNAVAILABLE','Invalid or incomplete session minute history');
 const last=bars[bars.length-1],burst=bars[bars.length-2],prior=bars.slice(0,-2);
 if(now.getTime()/1000-last.time-60>maxAge)return none('UNAVAILABLE','Completed bars stale');
 const base=median(prior.slice(-20).map(b=>b.volume));
 if(!(base>0))return none('UNAVAILABLE','No usable volume baseline');
 const vx=burst.volume/base;
 if(vx<2)return none('WAIT','No unusual volume burst');
 const recent=prior.slice(-15),hi=Math.max(...recent.map(b=>b.high)),lo=Math.min(...recent.map(b=>b.low));
 let vol=0,pv=0,pv2=0;for(const b of bars){const p=(b.high+b.low+b.close)/3;vol+=b.volume;pv+=p*b.volume;pv2+=p*p*b.volume;}
 if(!(vol>0))return none('UNAVAILABLE','Session volume unavailable');
 const vwap=pv/vol,sd=Math.sqrt(Math.max(0,pv2/vol-vwap*vwap));
 const atr=prior.slice(-14).reduce((n,b,i,a)=>{const pc=i?a[i-1].close:b.open;return n+Math.max(b.high-b.low,Math.abs(b.high-pc),Math.abs(b.low-pc));},0)/14;
 if(!(atr>0)||burst.high<=burst.low)return none('WAIT','Insufficient price variation');
 const loc=(burst.close-burst.low)/(burst.high-burst.low);
 const round=(n:number)=>Math.round(n/tick)*tick;
 const out:FlowSignal[]=[];
 for(const side of ['call','put'] as const){
  const d=side==='call'?1:-1,level=d>0?hi:lo,sweep=d>0?lo:hi,extreme=d>0?burst.low:burst.high;
  const acceptance=d*(burst.close-level)>0&&d*(burst.close-burst.open)>0&&(d>0?loc>=.7:loc<=.3)&&d*(last.close-level)>0&&d*(last.close-(burst.high+burst.low)/2)>0&&d*(last.close-vwap)>0&&Math.abs(last.close-vwap)<=Math.max(2*sd,2*atr);
  const absorption=d*(extreme-sweep)<0&&d*(burst.close-sweep)>0&&(d>0?loc>=.65:loc<=.35)&&d*(last.close-burst.close)>0&&d*(last.close-sweep)>0&&d*(extreme-vwap)<-Math.max(sd,atr)&&d*(last.close-vwap)<0;
  if(!acceptance&&!absorption)continue;
  const kind=acceptance?'AGG':'ABS',entry=round(acceptance?level:sweep),stop=round(d>0?Math.min(extreme-tick,entry-atr):Math.max(extreme+tick,entry+atr));
  const risk=d*(entry-stop);if(risk<tick||entry<=0||stop<=0||d*(last.close-entry)<0||d*(last.close-entry)>risk*.75||d*((d>0?last.low:last.high)-stop)<=0)continue;
  const t1=round(entry+d*1.5*risk),t2=round(kind==='ABS'?(d>0?Math.min(vwap,entry+d*2.5*risk):Math.max(vwap,entry+d*2.5*risk)):entry+d*2.5*risk);
  if(t1<=0||t2<=0||d*(t2-t1)<tick*.99||d*(t1-entry)/risk<1.4||d*((d>0?last.high:last.low)-t1)>=0)continue;
  out.push({side,kind,observedAt:new Date((last.time+60)*1000).toISOString(),entry,stop,target1:t1,target2:t2,volumeX:vx,vwap,riskReward:d*(t1-entry)/risk,reason:kind==='AGG'?'Volume burst broke structure and next close held; wait for retest':'High-volume sweep reclaimed and next close held; possible absorption, wait for retest'});
 }
 if(out.length!==1)return none('WAIT',out.length?'Conflicting flow':'Burst did not produce a qualified hold/reclaim or adequate reward');
 return {status:'WATCH',reason:out[0].reason,signal:out[0]};
}
