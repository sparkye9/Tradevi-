import {NextResponse} from 'next/server';
import {fetchTradierQuotes,getToken} from '@/lib/tradier';
import {fetchBoatsSnapshots,tiingoKey,type BoatsSnapshot} from '@/lib/marketData/tiingo';
import {finnhubAccess,privateVercelDeployment,type FinnhubAccessState} from '@/lib/finnhubAccess';
import {makeBoatsSnapshotReader} from '@/lib/boatsSnapshotCache';
import {rateLimit} from '@/lib/rateLimit';
import {marketSchedule} from '@/lib/overnightSession';
import {ROBINHOOD_WATCH,ROBINHOOD_INDEX_OPTIONS,ROBINHOOD_SNAPSHOT_MS,robinhoodRow} from '@/lib/robinhoodOvernight';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const boats=makeBoatsSnapshotReader((now,key)=>fetchBoatsSnapshots([...ROBINHOOD_WATCH],key,now));
async function scan(key:string|null){
 const now=new Date(),schedule=marketSchedule(now),overnight=schedule.robinhoodStock==='OVERNIGHT';
 const [quotes,ats]=await Promise.all([getToken()&&process.env.TRADIER_ENV!=='sandbox'?fetchTradierQuotes([...ROBINHOOD_WATCH]):Promise.resolve({quotes:[],sourceError:'Production Tradier required'}),overnight&&key?boats(now.getTime(),key):Promise.resolve({at:0,attemptedAt:0,snapshots:[] as BoatsSnapshot[],error:null})]);
 const checked=new Date(),rows=ROBINHOOD_WATCH.map(s=>robinhoodRow(s,quotes.quotes.find(q=>q.symbol===s),ats.snapshots.find(q=>q.ticker===s),checked));
 return {asOf:checked.toISOString(),schedule,rows,indexOptions:ROBINHOOD_INDEX_OPTIONS,quotesError:quotes.sourceError?'Tradier reference quote request unavailable.':null,atsError:ats.error,atsChecked:ats.at?new Date(ats.at).toISOString():null,
  atsNextCheck:ats.attemptedAt?new Date(ats.attemptedAt+(ats.error?60000:ROBINHOOD_SNAPSHOT_MS)).toISOString():null,
  verifiedAts:rows.filter(r=>r.atsLast!==null).length,
  status:rows.some(r=>r.status==='WATCH')?'WATCH · fresh ATS quotes, no confirmed entry':'WAIT · no confirmed overnight entry',
  detail:'Curated research universe, not the current Robinhood entitlement list. Verify 24 Hour Market for each stock. Stock and ETF options are not overnight instruments. No order placement or executable recommendation; minute-bar structure is not checked.'};
}
type ScanReport=Awaited<ReturnType<typeof scan>>;
export type RobinhoodReport=ScanReport&{siteProtected:boolean;privateAccess:FinnhubAccessState;accessMessage:string|null};
const reports=new Map<string,{at:number;value:ScanReport}>(),tasks=new Map<string,Promise<ScanReport>>();
export async function GET(req:Request){
 const limited=rateLimit(req,'robinhood-overnight',{capacity:4,perMinute:3});if(limited)return limited;
 const headers={'Cache-Control':'private, no-store','Vercel-CDN-Cache-Control':'no-store','Vary':'X-Moonshot-Access'};
 const key=tiingoKey(),secret=process.env.MOONSHOT_PRIVATE_ACCESS_KEY?.trim(),siteProtected=privateVercelDeployment();
 const privateAccess=finnhubAccess(key,secret,req.headers.get('X-Moonshot-Access')??'',siteProtected);
 const enabled=privateAccess==='active',scope=enabled?'private':'public';
 const accessMessage=!key?'TIINGO_API_KEY is not configured in Production.':siteProtected?null:!secret||secret.length<20||secret.length>512?'Set MOONSHOT_PRIVATE_ACCESS_KEY (20–512 characters) in Vercel Production and redeploy.':privateAccess==='invalid'?'Incorrect private access key.':privateAccess==='locked'?'Unlock your private BOATS feed with your Moonshot access key.':null;
 const schedule=marketSchedule(new Date()),report=reports.get(scope);
 const respond=(value:ScanReport)=>NextResponse.json({...value,privateAccess,accessMessage,siteProtected},{headers});
 if(report&&Date.now()-report.at<10000&&report.value.schedule.robinhoodStock===schedule.robinhoodStock&&report.value.schedule.indexOptions===schedule.indexOptions)return respond(report.value);
 try{
  let task=tasks.get(scope);
  if(!task){task=scan(enabled?key:null).then(value=>{reports.set(scope,{at:Date.now(),value});return value;}).finally(()=>tasks.delete(scope));tasks.set(scope,task);}
  return respond(await task);
 }catch{return NextResponse.json({error:'Overnight data unavailable.'},{status:503,headers});}
}
