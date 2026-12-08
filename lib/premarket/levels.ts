/**
 * Pre-market levels and bar-by-bar detectors.
 *
 * Everything here is CAUSAL: the value for bar i uses bars 0..i only (swing
 * pivots become visible `strength` bars after they print). That lets the same
 * code run live and replay a past morning minute by minute without lookahead.
 *
 * These are indicators of possible institutional activity, not proof of it.
 */
import { atrSeries, emaSeries, type Candle } from '../indicators';
import { etStamp, findSwings, structureEvents, type StructureEvent, type Swing } from '../structure';

export interface EtBar extends Candle {
  /** New York calendar date. */
  ymd: string;
  /** New York minutes after midnight. */
  mins: number;
}

export function tagEt(bars: Candle[]): EtBar[] {
  return bars.map((b) => ({ ...b, ...etStamp(b.time) }));
}

export const REG_OPEN = 570; // 9:30
export const REG_CLOSE = 960; // 16:00
export const PRE_START = 240; // 4:00
export const POST_END = 1200; // 20:00

/** Trading dates present in the data, oldest first. */
export function datesIn(bars: EtBar[]): string[] {
  return Array.from(new Set(bars.map((b) => b.ymd))).sort();
}

/** Resample same-day bars into k-minute buckets aligned to midnight ET. */
export function resampleMinutes(bars: EtBar[], k: number): EtBar[] {
  if (k <= 1) return bars.map((b) => ({ ...b }));
  const out: EtBar[] = [];
  let key = '';
  for (const b of bars) {
    const bucket = Math.floor(b.mins / k) * k;
    const kk = `${b.ymd}#${bucket}`;
    const cur = out[out.length - 1];
    if (kk !== key || !cur) {
      out.push({ ...b, mins: bucket });
      key = kk;
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return out;
}

export interface DayLevels {
  priorDate: string | null;
  priorHigh: number | null;
  priorLow: number | null;
  priorClose: number | null;
  /** Prior day 4:00–8:00 PM ET (stocks' "overnight" range on free data). */
  postHigh: number | null;
  postLow: number | null;
}

/** Levels known before today's pre-market starts. */
export function priorLevels(all: EtBar[], day: string): DayLevels {
  const dates = datesIn(all).filter((d) => d < day);
  const out: DayLevels = { priorDate: null, priorHigh: null, priorLow: null, priorClose: null, postHigh: null, postLow: null };
  for (let k = dates.length - 1; k >= 0; k--) {
    const d = dates[k];
    const reg = all.filter((b) => b.ymd === d && b.mins >= REG_OPEN && b.mins < REG_CLOSE);
    if (reg.length < 10) continue;
    out.priorDate = d;
    out.priorHigh = Math.max(...reg.map((b) => b.high));
    out.priorLow = Math.min(...reg.map((b) => b.low));
    out.priorClose = reg[reg.length - 1].close;
    const post = all.filter((b) => b.ymd === d && b.mins >= REG_CLOSE && b.mins < POST_END);
    if (post.length) {
      out.postHigh = Math.max(...post.map((b) => b.high));
      out.postLow = Math.min(...post.map((b) => b.low));
    }
    break;
  }
  return out;
}

/**
 * Average cumulative volume from 4:00 AM to each minute of the day, over the
 * prior sessions in the data (same elapsed minute). Index = minute of day.
 */
export function volumeBaseline(all: EtBar[], day: string, maxDays = 10, startMins = PRE_START): { cum: Float64Array; days: number } {
  const dates = datesIn(all).filter((d) => d < day).slice(-maxDays);
  const cum = new Float64Array(24 * 60);
  let days = 0;
  for (const d of dates) {
    const per = new Float64Array(24 * 60);
    let any = false;
    for (const b of all) if (b.ymd === d && b.mins >= startMins) { per[b.mins] += b.volume; any = true; }
    if (!any) continue;
    days++;
    let run = 0;
    for (let m = 0; m < per.length; m++) { run += per[m]; cum[m] += run; }
  }
  if (days) for (let m = 0; m < cum.length; m++) cum[m] /= days;
  return { cum, days };
}

export type Dir = 'bull' | 'bear';

export interface LevelRef { name: string; price: number }

export interface BarSignals {
  i: number;
  time: number;
  mins: number;
  close: number;
  atr: number | null;
  vwap: number | null;
  /** Pre-market high/low from 4:00 up to and including this bar. */
  pmHigh: number;
  pmLow: number;
  /** Cumulative volume today / average at the same minute on prior days. */
  rvol: number | null;
  sweep: { dir: Dir; level: LevelRef } | null;
  displacement: Dir | null;
  /** FVG completed at this bar (bars i-2, i-1, i). */
  fvg: { dir: Dir; top: number; bottom: number } | null;
  structure: StructureEvent | null;
  vwapCross: { kind: 'reclaim' | 'rejection' | 'loss' | 'bounce'; dir: Dir } | null;
  unusualVolume: boolean;
  /** (close − VWAP) / ATR. */
  extensionAtr: number | null;
  exhaustion: Dir | null;
  /** Up-volume share of the last 30 bars (0–1). */
  upVolumeShare: number | null;
}

export interface DaySeries {
  day: string;
  bars: EtBar[];
  signals: BarSignals[];
  levels: DayLevels;
  swings: Swing[];
  baselineDays: number;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface DetectorConfig {
  displacementAtr: number;
  displacementBodyShare: number;
  swingStrength: number;
  unusualVolMultiple: number;
}

export const DEFAULT_DETECTORS: DetectorConfig = { displacementAtr: 1.5, displacementBodyShare: 0.6, swingStrength: 2, unusualVolMultiple: 3 };

/**
 * Build the day's 1-minute series from 4:00 AM ET (up to `untilMins`) and the
 * causal signals for every bar.
 */
export function buildDay(all: EtBar[], day: string, untilMins = POST_END, cfg: DetectorConfig = DEFAULT_DETECTORS): DaySeries {
  const bars = all.filter((b) => b.ymd === day && b.mins >= PRE_START && b.mins < untilMins);
  return buildSeries(all, day, bars, cfg, { baselineStart: PRE_START });
}

/**
 * One trading session as its own series (VWAP, highs/lows and relative volume
 * start at the session open). Overnight bars after midnight are re-based to
 * mins + 1440 so the session reads as one continuous clock (9 PM = 1260,
 * 3:55 AM = 1675). Relative volume is only computed for same-day sessions.
 */
export function buildSession(all: EtBar[], day: string, startDate: string, startMins: number, endMins: number, untilSec: number, cfg: DetectorConfig = DEFAULT_DETECTORS, extraLevels: { lows: LevelRef[]; highs: LevelRef[] } = { lows: [], highs: [] }): DaySeries {
  const bars: EtBar[] = [];
  for (const b of all) {
    if (b.time >= untilSec) continue;
    const m = b.ymd === startDate ? b.mins : b.ymd > startDate && b.ymd === day && startDate !== day ? b.mins + 1440 : -1;
    if (m >= startMins && m < endMins) bars.push({ ...b, mins: m });
  }
  bars.sort((a, b) => a.time - b.time);
  return buildSeries(all, day, bars, cfg, { baselineStart: startDate === day ? startMins : null, extraLevels });
}

function buildSeries(all: EtBar[], day: string, bars: EtBar[], cfg: DetectorConfig, opts: { baselineStart: number | null; extraLevels?: { lows: LevelRef[]; highs: LevelRef[] } }): DaySeries {
  const levels = priorLevels(all, day);
  const base = opts.baselineStart == null ? { cum: new Float64Array(24 * 60), days: 0 } : volumeBaseline(all, day, 10, opts.baselineStart);
  const atrs = atrSeries(bars, 14);
  const swings = findSwings(bars, cfg.swingStrength);
  const { events } = structureEvents(bars, swings, 'close');
  const evAt = new Map<number, StructureEvent>();
  for (const e of events) evAt.set(e.index, e);

  const signals: BarSignals[] = [];
  let pv = 0, vv = 0, cumVol = 0;
  let pmHigh = -Infinity, pmLow = Infinity;
  let prevVwap: number | null = null;
  // Swings visible so far (confirmedAt ≤ i), most recent first per kind.
  const byConfirm = [...swings].sort((a, b) => a.confirmedAt - b.confirmedAt);
  let k = 0;
  let lastSwingHigh: Swing | null = null, lastSwingLow: Swing | null = null;
  const consumed = new Set<string>();

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    while (k < byConfirm.length && byConfirm[k].confirmedAt <= i) {
      const s = byConfirm[k++];
      if (s.kind === 'high') lastSwingHigh = s; else lastSwingLow = s;
    }
    const prevHigh = pmHigh, prevLow = pmLow;
    const typical = (b.high + b.low + b.close) / 3;
    pv += typical * b.volume;
    vv += b.volume;
    cumVol += b.volume;
    const vwap = vv > 0 ? pv / vv : null;
    pmHigh = Math.max(pmHigh, b.high);
    pmLow = Math.min(pmLow, b.low);
    const atr = i > 0 ? atrs[i - 1] ?? atrs[i] : atrs[i];
    const baseCum = base.cum[b.mins] ?? 0;
    const rvol = base.days && baseCum > 0 ? cumVol / baseCum : null;

    // Liquidity sweep of a known level (traded beyond, closed back inside).
    let sweep: BarSignals['sweep'] = null;
    const lows: LevelRef[] = [];
    const highs: LevelRef[] = [];
    if (Number.isFinite(prevLow) && i >= 5) lows.push({ name: 'session low', price: prevLow });
    if (Number.isFinite(prevHigh) && i >= 5) highs.push({ name: 'session high', price: prevHigh });
    if (levels.priorLow != null) lows.push({ name: 'prior-day low', price: levels.priorLow });
    if (levels.priorHigh != null) highs.push({ name: 'prior-day high', price: levels.priorHigh });
    if (levels.postLow != null) lows.push({ name: 'after-hours low', price: levels.postLow });
    if (levels.postHigh != null) highs.push({ name: 'after-hours high', price: levels.postHigh });
    if (levels.priorClose != null) { lows.push({ name: 'prior close', price: levels.priorClose }); highs.push({ name: 'prior close', price: levels.priorClose }); }
    if (lastSwingLow && lastSwingLow.index < i) lows.push({ name: 'swing low', price: lastSwingLow.price });
    if (lastSwingHigh && lastSwingHigh.index < i) highs.push({ name: 'swing high', price: lastSwingHigh.price });
    if (opts.extraLevels) { lows.push(...opts.extraLevels.lows); highs.push(...opts.extraLevels.highs); }
    // Must trade beyond the level by a margin, and each level can be swept once.
    const margin = Math.max(0.01, 0.05 * (atr ?? 0));
    const key = (l: LevelRef) => `${l.name}@${l.price.toFixed(4)}`;
    const bullSweeps = lows.filter((l) => !consumed.has(key(l)) && b.low < l.price - margin && b.close > l.price);
    const bearSweeps = highs.filter((l) => !consumed.has(key(l)) && b.high > l.price + margin && b.close < l.price);
    for (const l of [...bullSweeps, ...bearSweeps]) consumed.add(key(l));
    for (const l of lows) if (b.close < l.price) consumed.add(key(l));
    for (const l of highs) if (b.close > l.price) consumed.add(key(l));
    if (bullSweeps.length && !bearSweeps.length) sweep = { dir: 'bull', level: bullSweeps.sort((a, b2) => a.price - b2.price)[0] };
    else if (bearSweeps.length && !bullSweeps.length) sweep = { dir: 'bear', level: bearSweeps.sort((a, b2) => b2.price - a.price)[0] };

    const body = Math.abs(b.close - b.open);
    const range = b.high - b.low;
    let displacement: Dir | null = null;
    if (atr && range > 0 && body >= cfg.displacementAtr * atr && body / range >= cfg.displacementBodyShare) displacement = b.close > b.open ? 'bull' : 'bear';

    let fvg: BarSignals['fvg'] = null;
    if (i >= 2) {
      const a = bars[i - 2];
      const minSize = atr ? 0.1 * atr : 0;
      if (b.low > a.high && b.low - a.high >= minSize) fvg = { dir: 'bull', top: b.low, bottom: a.high };
      else if (b.high < a.low && a.low - b.high >= minSize) fvg = { dir: 'bear', top: a.low, bottom: b.high };
    }

    let vwapCross: BarSignals['vwapCross'] = null;
    if (prevVwap != null && vwap != null && i > 0) {
      const pc = bars[i - 1].close;
      if (pc < prevVwap && b.close > vwap) vwapCross = { kind: 'reclaim', dir: 'bull' };
      else if (pc > prevVwap && b.close < vwap) vwapCross = { kind: 'loss', dir: 'bear' };
      else if (b.high > vwap && b.close < vwap && pc < prevVwap) vwapCross = { kind: 'rejection', dir: 'bear' };
      else if (b.low < vwap && b.close > vwap && pc > prevVwap) vwapCross = { kind: 'bounce', dir: 'bull' };
    }
    prevVwap = vwap;

    const recentVol = bars.slice(Math.max(0, i - 30), i).map((x) => x.volume);
    const med = median(recentVol);
    const unusualVolume = recentVol.length >= 10 && med > 0 && b.volume >= cfg.unusualVolMultiple * med;

    const extensionAtr = vwap != null && atr ? (b.close - vwap) / atr : null;
    let exhaustion: Dir | null = null;
    if (extensionAtr != null && range > 0) {
      const upperWick = b.high - Math.max(b.open, b.close);
      const lowerWick = Math.min(b.open, b.close) - b.low;
      // Stretched far above VWAP and rejected from the high → possible bearish exhaustion.
      if (extensionAtr >= 3 && upperWick / range >= 0.5) exhaustion = 'bear';
      else if (extensionAtr <= -3 && lowerWick / range >= 0.5) exhaustion = 'bull';
    }

    const win = bars.slice(Math.max(0, i - 29), i + 1);
    let up = 0, tot = 0;
    for (const x of win) { tot += x.volume; if (x.close > x.open) up += x.volume; else if (x.close === x.open) up += x.volume / 2; }
    const upVolumeShare = win.length >= 15 && tot > 0 ? up / tot : null;

    signals.push({
      i, time: b.time, mins: b.mins, close: b.close, atr: atr ?? null, vwap, pmHigh, pmLow, rvol,
      sweep, displacement, fvg, structure: evAt.get(i) ?? null, vwapCross, unusualVolume, extensionAtr, exhaustion, upVolumeShare,
    });
  }
  return { day, bars, signals, levels, swings, baselineDays: base.days };
}

/** Structure trend on a higher timeframe built from bars up to (not past) index i. */
export function trendAt(bars: EtBar[], untilTime: number, k: number, strength = 2): 'bullish' | 'bearish' | 'range' {
  const sub = resampleMinutes(bars.filter((b) => b.time + 60 <= untilTime + 60 && b.time <= untilTime), k);
  // Drop the bucket still forming at untilTime.
  const last = sub[sub.length - 1];
  const closed = last && etStamp(untilTime).mins < last.mins + k - 1 ? sub.slice(0, -1) : sub;
  if (closed.length < strength * 2 + 3) return 'range';
  return structureEvents(closed, findSwings(closed, strength), 'close').trend;
}

/** ATR(14) of k-minute bars built from 1m bars up to untilTime. */
export function atrK(bars: EtBar[], untilTime: number, k: number): number | null {
  const sub = resampleMinutes(bars.filter((b) => b.time <= untilTime), k);
  const s = atrSeries(sub, 14).filter((x): x is number => x != null);
  if (s.length) return s[s.length - 1];
  if (sub.length >= 3) return sub.reduce((a, b) => a + (b.high - b.low), 0) / sub.length;
  return null;
}

export function emaLast(values: number[], period: number): number | null {
  const s = emaSeries(values, period);
  for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return s[i];
  return null;
}
