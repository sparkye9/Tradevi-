/** Deterministic research rules; input bars must already be completed and chronologically sorted. */
/** @param {number[]} values @param {number} period */
function ema(values, period) {
  if(values.length<period||!values.every(Number.isFinite))return null;
  let v=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  for(const x of values.slice(period))v+=(x-v)*2/(period+1);
  return v;
}
/** @typedef {{open:number,high:number,low:number,close:number}} LevelBar */
/** @param {LevelBar[]} bars @param {LevelBar[]} hourly @param {LevelBar[]} fourHour */
export function calculateDailyLevels(bars, hourly, fourHour) {
  const valid=b=>[b.open,b.high,b.low,b.close].every(Number.isFinite)&&b.low>0&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close);
  const daily=bars.filter(valid);
  if(daily.length<21)return null;
  const last=daily[daily.length-1], e8=ema(daily.map(b=>b.close),8), e21=ema(daily.map(b=>b.close),21);
  if(e8===null||e21===null)return null;
  const levels=[{price:last.high,label:'Previous day high'},{price:last.low,label:'Previous day low'},{price:last.close,label:'Previous close'},{price:e8,label:'Daily 8 EMA'},{price:e21,label:'Daily 21 EMA'}];
  for(const [series,label] of [[daily.slice(-40),'Daily'],[hourly.filter(valid).slice(-40),'1h'],[fourHour.filter(valid).slice(-20),'4h']]){
    for(let i=2;i<series.length-2;i++){
      const b=series[i], neighbors=[series[i-2],series[i-1],series[i+1],series[i+2]];
      if(neighbors.every(x=>b.high>x.high))levels.push({price:b.high,label:label+' swing high'});
      if(neighbors.every(x=>b.low<x.low))levels.push({price:b.low,label:label+' swing low'});
    }
  }
  const r=n=>Math.round(n*100)/100;
  const sorted=levels.map(l=>({...l,price:r(l.price)})).filter(l=>l.price>0).sort((a,b)=>a.price-b.price);
  const unique=sorted.filter((l,i)=>i===0||l.price!==sorted[i-1].price);
  const ref=r(last.close),below=unique.filter(l=>l.price<ref),above=unique.filter(l=>l.price>ref);
  const support=below[below.length-1]??null,resistance=above[0]??null;
  const range=daily.slice(-20).reduce((a,b)=>a+b.high-b.low,0)/20;
  return {reference:ref,ema8:r(e8),ema21:r(e21),trend:last.close>e8&&e8>e21?'bullish':last.close<e8&&e8<e21?'bearish':'mixed',support,resistance,lower:below.slice(-4).reverse(),upper:above.slice(0,4),averageRange:r(range),zoneWidth:r(Math.max(.01,range*.05)),hourlyBars:hourly.length,fourHourBars:fourHour.length};
}
/** @param {{time:number,close:number}[]} bars @param {number} pivot @param {number} width @param {number} nowMs */
export function pivotState(bars,pivot,width,nowMs) {
  if(!Number.isFinite(pivot)||!Number.isFinite(width)||width<0||!Number.isFinite(nowMs))return 'Unavailable';
  const complete=bars.filter(b=>Number.isFinite(b.time)&&Number.isFinite(b.close)&&b.time*1000+300000<=nowMs).sort((a,b)=>a.time-b.time);
  const a=complete[complete.length-2],b=complete[complete.length-1];
  if(!a||!b||b.time-a.time!==300||nowMs-(b.time*1000+300000)>360000)return 'Waiting for fresh 5m closes';
  if(a.close>pivot+width&&b.close>pivot+width)return 'Holding above';
  if(a.close<pivot-width&&b.close<pivot-width)return 'Holding below';
  if(a.close>=pivot-width&&b.close<pivot-width)return 'Break below — wait for hold';
  if(a.close<=pivot+width&&b.close>pivot+width)return 'Reclaim — wait for hold';
  return 'Testing zone';
}
