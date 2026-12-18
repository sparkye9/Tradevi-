import {NextResponse} from 'next/server';
import {getHistory} from '@/lib/crash/history/service';
import {empiricalDeclines} from '@/lib/crash/empiricalDeclines';
import {equitySession} from '@/lib/marketData/session';
import {rateLimit} from '@/lib/rateLimit';
export const runtime='nodejs';export const maxDuration=60;export const dynamic='force-dynamic';
export async function GET(req:Request){const limited=rateLimit(req,'crash-probability',{capacity:4,perMinute:2});if(limited)return limited;try{const h=await getHistory();const s=h.data.series.SPY;if(!s||s.kind!=='bars')return NextResponse.json({error:'Historical SPY data unavailable'},{status:503});const expected=equitySession(new Date()).lastCompletedSession;const result=empiricalDeclines(s.bars,expected);return NextResponse.json({...result,source:s.meta.source,expected,stale:result.asOf!==expected,label:'Historical frequencies, not a calibrated forecast or option profit probability'},{headers:{'Cache-Control':'no-store'}});}catch(e){return NextResponse.json({error:e instanceof Error?e.message:'History unavailable'},{status:503});}}
