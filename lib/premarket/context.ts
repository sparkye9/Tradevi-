/**
 * Market overview context: ES / NQ bias, VIX trend, overnight international
 * markets and how closely each symbol has tracked ES this morning.
 *
 * Bias at time t uses only futures bars up to t, so replays stay honest.
 */
import type { Bias } from './engine';
import { emaLast, resampleMinutes, type EtBar } from './levels';

export interface FuturesBias {
  symbol: string;
  bias: Bias;
  last: number | null;
  /** Change since the prior 4:00 PM ET equity close. */
  changePct: number | null;
  ema20_5m: number | null;
  asOf: number | null;
}

/** Last price at or before 4:00 PM ET on the latest date before `day`. */
export function refClose(bars: EtBar[], day: string): number | null {
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.ymd < day && b.mins <= 960) return b.close;
  }
  return null;
}

export function futuresBiasAt(symbol: string, bars: EtBar[], day: string, time: number, thresholdPct = 0.1): FuturesBias {
  const upto = bars.filter((b) => b.time <= time);
  const last = upto[upto.length - 1];
  const ref = refClose(bars, day);
  if (!last || ref == null) return { symbol, bias: 'unknown', last: last?.close ?? null, changePct: null, ema20_5m: null, asOf: last?.time ?? null };
  // Ignore a quote more than 30 minutes old (a gap in the feed).
  if (time - last.time > 30 * 60) return { symbol, bias: 'unknown', last: last.close, changePct: null, ema20_5m: null, asOf: last.time };
  const five = resampleMinutes(upto.slice(-600), 5);
  const ema = emaLast(five.map((b) => b.close), 20);
  const chg = (last.close / ref - 1) * 100;
  let bias: Bias = 'mixed';
  if (ema != null) {
    if (chg > thresholdPct && last.close > ema) bias = 'bullish';
    else if (chg < -thresholdPct && last.close < ema) bias = 'bearish';
  }
  return { symbol, bias, last: last.close, changePct: chg, ema20_5m: ema, asOf: last.time };
}

/** ES and NQ combined: both agree → that bias; otherwise mixed. */
export function combinedBias(es: Bias, nq: Bias): Bias {
  if (es === 'unknown' && nq === 'unknown') return 'unknown';
  if (es === 'unknown') return nq;
  if (nq === 'unknown') return es;
  return es === nq ? es : 'mixed';
}

export type VixTrend = 'rising' | 'falling' | 'flat' | 'unknown';

export function vixTrendAt(bars: EtBar[], day: string, time: number): { trend: VixTrend; last: number | null; change60: number | null; vsClose: number | null; asOf: number | null } {
  const upto = bars.filter((b) => b.time <= time);
  const last = upto[upto.length - 1];
  if (!last || time - last.time > 60 * 60) return { trend: 'unknown', last: last?.close ?? null, change60: null, vsClose: null, asOf: last?.time ?? null };
  const hourAgo = [...upto].reverse().find((b) => b.time <= last.time - 3600);
  const ref = refClose(bars, day);
  const change60 = hourAgo ? last.close - hourAgo.close : null;
  const vsClose = ref != null ? last.close - ref : null;
  const d = change60 ?? vsClose;
  const trend: VixTrend = d == null ? 'unknown' : d > 0.3 ? 'rising' : d < -0.3 ? 'falling' : 'flat';
  return { trend, last: last.close, change60, vsClose, asOf: last.time };
}

/** Pearson correlation of 5-minute returns for the overlapping buckets. */
export function correlation5m(a: EtBar[], b: EtBar[]): { r: number | null; n: number } {
  const ra = returnsByBucket(resampleMinutes(a, 5));
  const rb = returnsByBucket(resampleMinutes(b, 5));
  const xs: number[] = [], ys: number[] = [];
  ra.forEach((v, k) => { const w = rb.get(k); if (w != null) { xs.push(v); ys.push(w); } });
  const n = xs.length;
  if (n < 8) return { r: null, n };
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return { r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null, n };
}

function returnsByBucket(bars: EtBar[]): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 1; i < bars.length; i++) if (bars[i].ymd === bars[i - 1].ymd) m.set(`${bars[i].ymd}#${bars[i].mins}`, bars[i].close / bars[i - 1].close - 1);
  return m;
}

export interface IntlMarket {
  symbol: string;
  name: string;
  /** Latest daily close vs the one before. */
  changePct: number | null;
  date: string | null;
}

export const INTL_MARKETS: { symbol: string; name: string }[] = [
  { symbol: '^N225', name: 'Nikkei 225 (Japan)' },
  { symbol: '^HSI', name: 'Hang Seng (Hong Kong)' },
  { symbol: '^GDAXI', name: 'DAX (Germany)' },
  { symbol: '^FTSE', name: 'FTSE 100 (UK)' },
  { symbol: '^STOXX50E', name: 'Euro Stoxx 50' },
];
