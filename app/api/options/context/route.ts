import {NextResponse} from 'next/server';
import {fetchYahooCandles} from '@/lib/yahooChart';
import {fetchEconomicCalendar} from '@/lib/economicCalendar';
import {etWallClock,equitySession,isEquityTradingDay,regularCloseMinutes,isQuarterlyExpiration} from '@/lib/marketData/session';
import {rateLimit} from '@/lib/rateLimit';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=15;
const symbols=[['^VIX','VIX'],['ES=F','ES'],['NQ=F','NQ'],['SPY','SPY'],['QQQ','QQQ'],['IWM','IWM'],['XLF','XLF'],['XLK','XLK'],['XLE','XLE'],['SMH','SMH']] as const;
async function collect(now:Date){
  const signal=AbortSignal.timeout(7000),date=etWallClock(now).ymd;
  const calendar=fetchEconomicCalendar(signal);
  const markets=await Promise.all(symbols.map(async ([ticker,label])=>{
    try{
      const {candles}=await fetchYahooCandles(ticker,'5d','5m',true,signal);
      const complete=candles.filter(b=>b.time+300<=now.getTime()/1000).sort((a,b)=>a.time-b.time);
      const last=complete.at(-1);if(!last)throw Error('No completed bars');
      const prior=complete.find(b=>b.time===last.time-1800);
      const eq=['SPY','QQQ','IWM','XLF','XLK','XLE','SMH'].includes(label);
      const previous=eq?equitySession(now).lastCompletedSession:null;
      const levels=previous?complete.filter(b=>{const t=etWallClock(new Date(b.time*1000));return t.ymd===previous&&isEquityTradingDay(t.ymd)&&t.minutes>=570&&t.minutes+5<=regularCloseMinutes(t.ymd);}):[];
      const expected=previous?(regularCloseMinutes(previous)-570)/5:0;
      return {label,price:last.close,at:new Date((last.time+300)*1000).toISOString(),change30:prior?(last.close/prior.close-1)*100:null,previousDate:previous,previousHigh:levels.length===expected&&expected>0?Math.max(...levels.map(b=>b.high)):null,previousLow:levels.length===expected&&expected>0?Math.min(...levels.map(b=>b.low)):null,error:null};
    }catch(e){return {label,price:null,at:null,change30:null,previousDate:null,previousHigh:null,previousLow:null,error:e instanceof Error?e.message:'Unavailable'};}
  }));
  const cal=await calendar;
  return {asOf:new Date().toISOString(),date,quarterlyExpiration:isQuarterlyExpiration(date),markets,source:'Yahoo Finance delayed 5-minute bars; context only',events:cal.events.filter(e=>e.impact==='High'&&etWallClock(new Date(e.at)).ymd===date),calendarSource:cal.source,calendarUpdated:cal.lastUpdated,calendarError:cal.sourceError??null};
}
type ContextReport=Awaited<ReturnType<typeof collect>>;
let cache:{at:number;data:ContextReport}|null=null,inflight:Promise<ContextReport>|null=null;
export async function GET(request:Request){
  const limit=rateLimit(request,'gr-market-context',{capacity:3,perMinute:2});if(limit)return limit;
  const now=new Date(),date=etWallClock(now).ymd;
  const headers={'Cache-Control':'no-store','Vercel-CDN-Cache-Control':'max-age=120'};
  if(cache&&cache.data.date===date&&now.getTime()-cache.at<180000)return NextResponse.json(cache.data,{headers});
  inflight??=collect(now).then(data=>{cache={at:Date.now(),data};return data;}).finally(()=>{inflight=null;});
  return NextResponse.json(await inflight,{headers});
}
