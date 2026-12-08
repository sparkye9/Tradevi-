/**
 * Runs both engines over one morning for every symbol and builds what the
 * page shows: market overview, callouts, institutional-activity readouts and
 * opening-bell leans. Pure: all data is passed in.
 */
import { sessionWindow, type CalloutConfig, type SessionKey } from './config';
import { earlyCloseOn } from '../marketHolidays';
import { combinedBias, correlation5m, futuresBiasAt, vixTrendAt, type FuturesBias } from './context';
import { runHold, runScalp, type Bias, type Callout } from './engine';
import { buildDay, buildSession, datesIn, trendAt, type BarSignals, type DayLevels, type DaySeries, type EtBar, type LevelRef } from './levels';

export interface SymbolInput { symbol: string; bars: EtBar[]; source: string; error?: string }

export interface Activity {
  time: number;
  kind: 'sweep' | 'BOS' | 'CHOCH' | 'displacement' | 'FVG' | 'VWAP' | 'volume' | 'exhaustion';
  dir: 'bull' | 'bear' | null;
  text: string;
}

export interface SymbolReadout {
  symbol: string;
  source: string;
  error?: string;
  lastTime: number | null;
  last: number | null;
  /** Minutes between the newest bar and the as-of time. */
  ageMin: number | null;
  stale: boolean;
  levels: DayLevels & { pmHigh: number | null; pmLow: number | null; vwap: number | null };
  gapPct: number | null;
  rvol: number | null;
  baselineDays: number;
  extensionAtr: number | null;
  upVolumeShare: number | null;
  pattern: 'accumulation' | 'distribution' | 'balanced' | 'unknown';
  trend15: 'bullish' | 'bearish' | 'range';
  corrEs: number | null;
  activity: Activity[];
  lean: OpeningLean;
}

export interface OpeningLean {
  lean: 'up' | 'down' | 'no edge';
  score: number;
  reasons: string[];
  /** Bars up to this ET minute were used. */
  asOfMins: number | null;
  /** Replay only: 9:30 open → 10:00 close, %. */
  actualPct: number | null;
}

export interface MorningResult {
  day: string;
  mode: 'live' | 'replay';
  /** Live only: the session running now. */
  liveSession: SessionKey | null;
  asOf: number;
  untilMins: number;
  /** Sessions that had bars for this trading day. */
  sessionsWithData: SessionKey[];
  overview: {
    es: FuturesBias;
    nq: FuturesBias;
    bias: Bias;
    vix: ReturnType<typeof vixTrendAt>;
  };
  symbols: SymbolReadout[];
  callouts: Callout[];
}

const STALE_MIN = 5;
const fmt = (x: number) => `$${x.toFixed(2)}`;

const prevDate = (ymd: string) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const hiLo = (bars: EtBar[], name: string): { lows: LevelRef[]; highs: LevelRef[] } => bars.length
  ? { lows: [{ name: `${name} low`, price: Math.min(...bars.map((b) => b.low)) }], highs: [{ name: `${name} high`, price: Math.max(...bars.map((b) => b.high)) }] }
  : { lows: [], highs: [] };

