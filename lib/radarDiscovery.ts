/** Market Radar: rank a bounded optionable-stock rotation using real Tradier quotes.
 * Volume pace is a linear session estimate, never time-matched RVOL or signed order flow.
 */
import {moonReference,quoteEligible,volumePace,type MoonQuote} from './moonshot';
import {radarRank,type RadarNews} from './marketRadar';
import {calloutSession,inCalloutSession} from './overnightSession';
import {etWallClock,regularCloseMinutes} from './marketData/session';
export const RADAR_SAMPLE_SIZE=240;
export type RadarCandidate={symbol:string;name:string|null;price:number;change:number|null;rvol:number|null;volumeRatio:number;news:RadarNews|null;origin:string;quoteTime:string;fresh:boolean;rank:number};
export function discoverRadar(quotes:MoonQuote[],news:RadarNews[],now:Date,origin:string):RadarCandidate[]{
 const ms=now.getTime(),session=calloutSession(now),clock=etWallClock(now),live=['REGULAR','PREMARKET','AFTER_HOURS'].includes(session.kind);
 const headlines=new Map<string,RadarNews>();
 for(const n of news){const age=ms-Date.parse(n.publishedAt);if(Number.isFinite(age)&&age>=0&&age<=86400000&&(!headlines.has(n.symbol)||Date.parse(headlines.get(n.symbol)!.publishedAt)<Date.parse(n.publishedAt)))headlines.set(n.symbol,n);}
 const result:RadarCandidate[]=[];
 for(const q of quotes){
  if(!quoteEligible(q)||q.price<5||q.avgVolume<200000||!q.quoteTime)continue;
  const age=ms-Date.parse(q.quoteTime);
  if(!Number.isFinite(age)||age<0)continue;
  const fresh=live&&age<=90000&&inCalloutSession(Date.parse(q.quoteTime)/1000,session);
  const reference=moonReference(q,now);
  if(!fresh&&!reference)continue;
  const change=typeof q.change==='number'&&Number.isFinite(q.change)?q.change:null;
  if(change!==null&&Math.abs(change)>12)continue; // Do not chase stocks already extended.
  const headline=headlines.get(q.symbol)??null,volumeRatio=q.volume/q.avgVolume;
  const pace=fresh&&session.kind==='REGULAR'?volumePace(q,clock.minutes,regularCloseMinutes(clock.ymd)):null;
  if(!headline&&!(pace!==null&&pace>=1.25)&&volumeRatio<1.25&&!(change!==null&&Math.abs(change)>=2))continue;
  const rank=radarRank(pace??volumeRatio,change,!!headline,null);
  result.push({symbol:q.symbol,name:q.name??null,price:q.price,change,rvol:pace,volumeRatio,news:headline,origin:headline?'Headline + Tradier quote':origin,quoteTime:q.quoteTime,fresh,rank});
 }
 return result.sort((a,b)=>Number(b.fresh)-Number(a.fresh)||b.rank-a.rank||a.symbol.localeCompare(b.symbol));
}
