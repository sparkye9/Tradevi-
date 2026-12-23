/** Broker candidate list, not a current broker entitlement feed. */
import {marketSchedule} from './overnightSession';
import {equitySession,etWallClock} from './marketData/session';
import type {TradierQuote} from './tradier';
import type {BoatsSnapshot} from './marketData/tiingo';
export const ROBINHOOD_WATCH=['SPY','QQQ','IWM','AAPL','AMZN','TSLA','NVDA','AMD','META','MSFT','SOFI','PLTR','HOOD','COIN','MARA','RIOT','CLSK','BITO','IBIT','TQQQ','SQQQ','XLF','SOXL','SOXS'] as const;
export const ROBINHOOD_INDEX_OPTIONS=['XSP','SPX','VIX','RUT'] as const;
export const ROBINHOOD_LIST='https://robinhood.com/us/en/applink/lists/?id=4ef6b14b-e876-4127-9b9c-29703a8a8559&owner_type=robinhood';
const number=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
function recent(time:string|null|undefined,now:number){const t=time?Date.parse(time):NaN;return Number.isFinite(t)&&t<=now+5000&&now-t<=60000}
export function robinhoodRow(symbol:string,q:TradierQuote|undefined,ats:BoatsSnapshot|undefined,now:Date){
 const ms=now.getTime(),session=equitySession(now),qStamp=q?.quoteTime?Date.parse(q.quoteTime):NaN,qDate=Number.isFinite(qStamp)?etWallClock(new Date(qStamp)).ymd:null;
 const recentReference=qStamp<=ms+5000&&(qDate===session.lastCompletedSession||session.tradingDay&&qDate===session.todayEt);
 const reference=recentReference&&q&&number(q.price)?q.price:null;
 const high=reference!==null&&q&&number(q.high)?q.high:null,low=reference!==null&&q&&number(q.low)?q.low:null;
 const scheduled=marketSchedule(now).robinhoodStock==='OVERNIGHT';
 const atsFresh=scheduled&&!!ats&&recent(ats.lastSaleTimestamp,ms)&&recent(ats.quoteTimestamp,ms)&&number(ats.last)&&number(ats.bid)&&number(ats.ask)&&ats.ask>=ats.bid;
 const spread=atsFresh?(ats!.ask!-ats!.bid!)/((ats!.ask!+ats!.bid!)/2):null;
 const liquid=atsFresh&&spread!==null&&spread<=.005;
 const last=atsFresh?ats!.last:null,move=last!==null&&reference!==null?100*(last/reference-1):null;
 return {symbol,reference,referenceTime:reference!==null?q?.quoteTime??null:null,dayChange:reference!==null?q?.changePercent??null:null,high,low,atsLast:last,atsTime:atsFresh?ats?.quoteTimestamp??null:null,bid:atsFresh?ats!.bid:null,ask:atsFresh?ats!.ask:null,spread,move,volume:atsFresh?ats?.volume??null:null,
   status:liquid?'WATCH':atsFresh?'WIDE SPREAD':'WAIT',
   outlook:liquid&&move!==null&&move>=.25?'Up vs reference':liquid&&move!==null&&move<=-.25?'Down vs reference':'Unconfirmed',
   reason:liquid?'Fresh ATS quote observed; minute-bar structure and broker eligibility not verified.':atsFresh?'ATS spread exceeds 0.5%; no entry.':scheduled?'No verified fresh ATS last sale and bid/ask.':'Overnight session not active. Reference only.'};
}
