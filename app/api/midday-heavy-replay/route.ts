/** Private preview-only one-off independent-feed research. Never ships to production. */
import {NextResponse} from 'next/server';
import {getToken,tradierGet} from '@/lib/tradier';
import {rateLimit} from '@/lib/rateLimit';
import {fetchYahooCandles} from '@/lib/yahooChart';
import {SYMBOLS,type Bar} from '@/lib/middayForecast';
import {etWallClock} from '@/lib/marketData/session';
import {dateShift,parseHistory,heavyReport} from '@/lib/middayHeavyReplay';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store'};
const cache=new Map<string,{at:number;data:unknown}>();
async function chunks(symbol:string,today:string,interval:1|5,lookback:number,token:string){
 const params:{start:string;end:string}[]=[];
 for(let offset=-lookback;offset<0;offset+=7)params.push({start:dateShift(today,offset),end:dateShift(today,Math.min(-1,offset+6))});
 const data:Bar[]=[],failed:string[]=[];
 for(let i=0;i<params.length;i+=3){
  await Promise.all(params.slice(i,i+3).map(async p=>{
   try{
    const q=new URLSearchParams({symbol,interval:interval+'min',start:p.start+' 09:30',end:p.end+' 16:00',session_filter:'open'});
    const raw=await tradierGet<unknown>('/markets/timesales?'+q,token,AbortSignal.timeout(9000));
    const bars=parseHistory(raw,interval);
    if(!bars.length)failed.push(p.start+' to '+p.end+' (empty)');
    else data.push(...bars);
   }catch{failed.push(p.start+' to '+p.end+' (unavailable)');}
  }));
 }
 const map=new Map(data.map(b=>[b.time,b]));
 return {bars:Array.from(map.values()).sort((a,b)=>a.time-b.time),failed,chunks:params.length};
}
export async function GET(req:Request){
 if(process.env.VERCEL_ENV!=='preview')return NextResponse.json({error:'Preview research only'},{status:404,headers});
 const limited=rateLimit(req,'midday-heavy-replay',{capacity:4,perMinute:2});if(limited)return limited;
 const symbol=(new URL(req.url).searchParams.get('symbol')??'SPY').toUpperCase();
 if(!SYMBOLS.some(s=>s===symbol))return NextResponse.json({error:'Unsupported ticker'},{status:400,headers});
 const token=getToken();if(!token||process.env.TRADIER_ENV==='sandbox')return NextResponse.json({error:'Production Tradier feed unavailable'},{status:503,headers});
 const now=Date.now(),today=etWallClock(new Date(now)).ymd;
 const key=symbol+':'+today,hit=cache.get(key);if(hit&&now-hit.at<30*60000)return NextResponse.json(hit.data,{headers});
 try{
  const [five,one,yahoo]=await Promise.all([chunks(symbol,today,5,39,token),chunks(symbol,today,1,19,token),fetchYahooCandles(symbol,'59d','5m',false,AbortSignal.timeout(10000)).then(x=>x.candles).catch(()=>[] as Bar[])]);
  const data={symbol,date:today,provider:'Tradier Time & Sales; Yahoo overlap comparison',fiveMinuteChunks:five.chunks,oneMinuteChunks:one.chunks,failed5:five.failed,failed1:one.failed,...heavyReport(five.bars,one.bars,yahoo,today),optionsPremiumsTested:false,execution:false};
  cache.set(key,{at:Date.now(),data});return NextResponse.json(data,{headers});
 }catch{return NextResponse.json({error:'Historical replay unavailable'},{status:503,headers});}
}
