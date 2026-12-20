import { scanSmartFlowV4 } from '@/lib/smartFlowV4';
import { scanSmartFlow } from '@/lib/smartFlow';
import { tapeActivity, type TapeActivity } from '@/lib/activity';
import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { type YFCandle } from '@/lib/yahooChart';
import { getToken, tradierGet, fetchTradierQuotes } from '@/lib/tradier';
import { analyzeStructure, etStamp } from '@/lib/structure';
import { calloutSession, inCalloutSession } from '@/lib/overnightSession';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Kind = 'QUICK_SCALP' | 'HOLD_INTO_OPEN';
type Direction = 'LONG' | 'SHORT';
type Status = 'WATCH' | 'PREPARE' | 'INVALIDATED';
type Callout = {
  id: string; symbol: string; kind: Kind; direction: Direction; status: Status;
  entry: number; stop: number; target1: number; target2: number;
  observedPrice: number; observedAt: string; expiresAt: string;
  rationale: string[]; score: number; riskReward: number;
  dataState: 'fresh' | 'delayed'; executable: false; confidenceLabel: string; tape?:TapeActivity|null;
};

const WATCH = [
  { symbol: 'SPY', name: 'S&P 500 ETF' },
  { symbol: 'QQQ', name: 'Nasdaq 100 ETF' },
  { symbol: 'NVDA', name: 'NVIDIA' },
  { symbol: 'AAPL', name: 'Apple' },
  { symbol: 'AMD', name: 'AMD' },
  { symbol: 'TSLA', name: 'Tesla' },
  { symbol: 'IBIT', name: 'iShares Bitcoin Trust ETF' },
  { symbol: 'MARA', name: 'MARA Holdings' },
  { symbol: 'RIOT', name: 'Riot Platforms' },
  { symbol: 'CLSK', name: 'CleanSpark' },
];
const ET_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const round = (value: number) => Math.round(value * 100) / 100;

