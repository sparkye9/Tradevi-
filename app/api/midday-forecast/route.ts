import {NextResponse} from 'next/server';
import {rateLimit} from '@/lib/rateLimit';
import {fetchYahooCandles} from '@/lib/yahooChart';
import {getToken,tradierGet} from '@/lib/tradier';
import {etWallClock,etDaytimeMs,isEquityTradingDay,regularCloseMinutes} from '@/lib/marketData/session';
import {SYMBOLS,SIGNAL,type Bar} from '@/lib/middayForecast';
import {DESK_MODEL,SETTLE_MS,parseTimesales,closedBars,deskSnapshot,deskHistory,lastEnd} from '@/lib/middayDesk';
import {middayEvidence} from '@/lib/middayValidation';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const histCache=new Map<string,{at:number;date:string;bars:Bar[]}>();
async function history(symbol:string,date:string){
 const hit=histCache.get(symbol);
 if(hit&&hit.date===date&&Date.now()-hit.at<30*60000)return hit.bars;
 try{
  const {candles}=await fetchYahooCandles(symbol,'59d','5m',false,AbortSignal.timeout(10000));
  histCache.set(symbol,{at:Date.now(),date,bars:candles});return candles;
 }catch{return hit?.date===date?hit.bars:null;}
}
async function current(symbol:string,date:string,now:number){
 const {minutes}=etWallClock(new Date(now));
 if(!isEquityTradingDay(date)||regularCloseMinutes(date)!==960||minutes<570)return {bars:[] as Bar[],source:'unavailable' as const,asOf:now};
 const token=getToken(),asOf=now-SETTLE_MS;
 if(token&&process.env.TRADIER_ENV!=='sandbox'){
  try{
   const end=Math.min(960,minutes),clock=Math.floor(end/60).toString().padStart(2,'0')+':'+(end%60).toString().padStart(2,'0');
   const query=new URLSearchParams({symbol,interval:'5min',start:date+' 09:30',end:date+' '+clock,session_filter:'open'});
   const data=await tradierGet<unknown>('/markets/timesales?'+query,token,AbortSignal.timeout(8000));
   const bars=closedBars(parseTimesales(data,date),date,asOf),last=lastEnd(bars);
   // Keep stale Tradier data labeled as such; Yahoo cannot turn it into a fresh signal.
   if(last!==null)return {bars,source:'tradier' as const,asOf};
  }catch{/* explicitly fall back to delayed data */}
 }
 try{
  const {candles}=await fetchYahooCandles(symbol,'1d','5m',false,AbortSignal.timeout(8000));
  return {bars:candles,source:'yahoo' as const,asOf:now-20*60000};
 }catch{return {bars:[] as Bar[],source:'unavailable' as const,asOf};}
}
async function scan(symbol:string,includeHistory=true){
 const now=Date.now(),{ymd}=etWallClock(new Date(now));
 const [feed,hist]=await Promise.all([current(symbol,ymd,now),includeHistory?history(symbol,ymd):Promise.resolve(null)]);
 const original=deskSnapshot(feed.bars,ymd,now,feed.asOf,feed.source);
 const evidence=middayEvidence(symbol);
 const snap=evidence.restricted&&original.status==='REVIEW'?{...original,status:'TRACKING' as const,reason:evidence.reason}:original;
 return {symbol,date:ymd,model:DESK_MODEL,asOf:new Date(feed.asOf).toISOString(),...snap,evidence,history:hist?deskHistory(hist,ymd,snap.plan?.side??null):null,
  source:feed.source==='tradier'?'Tradier Time & Sales (5-minute bars)':feed.source==='yahoo'?'Yahoo Finance (delayed 5-minute bars)':'No market bars',feed:feed.source,execution:false};
}
export type MiddayReport=Awaited<ReturnType<typeof scan>>;
const cache=new Map<string,{at:number;value:MiddayReport}>(),pending=new Map<string,Promise<MiddayReport>>();
export async function GET(req:Request){
 const limited=rateLimit(req,'midday-forecast',{capacity:8,perMinute:6});if(limited)return limited;
 const params=new URL(req.url).searchParams,symbol=(params.get('symbol')??'SPY').toUpperCase(),includeHistory=params.get('history')!=='0',key=symbol+':'+(includeHistory?'history':'snapshot');
 const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store'};
 if(!SYMBOLS.some(s=>s===symbol))return NextResponse.json({error:'Unsupported symbol'},{status:400,headers});
 try{
  const hit=cache.get(key),now=Date.now(),date=etWallClock(new Date(now)).ymd,signalAt=etDaytimeMs(date,SIGNAL)+SETTLE_MS;
  // A pre-signal cached WAIT may not mask the first completed decision.
  if(hit&&now-hit.at<15000&&hit.value.date===date&&!(hit.at<signalAt&&now>=signalAt)&&!(hit.at<signalAt+5*60000-SETTLE_MS&&now>=signalAt+5*60000-SETTLE_MS))return NextResponse.json(hit.value,{headers});
  let task=pending.get(key);
  if(!task){task=scan(symbol,includeHistory).then(value=>{cache.set(key,{at:Date.now(),value});return value}).finally(()=>pending.delete(key));pending.set(key,task)}
  return NextResponse.json(await task,{headers});
 }catch{return NextResponse.json({error:'Market data unavailable — no forecast.'},{status:503,headers});}
}
