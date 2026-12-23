import {NextResponse} from 'next/server';
import {fetchFinvizPublicScreener} from '@/lib/finviz-public';
import {fetchTradierQuotes,getToken,tradierGet} from '@/lib/tradier';
import {finnhubAccess,finnhubSetupMessage,privateVercelDeployment} from '@/lib/finnhubAccess';
import {readRadarNews,readTickerRadarNews} from '@/lib/radarNewsSource';
import {calloutSession,inCalloutSession} from '@/lib/overnightSession';
import {etWallClock} from '@/lib/marketData/session';
import {radarSymbol,radarRank,radarPressure,type RadarNews,type RadarBar} from '@/lib/marketRadar';
import {scanSmartFlowV4} from '@/lib/smartFlowV4';
import {rateLimit} from '@/lib/rateLimit';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
async function scan(finnKey:string|null){
 const now=new Date(),session=calloutSession(now),clock=etWallClock(now);
 const [p1,p2,news]=await Promise.all([fetchFinvizPublicScreener([],1),fetchFinvizPublicScreener([],21),readRadarNews(now,finnKey)]);
 const seeds=new Map<string,{symbol:string;rvol:number|null;change:number|null;price:number|null;news:RadarNews|null;origin:string}>();
 for(const p of [p1,p2])for(const r of p.data){
  if(!radarSymbol(r.symbol)||r.price==null||r.price<5||r.avgVolume==null||r.avgVolume<200000||r.rvol==null||r.rvol<1.5)continue;
  seeds.set(r.symbol,{symbol:r.symbol,rvol:r.rvol,change:r.changePercent,price:r.price,news:null,origin:'Finviz relative volume'});
 }
 for(const n of news.rows){
  const s=seeds.get(n.symbol);
  if(s){if(!s.news)s.news=n;}
  else if(seeds.size<60)seeds.set(n.symbol,{symbol:n.symbol,rvol:null,change:null,price:null,news:n,origin:'Finnhub headline'});
 }
 const token=getToken(),connected=!!token&&process.env.TRADIER_ENV!=='sandbox';
 const quotes=connected&&seeds.size?await fetchTradierQuotes(Array.from(seeds.keys())):{quotes:[],sourceError:connected?undefined:'Production Tradier connection required'};
 const by=new Map(quotes.quotes.map(q=>[q.symbol,q]));
 const liveSession=['REGULAR','PREMARKET','AFTER_HOURS'].includes(session.kind);
 const candidates=Array.from(seeds.values()).flatMap(s=>{
  const q=by.get(s.symbol);
  // News-only symbols must pass the provider liquidity screen and be exchange listed.
  if(s.origin==='Finnhub headline'&&(!q||!q.exchange||!['N','Q','A','P','Z','V'].includes(q.exchange)||q.price==null||q.price<5||q.avgVolume==null||q.avgVolume<200000))return [];
  if(q?.price!=null&&q.price<5)return [];
  const verifiedPrice=q?.price!=null&&Number.isFinite(q.price)&&q.price>0&&!!q.quoteTime;
  const age=verifiedPrice&&q?.quoteTime?(Date.now()-Date.parse(q.quoteTime))/1000:Infinity;
  const fresh=liveSession&&age>=0&&age<=90&&!!q?.quoteTime&&inCalloutSession(Date.parse(q.quoteTime)/1000,session);
  return [{...s,price:verifiedPrice?q!.price:s.price,change:verifiedPrice?q!.changePercent:s.change,quoteTime:verifiedPrice?q!.quoteTime:null,fresh,rank:radarRank(s.rvol,verifiedPrice?q!.changePercent:s.change,!!s.news,null)}];
 }).sort((a,b)=>b.rank-a.rank);
 const pad=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
 const deadline=AbortSignal.timeout(10000);
 const rows=await Promise.all(candidates.slice(0,10).map(async(r,i)=>{
  const tickerTask=r.news?Promise.resolve(null):readTickerRadarNews(r.symbol,null,now.getTime(),AbortSignal.timeout(7000),i<6&&!news.error?finnKey:null);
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
  const fresh=r.fresh&&!!r.quoteTime&&Date.now()-Date.parse(r.quoteTime)<=90000;
  if(!fresh){pressure=null;flow=null;}
  const ticker=await tickerTask,headline=r.news??ticker?.news??null;
  return {...r,news:headline,newsError:ticker?.error??null,fresh,pressure,flow,detail,rank:radarRank(r.rvol,r.change,!!headline,pressure)};
 }));
 return {asOf:new Date().toISOString(),session:session.kind,discovered:seeds.size,eligible:candidates.length,rows:rows.sort((a,b)=>b.rank-a.rank),sources:{finviz:[p1,p2].map(p=>({count:p.data.length,error:p.sourceError??null})),news:{provider:finnKey?'Finnhub + ticker RSS':'Yahoo ticker RSS',count:rows.filter(r=>!!r.news).length,error:news.error,failed:rows.filter(r=>!!r.newsError).length,asOf:news.at?new Date(news.at).toISOString():null},quotesError:quotes.sourceError??null},coverage:'Two filtered Finviz pages, private Finnhub headlines when unlocked, ticker-specific RSS backup; 10 shortlisted, up to 6 minute-bar checks. Not an exhaustive exchange scan.'};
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