function sessionTime(date: Date): { minutes: number; day: string } {
  const p = Object.fromEntries(ET_FORMAT.formatToParts(date).map(x => [x.type, x.value]));
  return { minutes: Number(p.hour) * 60 + Number(p.minute), day: etStamp(date.getTime() / 1000).ymd };
}
function etDeadline(day: string, hour: number, minute: number): string {
  // ET labels are intentionally strings, not UTC instants: DST-aware presentation in the UI.
  return `${day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ET`;
}
function generate(symbol: string, bars: YFCandle[], now: Date): Callout[] {
  const session = calloutSession(now);
  const today = session.tradingDate;
  const overnight = session.kind === 'OVERNIGHT';
  const sessionBars = Array.from(new Map(bars.filter(b => inCalloutSession(b.time,session) && b.time + 60 <= now.getTime()/1000 && b.low>0 && b.high>=Math.max(b.open,b.close) && b.low<=Math.min(b.open,b.close) && b.volume>=0).map(b=>[b.time,b])).values()).sort((a,b)=>a.time-b.time);
  // No after-the-fact candidates from yesterday. A minimum of 12 observed bars is required.
  if (sessionBars.length < 12) return [];
  const last = sessionBars[sessionBars.length - 1];
  const observedAt = new Date((last.time + 60) * 1000);
  const ageMinutes = (now.getTime() - observedAt.getTime()) / 60000;
  // This provider's intraday bars are delayed. These are research observations, never orders.
  if (ageMinutes < 0 || ageMinutes > 3) return [];
  const prior = sessionBars.slice(0, -1);
  const high = Math.max(...prior.map(b => b.high));
  const low = Math.min(...prior.map(b => b.low));
  const range = high - low;
  if (!(range > 0)) return [];
  const structure = analyzeStructure(sessionBars.slice(-100));
  const recent = sessionBars.slice(-6);
  const avgVol = prior.reduce((s, b) => s + b.volume, 0) / prior.length;
  const recentVol = recent.reduce((s, b) => s + b.volume, 0) / recent.length;
  const momentum = recent[recent.length - 1].close - recent[0].open;
  const vwapVolume = sessionBars.reduce((s,b) => s + b.volume, 0);
  const vwap = vwapVolume > 0 ? sessionBars.reduce((s,b) => s + ((b.high + b.low + b.close) / 3) * b.volume, 0) / vwapVolume : null;
  const sweepLow = last.low < low && last.close > low;
  const sweepHigh = last.high > high && last.close < high;
  const volumeConfirm = avgVol > 0 && recentVol >= avgVol * 1.2;
  const push = Math.abs(momentum) >= range * 0.12;
  const direction: Direction | null = sweepLow ? 'LONG' : sweepHigh ? 'SHORT' :
    push && structure.trend === 'bullish' && momentum > 0 ? 'LONG' :
    push && structure.trend === 'bearish' && momentum < 0 ? 'SHORT' : null;
  if (!direction) return [];
  const up = direction === 'LONG';
  const reasons: string[] = [];
  if (sweepLow || sweepHigh) reasons.push('Prior session extreme swept and reclaimed');
  if (push) reasons.push('Recent directional displacement');
  if (structure.trend === (up ? 'bullish' : 'bearish')) reasons.push('1-minute structure aligned');
  if (volumeConfirm) reasons.push('Observed volume increased versus this session');
  if (vwap !== null && (up ? last.close > vwap : last.close < vwap)) reasons.push('Price on trend side of session VWAP proxy');
  if (reasons.length < 2) return [];
  // Entry is a proposed pullback, not a claim that the price is currently executable.
  const risk = Math.max(last.close * 0.0015, range * 0.14);
  const entry = round(last.close - (up ? 1 : -1) * risk * 0.3);
  const stop = round(entry - (up ? 1 : -1) * risk);
  const oneR = Math.abs(entry - stop);
  if (!(oneR > 0)) return [];
  const status: Status = (up ? last.close < stop : last.close > stop) ? 'INVALIDATED' : 'WATCH';
  const score = Math.min(85, 25 + reasons.length * 11);
  const base = {
    symbol, direction, status, entry, stop, observedPrice: round(last.close),
    observedAt: observedAt.toISOString(), rationale: reasons, score,
    riskReward: 2, dataState: 'fresh' as const, executable: false as const,
    confidenceLabel: 'Unvalidated research score; not a probability', tape:tapeActivity(sessionBars),
  };
  const scalp: Callout = {
    ...base, id: `${today}-${session.kind}-${symbol}-scalp`, kind: 'QUICK_SCALP',
    target1: round(entry + (up ? 1 : -1) * oneR),
    target2: round(entry + (up ? 1 : -1) * oneR * 2),
    expiresAt: etDeadline(overnight ? today : session.startDate, Math.floor(session.deadlineMinute / 60), session.deadlineMinute % 60),
  };
  const hold: Callout = {
    ...base, id: `${today}-${symbol}-open`, kind: 'HOLD_INTO_OPEN',
    target1: round(entry + (up ? 1 : -1) * oneR * 1.5),
    target2: round(entry + (up ? 1 : -1) * oneR * 3),
    expiresAt: etDeadline(today, 10, 0),
    rationale: [...reasons, 'Conditional opening continuation: revalidate after 9:30 ET'],
  };
  // Quick scalps in every session; the hold-into-open setup only exists before the bell.
  return session.kind==='CLOSED'?[]:session.kind==='PREMARKET'?[scalp,{...hold,riskReward:3}]:[scalp];
}

