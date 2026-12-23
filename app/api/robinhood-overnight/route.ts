import {NextResponse} from 'next/server';
import {fetchTradierQuotes,getToken} from '@/lib/tradier';
import {fetchBoatsSnapshots,tiingoKey,type BoatsSnapshot} from '@/lib/marketData/tiingo';
import {rateLimit} from '@/lib/rateLimit';
import {marketSchedule} from '@/lib/overnightSession';
import {ROBINHOOD_WATCH,ROBINHOOD_INDEX_OPTIONS,robinhoodRow} from '@/lib/robinhoodOvernight';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const SNAP_MS=15*60000;
type AtsResult={at:number;snapshots:BoatsSnapshot[];error:string|null};
let atsCache:AtsResult|null=null;
let atsTask:Promise<AtsResult>|null=null;
async function boats(now:number):Promise<AtsResult>{
 const key=tiingoKey();if(!key)return {at:now,snapshots:[],error:'TIINGO_API_KEY not configured; no overnight stock quotes.'};
 if(atsCache&&now-atsCache.at<SNAP_MS)return atsCache;
 if(!atsTask)atsTask=fetchBoatsSnapshots([...ROBINHOOD_WATCH],key,now).then(r=>atsCache={at:now,...r}).finally(()=>atsTask=null);
 return atsTask;
}
async function scan(){
 const now=new Date(),schedule=marketSchedule(now),overnight=schedule.robinhoodStock==='OVERNIGHT';
 const [quotes,ats]=await Promise.all([getToken()&&process.env.TRADIER_ENV!=='sandbox'?fetchTradierQuotes([...ROBINHOOD_WATCH]):Promise.resolve({quotes:[],sourceError:'Production Tradier required'}),overnight?boats(now.getTime()):Promise.resolve({at:now.getTime(),snapshots:[] as BoatsSnapshot[],error:null})]);
 const checked=new Date(),rows=ROBINHOOD_WATCH.map(s=>robinhoodRow(s,quotes.quotes.find(q=>q.symbol===s),ats.snapshots.find(q=>q.ticker===s),checked));
 return {asOf:checked.toISOString(),schedule,rows,indexOptions:ROBINHOOD_INDEX_OPTIONS,quotesError:quotes.sourceError?'Tradier reference quote request unavailable.':null,atsError:ats.error,atsChecked:overnight?new Date(ats.at).toISOString():null,verifiedAts:rows.filter(r=>r.atsLast!==null).length,
  status:rows.some(r=>r.status==='WATCH')?'WATCH · fresh ATS quotes, no confirmed entry':'WAIT · no confirmed overnight entry',
  detail:'Curated research universe, not the current Robinhood entitlement list. Verify 24 Hour Market for each stock. Stock and ETF options are not overnight instruments. No order placement or executable recommendation; minute-bar structure is not checked.'};
}
export type RobinhoodReport=Awaited<ReturnType<typeof scan>>;
let report:{at:number;value:RobinhoodReport}|null=null,task:Promise<RobinhoodReport>|null=null;
export async function GET(req:Request){
 const limited=rateLimit(req,'robinhood-overnight',{capacity:3,perMinute:1});if(limited)return limited;
 const headers={'Cache-Control':'no-store','Vercel-CDN-Cache-Control':'no-store'};
 const schedule=marketSchedule(new Date());
 if(report&&Date.now()-report.at<30000&&report.value.schedule.robinhoodStock===schedule.robinhoodStock&&report.value.schedule.indexOptions===schedule.indexOptions)return NextResponse.json(report.value,{headers});
 try{task??=scan().then(value=>{report={at:Date.now(),value};return value}).finally(()=>task=null);return NextResponse.json(await task,{headers});}
 catch{return NextResponse.json({error:'Overnight data unavailable.'},{status:503,headers});}
}
