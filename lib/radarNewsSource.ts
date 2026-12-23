/** News is independent of the BOATS credential, quota and circuit breaker. */
import {finnhubNews} from './finnhubNews';
import {tickerNewsFallback} from './moonshotNews';
import type {RadarNews} from './marketRadar';
/** Callers may pass a Finnhub key only after private access has been verified. */
export async function readRadarNews(now:Date,key:string|null):Promise<{at:number;rows:RadarNews[];error:string|null}>{
 return key?finnhubNews(key,now.getTime()):{at:0,rows:[],error:null};
}
export async function readTickerRadarNews(symbol:string,name:string|null|undefined,now:number,signal:AbortSignal,key:string|null){
 if(key){
  const f=await finnhubNews(key,now,symbol);
  if(f.rows.length)return {news:f.rows[0],error:null};
 }
 return tickerNewsFallback(symbol,name,now,signal);
}
