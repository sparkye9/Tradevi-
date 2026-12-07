import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { fetchYahooCandles, type YFCandle } from '@/lib/yahooChart';
import { analyzeStructure, etStamp } from '@/lib/structure';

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
  dataState: 'delayed'; executable: false; confidenceLabel: string;
};

const WATCH = [
  { symbol: 'SPY', name: 'S&P 500 ETF' },
  { symbol: 'QQQ', name: 'Nasdaq 100 ETF' },
  { symbol: 'NVDA', name: 'NVIDIA' },
  { symbol: 'AAPL', name: 'Apple' },
  { symbol: 'AMD', name: 'AMD' },
  { symbol: 'TSLA', name: 'Tesla' },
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
  const today = sessionTime(now).day;
  const sessionBars = bars.filter(b => { const stamp = etStamp(b.time); return stamp.ymd === today && stamp.mins >= 240 && stamp.mins < 600; });
  // No after-the-fact candidates from yesterday. A minimum of 12 observed bars is required.
  if (sessionBars.length < 12) return [];
  const last = sessionBars[sessionBars.length - 1];
  const observedAt = new Date((last.time + 300) * 1000);
  const ageMinutes = (now.getTime() - observedAt.getTime()) / 60000;
  // This provider's intraday bars are delayed. These are research observations, never orders.
  if (ageMinutes < -1 || ageMinutes > 30) return [];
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
  if (sweepLow || sweepHigh) reasons.push('Prior premarket extreme swept and reclaimed');
  if (push) reasons.push('Recent directional displacement');
  if (structure.trend === (up ? 'bullish' : 'bearish')) reasons.push('5-minute structure aligned');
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
    riskReward: 2, dataState: 'delayed' as const, executable: false as const,
    confidenceLabel: 'Unvalidated research score; not a probability',
  };
  const scalp: Callout = {
    ...base, id: `${today}-${symbol}-scalp`, kind: 'QUICK_SCALP',
    target1: round(entry + (up ? 1 : -1) * oneR),
    target2: round(entry + (up ? 1 : -1) * oneR * 2),
    expiresAt: etDeadline(today, 9, 25),
  };
  const hold: Callout = {
    ...base, id: `${today}-${symbol}-open`, kind: 'HOLD_INTO_OPEN',
    target1: round(entry + (up ? 1 : -1) * oneR * 1.5),
    target2: round(entry + (up ? 1 : -1) * oneR * 3),
    expiresAt: etDeadline(today, 10, 0),
    rationale: [...reasons, 'Conditional opening continuation: revalidate after 9:30 ET'],
  };
  return [scalp, hold];
}

export async function GET(request: Request) {
  const limited = rateLimit(request, 'premarket-callouts', { capacity: 12, perMinute: 6 });
  if (limited) return limited;
  const now = new Date();
  const clock = sessionTime(now);
  // Window applies to US equities, not CME Globex. No trading signals outside this window.
  if (clock.minutes < 4 * 60 || clock.minutes >= 10 * 60) {
    return NextResponse.json({ schema:'tradev.premarket.callouts.v1', asOf:now.toISOString(),
      mode:'RESEARCH_ONLY', feed:'Yahoo Finance delayed bars; pre/post-market requested', session:'CLOSED',
      callouts:[], watchlist:WATCH, notes:['US equity premarket callouts run 04:00–10:00 ET on trading days.'] });
  }
  const results = await Promise.all(WATCH.map(async item => {
    try {
      const { candles } = await fetchYahooCandles(item.symbol, '5d', '5m', true);
      return { symbol:item.symbol, callouts:generate(item.symbol,candles,now), error:null };
    } catch (e) {
      return {symbol:item.symbol,callouts:[] as Callout[],error:e instanceof Error ? e.message : 'Feed unavailable'};
    }
  }));
  return NextResponse.json({
    schema:'tradev.premarket.callouts.v1', asOf:now.toISOString(), mode:'RESEARCH_ONLY',
    feed:'Yahoo Finance 5m delayed; pre/post-market requested; no executable quote or brokerage connection',
    session:'RESEARCH_WINDOW', watchlist:WATCH,
    callouts:results.flatMap(r=>r.callouts).sort((a,b)=>b.score-a.score),
    errors:results.filter(r=>r.error).map(r=>({symbol:r.symbol,error:r.error})),
    notes:[
      'Callout levels are analytical observations from delayed bars, NOT live prices or order instructions.',
      'Underlying share levels are NOT options premiums. Verify contract liquidity, bid/ask and available buying power separately.',
      'WATCH only: no automatic orders or verified entries. A limit order does not guarantee a fill.',
      'Opening holds require an independent opening-bell revalidation and risk decision.',
    ],
  }, {headers:{'Cache-Control':'no-store'}});
}
