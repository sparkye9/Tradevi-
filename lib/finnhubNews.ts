/** Finnhub REST news, used only by authenticated personal Moonshot requests. */
import {radarSymbol,type RadarNews} from './marketRadar';
const API='https://finnhub.io/api/v1';
type NewsResult={at:number;rows:RadarNews[];error:string|null};
export function parseFinnhubNews(raw:unknown,now:number,requested?:string):RadarNews[]{
 if(!Array.isArray(raw))return [];
 const out:RadarNews[]=[];
 for(const item of raw){
  if(!item||typeof item!=='object'||typeof item.headline!=='string'||!item.headline.trim()||typeof item.url!=='string'||!/^https?:\/\//i.test(item.url)||typeof item.datetime!=='number'||!Number.isFinite(item.datetime)||typeof item.related!=='string')continue;
  const ms=item.datetime*1000,age=now-ms;if(!Number.isFinite(age)||age<0||age>86400000)continue;
  const symbols=Array.from(new Set<string>(item.related.toUpperCase().split(/[\s,]+/).filter(radarSymbol)));
  for(const symbol of symbols){if(requested&&symbol!==requested)continue;if(out.some(n=>n.symbol===symbol&&n.url===item.url))continue;
   out.push({symbol,title:item.headline.trim().slice(0,220),url:item.url,source:'Finnhub · '+(typeof item.source==='string'?item.source.slice(0,60):'News'),publishedAt:new Date(ms).toISOString()});}
 }
 return out.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,100);
}
let pausedUntil=0,windowStart=0,calls=0;
let cache=new Map<string,NewsResult>(),pending=new Map<string,Promise<NewsResult>>();
export async function finnhubNews(key:string,now:number,symbol?:string):Promise<NewsResult>{
 const cacheKey=symbol??'general',cached=cache.get(cacheKey);
 if(cached&&now-cached.at<900000)return {...cached,rows:cached.rows.filter(n=>now-Date.parse(n.publishedAt)<=86400000)};
 const active=pending.get(cacheKey);if(active)return active;
 const run=async():Promise<NewsResult>=>{
  if(Date.now()<pausedUntil)return {at:now,rows:[],error:'Finnhub temporarily paused after authorization or rate-limit response.'};
  if(Date.now()-windowStart>=60000){windowStart=Date.now();calls=0}
  if(calls>=12)return {at:now,rows:[],error:'Finnhub local request budget reached.'};
  calls++;
  const from=new Date(now-86400000).toISOString().slice(0,10),to=new Date(now).toISOString().slice(0,10);
  try{
   const url=API+(symbol?'/company-news?symbol='+encodeURIComponent(symbol)+'&from='+from+'&to='+to:'/news?category=general');
   const res=await fetch(url,{headers:{'X-Finnhub-Token':key,Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(4000)});
   if(!res.ok){if([401,403,429].includes(res.status))pausedUntil=Date.now()+900000;return {at:now,rows:[],error:res.status===401||res.status===403?'Finnhub key rejected or endpoint not authorized.':res.status===429?'Finnhub rate limit reached.':'Finnhub unavailable (HTTP '+res.status+').'};}
   const data:unknown=await res.json();if(!Array.isArray(data))return {at:now,rows:[],error:'Unrecognized Finnhub response.'};
   return {at:now,rows:parseFinnhubNews(data,now,symbol),error:null};
  }catch{return {at:now,rows:[],error:'Finnhub news request unavailable.'};}
 };
 const task=run().then(v=>{if(cache.size>300)cache.clear();cache.set(cacheKey,v);return v}).finally(()=>pending.delete(cacheKey));pending.set(cacheKey,task);return task;
}
