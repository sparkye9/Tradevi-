import {NextResponse} from 'next/server';
import {finnhubAccess,finnhubSetupMessage,privateVercelDeployment} from '@/lib/finnhubAccess';
import {getToken,tradierGet,fetchExpirations,fetchChain,tradierEpochIso,type TradierContract} from '@/lib/tradier';
import {moonDirectory,moonQuotes} from '@/lib/moonshotSources';
import {readRadarNews,readTickerRadarNews} from '@/lib/radarNewsSource';
import {rateLimit} from '@/lib/rateLimit';
import {etWallClock,regularCloseMinutes} from '@/lib/marketData/session';
import {calloutSession,inCalloutSession} from '@/lib/overnightSession';
import {snapshotContract} from '@/lib/optionDiscovery';
import {gammaConcentration,type GammaResearch} from '@/lib/intradayOptionResearch';
import {rotateMoonSymbols,volumePace,quoteEligible,moonRead,catalystClass,chooseExpirations,qualifiedMoonContracts,standardMoonRoot,moonReference,type MoonQuote,type MoonRead} from '@/lib/moonshot';
import type {RadarBar,RadarNews} from '@/lib/marketRadar';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const TTL=60000;
type Row={reference?:NonNullable<ReturnType<typeof moonReference>>;quote:MoonQuote;origin:string;pace:number|null;news:RadarNews|null;read:MoonRead;contracts:TradierContract[];chain:{expirations:string[];count:number;failures:number;error:string|null};gamma:GammaResearch[];unusual:{count:number;detail:string|null}};
export type MoonReport={asOf:string;session:string;universe:number;requested:number;received:number;eligible:number;barChecks:number;chainChecks:number;directorySource:string;directoryError:string|null;newsError:string|null;newsProvider?:string;siteProtected?:boolean;privateNews?:'active'|'locked'|'setup'|'invalid';newsSetup?:string|null;newsCount:number;fallbackNewsCount:number;fallbackNewsFailures:number;quoteFailures:number;rows:Row[];message:string};
const cache=new Map<string,{at:number;report:MoonReport}>(),tasks=new Map<string,Promise<MoonReport>>();
const pad=(m:number)=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
async function scan(token:string,now:Date,finnKey:string|null):Promise<MoonReport>{
 const session=calloutSession(now),clock=etWallClock(now),close=regularCloseMinutes(clock.ymd);
 const base:MoonReport={asOf:now.toISOString(),session:session.kind,universe:0,requested:0,received:0,eligible:0,barChecks:0,chainChecks:0,directorySource:'Not checked',directoryError:null,newsError:null,newsCount:0,fallbackNewsCount:0,fallbackNewsFailures:0,quoteFailures:0,rows:[],message:''};
 const liveStockSession=['REGULAR','PREMARKET','AFTER_HOURS'].includes(session.kind);
 const [directory,primary]=await Promise.all([moonDirectory(token,now.getTime()),readRadarNews(now,finnKey)]);
 const newsProvider=finnKey?'Finnhub':'Yahoo ticker RSS';
 const news=primary;
 const sample=rotateMoonSymbols(directory.symbols,now.getTime());
 const newsSymbols=Array.from(new Set(news.rows.map(n=>n.symbol).filter(s=>/^[A-Z]{1,5}$/.test(s)))).slice(0,20);
 const symbols=Array.from(new Set([...sample,...newsSymbols,'SPY']));
 const q=await moonQuotes(symbols,token,AbortSignal.timeout(6000));
 const benchmark=q.rows.find(x=>x.symbol==='SPY'&&x.quoteTime&&Date.now()-Date.parse(x.quoteTime)>=-5000&&Date.now()-Date.parse(x.quoteTime)<=60000)?.change??null;
 const screened=q.rows.filter(quoteEligible).map(quote=>{
  const headline=news.rows.find(n=>n.symbol===quote.symbol)??null;
  const pace=volumePace(quote,clock.minutes,close);
  const age=quote.quoteTime?Date.now()-Date.parse(quote.quoteTime):Infinity;
  const fresh=liveStockSession&&age>=-5000&&age<=60000&&!!quote.quoteTime&&inCalloutSession(Date.parse(quote.quoteTime)/1000,session);
  const rank=(fresh?30:0)+(catalystClass(headline,now.getTime())?.points??0)+Math.min(35,Math.max(0,(pace??0)-.8)*18)+Math.min(18,Math.max(0,Math.log10(Math.max(1,quote.volume*quote.price))-5)*6)+(Math.abs(quote.change??0)<=8?10:-20);
  return {quote,origin:newsSymbols.includes(quote.symbol)?'Headline + quote screen':directory.source,news:headline,pace,rank,fresh,reference:moonReference(quote,now)};
 }).sort((a,b)=>b.rank-a.rank||b.quote.avgVolume-a.quote.avgVolume);
 const live=screened.filter(x=>x.fresh).slice(0,6);
 const liveNames=new Set(live.map(r=>r.quote.symbol));
 const reference=screened.filter(x=>!liveNames.has(x.quote.symbol)&&!!x.reference)
  .sort((a,b)=>(b.reference!.rank+(catalystClass(b.news,now.getTime())?.points??0))-(a.reference!.rank+(catalystClass(a.news,now.getTime())?.points??0))||a.quote.symbol.localeCompare(b.quote.symbol)).slice(0,6-live.length);
 const chosen=[...live,...reference];
 const chainLimit=session.kind==='REGULAR'?4:0;
 // Run bounded intraday and chain requests together. Independent failures are explicit.
 const signal=AbortSignal.timeout(11000);
 let fallbackNewsCount=0,fallbackNewsFailures=0;
 const rows=await Promise.all(chosen.map(async (r,i):Promise<Row>=>{
  const referenceOnly=i>=live.length;
  const barsTask=(async()=>{
   if(referenceOnly)return [] as RadarBar[];
   try{
    type Raw=Omit<RadarBar,'time'>&{timestamp:number};
    const j=await tradierGet<{series:{data:Raw[]|Raw}|null}>('/markets/timesales?symbol='+encodeURIComponent(r.quote.symbol)+'&interval=1min&start='+encodeURIComponent(session.startDate+' '+pad(Math.max(session.startMinute,clock.minutes-45)))+'&end='+encodeURIComponent(clock.ymd+' '+pad(clock.minutes))+'&session_filter=all',token,signal);
    const raw=j.series?.data,all=Array.isArray(raw)?raw:raw?[raw]:[];
    return all.map(x=>({time:x.timestamp>1e12?x.timestamp/1000:x.timestamp,open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume})).filter(x=>Number.isFinite(x.time)&&inCalloutSession(x.time,session)&&x.time*1000+60000<=now.getTime()).sort((a,b)=>a.time-b.time);
   }catch{return [] as RadarBar[];}
  })();
  const chainTask=(async()=>{
   const blank={expirations:[] as string[],count:0,failures:0,error:null as string|null};
   if(referenceOnly||i>=chainLimit)return {info:{...blank,error:'Chain not sampled in this rotation'},contracts:[] as TradierContract[],gamma:[] as GammaResearch[],unusual:{count:0,detail:null as string|null}};
   try{
    const expirations=chooseExpirations(await fetchExpirations(r.quote.symbol,token,now,signal),clock.ymd);
    const results=await Promise.allSettled(expirations.map(e=>fetchChain(r.quote.symbol,e,token,signal)));
    const raw=results.flatMap(x=>x.status==='fulfilled'?x.value:[]).filter(x=>x.contract_size===100&&(x.option_type==='call'||x.option_type==='put')&&standardMoonRoot(x.symbol,r.quote.symbol,x.underlying));
    const contracts=raw.map(x=>snapshotContract(x,tradierEpochIso)).filter((c):c is TradierContract=>c!==null);
    const unusual=raw.filter(x=>Number.isFinite(x.volume)&&Number.isFinite(x.open_interest)&&x.open_interest>=100&&x.volume>=100&&x.volume/x.open_interest>=2).sort((a,b)=>b.volume/b.open_interest-a.volume/a.open_interest);
    const gamma=gammaConcentration(raw.map(x=>({strike:x.strike,expiration:x.expiration_date,side:x.option_type as 'call'|'put',gamma:x.greeks?.gamma??null,openInterest:x.open_interest??null,multiplier:x.contract_size})),r.quote.price);
    const failures=results.filter(x=>x.status==='rejected').length;
    return {info:{expirations,count:raw.length,failures,error:expirations.length?(failures===expirations.length?'All chains failed':null):'No listed expiration in sampled 0–45 day range'},contracts,gamma,unusual:{count:unusual.length,detail:unusual.length?unusual[0].expiration_date+' '+unusual[0].strike+' '+unusual[0].option_type+' · '+(unusual[0].volume/unusual[0].open_interest).toFixed(1)+'× OI':null}};
   }catch{return {info:{...blank,error:'Expiration or chain request failed'},contracts:[],gamma:[],unusual:{count:0,detail:null}};}
  })();
  const fallbackTask=(async()=>{
   if(r.news)return null;
   return readTickerRadarNews(r.quote.symbol,r.quote.name,now.getTime(),signal,primary.error?null:finnKey);
  })();
  const [bars,chain,fallback]=await Promise.all([barsTask,chainTask,fallbackTask]);
  if(fallback?.news)fallbackNewsCount++;if(fallback?.error)fallbackNewsFailures++;
  const headline=r.news??fallback?.news??null;
  const checked=Date.now(),read=moonRead(r.quote,bars,headline,checked,benchmark);
  if(referenceOnly){read.reason='Reference-only observation; last trade is not a current setup.';read.plan=null;read.side=null;read.state='WAIT';}
  const contracts=read.side?qualifiedMoonContracts(chain.contracts,read.side,r.quote.price,new Date(checked)):[];
  if(contracts.length)read.points.options=10+(chain.unusual.count>0?5:0);
  read.score=Object.values(read.points).reduce((a,b)=>a+b,0);
  return {quote:r.quote,reference:referenceOnly?r.reference??undefined:undefined,origin:r.origin,pace:referenceOnly?null:r.pace,news:headline,read,contracts,chain:chain.info,gamma:chain.gamma,unusual:chain.unusual};
 }));
 const priority={TRIGGERED:0,'PRE-BREAKOUT':1,ACCUMULATING:2,WAIT:3,EXTENDED:4,INVALIDATED:5};
 return {...base,asOf:new Date().toISOString(),universe:directory.symbols.length,requested:symbols.length-1,received:q.rows.filter(x=>x.symbol!=='SPY').length,eligible:screened.length,barChecks:live.length,chainChecks:Math.min(chainLimit,live.length),directorySource:directory.source,directoryError:directory.error,newsError:news.error,newsProvider,newsCount:news.rows.length,fallbackNewsCount,fallbackNewsFailures,quoteFailures:q.errors,rows:rows.sort((a,b)=>Number(!!a.reference)-Number(!!b.reference)||(a.reference&&b.reference?b.reference.rank-a.reference.rank:priority[a.read.state]-priority[b.read.state]||b.read.score-a.read.score)),message:!chosen.length?'No eligible recent stock observations in this rotation. The quote feed returned no usable recent timestamps; this is not evidence that no opportunities exist.':!live.length?'Reference watchlist only: no fresh in-session trade prints in this sample. Stock and option entry levels require fresh market data.':session.kind!=='REGULAR'?'Stock research only outside the regular session. No executable equity-option prices or entries.':''};
}
export async function GET(request:Request){
 const limited=rateLimit(request,'moonshot',{capacity:3,perMinute:1});if(limited)return limited;
 const token=getToken();if(!token||process.env.TRADIER_ENV==='sandbox')return NextResponse.json({error:'Production Tradier feed required.'},{status:503});
 // No licensed news cached publicly or returned without a separate private access secret.
 const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store','Vary':'X-Moonshot-Access'};
 const key=process.env.FINNHUB_API_KEY?.trim(),secret=process.env.MOONSHOT_PRIVATE_ACCESS_KEY?.trim(),siteProtected=privateVercelDeployment();
 const supplied=request.headers.get('X-Moonshot-Access')??'';
 const privateNews=finnhubAccess(key,secret,supplied,siteProtected),valid=privateNews==='active',newsSetup=finnhubSetupMessage(key,secret,siteProtected);
 const scope=valid?'private':'public';
 const now=new Date(),s=calloutSession(now),hit=cache.get(scope);
 if(hit&&Date.now()-hit.at<TTL&&hit.report.session===s.kind)return NextResponse.json({...hit.report,privateNews,newsSetup,siteProtected},{headers});
 try{
  let task=tasks.get(scope);
  if(!task){task=scan(token,now,valid?key!:null).then(report=>{cache.set(scope,{at:Date.now(),report});return report;}).finally(()=>tasks.delete(scope));tasks.set(scope,task);}
  return NextResponse.json({...await task,privateNews,newsSetup,siteProtected},{headers});
 }catch{return NextResponse.json({error:'Moonshot market-provider request failed.'},{status:503,headers});}
}