export function analyzeMorning(opts: {
  day: string;
  untilMins: number;
  /** Bars at or after this time are ignored (defaults to untilMins on `day`). */
  untilSec?: number;
  liveSession?: SessionKey | null;
  asOf: number;
  mode: 'live' | 'replay';
  cfg: CalloutConfig;
  symbols: SymbolInput[];
  es: EtBar[];
  nq: EtBar[];
  vix: EtBar[];
}): MorningResult {
  const { day, cfg, untilMins, asOf } = opts;
  const untilSec = opts.untilSec ?? Infinity;
  const cutoff = (bars: EtBar[]) => bars.filter((b) => b.time < untilSec && (b.ymd < day || (b.ymd === day && b.mins < untilMins)));
  const es = cutoff(opts.es), nq = cutoff(opts.nq), vix = cutoff(opts.vix);
  const biasCache = new Map<number, Bias>();
  const biasFn = (t: number): Bias => {
    const key = Math.floor(t / 60);
    let v = biasCache.get(key);
    if (v == null) {
      v = combinedBias(futuresBiasAt('ES', es, day, t).bias, futuresBiasAt('NQ', nq, day, t).bias);
      biasCache.set(key, v);
    }
    return v;
  };
  const esBias = futuresBiasAt('ES', es, day, asOf);
  const nqBias = futuresBiasAt('NQ', nq, day, asOf);
  const esToday = es.filter((b) => b.ymd === day);

  const callouts: Callout[] = [];
  const readouts: SymbolReadout[] = [];
  const sessionsWithData = new Set<SessionKey>();
  for (const s of opts.symbols) {
    const all = cutoff(s.bars);
    const det = {
      displacementAtr: cfg.scalp.displacementAtr,
      displacementBodyShare: cfg.scalp.displacementBodyShare,
      swingStrength: 2,
      unusualVolMultiple: 3,
    };
    const series = buildDay(all, day, untilMins, det);
    // Hold into open: pre-market only, managed through the bell on the 4 AM series.
    if (series.bars.length) callouts.push(...runHold(s.symbol, series, cfg, biasFn));
    // Quick scalps: every enabled session, each its own series and window.
    const early = Boolean(earlyCloseOn(day));
    const todays = all.filter((b) => b.ymd === day);
    let overnightSeries: DaySeries | null = null;
    for (const key of cfg.sessions) {
      const w = sessionWindow(key, cfg, early);
      const startDate = key === 'overnight' ? prevDate(day) : day;
      if (key === 'overnight' && startDate < '2026-12-06') continue; // overnight venues launched Dec 6, 2026
      const extra = key === 'regular' ? hiLo(todays.filter((b) => b.mins >= 240 && b.mins < 570), 'pre-market')
        : key === 'afterhours' ? hiLo(todays.filter((b) => b.mins >= 570 && b.mins < w.start), 'regular-session')
        : { lows: [], highs: [] };
      const ss = buildSession(all, day, startDate, w.start, w.end, untilSec, det, extra);
      if (!ss.bars.length) continue;
      sessionsWithData.add(key);
      if (key === 'overnight') overnightSeries = ss;
      callouts.push(...runScalp(s.symbol, ss, cfg, biasFn, w));
    }
    if (series.bars.length) sessionsWithData.add('premarket');
    const rs = series.bars.length ? series : overnightSeries ?? series;
    readouts.push(readout(s, rs.bars, rs.signals, rs.levels, rs.baselineDays, asOf, esToday, opts.mode, biasFn));
  }
  callouts.sort((a, b) => a.createdAt - b.createdAt);
  return {
    day, mode: opts.mode, liveSession: opts.liveSession ?? null, asOf, untilMins,
    sessionsWithData: (['overnight', 'premarket', 'regular', 'afterhours'] as SessionKey[]).filter((k) => sessionsWithData.has(k)),
    overview: { es: esBias, nq: nqBias, bias: combinedBias(esBias.bias, nqBias.bias), vix: vixTrendAt(vix, day, asOf) },
    symbols: readouts,
    callouts,
  };
}

function readout(s: SymbolInput, bars: EtBar[], sig: BarSignals[], levels: DayLevels, baselineDays: number, asOf: number, esToday: EtBar[], mode: 'live' | 'replay', bias: (t: number) => Bias): SymbolReadout {
  const last = bars[bars.length - 1];
  const ls = sig[sig.length - 1];
  const ageMin = last ? Math.max(0, (asOf - (last.time + 60)) / 60) : null;
  const activity: Activity[] = [];
  for (const x of sig) {
    if (x.sweep) activity.push({ time: x.time, kind: 'sweep', dir: x.sweep.dir, text: `Swept the ${x.sweep.level.name} ${fmt(x.sweep.level.price)}, closed back ${x.sweep.dir === 'bull' ? 'above' : 'below'}` });
    if (x.structure) activity.push({ time: x.time, kind: x.structure.type, dir: x.structure.direction === 'bullish' ? 'bull' : 'bear', text: `${x.structure.type} ${x.structure.direction} through ${fmt(x.structure.level)}` });
    if (x.displacement) activity.push({ time: x.time, kind: 'displacement', dir: x.displacement, text: `${x.displacement === 'bull' ? 'Bullish' : 'Bearish'} displacement candle` });
    if (x.fvg) activity.push({ time: x.time, kind: 'FVG', dir: x.fvg.dir, text: `${x.fvg.dir === 'bull' ? 'Bullish' : 'Bearish'} fair value gap ${fmt(x.fvg.bottom)}–${fmt(x.fvg.top)}` });
    if (x.vwapCross) activity.push({ time: x.time, kind: 'VWAP', dir: x.vwapCross.dir, text: `VWAP ${x.vwapCross.kind}${x.vwap != null ? ` at ${fmt(x.vwap)}` : ''}` });
    if (x.unusualVolume) activity.push({ time: x.time, kind: 'volume', dir: null, text: 'Unusual 1-minute volume (≥3× recent median)' });
    if (x.exhaustion) activity.push({ time: x.time, kind: 'exhaustion', dir: x.exhaustion, text: `Possible exhaustion: stretched ${x.extensionAtr?.toFixed(1)} ATR from VWAP with a rejection wick` });
  }
  const pattern: SymbolReadout['pattern'] = ls?.upVolumeShare == null ? 'unknown' : ls.upVolumeShare >= 0.6 ? 'accumulation' : ls.upVolumeShare <= 0.4 ? 'distribution' : 'balanced';
  const gapPct = last && levels.priorClose ? (last.close / levels.priorClose - 1) * 100 : null;
  return {
    symbol: s.symbol, source: s.source, error: s.error,
    lastTime: last?.time ?? null, last: last?.close ?? null, ageMin,
    stale: mode === 'live' && (ageMin == null || ageMin > STALE_MIN),
    levels: { ...levels, pmHigh: preHigh(bars, 'high'), pmLow: preHigh(bars, 'low'), vwap: ls?.vwap ?? null },
    gapPct, rvol: ls?.rvol ?? null, baselineDays,
    extensionAtr: ls?.extensionAtr ?? null, upVolumeShare: ls?.upVolumeShare ?? null, pattern,
    trend15: last ? trendAt(bars, last.time, 15) : 'range',
    corrEs: correlation5m(bars.filter((b) => b.mins < 570), esToday.filter((b) => b.mins < 570)).r,
    activity: activity.slice(-40),
    lean: openingLean(bars, sig, levels, bias, mode),
  };
}