type Row = { timestamp:number; open:number; high:number; low:number; close:number; volume:number };
export async function GET(request: Request) {
 const limited=rateLimit(request,'premarket-callouts',{capacity:12,perMinute:6}); if(limited)return limited;
 const now=new Date(), clock=sessionTime(now), token=getToken();
 const session=calloutSession(now), closed=session.kind==='CLOSED';
 const sandbox=process.env.TRADIER_ENV==='sandbox';
 const quoteResult= token && !sandbox ? await fetchTradierQuotes(WATCH.map(w=>w.symbol)) : null;
 const results=await Promise.all(WATCH.map(async item=>{
  const q=quoteResult?.quotes.find(x=>x.symbol===item.symbol);
  const age=q?.quoteTime?(now.getTime()-Date.parse(q.quoteTime))/1000:Infinity;
  const fresh=!!q&&typeof q.price==='number'&&Number.isFinite(q.price)&&q.price>0&&age>=0&&age<=90&&(!closed&&inCalloutSession(Date.parse(q.quoteTime!)/1000,session));
  const base={symbol:item.symbol,name:item.name,price:q?.price??null,quoteTime:q?.quoteTime??null,fresh};
  const wait=(reason:string)=>({...base,status:'WAIT',reason,callouts:[] as Callout[]});
  if(closed)return wait('Market closed: callouts run overnight (9 PM–4 AM), pre-market (4–9:30 AM), regular hours and after-hours (to 8 PM) on trading days only');
  if(!token||sandbox)return wait('Production Tradier connection required');
  if(!fresh)return wait(quoteResult?.sourceError??'No recent trade timestamp from provider');
  try{
   const day=clock.day;
   const start=session.startDate+' '+String(Math.floor(session.startMinute/60)).padStart(2,'0')+':'+String(session.startMinute%60).padStart(2,'0');
   const data=await tradierGet<{series:{data:Row[]|Row}|null}>('/markets/timesales?symbol='+item.symbol+'&interval=1min&start='+encodeURIComponent(start)+'&end='+encodeURIComponent(day+' '+String(Math.floor(clock.minutes/60)).padStart(2,'0')+':'+String(clock.minutes%60).padStart(2,'0'))+'&session_filter=all',token);
   const raw=data.series?.data;const rows=Array.isArray(raw)?raw:raw?[raw]:[];
   const candles=rows.map(b=>({time:b.timestamp>1e12?b.timestamp/1000:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume})).filter(b=>Object.values(b).every(Number.isFinite)).sort((a,b)=>a.time-b.time);
   const observed=candles.filter(b=>inCalloutSession(b.time,session)&&b.time+60<=now.getTime()/1000);
   if(!observed.length || now.getTime()/1000-(observed[observed.length-1].time+60)>180) return wait('No recent completed session bars from Tradier; overnight coverage not verified');
   const callouts=generate(item.symbol,candles,now).map(c=>({...c,observedPrice:q!.price!,observedAt:q!.quoteTime!,status:(c.status==='INVALIDATED'||(c.direction==='LONG'?q!.price!<=c.stop:q!.price!>=c.stop)?'INVALIDATED':'PREPARE') as Status}));
   const smartFlow=scanSmartFlow(observed,now,90);
   return {...base,smartFlow,smartFlowV4:scanSmartFlowV4(observed,now,90),status:callouts.length?'PREPARE':'WAIT',reason:callouts.length?'Fresh quote and setup aligned; confirm spread and trigger manually': 'No qualified fresh setup or entry window ended',callouts};
  }catch(e){return wait(e instanceof Error?e.message:'Timesales unavailable');}
 }));
 return NextResponse.json({schema:'tradev.premarket.callouts.v1',asOf:now.toISOString(),mode:'MANUAL_CALLOUTS',feed:'Tradier production quotes and 1-minute bars for the current session (overnight, pre-market, regular or after-hours); overnight coverage not guaranteed; freshness gated',session:session.kind,watchlist:WATCH,market:results.map(({callouts,...row})=>row),callouts:results.flatMap(r=>r.callouts).sort((a,b)=>b.score-a.score),notes:['Manual callouts only; no orders or fills.']},{headers:{'Cache-Control':'no-store'}});
}
