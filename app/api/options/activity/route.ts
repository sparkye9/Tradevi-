import { NextResponse } from 'next/server';
import { fetchOptionChain } from '@/lib/optionChain';
import { summarizeActivity, type ActivityLeg } from '@/lib/activity';
import { rateLimit } from '@/lib/rateLimit';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const allowed=['SPY','QQQ','NVDA','TSLA','AMD','AAPL','IWM'];
export async function GET(request:Request){
  const limited=rateLimit(request,'activity-research',{capacity:6,perMinute:4});if(limited)return limited;
  const p=new URL(request.url).searchParams,symbol=p.get('symbol')??'SPY',long=p.get('horizon')==='long';
  if(!allowed.includes(symbol))return NextResponse.json({error:'Unsupported symbol.'},{status:400});
  try{
    let chain=await fetchOptionChain(symbol,null);
    if(chain.sourceError)return NextResponse.json({error:chain.sourceError},{status:503});
    if(long){
      const cutoff=new Date(Date.now()+60*86400000).toISOString().slice(0,10);
      const exp=chain.expirations.filter(d=>d>=cutoff).sort()[0];
      if(!exp)return NextResponse.json({error:'No expiration at least 60 days out.'},{status:404});
      chain=await fetchOptionChain(symbol,exp);
      if(chain.sourceError||chain.expiration!==exp)return NextResponse.json({error:'Requested longer-dated chain unavailable.'},{status:503});
    }
    if(!chain.expiration)return NextResponse.json({error:'Expiration unavailable.'},{status:503});
    const legs:ActivityLeg[]=chain.rows.flatMap(r=>(['call','put'] as const).flatMap(side=>{const l=r[side];return l?[{strike:r.strike,side,expiration:chain.expiration!,volume:l.volume,openInterest:l.openInterest,bid:l.bid,ask:l.ask}]:[];}));
    return NextResponse.json({symbol,activity:summarizeActivity(legs),source:chain.source,retrievedAt:chain.lastUpdated,scope:'Near-money chain sample; quote timestamps unverified. Research only.'},{headers:{'Cache-Control':'no-store'}});
  }catch{return NextResponse.json({error:'Chain source unavailable.'},{status:503});}
}
