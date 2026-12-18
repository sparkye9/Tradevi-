import { NextResponse } from 'next/server';
import { fetchChainsInRange, getToken, tradierEpochIso } from '@/lib/tradier';
import { etWallClock } from '@/lib/marketData/session';
import { DISCOVERY_GROUPS, DISCOVERY_TTL_MS, snapshotContract, type DiscoveryReport, type DiscoverySymbol } from '@/lib/optionDiscovery';
import { rateLimit } from '@/lib/rateLimit';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const cache=new Map<string,{at:number;report:DiscoveryReport}>();
const pending=new Map<string,Promise<DiscoveryReport>>();

async function scan(group:number, now:Date):Promise<DiscoveryReport> {
  const today=etWallClock(now).ymd;
  const signal=AbortSignal.timeout(18_000);
  const rows=await Promise.all(DISCOVERY_GROUPS[group].map(async(symbol):Promise<DiscoverySymbol>=>{
    try {
      const data=await fetchChainsInRange(symbol,{today,minDte:0,maxDte:14,maxExpirations:2,now,signal});
      const contracts=data.rows.map(o=>snapshotContract(o,tradierEpochIso)).filter((c):c is NonNullable<typeof c>=>c!==null);
      return {symbol,count:data.rows.length,contracts,expirations:data.expirations,failures:data.failed.map(f=>f.expiration+': '+f.error),error:data.error??null};
    }catch(e){return {symbol,count:0,contracts:[],expirations:[],failures:[],error:e instanceof Error?e.message:'Chain unavailable'};}
  }));
  return {group,rows,fetchedAt:new Date().toISOString(),source:'Tradier option-chain snapshots'};
}

export async function GET(request:Request){
  const limit=rateLimit(request,'option-discovery',{capacity:3,perMinute:2});
  if(limit)return limit;
  const group=Number(new URL(request.url).searchParams.get('group')??'0');
  if(!Number.isInteger(group)||group<0||group>=DISCOVERY_GROUPS.length)return NextResponse.json({error:'Invalid discovery group'},{status:400});
  if(!getToken()||process.env.TRADIER_ENV==='sandbox')return NextResponse.json({error:'Production market data not connected'},{status:503});
  const now=new Date();
  const key=etWallClock(now).ymd+':'+group;
  const hit=cache.get(key);
  const headers={'Cache-Control':'no-store','Vercel-CDN-Cache-Control':'max-age=60'};
  if(hit&&now.getTime()-hit.at<DISCOVERY_TTL_MS)return NextResponse.json(hit.report,{headers});
  let task=pending.get(key);
  if(!task){
    task=scan(group,now).then(report=>{
      if(cache.size>18)cache.clear();
      cache.set(key,{at:Date.now(),report});return report;
    }).finally(()=>pending.delete(key));
    pending.set(key,task);
  }
  return NextResponse.json(await task,{headers});
}
