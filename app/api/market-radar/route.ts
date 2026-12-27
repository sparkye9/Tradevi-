import {NextResponse} from 'next/server';
import {getToken,tradierGet} from '@/lib/tradier';
import {moonDirectory,moonQuotes} from '@/lib/moonshotSources';
import {rotateMoonSymbols} from '@/lib/moonshot';
import {discoverRadar,RADAR_SAMPLE_SIZE} from '@/lib/radarDiscovery';
import {finnhubAccess,finnhubSetupMessage,privateVercelDeployment} from '@/lib/finnhubAccess';
import {readRadarNews,readTickerRadarNews} from '@/lib/radarNewsSource';
import {calloutSession,inCalloutSession} from '@/lib/overnightSession';
import {etWallClock} from '@/lib/marketData/session';
import {radarSymbol,radarRank,radarPressure,type RadarBar} from '@/lib/marketRadar';
import {scanSmartFlowV4} from '@/lib/smartFlowV4';
import {rateLimit} from '@/lib/rateLimit';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
async function scan(finnKey:string|null){
 const now=new Date();
 const token=getToken(),connected=!!token&&process.env.TRADIER_ENV!=='sandbox';
 const [directory,news]=await Promise.all([connected?moonDirectory(token!,now.getTime()):Promise.resolve(null),readRadarNews(now,finnKey)]);
 const sample=directory?rotateMoonSymbols(directory.symbols,now.getTime(),RADAR_SAMPLE_SIZE):[];
 const newsSymbols=Array.from(new Set(news.rows.map(n=>n.symbol).filter(s=>/^[A-Z]{1,5}$/.test(s)&&radarSymbol(s)))).slice(0,20);
 const symbols=connected?Array.from(new Set([...sample,...newsSymbols])):[];
 const quotes=connected&&symbols.length?await moonQuotes(symbols,token!,AbortSignal.timeout(6000)):{rows:[],errors:0};
 const checked=new Date(),session=calloutSession(checked),clock=etWallClock(checked);
 const candidates=discoverRadar(quotes.rows,news.rows,checked,directory?.source??'No directory');
 const pad=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
 const deadline=AbortSignal.timeout(10000);
 const rows=await Promise.all(candidates.slice(0,10).map(async(r,i)=>{
  const tickerTask=r.news?Promise.resolve(null):readTickerRadarNews(r.symbol,r.name,now.getTime(),AbortSignal.timeout(7000),i<6&&!news.error?finnKey:null);
  let pressure:ReturnType<typeof radarPressure>=null,flow:ReturnType<typeof scanSmartFlowV4>|null=null,detail:string|null=null;
  if(i<6&&r.fresh&&token&&connected){
   try{
    const start=session.startDate+' '+pad(Math.max(session.startMinute,clock.minutes-35));
    const end=clock.ymd+' '+pad(clock.minutes);
    type Raw=Omit<RadarBar,'time'>&{timestamp:number};
    const j=await tradierGet<{series:{data:Raw[]|Raw}|null}>('/markets/timesales?symbol='+encodeURIComponent(r.symbol)+'&interval=1min&start='+encodeURIComponent(start)+'&end='+encodeURIComponent(end)+'&session_filter=all',token,deadline);
    const data=j.series?.data;
    const b=(Array.isArray(data)?data:data?[data]:[]).map(x=>({time:x.timestamp>1e12?x.timestamp/1000:x.timestamp,open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume})).filter(x=>inCalloutSession(x.time,session));
    pressure=radarPressure(b,Date.now());
    if(pressure)flow=scanSmartFlowV4(b,new Date(),90);
    else detail='Insufficient fresh contiguous minute bars';
   }catch{detail='Intraday bars unavailable';}
  }
  const ticker=await tickerTask,headline=r.news??ticker?.news??null;
  const finished=new Date(),age=finished.getTime()-Date.parse(r.quoteTime);
  const fresh=r.fresh&&age>=0&&age<=90000&&inCalloutSession(Date.parse(r.quoteTime)/1000,calloutSession(finished));
  if(!fresh||pressure&&finished.getTime()-Date.parse(pressure.observedAt)>90000){pressure=null;flow=null;}
  return {...r,news:headline,newsError:ticker?.error??null,fresh,pressure,flow,detail,rank:radarRank(r.rvol??r.volumeRatio,r.change,!!headline,pressure)};
 }));
 return {asOf:new Date().toISOString(),session:session.kind,discovered:quotes.rows.length,eligible:candidates.length,rows:rows.sort((a,b)=>Number(b.fresh)-Number(a.fresh)||b.rank-a.rank),sources:{finviz:[],directory:{source:directory?.source??'Not checked',universe:directory?.symbols.length??0,requested:symbols.length,received:quotes.rows.length,error:directory?.error??null,quoteFailures:quotes.errors},news:{provider:finnKey?'Finnhub + ticker RSS':'Yahoo ticker RSS',count:rows.filter(r=>!!r.news).length,error:news.error,failed:rows.filter(r=>!!r.newsError).length,asOf:news.at?new Date(news.at).toISOString():null},quotesError:!connected?'Production Tradier connection required':quotes.errors?quotes.errors+' quote batch(es) failed':null},coverage:'Rotating Cboe listed option underlyings (or labeled directory fallback), up to 240 sampled symbols plus 20 ticker-linked headlines per rotation; 10 shortlisted, up to 6 fresh minute-bar checks. This is not an exhaustive scan. Finviz is not required.'};

}
type Report=Awaited<ReturnType<typeof scan>>;
const cache=new Map<string,{at:number;report:Report}>(),tasks=new Map<string,Promise<Report>>();
export async function GET(request:Request){
 const limited=rateLimit(request,'market-radar',{capacity:3,perMinute:2});if(limited)return limited;
 const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store','Vary':'X-Moonshot-Access'};
 const key=process.env.FINNHUB_API_KEY?.trim(),secret=process.env.MOONSHOT_PRIVATE_ACCESS_KEY?.trim(),siteProtected=privateVercelDeployment();
 const privateNews=finnhubAccess(key,secret,request.headers.get('X-Moonshot-Access')??'',siteProtected),newsSetup=finnhubSetupMessage(key,secret,siteProtected);
 const enabled=privateNews==='active',scope=enabled?'private':'public',hit=cache.get(scope);
 if(hit&&Date.now()-hit.at<60000)return NextResponse.json({...hit.report,privateNews,newsSetup,siteProtected},{headers});
 try{
  let task=tasks.get(scope);
  if(!task){task=scan(enabled?key!:null).then(report=>{cache.set(scope,{at:Date.now(),report});return report;}).finally(()=>tasks.delete(scope));tasks.set(scope,task);}
  return NextResponse.json({...await task,privateNews,newsSetup,siteProtected},{headers});
 }catch{return NextResponse.json({error:'Market radar provider request failed'},{status:503});}
}
