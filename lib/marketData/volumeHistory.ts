import { tradierGet } from '../tradier';
import { previousTradingDay, etWallClock, regularCloseMinutes } from './session';
import type { VolumeBar } from '../intradayOptionResearch';
type HistoricalBar=VolumeBar&{high?:number;low?:number};
const cache=new Map<string,{at:number;rows:HistoricalBar[]}>();
const pending=new Map<string,Promise<HistoricalBar[]>>();
/** Same Tradier source as live bars; historical 5-min bars, never today's session. */
export function historicalVolume(symbol:string,date:string,token:string):Promise<HistoricalBar[]>{
  const key=symbol+':'+date,hit=cache.get(key);
  if(hit&&Date.now()-hit.at<(hit.rows.length?12*3600000:120000))return Promise.resolve(hit.rows);
  const existing=pending.get(key);if(existing)return existing;
  const end=previousTradingDay(date);let start=end;for(let i=0;i<4;i++)start=previousTradingDay(start);
  const path='/markets/timesales?symbol='+encodeURIComponent(symbol)+'&interval=5min&start='+encodeURIComponent(start+' 09:30')+'&end='+encodeURIComponent(end+' 16:00')+'&session_filter=open';
  const task=tradierGet<{series:{data:{timestamp:number;volume:number;high?:number;low?:number}[]|{timestamp:number;volume:number;high?:number;low?:number}}|null}>(path,token,AbortSignal.timeout(4500)).then(data=>{
    const raw=data.series?.data;
    const rows=(Array.isArray(raw)?raw:raw?[raw]:[]).map(b=>({time:b.timestamp>1e12?b.timestamp/1000:b.timestamp,volume:b.volume,high:b.high,low:b.low})).filter(b=>Number.isFinite(b.time)&&Number.isFinite(b.volume)&&b.volume>=0);
    cache.set(key,{at:Date.now(),rows});return rows;
  }).catch(()=>{cache.set(key,{at:Date.now(),rows:[]});return [] as HistoricalBar[];}).finally(()=>pending.delete(key));
  if(cache.size>100)cache.clear();pending.set(key,task);return task;
}


/** Previous regular session only; no partial high/low labelled complete. */
export function priorSessionLevels(rows:HistoricalBar[],date:string):{high:number;low:number;date:string}|null {
  const prior=previousTradingDay(date), close=regularCloseMinutes(prior), by=new Map<number,HistoricalBar>();
  for(const b of rows){const t=etWallClock(new Date(b.time*1000));if(t.ymd===prior&&t.minutes>=570&&t.minutes<close&&t.minutes%5===0&&b.high!=null&&b.low!=null&&Number.isFinite(b.high)&&Number.isFinite(b.low)&&b.low>0&&b.high>=b.low)by.set(t.minutes,b);}
  if(by.size!==(close-570)/5||!by.size)return null;
  const bars=Array.from(by.values());return {date:prior,high:Math.max(...bars.map(b=>b.high!)),low:Math.min(...bars.map(b=>b.low!))};
}
