/** v4 closed-bar research. Separate from existing scanner; never creates orders.
 * Default rules mirror the Pine version on standard 1m bars, except session-source
 * history and higher-timeframe aggregation can differ from TradingView. */
export type V4Bar = {time:number;open:number;high:number;low:number;close:number;volume?:number|null};
export type V4Plan = {side:'LONG'|'SHORT';kind:'SWEEP'|'COMPRESSION';trigger:number;stop:number;preparedAt:number;entry?:number;target?:number;triggeredAt?:number};
export type V4Read = {status:'UNAVAILABLE'|'WAIT'|'PREPARE'|'TRIGGERED'|'MANAGE'|'EXIT';reason:string;observedAt:number|null;plan:V4Plan|null;floor:number|null;ceiling:number|null;volumeX:number|null;bias:number};
const average=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length;
const median=(a:number[])=>{const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2};
const valid=(b:V4Bar)=>[b.time,b.open,b.high,b.low,b.close].every(Number.isFinite)&&b.time%60===0&&b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close)&&(b.volume==null||(Number.isFinite(b.volume)&&b.volume>=0));
const empty=(reason:string):V4Read=>({status:'UNAVAILABLE',reason,observedAt:null,plan:null,floor:null,ceiling:null,volumeX:null,bias:0});
/** Only fully closed, contiguous 5m buckets strictly before current minute's open. */
function htf(bars:V4Bar[],i:number):number {
 const end=Math.floor(bars[i].time/300)*300;
 const groups:V4Bar[][]=[];
 for(let g=4;g>=1;g--){
  const start=end-g*300, group=bars.slice(Math.max(0,i-24),i).filter(b=>b.time>=start&&b.time<start+300);
  if(group.length!==5||group.some((b,j)=>b.time!==start+j*60))return 0;
  groups.push(group);
 }
 const previous=groups.slice(0,3).flat(), mid=(Math.max(...previous.map(b=>b.high))+Math.min(...previous.map(b=>b.low)))/2;
 return Math.sign(groups[3][4].close-mid);
}
/** Replay by bar close; no reading future bars. Returned events are independent copies. */
export function replaySmartFlowV4(bars:V4Bar[],tick:number):V4Read[]{
 if(!Number.isFinite(tick)||tick<=0||bars.some((b,i)=>!valid(b)||(i>0&&b.time-bars[i-1].time!==60)))return [empty('Invalid or noncontiguous minute bars / tick')];
 let pending:V4Plan|null=null, active:V4Plan|null=null;
 let born=0, entered=0;
 const results:V4Read[]=[];
 const volumes:number[]=[];
 const round=(v:number)=>Math.round(v/tick)*tick;
 for(let i=0;i<bars.length;i++){
  const b=bars[i]; const at=(b.time+60)*1000;
  const base:V4Read={...empty('Warm-up'),observedAt:at};
  if(i>0&&bars[i-1].volume!=null){volumes.push(bars[i-1].volume!);if(volumes.length>20)volumes.shift()}
  if(i<15){results.push(base);continue}
  const prior=bars.slice(i-12,i), range=bars.slice(i-4,i+1);
  const floor=Math.min(...prior.map(x=>x.low)),ceiling=Math.max(...prior.map(x=>x.high));
  const atr=average(bars.slice(i-14,i).map((x,k)=>{const pc=bars[i-15+k].close;return Math.max(x.high-x.low,Math.abs(x.high-pc),Math.abs(x.low-pc))}));
  const vs=volumes;
  const vbase=vs.length===20?median(vs):0;
  const hasVol=(b.volume??0)>0&&vbase>0;
  const vx=hasVol?b.volume!/vbase:null;
  const adaptive=hasVol?Math.max(.95,[...vs].sort((a,b)=>a-b)[14]/vbase*.8):0;
  const volOK=vx===null||vx>=adaptive;
  const bias=htf(bars,i),momentum=b.close-bars[i-3].close;
  const pressure=average(bars.slice(i-2,i+1).map(x=>(x.close-x.open)/Math.max(x.high-x.low,tick)));
  const ready=atr>=tick;
  const boxHi=Math.max(...range.map(x=>x.high)),boxLo=Math.min(...range.map(x=>x.low)),width=boxHi-boxLo;
  const bullSweep=ready&&b.low<floor&&b.close>floor&&b.close>b.open&&(b.close-b.low)/Math.max(b.high-b.low,tick)>=.6;
  const bearSweep=ready&&b.high>ceiling&&b.close<ceiling&&b.close<b.open&&(b.high-b.close)/Math.max(b.high-b.low,tick)>=.6;
  const squeeze=ready&&width<=2.5*atr&&width>=2*tick;
  const bullBox=squeeze&&b.close>=boxLo+.6*width&&momentum>0&&pressure>0&&bias>=0;
  const bearBox=squeeze&&b.close<=boxHi-.6*width&&momentum<0&&pressure<0&&bias<=0;
  const candidate=(bullSweep||bullBox)&&!(bearSweep||bearBox)?1:(bearSweep||bearBox)&&!(bullSweep||bullBox)?-1:0;
  let status:V4Read['status']='WAIT',reason='No setup',plan:V4Plan|null=null;
  if(active&&i>entered){
   const long=active.side==='LONG';
   const stopHit=long?b.low<=active.stop:b.high>=active.stop;
   const targetHit=long?b.high>=active.target!:b.low<=active.target!;
   if(stopHit||targetHit||i-entered>=20){status='EXIT';reason=stopHit?'Stop touched':targetHit?'Target touched':'Time exit';plan=active;active=null;}
  }
  if(active){status='MANAGE';reason='Triggered research plan';plan=active;}
  else if(status!=='EXIT'){
   if(pending){
    const d=pending.side==='LONG'?1:-1,extension=d*(b.close-pending.trigger),risk=d*(b.close-pending.stop);
    const invalidated=d===1?b.low<=pending.stop:b.high>=pending.stop;
    const expires=i-born>6,crossed=extension>=0;
    const trendOK=bias*d>=0||(pending.kind==='SWEEP'&&hasVol&&volOK&&Math.abs(momentum)>=.5*atr);
    if(!ready||invalidated||expires||(crossed&&(extension>.55*atr||risk>3*atr))){
     reason=invalidated?'Invalidated':expires?'Expired':'No chase / insufficient range';pending=null;
    }else if(i>born&&crossed&&risk>=2*tick&&d*momentum>0&&d*pressure>0&&trendOK&&volOK){
     active={...pending,entry:b.close,target:round(b.close+d*2*risk),triggeredAt:at};entered=i;pending=null;plan=active;status='TRIGGERED';reason='Confirmed close crossed trigger';
    }else{status='PREPARE';reason=crossed?'Trigger crossed; waiting for filters':'Waiting for trigger';plan=pending;}
   }else if(ready&&candidate){
    const sw=candidate===1?bullSweep:bearSweep;
    const t=candidate===1?(sw?b.high:boxHi)+tick:(sw?b.low:boxLo)-tick;
    const s=candidate===1?(sw?b.low:boxLo)-tick:(sw?b.high:boxHi)+tick;
    if(candidate*(t-s)<=3*atr){
     pending={side:candidate===1?'LONG':'SHORT',kind:sw?'SWEEP':'COMPRESSION',trigger:round(t),stop:round(s),preparedAt:at};
     born=i;status='PREPARE';reason='Early setup; wait for close beyond trigger';plan=pending;
    }
   }
  }
  results.push({status,reason,plan:plan?{...plan}:null,observedAt:at,floor,ceiling,volumeX:vx,bias});
 }
 return results;
}
export function scanSmartFlowV4(input:V4Bar[],now:Date,maxAge=90,tick=.01):V4Read{
 const seconds=now.getTime()/1000;
 if(!Number.isFinite(seconds)||!Number.isFinite(maxAge)||maxAge<0)return empty('Invalid clock');
 const bars=input.filter(b=>b.time+60<=seconds).sort((a,b)=>a.time-b.time);
 if(!bars.length||seconds-bars[bars.length-1].time-60>maxAge)return empty('No fresh completed minute bars');
 // Do not carry a plan across a session gap; use the latest contiguous segment.
 let first=bars.length-1;
 while(first>0&&bars[first].time-bars[first-1].time===60)first--;
 if(first>0&&bars[first].time===bars[first-1].time)return empty('Duplicate minute');
 const history=bars.slice(first);
 if(history.length<16)return empty('Need 16 contiguous completed minute bars');
 const reads=replaySmartFlowV4(history,tick);
 return reads[reads.length-1]??empty('No history');
}
