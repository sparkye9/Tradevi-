import {NextResponse} from 'next/server';
import {rateLimit} from '@/lib/rateLimit';
import {fetchYahooCandles} from '@/lib/yahooChart';
import {etWallClock,etDaytimeMs} from '@/lib/marketData/session';
import {SYMBOLS,MODEL,SIGNAL,DEADLINE,forecast,evaluate,replay} from '@/lib/middayForecast';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
async function scan(symbol:string){
 const now=Date.now(),{ymd}=etWallClock(new Date(now));
 const {candles}=await fetchYahooCandles(symbol,'1mo','5m',false,AbortSignal.timeout(12000));
 // Existing Yahoo adapter is explicitly delayed. Withhold recent bars conservatively.
 const asOf=now-20*60000, bars=candles.filter(b=>(b.time+300)*1000<=asOf);
 const f=forecast(bars,ymd,asOf);
 return {symbol,date:ymd,model:MODEL,asOf:new Date(asOf).toISOString(),lastBar:bars.length?new Date((Math.max(...bars.map(b=>b.time))+300)*1000).toISOString():null,
   ...f,outcome:f.plan?evaluate(bars,ymd,f.plan,asOf):null,history:replay(bars,ymd,f.plan?.side??null),
   signalAt:etDaytimeMs(ymd,SIGNAL),deadlineAt:etDaytimeMs(ymd,DEADLINE),source:'Yahoo Finance 5-minute bars; delayed research only',execution:false};
}
export type MiddayReport=Awaited<ReturnType<typeof scan>>;
const cache=new Map<string,{at:number;value:MiddayReport}>(),pending=new Map<string,Promise<MiddayReport>>();
export async function GET(req:Request){
 const limited=rateLimit(req,'midday-forecast',{capacity:5,perMinute:3});if(limited)return limited;
 const symbol=(new URL(req.url).searchParams.get('symbol')??'SPY').toUpperCase();
 const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store'};
 if(!SYMBOLS.some(s=>s===symbol))return NextResponse.json({error:'Unsupported symbol'},{status:400,headers});
 try{
  const hit=cache.get(symbol);
  if(hit&&Date.now()-hit.at<60000&&hit.value.date===etWallClock(new Date()).ymd)return NextResponse.json(hit.value,{headers});
  let task=pending.get(symbol);
  if(!task){task=scan(symbol).then(value=>{cache.set(symbol,{at:Date.now(),value});return value}).finally(()=>pending.delete(symbol));pending.set(symbol,task)}
  return NextResponse.json(await task,{headers});
 }catch{return NextResponse.json({error:'Historical or current bars unavailable; no forecast or odds.'},{status:503,headers});}
}