function preHigh(bars: EtBar[], k: 'high' | 'low'): number | null {
  const pre = bars.filter((b) => b.mins < 570);
  if (!pre.length) return null;
  return k === 'high' ? Math.max(...pre.map((b) => b.high)) : Math.min(...pre.map((b) => b.low));
}

/**
 * A lean for the first 30 minutes after the bell, scored from what is known
 * at 9:25 (or now, if earlier). Not a forecast: each point is a simple rule.
 */
export function openingLean(bars: EtBar[], sig: BarSignals[], levels: DayLevels, bias: (t: number) => Bias, mode: 'live' | 'replay'): OpeningLean {
  let idx = -1;
  for (let i = 0; i < bars.length; i++) if (bars[i].mins < 565) idx = i;
  if (idx < 0) return { lean: 'no edge', score: 0, reasons: ['No pre-market bars yet.'], asOfMins: null, actualPct: null };
  const b = bars[idx], s = sig[idx];
  const reasons: string[] = [];
  let score = 0;
  const bz = bias(b.time);
  if (bz === 'bullish') { score++; reasons.push('ES/NQ bias bullish (+1)'); }
  if (bz === 'bearish') { score--; reasons.push('ES/NQ bias bearish (−1)'); }
  if (s.vwap != null) {
    if (b.close > s.vwap) { score++; reasons.push('Above pre-market VWAP (+1)'); }
    else { score--; reasons.push('Below pre-market VWAP (−1)'); }
  }
  const t15 = trendAt(bars.slice(0, idx + 1), b.time, 15);
  if (t15 === 'bullish') { score++; reasons.push('15-minute structure bullish (+1)'); }
  if (t15 === 'bearish') { score--; reasons.push('15-minute structure bearish (−1)'); }
  if (levels.priorHigh != null && b.close > levels.priorHigh) { score++; reasons.push('Trading above the prior-day high (+1)'); }
  if (levels.priorLow != null && b.close < levels.priorLow) { score--; reasons.push('Trading below the prior-day low (−1)'); }
  if (s.exhaustion === 'bear') { score--; reasons.push('Exhaustion wick after a stretch up (−1)'); }
  if (s.exhaustion === 'bull') { score++; reasons.push('Exhaustion wick after a stretch down (+1)'); }
  if (s.rvol != null && s.rvol >= 1.5) reasons.push(`Relative volume ${s.rvol.toFixed(1)}× — moves may carry further`);
  else if (s.rvol != null && s.rvol < 0.7) reasons.push(`Relative volume ${s.rvol.toFixed(1)}× — thin, lean is weaker`);
  const lean: OpeningLean['lean'] = score >= 2 ? 'up' : score <= -2 ? 'down' : 'no edge';
  let actualPct: number | null = null;
  if (mode === 'replay') {
    const open = bars.find((x) => x.mins >= 570);
    const at10 = [...bars].reverse().find((x) => x.mins <= 599 && x.mins >= 570);
    if (open && at10) actualPct = (at10.close / open.open - 1) * 100;
  }
  return { lean, score, reasons, asOfMins: b.mins, actualPct };
}

export function tradingDates(symbols: SymbolInput[]): string[] {
  const spy = symbols.find((s) => s.bars.length)?.bars ?? [];
  return datesIn(spy).filter((d) => spy.some((b) => b.ymd === d && b.mins < 570));
}
