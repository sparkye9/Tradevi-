import { tapeActivity } from '@/lib/activity';
import { NextResponse } from 'next/server';
import { fetchTradierQuotes, fetchTradierOptions, getToken, tradierGet } from '@/lib/tradier';
import { marketClock } from '@/lib/powerHour';
import { etStamp } from '@/lib/structure';
import { rateLimit } from '@/lib/rateLimit';
import { setupFromBars, type Bar, type Side } from '@/lib/focusedSetups';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const symbols=['SPY','QQQ','NVDA','TSLA','AMD','AAPL','IBIT','MARA','RIOT','CLSK'];
type Row={timestamp:number;open:number;high:number;low:number;close:number;volume:number};
export async function GET(request:Request){
  const limited=rateLimit(request,'focused-options',{capacity:8,perMinute:4});if(limited)return limited;
  const params=new URL(request.url).searchParams, side:Side=params.get('side')==='put'?'put':'call';
  const power=params.get('window')==='power', now=new Date(), stamp=etStamp(now.getTime()/1000), token=getToken();
  const budget=Number(params.get('budget')??'50');
  if(!Number.isFinite(budget)||budget<1||budget>100000)return NextResponse.json({error:'Invalid budget.'},{status:400});
  const reply=(status:string,rows:unknown[]=[],message='')=>NextResponse.json({status,rows,message,asOf:now.toISOString(),source:'Tradier production research; option quote timestamps unavailable'});
  if(!marketClock(now).cashOpen||stamp.mins<586||stamp.mins>=950||(power&&(stamp.mins<878||stamp.mins>=920)))return reply('CLOSED',[],'Outside scan window. Regular scan 9:46–15:50 ET; Power Hour 14:38–15:20 ET, subject to market holidays and early closes.');
  if(!token||process.env.TRADIER_ENV==='sandbox')return reply('UNAVAILABLE',[],'Production Tradier connection required. No simulated callouts.');
  const quotes=await fetchTradierQuotes(symbols);
  if(quotes.sourceError)return reply('UNAVAILABLE',[],quotes.sourceError);
  const rows=await Promise.all(symbols.map(async symbol=>{
    const wait=(reason:string)=>({symbol,status:'WAIT',reason});
    const q=quotes.quotes.find(x=>x.symbol===symbol),age=q?.quoteTime?(now.getTime()-Date.parse(q.quoteTime))/1000:Infinity;
    if(!q||q.price===null||!Number.isFinite(q.price)||q.price<=0||!Number.isFinite(age)||age<0||age>90)return wait('No recent underlying trade.');
    try{
      const end=String(Math.floor(stamp.mins/60)).padStart(2,'0')+':'+String(stamp.mins%60).padStart(2,'0');
      const result=await tradierGet<{series:{data:Row[]|Row}|null}>('/markets/timesales?symbol='+symbol+'&interval=1min&start='+encodeURIComponent(stamp.ymd+' 09:30')+'&end='+encodeURIComponent(stamp.ymd+' '+end)+'&session_filter=open',token);
      const raw=result.series?.data, list=Array.isArray(raw)?raw:raw?[raw]:[];
      const bars:Bar[]=list.map(b=>({time:b.timestamp>1e12?b.timestamp/1000:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume})).filter(b=>Object.values(b).every(Number.isFinite)&&b.low>0&&b.high>=b.low&&b.volume>=0&&etStamp(b.time).ymd===stamp.ymd&&etStamp(b.time).mins>=570&&b.time+60<=now.getTime()/1000).sort((a,b)=>a.time-b.time);
      if(!bars.length||now.getTime()/1000-(bars[bars.length-1].time+60)>180)return wait('No recent completed candles.');
      if(etStamp(bars[0].time).mins!==570)return wait('Opening candle missing.');
      const setup=setupFromBars(bars,side);
      if(!setup)return wait('No matching closed-bar strategy.');
      const sign=side==='call'?1:-1,risk=Math.abs(setup.entry-setup.stop);
      if(sign*(q.price-setup.stop)<=0||sign*(q.price-setup.entry)>risk*1.5)return wait('Underlying has invalidated setup or moved too far.');
      const chain=await fetchTradierOptions(symbol,{minDelta:0.30,maxDelta:0.70,pennyMode:true});
      if(chain.sourceError)return wait(chain.sourceError);
      const contracts=chain.contracts.filter(c=>c.type===side&&c.bid!=null&&c.ask!=null&&Number.isFinite(c.bid)&&Number.isFinite(c.ask)&&c.bid>0&&c.ask>=c.bid&&c.ask>=0.10&&c.ask*100<=budget&&c.ask-c.bid<=Math.min(0.10,c.ask*0.20)&&c.delta!=null&&Math.abs(c.delta)>=0.30&&Math.abs(c.delta)<=0.70&&(c.volume??0)>=50&&(c.openInterest??0)>=100&&c.expiration>stamp.ymd);
      contracts.sort((a,b)=>Math.abs(Math.abs(a.delta!)-0.5)-Math.abs(Math.abs(b.delta!)-0.5)||(a.ask!-a.bid!)-(b.ask!-b.bid!));
      const contract=contracts[0];
      if(Date.now()-Date.parse(q.quoteTime!)>90_000)return wait('Underlying quote expired during scan.');
      if(!contract)return wait('No affordable liquid non-0DTE contract with acceptable delta/spread in returned chain.');
      return {symbol,status:'WATCH',setup,contract,activity:chain.activity??null,tape:tapeActivity(bars),price:q.price,quoteTime:q.quoteTime,exitBy:power?'15:20 ET':'15:50 ET'};
    }catch{return wait('Provider data unavailable; no synthetic setup.');}
  }));
  return reply('SCANNED',rows);
}
