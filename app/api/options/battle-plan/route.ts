import {NextResponse} from 'next/server';
import {calculateDailyLevels} from '@/lib/dailyBattlePlan';
import {fetchYahooCandles,type YFCandle} from '@/lib/yahooChart';
import {equitySession,etWallClock,isEquityTradingDay,nextTradingDay,regularCloseMinutes,previousTradingDay,isQuarterlyExpiration} from '@/lib/marketData/session';
import {fetchExpirations,fetchChain,fetchTradierQuotes,getToken,tradierEpochIso} from '@/lib/tradier';
import {snapshotContract} from '@/lib/optionDiscovery';
import {calendarDte,hasFreshContractQuote,type ExpiryMode} from '@/lib/optionPicks';
import {rateLimit} from '@/lib/rateLimit';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const symbols=['SPY','QQQ','IWM','XSP','NVDA','TSLA','XLF','AMD','AAPL','MARA','IBIT','BITO'];
const modes=['all','0dte','1dte','next-session'];
async function collect(symbol:string,mode:ExpiryMode,now:Date){
 const s=equitySession(now), referenceDate=s.lastCompletedSession;
 const planDate=s.tradingDay&&s.minutesEt<(s.closeMin??0)?s.todayEt:nextTradingDay(s.todayEt);
 const signal=AbortSignal.timeout(12000);
 const ticker=symbol==='XSP'?'^XSP':symbol;
 const daily=fetchYahooCandles(ticker,'3mo','1d',false,signal).catch(()=>null);
 const hourly=fetchYahooCandles(ticker,'5d','60m',false,signal).catch(()=>null);
 const token=getToken();
 const quoteTask=token&&process.env.TRADIER_ENV!=='sandbox'?fetchTradierQuotes([symbol]).catch(()=>null):Promise.resolve(null);
 const expirationsTask=token&&process.env.TRADIER_ENV!=='sandbox'?fetchExpirations(symbol,token,now,signal).catch(()=>null):Promise.resolve(null);
 const [d,h,quotes,expirations]=await Promise.all([daily,hourly,quoteTask,expirationsTask]);
 const byDate=new Map<string,YFCandle>();
 for(const b of d?.candles??[]){const date=etWallClock(new Date(b.time*1000)).ymd;if(date<=referenceDate&&isEquityTradingDay(date))byDate.set(date,b);}
 const ordered=Array.from(byDate.entries()).sort((a,b)=>a[0].localeCompare(b[0]));
 const tail=ordered.slice(-21);
 let expected=referenceDate;
 const completeHistory=tail.length===21&&tail.slice().reverse().every(([date])=>{const ok=date===expected;expected=previousTradingDay(expected);return ok;});
 const hourMap=new Map<number,YFCandle>();
 for(const b of h?.candles??[]){const x=etWallClock(new Date(b.time*1000));if(x.ymd<=referenceDate&&isEquityTradingDay(x.ymd)&&x.minutes>=570&&(x.minutes-570)%60===0&&x.minutes+60<=regularCloseMinutes(x.ymd)&&b.time*1000+3600000<=now.getTime())hourMap.set(b.time,b);}
 const hours=Array.from(hourMap.values()).sort((a,b)=>a.time-b.time);
 const fours:YFCandle[]=[];
 for(const a of hours){const x=etWallClock(new Date(a.time*1000));if(x.minutes!==570)continue;const group=[0,1,2,3].map(i=>hourMap.get(a.time+i*3600));if(group.some(b=>!b))continue;const bs=group as YFCandle[];fours.push({time:a.time,open:a.open,high:Math.max(...bs.map(b=>b.high)),low:Math.min(...bs.map(b=>b.low)),close:bs[3].close,volume:bs.reduce((n,b)=>n+b.volume,0)});}
 const levels=completeHistory?calculateDailyLevels(ordered.map(x=>x[1]),hours,fours):null;
 const q=quotes?.quotes.find(x=>x.symbol===symbol);
 const expiry=expirations?.find(e=>isEquityTradingDay(e)&&(mode==='all'||mode==='0dte'&&e===s.todayEt||mode==='1dte'&&calendarDte(s.todayEt,e)===1||mode==='next-session'&&e===nextTradingDay(s.todayEt)))??null;
 let chainError=expirations===null?'Tradier expiration feed unavailable':expiry===null?'No listed expiration for this filter':null;
 let contracts:NonNullable<ReturnType<typeof snapshotContract>>[]=[];
 let move:{strike:number;premium:number;expiry:string;asOf:string}|null=null;
 if(expiry&&token){
   try{
     const raw=await fetchChain(symbol,expiry,token,signal);
     contracts=raw.map(r=>snapshotContract(r,tradierEpochIso)).filter((c):c is NonNullable<typeof c>=>c!==null);
     const checked=new Date(), spot=q?.price, age=q?.quoteTime?(checked.getTime()-Date.parse(q.quoteTime))/1000:Infinity;
     if(equitySession(checked).session==='REGULAR'&&spot!=null&&spot>0&&age>=-5&&age<=60){
       const pairs=new Map<number,{call?:typeof raw[number];put?:typeof raw[number]}>();
       for(const r of raw){if(r.contract_size!==100||r.expiration_date!==expiry||!Number.isFinite(r.strike)||r.strike<=0||(r.option_type!=='call'&&r.option_type!=='put'))continue;const pair=pairs.get(r.strike)??{};pair[r.option_type]=r;pairs.set(r.strike,pair);}
       const nearest=Array.from(pairs).sort((a,b)=>Math.abs(a[0]-spot)-Math.abs(b[0]-spot))[0];
       const good=(r:typeof raw[number]|undefined)=>!!r&&Number.isFinite(r.bid)&&Number.isFinite(r.ask)&&r.bid>0&&r.ask>=r.bid&&hasFreshContractQuote({bidTime:tradierEpochIso(r.bid_date),askTime:tradierEpochIso(r.ask_date)} as Parameters<typeof hasFreshContractQuote>[0],{now:checked,maxAgeSec:60});
       if(nearest&&good(nearest[1].call)&&good(nearest[1].put)){const c=nearest[1].call!,p=nearest[1].put!;move={strike:nearest[0],premium:Math.round((c.bid+c.ask+p.bid+p.ask)*50)/100,expiry,asOf:checked.toISOString()};}
     }
   }catch(e){chainError=e instanceof Error?e.message:'Chain unavailable';}
 }
 return {symbol,mode,planDate,referenceDate,levels,levelError:levels?null:'Missing 21 consecutive completed daily sessions; no levels calculated',expiry,contracts,chainError,move,spot:q?.price??null,spotAt:q?.quoteTime??null,asOf:new Date().toISOString(),quarterly:isQuarterlyExpiration(planDate)};
}
export type BattleReport=Awaited<ReturnType<typeof collect>>;
const cache=new Map<string,{at:number;data:BattleReport}>(),pending=new Map<string,Promise<BattleReport>>();
export async function GET(req:Request){
 const limited=rateLimit(req,'daily-battle-plan',{capacity:4,perMinute:3});if(limited)return limited;
 const u=new URL(req.url),symbol=u.searchParams.get('symbol')??'SPY',mode=u.searchParams.get('mode')??'all';
 if(!symbols.includes(symbol)||!modes.includes(mode))return NextResponse.json({error:'Invalid symbol or expiry filter'},{status:400});
 const now=new Date(),s=equitySession(now),key=[symbol,mode,s.todayEt,s.lastCompletedSession,s.session].join(':');
 const headers={'Cache-Control':'no-store'};
 const hit=cache.get(key);if(hit&&now.getTime()-hit.at<60000)return NextResponse.json(hit.data,{headers});
 let task=pending.get(key);if(!task){task=collect(symbol,mode as ExpiryMode,now).then(data=>{if(cache.size>60)cache.clear();cache.set(key,{at:Date.now(),data});return data;}).finally(()=>pending.delete(key));pending.set(key,task);}
 return NextResponse.json(await task,{headers});
}
