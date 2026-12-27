/** Broker candidate list, not a current broker entitlement feed. */
import {marketSchedule,boatsCalloutSession,inCalloutSession} from './overnightSession';
import {equitySession,etWallClock} from './marketData/session';
import type {TradierQuote} from './tradier';
import type {BoatsSnapshot} from './marketData/tiingo';
export const ROBINHOOD_WATCH=['SPY','QQQ','IWM','AAPL','AMZN','TSLA','NVDA','AMD','META','MSFT','SOFI','PLTR','HOOD','COIN','MARA','RIOT','CLSK','BITO','IBIT','TQQQ','SQQQ','XLF','SOXL','SOXS'] as const;
export const ROBINHOOD_INDEX_OPTIONS=['XSP','SPX','VIX','RUT'] as const;
export const ROBINHOOD_LIST='https://robinhood.com/us/en/applink/lists/?id=4ef6b14b-e876-4127-9b9c-29703a8a8559&owner_type=robinhood';
const number=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
function recent(time:string|null|undefined,now:number){const t=time?Date.parse(time):NaN;return Number.isFinite(t)&&t<=now+5000&&now-t<=60000}
export const ROBINHOOD_SNAPSHOT_MS=20000;
export const ROBINHOOD_POLL_MS=30000;
export const ROBINHOOD_FRESH_MS=60000;
export function robinhoodRow(symbol:string,q:TradierQuote|undefined,ats:BoatsSnapshot|undefined,now:Date){
 // A mismatched provider row is not evidence for the requested symbol.
 if(ats?.ticker.toUpperCase()!==symbol.toUpperCase())ats=undefined;
 if(q?.symbol.toUpperCase()!==symbol.toUpperCase())q=undefined;
 const ms=now.getTime(),session=equitySession(now),qStamp=q?.quoteTime?Date.parse(q.quoteTime):NaN,qDate=Number.isFinite(qStamp)?etWallClock(new Date(qStamp)).ymd:null;
 const recentReference=qStamp<=ms+5000&&(qDate===session.lastCompletedSession||session.tradingDay&&qDate===session.todayEt);
 const reference=recentReference&&q&&number(q.price)?q.price:null;
 const high=reference!==null&&q&&number(q.high)?q.high:null,low=reference!==null&&q&&number(q.low)?q.low:null;
 const scheduled=marketSchedule(now).robinhoodStock==='OVERNIGHT',boats=boatsCalloutSession(now);
 const inSession=(stamp:string|null|undefined)=>{const t=stamp?Date.parse(stamp):NaN;return scheduled&&boats.kind==='OVERNIGHT'&&Number.isFinite(t)&&t<=ms+5000&&inCalloutSession(t/1000,boats)};
 const lastTime=ats&&number(ats.last)&&inSession(ats.lastSaleTimestamp)?ats.lastSaleTimestamp:null;
 const quoteTime=ats&&number(ats.bid)&&number(ats.ask)&&ats.ask>=ats.bid&&inSession(ats.quoteTimestamp)?ats.quoteTimestamp:null;
 const observedLast=lastTime?ats!.last:null;
 const observedBid=quoteTime?ats!.bid:null,observedAsk=quoteTime?ats!.ask:null;
 const lastFresh=!!lastTime&&recent(lastTime,ms),quoteFresh=!!quoteTime&&recent(quoteTime,ms);
 const atsFresh=lastFresh&&quoteFresh;
 const spread=quoteFresh?(observedAsk!-observedBid!)/((observedAsk!+observedBid!)/2):null;
 const liquid=atsFresh&&spread!==null&&spread<=.005;
 const last=atsFresh?observedLast:null,move=last!==null&&reference!==null?100*(last/reference-1):null;
 const sessionObserved=!!lastTime||!!quoteTime,atsOpen=sessionObserved&&number(ats?.open)?ats!.open!:null,
  atsHigh=sessionObserved&&number(ats?.high)&&number(ats?.low)&&ats!.high!>=ats!.low!?ats!.high!:null,
  atsLow=atsHigh!==null?ats!.low!:null;
 const sessionMove=observedLast!==null&&atsOpen!==null?100*(observedLast/atsOpen-1):null;
 const observedMove=observedLast!==null&&reference!==null?100*(observedLast/reference-1):null;
 return {symbol,reference,referenceTime:reference!==null?q?.quoteTime??null:null,dayChange:reference!==null?q?.changePercent??null:null,high,low,
   atsLast:last,atsTime:atsFresh?quoteTime:null,bid:atsFresh?observedBid:null,ask:atsFresh?observedAsk:null,spread,move,volume:atsFresh?ats?.volume??null:null,
   observedLast,observedLastTime:lastTime,observedBid,observedAsk,observedQuoteTime:quoteTime,observedMove,atsOpen,atsHigh,atsLow,sessionMove,
   observedVolume:sessionObserved&&typeof ats?.volume==='number'&&Number.isFinite(ats.volume)&&ats.volume>=0?ats.volume:null,
   status:liquid?'WATCH':atsFresh?'WIDE SPREAD':quoteFresh?'QUOTE ONLY':'WAIT',
   outlook:liquid&&move!==null&&move>=.25?'Up vs reference':liquid&&move!==null&&move<=-.25?'Down vs reference':'Unconfirmed',
   reason:liquid?'Fresh ATS quote observed; minute-bar structure and broker eligibility not verified.':atsFresh?'ATS spread exceeds 0.5%; no entry.':quoteFresh?'Current bid/ask, but no recent trade print; not a confirmed entry.':sessionObserved?'Last observed overnight quote is not fresh; wait for a new print.':scheduled?'No verified current-session ATS data.':'Overnight session not active. Reference only.'};
}

