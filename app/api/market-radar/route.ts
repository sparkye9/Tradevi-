import {NextResponse} from 'next/server';
import {fetchFinvizPublicScreener} from '@/lib/finviz-public';
import {fetchTradierQuotes,getToken,tradierGet} from '@/lib/tradier';
import {tiingoKey,tiingoGetJson} from '@/lib/marketData/tiingo';
import {calloutSession,inCalloutSession} from '@/lib/overnightSession';
import {etWallClock} from '@/lib/marketData/session';
import {radarNews,radarSymbol,radarRank,radarPressure,type RadarNews,type RadarBar} from '@/lib/marketRadar';
import {scanSmartFlowV4} from '@/lib/smartFlowV4';
import {rateLimit} from '@/lib/rateLimit';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
let newsCache:{at:number;rows:RadarNews[];error:string|null}|null=null;
let newsTask:Promise<{at:number;rows:RadarNews[];error:string|null}>|null=null;
async function readNews(now:Date,kind:string){
 const t=now.getTime();
 if(newsCache&&t-newsCache.at<900000)return newsCache;
 const key=tiingoKey();
 // Do not compete with the existing BOATS overnight request budget.
 if(!key||kind==='OVERNIGHT'||kind==='CLOSED')return {at:newsCache?.at??0,rows:newsCache?.rows.filter(n=>t-Date.parse(n.publishedAt)<=86400000)??[],error:!key?'Tiingo news not connected':'News refresh paused outside supported stock sessions; cached headlines only'};
 if(!newsTask)newsTask=tiingoGetJson('/tiingo/news?limit=100',key,t).then(r=>newsCache={at:t,rows:radarNews(r.json,t),error:r.error??(!Array.isArray(r.json)?'Unrecognized news response':null)}).finally(()=>newsTask=null);
 return newsTask;
}
async function scan(){
 const now=new Date(),session=calloutSession(now),clock=etWallClock(now);
 const [p1,p2,news]=await Promise.all([fetchFinvizPublicScreener([],1),fetchFinvizPublicScreener([],21),readNews(now,session.kind)]);
 const seeds=new Map<string,{symbol:string;rvol:number|null;change:number|null;price:number|null;news:RadarNews|null;origin:string}>();
 for(const p of [p1,p2])for(const r of p.data){
  if(!radarSymbol(r.symbol)||r.price==null||r.price<5||r.avgVolume==null||r.avgVolume<200000||r.rvol==null||r.rvol<1.5)continue;
  seeds.set(r.symbol,{symbol:r.symbol,rvol:r.rvol,change:r.changePercent,price:r.price,news:null,origin:'Finviz relative volume'});
 }
 for(const n of news.rows){
  const s=seeds.get(n.symbol);
  if(s){if(!s.news)s.news=n;}
  else if(seeds.size<60)seeds.set(n.symbol,{symbol:n.symbol,rvol:null,change:null,price:null,news:n,origin:'Tiingo headline'});
 }
 const token=getToken(),connected=!!token&&process.env.TRADIER_ENV!=='sandbox';
 const quotes=connected&&seeds.size?await fetchTradierQuotes(Array.from(seeds.keys())):{quotes:[],sourceError:connected?undefined:'Production Tradier connection required'};
 const by=new Map(quotes.quotes.map(q=>[q.symbol,q]));
 const liveSession=['REGULAR','PREMARKET','AFTER_HOURS'].includes(session.kind);
 const candidates=Array.from(seeds.values()).flatMap(s=>{
  const q=by.get(s.symbol);
  // News-only symbols must pass the provider liquidity screen and be exchange listed.
  if(s.origin==='Tiingo headline'&&(!q||!q.exchange||!['N','Q','A','P','Z','V'].includes(q.exchange)||q.price==null||q.price<5||q.avgVolume==null||q.avgVolume<200000))return [];
  if(q?.price!=null&&q.price<5)return [];
  const verifiedPrice=q?.price!=null&&Number.isFinite(q.price)&&q.price>0&&!!q.quoteTime;
  const age=verifiedPrice&&q?.quoteTime?(Date.now()-Date.parse(q.quoteTime))/1000:Infinity;
  const fresh=liveSession&&age>=0&&age<=90&&!!q?.quoteTime&&inCalloutSession(Date.parse(q.quoteTime)/1000,session);
  return [{...s,price:verifiedPrice?q!.price:s.price,change:verifiedPrice?q!.changePercent:s.change,quoteTime:verifiedPrice?q!.quoteTime:null,fresh,rank:radarRank(s.rvol,verifiedPrice?q!.changePercent:s.change,!!s.news,null)}];
 }).sort((a,b)=>b.rank-a.rank);
 const pad=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
 const deadline=AbortSignal.timeout(10000);
 const rows=await Promise.all(candidates.slice(0,10).map(async(r,i)=>{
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
  return {...r,fresh,pressure,flow,detail,rank:radarRank(r.rvol,r.change,!!r.news,pressure)};
 }));
 return {asOf:new Date().toISOString(),session:session.kind,discovered:seeds.size,eligible:candidates.length,rows:rows.sort((a,b)=>b.rank-a.rank),sources:{finviz:[p1,p2].map(p=>({count:p.data.length,error:p.sourceError??null})),news:{count:news.rows.length,error:news.error,asOf:news.at?new Date(news.at).toISOString():null},quotesError:quotes.sourceError??null},coverage:'Two filtered Finviz pages + up to 100 Tiingo headlines; 10 shortlisted, up to 6 minute-bar checks. Not an exhaustive exchange scan.'};
}
type Report=Awaited<ReturnType<typeof scan>>;
let cache:{at:number;report:Report}|null=null;
let task:Promise<Report>|null=null;
export async function GET(request:Request){
 const limited=rateLimit(request,'market-radar',{capacity:3,perMinute:2});if(limited)return limited;
 const headers={'Cache-Control':'no-store','Vercel-CDN-Cache-Control':'max-age=30'};
 if(cache&&Date.now()-cache.at<60000)return NextResponse.json(cache.report,{headers});
 try{
  task??=scan().then(report=>{cache={at:Date.now(),report};return report;}).finally(()=>task=null);
  return NextResponse.json(await task,{headers});
 }catch{return NextResponse.json({error:'Market radar provider request failed'},{status:503});}
}
