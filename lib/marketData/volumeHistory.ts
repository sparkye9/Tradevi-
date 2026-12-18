import { tradierGet } from '../tradier';
import { previousTradingDay } from './session';
import type { VolumeBar } from '../intradayOptionResearch';
const cache=new Map<string,{at:number;rows:VolumeBar[]}>();
const pending=new Map<string,Promise<VolumeBar[]>>();
/** Same Tradier source as live bars; historical 5-min bars, never today's session. */
export function historicalVolume(symbol:string,date:string,token:string):Promise<VolumeBar[]>{
  const key=symbol+':'+date,hit=cache.get(key);
  if(hit&&Date.now()-hit.at<(hit.rows.length?12*3600000:120000))return Promise.resolve(hit.rows);
  const existing=pending.get(key);if(existing)return existing;
  const end=previousTradingDay(date);let start=end;for(let i=0;i<4;i++)start=previousTradingDay(start);
  const path='/markets/timesales?symbol='+encodeURIComponent(symbol)+'&interval=5min&start='+encodeURIComponent(start+' 09:30')+'&end='+encodeURIComponent(end+' 16:00')+'&session_filter=open';
  const task=tradierGet<{series:{data:{timestamp:number;volume:number}[]|{timestamp:number;volume:number}}|null}>(path,token,AbortSignal.timeout(4500)).then(data=>{
    const raw=data.series?.data;
    const rows=(Array.isArray(raw)?raw:raw?[raw]:[]).map(b=>({time:b.timestamp>1e12?b.timestamp/1000:b.timestamp,volume:b.volume})).filter(b=>Number.isFinite(b.time)&&Number.isFinite(b.volume)&&b.volume>=0);
    cache.set(key,{at:Date.now(),rows});return rows;
  }).catch(()=>{cache.set(key,{at:Date.now(),rows:[]});return [] as VolumeBar[];}).finally(()=>pending.delete(key));
  if(cache.size>100)cache.clear();pending.set(key,task);return task;
}
