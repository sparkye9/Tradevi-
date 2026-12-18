import {NextResponse} from 'next/server';
import {fredSeries,yahooDaily,type FredSpec} from '@/lib/crash/providers/fetchers';
import {addDays} from '@/lib/crash/series';
import {equitySession} from '@/lib/marketData/session';
import {rateLimit} from '@/lib/rateLimit';
export const runtime='nodejs';export const maxDuration=45;export const dynamic='force-dynamic';
type Row={id:string;label:string;source:string;date:string|null;value:number|null;change:number|null;unit:string;changeUnit:string;status:string};
const specs:FredSpec[]=[
{id:'SOFR',fred:'SOFR',label:'Secured overnight funding rate',unit:'%',lag:'next_weekday',revisable:false},
{id:'DFF',fred:'DFF',label:'Effective federal funds rate',unit:'%',lag:'next_weekday',revisable:false},
{id:'WRESBAL',fred:'WRESBAL',label:'Reserve balances at Fed',unit:'$ millions',lag:'weekly_thursday',revisable:false},
{id:'WALCL',fred:'WALCL',label:'Federal Reserve assets',unit:'$ millions',lag:'weekly_thursday',revisable:false}];
const tickers=[['^VVIX','Volatility of VIX'],['SMH','Semiconductors'],['SPY','Broad equities'],['QQQ','Nasdaq 100 ETF'],['EWJ','Japan equity ETF'],['JPY=X','USD/JPY']] as const;
async function collect(asOf:string){
 const from=addDays(asOf,-120);
 const rows:Row[]=await Promise.all([
 ...tickers.map(async([id,label]):Promise<Row>=>{try{const bars=(await yahooDaily(id,from)).filter(b=>b.date<=asOf&&Number.isFinite(b.close)&&b.close>0);const last=bars.at(-1),prior=bars.at(-6);return {id,label,source:'Yahoo daily (delayed)',date:last?.date??null,value:last?.close??null,change:last&&prior?(last.close/prior.close-1)*100:null,unit:'',changeUnit:'% / 5 observations',status:!last?'Unavailable':last.date!==asOf?'Older close; context only':'Completed close'};}catch{return {id,label,source:'Yahoo daily (delayed)',date:null,value:null,change:null,unit:'',changeUnit:'',status:'Source unavailable'};}}),
 ...specs.map(async(spec):Promise<Row>=>{try{const s=await fredSeries(spec,from);const p=s.points.filter(x=>x.date<=asOf&&(x.availableOn??x.date)<=asOf);const last=p.at(-1),prior=p.at(spec.lag==='next_weekday'?-6:-5),max=spec.lag==='next_weekday'?7:21;return {id:spec.id,label:spec.label,source:s.meta.source,date:last?.date??null,value:last?.value??null,change:last&&prior?(spec.unit==='%'?last.value-prior.value:prior.value!==0?(last.value/prior.value-1)*100:null):null,unit:spec.unit,changeUnit:spec.unit==='%'?'pp / 5 observations':'% / 4 weeks',status:!last?'Unavailable':(Date.parse(asOf)-Date.parse(last.date))/86400000>max?'Stale observation':'Published observation; lagged'};}catch{return {id:spec.id,label:spec.label,source:'FRED',date:null,value:null,change:null,unit:spec.unit,changeUnit:'',status:'Source unavailable'};}})
 ]);
 return {asOf,rows,generatedAt:new Date().toISOString(),label:'Independent context; no weights in risk score or direction forecast'};
}
let cache:{key:string;at:number;data:Awaited<ReturnType<typeof collect>>}|null=null;let pending:Promise<Awaited<ReturnType<typeof collect>>>|null=null;
export async function GET(req:Request){const limited=rateLimit(req,'crash-radar',{capacity:4,perMinute:2});if(limited)return limited;const key=equitySession(new Date()).lastCompletedSession;if(cache?.key===key&&Date.now()-cache.at<600000)return NextResponse.json(cache.data);pending??=collect(key).then(data=>{cache={key,at:Date.now(),data};return data;}).finally(()=>pending=null);return NextResponse.json(await pending,{headers:{'Cache-Control':'no-store'}});}
