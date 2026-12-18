import type { OptionRow, TradierContract } from './tradier';
import { calendarDte, hasFreshContractQuote, type ExpiryMode } from './optionPicks';
import { equitySession, nextTradingDay } from './marketData/session';

// Curated universe, not a whole-market feed. Six groups cap upstream requests.
export const DISCOVERY_GROUPS = [
  ['SPY','QQQ','IWM','XSP','XLF','MARA'],
  ['IBIT','BITO','RIOT','CLSK','F','SOXL'],
  ['NVDA','AMD','TSLA','AAPL','PLTR','SMH'],
  ['XLE','KRE','SLV','GLD','TLT','HYG'],
  ['SOXS','DIA','XLK','UVXY','VIXY','COIN'],
  ['MSFT','META','AMZN','GOOGL','MU','INTC'],
] as const;
export const DISCOVERY_MAX_ASK = 5; // $500 ceiling, client applies actual budget before truncation.
export const DISCOVERY_TTL_MS = 120_000;
export type DiscoverySymbol = {
  symbol: string;
  count: number;
  expirations: string[];
  failures: string[];
  error: string | null;
  contracts: TradierContract[];
};
export type DiscoveryReport = {
  group: number;
  fetchedAt: string;
  source: string;
  rows: DiscoverySymbol[];
};
const finite = (v:unknown):v is number => typeof v==='number' && Number.isFinite(v);
export function snapshotContract(row:OptionRow, stamp:(v:number|null|undefined)=>string|null):TradierContract|null {
  // Standard 100-share contracts only; missing multiplier remains unverified.
  if(row.contract_size!==100 || (row.option_type!=='call'&&row.option_type!=='put') || !row.symbol ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.expiration_date) || !finite(row.strike)||row.strike<=0 ||
    !finite(row.ask)||row.ask<=0||row.ask>DISCOVERY_MAX_ASK||!finite(row.bid)||row.bid<0||row.bid>row.ask) return null;
  return {symbol:row.symbol,expiration:row.expiration_date,strike:row.strike,type:row.option_type,
    bid:row.bid,ask:row.ask,delta:finite(row.greeks?.delta)?row.greeks!.delta!:null,
    gamma:row.greeks?.gamma??null,theta:row.greeks?.theta??null,vega:row.greeks?.vega??null,iv:row.greeks?.mid_iv??null,
    volume:finite(row.volume)?row.volume:null,openInterest:finite(row.open_interest)?row.open_interest:null,
    greeksUpdated:row.greeks?.updated_at??'',bidTime:stamp(row.bid_date),askTime:stamp(row.ask_date)};
}

export function discoveryRisk(c:TradierContract):{tier:number;label:string;spread:number} {
  const spread=c.ask!>0?(c.ask!-c.bid!)/c.ask!:Infinity;
  const delta=Math.abs(c.delta??0);
  if(c.bid!<=0) return {tier:3,label:'No bid · illiquid',spread};
  if(c.delta==null) return {tier:3,label:'Delta unavailable',spread};
  if(delta<0.1) return {tier:3,label:'Very low delta',spread};
  if(spread>0.25) return {tier:3,label:'Wide spread',spread};
  if(delta<0.2) return {tier:2,label:'Low delta · speculative',spread};
  if((c.volume??0)<50||(c.openInterest??0)<100) return {tier:2,label:'Thin volume / OI',spread};
  return {tier:1,label:'Liquidity screen passed',spread};
}

export function discoveryQuoteStatus(c:TradierContract,now:Date):string {
  const session=equitySession(now);
  if(session.session==='REGULAR'&&hasFreshContractQuote(c,{now,maxAgeSec:60}))return 'Recent quote · research only';
  if(!c.bidTime||!c.askTime)return 'Quote time unavailable · reprice';
  return 'Last quote · reprice';
}

export function affordableDiscovery(reports:DiscoveryReport[], side:'call'|'put', budget:number, mode:ExpiryMode, now:Date) {
  const s=equitySession(now),today=s.todayEt,next=nextTradingDay(today);
  return reports.flatMap(report=>report.rows.flatMap(r=>r.contracts
    .filter(c=>{
      if(c.type!==side||c.ask==null||Math.round(c.ask*10000)/100>budget)return false;
      const d=calendarDte(today,c.expiration);
      if(!Number.isInteger(d)||d<0||d===0&&(!s.tradingDay||s.closeMin==null||s.minutesEt>=s.closeMin))return false;
      if(mode==='0dte')return d===0;
      if(mode==='1dte')return d===1;
      if(mode==='next-session')return c.expiration===next;
      return true;
    })
    .map(c=>({underlying:r.symbol,c,risk:discoveryRisk(c),fetchedAt:report.fetchedAt}))))
    .sort((a,b)=>a.risk.tier-b.risk.tier || Math.abs(b.c.delta??0)-Math.abs(a.c.delta??0) || a.risk.spread-b.risk.spread || (b.c.volume??0)-(a.c.volume??0));
}
