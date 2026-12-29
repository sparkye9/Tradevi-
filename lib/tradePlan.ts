/**
 * Causal trade-plan engine for the Calls / Puts / Power Hour desks.
 *
 * Walks every completed 1-minute regular-session bar in order. At each bar it
 * only sees bars up to that point (no look-ahead), so a setup is reported at
 * the minute it could actually have been seen. Each setup then gets a full
 * lifecycle from the bars that followed:
 *
 *   SETUP (waiting for entry) → ENTERED → T1 HIT (stop to breakeven)
 *     → TARGET HIT | STOPPED | BREAKEVEN | TIME EXIT
 *   or, before entry: EXPIRED (no trigger in time) | INVALIDATED | MISSED
 *
 * Strategies
 *  - "before" institutions: quiet accumulation / distribution — a tight range
 *    holding the VWAP side while volume builds. Entry is a stop order just
 *    beyond the box, so the trade is on before the expansion.
 *  - "with" institutions: a volume-surge breakout (≥ 2.5× the session's median
 *    1-minute volume) through the recent range, entered on the retest.
 *  - structure: opening-range breakout, VWAP reclaim / rejection, liquidity
 *    sweep and reclaim (same rules as lib/focusedSetups.ts), entered on retest.
 *  - reversion: mean reversion on completed 15-minute candles. A candle that
 *    stretches beyond 2 standard deviations from session VWAP and closes back
 *    off the extreme sets up a move back toward VWAP. Entry is a stop order
 *    beyond the candle (confirmation), the stop is beyond its wick, and the
 *    final target never goes past VWAP.
 *
 * Volume is compared with earlier bars of the same session — there is no
 * participant identity, block-print or dark-pool data. The engine labels what
 * the bars did; it does not predict, and it never places orders.
 */

export type PlanBar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type PlanSide = 'call' | 'put';
export type PlanKind = 'before' | 'with' | 'structure' | 'reversion';
export type EntryType = 'retest' | 'breakout';

export type TradeStatus =
  | 'SETUP'
  | 'ENTERED'
  | 'T1 HIT'
  | 'TARGET HIT'
  | 'STOPPED'
  | 'BREAKEVEN'
  | 'TIME EXIT'
  | 'EXPIRED'
  | 'INVALIDATED'
  | 'MISSED';

export type EventType = 'SETUP' | 'ENTRY' | 'T1' | 'T2' | 'STOP' | 'BREAKEVEN' | 'TIME EXIT' | 'EXPIRED' | 'INVALIDATED' | 'MISSED';

export interface TradeEvent {
  type: EventType;
  /** ISO time of the bar close the event was observed on. */
  at: string;
  price: number;
  note: string;
}

export interface PlannedTrade {
  id: string;
  side: PlanSide;
  strategy: string;
  kind: PlanKind;
  entryType: EntryType;
  entry: number;
  stop: number;
  target1: number;
  target2: number;
  /** ET wall-clock "HH:MM" by which an open trade is closed. */
  exitBy: string;
  reasons: string[];
  footprint: { volumeX: number | null; vwap: number; priceVsVwapPct: number };
  createdAt: string;
  status: TradeStatus;
  /** True while the trade still needs action (waiting for entry or open). */
  active: boolean;
  events: TradeEvent[];
  exitPrice: number | null;
  /** Result in R multiples once closed (T1 half + runner averaged), else null. */
  resultR: number | null;
}

export interface PlanOptions {
  /** ET minute-of-day an open trade is closed at (950 = 15:50). */
  exitMinute: number;
  /**
   * ET minute-of-day the session starts (default 570 = 9:30). Pre-market is
   * 240, after-hours the regular close, overnight 1260 (9 PM, crosses
   * midnight). All timing rules count minutes from this point.
   */
  sessionStart?: number;
  /** Opening-range breakout; only meaningful after the 9:30 open (default true). */
  openingRange?: boolean;
  /** Ignore setups formed before this ET minute (e.g. 878 for Power Hour). */
  earliestSetupMinute?: number;
  /** Bars a pending setup waits for its trigger before expiring. */
  maxBarsToEntry?: number;
  /** Stop at least this many 14-bar ATRs from entry (widens single-bar stops). Off by default. */
  minRiskAtr?: number;
  /** Only these strategies (exact names) may fire. Off by default (all). */
  strategies?: string[];
  /** Only trade with the 30-bar trend (price and slope of its 30-bar average). Off by default. */
  trendFilter?: boolean;
  /** Final target in R (default 2; mean reversion still caps at VWAP). */
  target2R?: number;
  /** Timed desks evaluate entry/exit deadlines at observed candle close, never the next minute. */
  preciseCloseClock?: boolean;
}

const OPEN_MIN = 570; // 9:30 ET
const ROUND = (n: number) => Math.round(n * 100) / 100;

const ET_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
export function etMinute(sec: number): number {
  const p = Object.fromEntries(ET_FMT.formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
/** Minutes since the session start, wrapping midnight (overnight session). */
const rel = (sec: number, start: number) => (etMinute(sec) - start + 1440) % 1440;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const closeIso = (b: PlanBar) => new Date((b.time + 60) * 1000).toISOString();

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function validBar(b: PlanBar): boolean {
  return (
    Object.values(b).every(Number.isFinite) &&
    b.low > 0 &&
    b.high >= b.low &&
    b.open >= b.low &&
    b.open <= b.high &&
    b.close >= b.low &&
    b.close <= b.high &&
    b.volume >= 0
  );
}

interface Candidate {
  strategy: string;
  kind: PlanKind;
  entryType: EntryType;
  entry: number;
  stop: number;
  reasons: string[];
  volumeX: number | null;
  /** Overrides the 2R final target (mean reversion caps it at VWAP). */
  target2?: number;
}

/**
 * Live rule set, chosen by backtest (scripts/backtest: Oct 1–Dec 9 2026,
 * 654 sessions, 14 tickers, regular + overnight). The full engine averaged
 * −0.07R per filled trade. Only two setup types held up in both halves of the
 * data, so only those go live, with stops ≥ 2× the 14-bar ATR and with the
 * 30-bar trend: +0.05R (Oct 1–Nov 15) and +0.08R (Nov 16–Dec 9) per trade,
 * optimistic fills. A small edge, not a promise.
 */
export const LIVE_STRATEGIES = ['Opening range breakout', 'Institutional volume breakdown'];
export const LIVE_PLAN = { strategies: LIVE_STRATEGIES, minRiskAtr: 2, trendFilter: true };

/** Minutes in one mean-reversion candle. */
export const MR_CANDLE_MIN = 15;
/** Band width in standard deviations around session VWAP. */
export const MR_BAND_SD = 2;

/**
 * Mean reversion on 15-minute candles. Only evaluated on the 1-minute bar
 * that completes a 15-minute candle (9:44, 9:59, …), using that candle and
 * the VWAP / σ known at its close. Needs 3 completed candles (9:30–10:15)
 * so the bands mean something.
 */
function detectReversion(bars: PlanBar[], i: number, side: PlanSide, vwaps: number[], sds: number[], medVol: number, start = OPEN_MIN): Candidate | null {
  const end = rel(bars[i].time, start) + 1; // minutes since the session start at this bar's close
  if (end < MR_CANDLE_MIN * 3 || end % MR_CANDLE_MIN !== 0) return null;
  const candleStart = end - MR_CANDLE_MIN;
  const startMin = (start + candleStart) % 1440;
  const candle: PlanBar[] = [];
  for (let k = i; k >= 0 && rel(bars[k].time, start) >= candleStart; k--) candle.unshift(bars[k]);
  // Extended sessions trade thinly: minutes with no trade print no bar.
  if (candle.length < 8) return null; // too many missing minutes to trust the candle
  const open = candle[0].open;
  const close = candle[candle.length - 1].close;
  const high = Math.max(...candle.map((b) => b.high));
  const low = Math.min(...candle.map((b) => b.low));
  const range = high - low;
  const vwap = vwaps[i];
  const sd = sds[i];
  if (!(range > 0) || !(sd > 0)) return null;
  const up = side === 'call';
  const lowerBand = vwap - MR_BAND_SD * sd;
  const upperBand = vwap + MR_BAND_SD * sd;
  const tick = 0.01;
  const candleVol = candle.reduce((t, b) => t + b.volume, 0) / candle.length;
  const volumeX = medVol > 0 ? candleVol / medVol : null;
  const stretch = (x: number) => Math.abs(x - vwap) / sd;

  if (up) {
    const rejected = close - low >= range * 0.5 && close < vwap;
    if (low > lowerBand || !rejected) return null;
    const entry = high + tick;
    const stop = low - tick;
    const risk = entry - stop;
    if (vwap - entry < risk * 1.2) return null; // not enough room back to VWAP
    return {
      strategy: 'Mean reversion · 15m oversold',
      kind: 'reversion',
      entryType: 'breakout',
      entry,
      stop,
      target2: Math.min(entry + 2 * risk, vwap),
      volumeX,
      reasons: [
        `15-minute candle ${et15(startMin)} dropped to ${stretch(low).toFixed(1)}σ below session VWAP (band ${lowerBand.toFixed(2)})`,
        `Closed in the upper half of its range — sellers were absorbed at the extreme`,
        `Entry only if price breaks the candle high (${entry.toFixed(2)}); final target is VWAP ${vwap.toFixed(2)} or 2R, whichever is closer`,
      ],
    };
  }
  const rejected = high - close >= range * 0.5 && close > vwap;
  if (high < upperBand || !rejected) return null;
  const entry = low - tick;
  const stop = high + tick;
  const risk = stop - entry;
  if (entry - vwap < risk * 1.2) return null;
  return {
    strategy: 'Mean reversion · 15m overbought',
    kind: 'reversion',
    entryType: 'breakout',
    entry,
    stop,
    target2: Math.max(entry - 2 * risk, vwap),
    volumeX,
    reasons: [
      `15-minute candle ${et15(startMin)} pushed to ${stretch(high).toFixed(1)}σ above session VWAP (band ${upperBand.toFixed(2)})`,
      `Closed in the lower half of its range — buyers were absorbed at the extreme`,
      `Entry only if price breaks the candle low (${entry.toFixed(2)}); final target is VWAP ${vwap.toFixed(2)} or 2R, whichever is closer`,
    ],
  };
}

function et15(startMin: number): string {
  const h = Math.floor(startMin / 60);
  const m = startMin % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`;
}

/** Detect a setup on bar i using bars[0..i] only. */
function detect(bars: PlanBar[], i: number, side: PlanSide, vwaps: number[], medVol: number, start = OPEN_MIN, openingRange = true): Candidate[] {
  const candidates: Candidate[] = [];
  const up = side === 'call';
  const sign = up ? 1 : -1;
  const last = bars[i];
  const prev = bars[i - 1];
  const vwap = vwaps[i];
  const prevVwap = vwaps[i - 1];
  const range = last.high - last.low;
  const volumeX = medVol > 0 ? last.volume / medVol : null;
  const vwapSide = sign * (last.close - vwap) > 0;
  if (!vwapSide) return candidates;

  // ── WITH institutions: volume-surge breakout through the last 15 bars ──
  const lookback = bars.slice(Math.max(0, i - 15), i);
  const level = up ? Math.max(...lookback.map((b) => b.high)) : Math.min(...lookback.map((b) => b.low));
  const closeStrength = range > 0 ? (up ? (last.close - last.low) / range : (last.high - last.close) / range) : 0;
  if (volumeX !== null && volumeX >= 2.5 && sign * (last.close - level) > 0 && closeStrength >= 0.7) {
    candidates.push({
      strategy: up ? 'Institutional volume breakout' : 'Institutional volume breakdown',
      kind: 'with',
      entryType: 'retest',
      entry: level,
      stop: up ? last.low : last.high,
      volumeX,
      reasons: [
        `Volume ${volumeX.toFixed(1)}× the session's median 1-minute bar — size is moving`,
        `Closed ${up ? 'above the 15-minute high' : 'below the 15-minute low'} near the bar's ${up ? 'high' : 'low'}`,
        `Holding the ${up ? 'buy' : 'sell'} side of session VWAP`,
        'Entry on the retest of the broken level — do not chase the surge bar',
      ],
    });
  }

  // ── BEFORE institutions: quiet accumulation / distribution box ──
  if (i >= 30) {
    const box = bars.slice(i - 9, i + 1);
    const boxHigh = Math.max(...box.map((b) => b.high));
    const boxLow = Math.min(...box.map((b) => b.low));
    const sessionRange = Math.max(...bars.slice(0, i + 1).map((b) => b.high)) - Math.min(...bars.slice(0, i + 1).map((b) => b.low));
    const holdsVwap = box.every((b, k) => sign * (b.close - vwaps[i - 9 + k]) > 0);
    const boxVol = box.reduce((s, b) => s + b.volume, 0) / box.length;
    const building = medVol > 0 && boxVol >= medVol * 1.3;
    const tight = sessionRange > 0 && boxHigh - boxLow <= sessionRange * 0.3;
    const pressed = up ? last.close >= boxLow + (boxHigh - boxLow) * 0.6 : last.close <= boxHigh - (boxHigh - boxLow) * 0.6;
    if (holdsVwap && building && tight && pressed) {
      const tick = 0.01;
      candidates.push({
        strategy: up ? 'Quiet accumulation (pre-breakout)' : 'Quiet distribution (pre-breakdown)',
        kind: 'before',
        entryType: 'breakout',
        entry: up ? boxHigh + tick : boxLow - tick,
        stop: up ? boxLow - tick : boxHigh + tick,
        volumeX: medVol > 0 ? boxVol / medVol : null,
        reasons: [
          `10-minute range held ${up ? 'above' : 'below'} VWAP on every close`,
          `Volume ${(boxVol / medVol).toFixed(1)}× median while price stays tight — absorption before the move`,
          `Entry is a ${up ? 'buy' : 'sell'}-stop just beyond the box, ahead of the expansion`,
        ],
      });
    }
  }

  // ── Structure strategies (retest entries) ──
  const directional = up ? last.close > last.open : last.close < last.open;
  if (!directional) return candidates;
  const opening = openingRange ? bars.filter((b) => rel(b.time, start) < 15) : [];
  if (opening.length >= 10 && i >= opening.length) {
    const orLevel = up ? Math.max(...opening.map((b) => b.high)) : Math.min(...opening.map((b) => b.low));
    if (sign * (last.close - orLevel) > 0 && sign * (prev.close - orLevel) <= 0) {
      candidates.push({
        strategy: 'Opening range breakout',
        kind: 'structure',
        entryType: 'retest',
        entry: orLevel,
        stop: up ? Math.min(last.low, prev.low) : Math.max(last.high, prev.high),
        volumeX,
        reasons: [`Closed ${up ? 'above' : 'below'} the 15-minute opening range`, 'Entry on the retest of the range edge'],
      });
    }
  }
  if (sign * (prev.close - prevVwap) <= 0) {
    candidates.push({
      strategy: up ? 'VWAP reclaim' : 'VWAP rejection',
      kind: 'structure',
      entryType: 'retest',
      entry: vwap,
      stop: up ? Math.min(last.low, prev.low) : Math.max(last.high, prev.high),
      volumeX,
      reasons: [`Closed back ${up ? 'above' : 'below'} session VWAP`, 'Entry on the VWAP retest'],
    });
  }
  const recent = bars.slice(Math.max(0, i - 10), i);
  const extreme = up ? Math.min(...recent.map((b) => b.low)) : Math.max(...recent.map((b) => b.high));
  if (sign * ((up ? last.low : last.high) - extreme) < 0 && sign * (last.close - extreme) > 0) {
    candidates.push({
      strategy: 'Liquidity sweep and reclaim',
      kind: 'structure',
      entryType: 'retest',
      entry: extreme,
      stop: up ? last.low : last.high,
      volumeX,
      reasons: [`Swept the 10-minute ${up ? 'low' : 'high'} and closed back inside`, 'Entry on the retest; invalid beyond the sweep'],
    });
  }
  return candidates;
}

/**
 * Build every trade for one side from a session's completed 1-minute bars
 * (regular hours, oldest first). One trade per side at a time.
 */
export function planTrades(input: PlanBar[], side: PlanSide, opts: PlanOptions): PlannedTrade[] {
  const bars = input.filter(validBar).sort((a, b) => a.time - b.time);
  if (bars.length < 16) return [];
  const up = side === 'call';
  const sign = up ? 1 : -1;
  const maxWait = opts.maxBarsToEntry ?? 20;
  const start = opts.sessionStart ?? OPEN_MIN;
  const openingRange = opts.openingRange ?? start === OPEN_MIN;
  // Everything below is in minutes since the session start, so an overnight
  // session that crosses midnight compares correctly.
  const exitRel = (opts.exitMinute - start + 1440) % 1440;
  const lastEntryMinute = exitRel - 10;
  const earliestRel = opts.earliestSetupMinute === undefined ? undefined : (opts.earliestSetupMinute - start + 1440) % 1440;

  // Cumulative VWAP and volume-weighted standard deviation up to and including each bar.
  const vwaps: number[] = [];
  const sds: number[] = [];
  let pv = 0;
  let pv2 = 0;
  let vol = 0;
  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume;
    pv2 += tp * tp * b.volume;
    vol += b.volume;
    const v = vol > 0 ? pv / vol : b.close;
    vwaps.push(v);
    sds.push(vol > 0 ? Math.sqrt(Math.max(0, pv2 / vol - v * v)) : 0);
  }

  // 14-bar average true range at each bar (for minRiskAtr).
  const atr: number[] = [];
  {
    const trs: number[] = [];
    for (let k = 0; k < bars.length; k++) {
      const b = bars[k];
      const pc = k > 0 ? bars[k - 1].close : b.close;
      trs.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
      const w = trs.slice(Math.max(0, k - 13), k + 1);
      atr.push(w.reduce((x, y) => x + y, 0) / w.length);
    }
  }
  const sma30 = (k: number) => {
    if (k < 29) return null;
    let sum = 0;
    for (let j = k - 29; j <= k; j++) sum += bars[j].close;
    return sum / 30;
  };

  const trades: PlannedTrade[] = [];
  // After a plan closes, the same strategy waits COOLDOWN bars before it can fire again
  // (otherwise one accumulation box would re-trigger every minute).
  const COOLDOWN = 10;
  const cooldownUntil = new Map<string, number>();
  let iNow = 0;
  let open: { t: PlannedTrade; createdIdx: number; entered: boolean; t1: boolean; stopNow: number } | null = null;

  const close = (o: NonNullable<typeof open>, status: TradeStatus, type: EventType, b: PlanBar, price: number, note: string) => {
    const t = o.t;
    t.status = status;
    t.active = false;
    cooldownUntil.set(t.strategy, iNow + COOLDOWN);
    t.events.push({ type, at: closeIso(b), price: ROUND(price), note });
    if (o.entered) {
      const risk = Math.abs(t.entry - t.stop);
      const runnerR = risk > 0 ? (sign * (price - t.entry)) / risk : 0;
      // Half off at T1 (1R) when hit, the rest at the exit price.
      t.exitPrice = ROUND(price);
      t.resultR = ROUND(o.t1 ? (1 + runnerR) / 2 : runnerR);
    }
  };

  for (let i = 15; i < bars.length; i++) {
    const b = bars[i];
    const minute = rel(b.time, start)+(opts.preciseCloseClock?1:0);
    iNow = i;

    if (open) {
      const o = open;
      const t = o.t;
      if (!o.entered) {
        const stopHit = sign * ((up ? b.low : b.high) - t.stop) <= 0;
        const triggered =
          t.entryType === 'retest'
            ? sign * ((up ? b.low : b.high) - t.entry) <= 0
            : sign * ((up ? b.high : b.low) - t.entry) >= 0;
        const ranAway = sign * ((up ? b.high : b.low) - t.target1) >= 0;
        if (minute >= lastEntryMinute) {
          close(o, 'EXPIRED', 'EXPIRED', b, b.close, 'Entry window ended before a trigger');
          open = null;
        } else if (triggered) {
          o.entered = true;
          t.status = 'ENTERED';
          t.events.push({ type: 'ENTRY', at: closeIso(b), price: t.entry, note: t.entryType === 'retest' ? 'Retest filled at the entry level' : 'Stop entry triggered' });
          if (stopHit && t.entryType === 'retest') {
            // Same bar went through entry and stop: assume the worse outcome.
            close(o, 'STOPPED', 'STOP', b, t.stop, 'Entry and stop hit in the same minute');
            open = null;
          }
        } else if (stopHit) {
          close(o, 'INVALIDATED', 'INVALIDATED', b, b.close, 'Invalidation hit before the entry triggered');
          open = null;
        } else if (ranAway) {
          close(o, 'MISSED', 'MISSED', b, b.close, 'Reached target 1 without a retest — not chased');
          open = null;
        } else if (i - o.createdIdx >= maxWait) {
          close(o, 'EXPIRED', 'EXPIRED', b, b.close, `No trigger within ${maxWait} minutes`);
          open = null;
        }
      } else {
        const stopHit = sign * ((up ? b.low : b.high) - o.stopNow) <= 0;
        if (stopHit) {
          close(o, o.t1 ? 'BREAKEVEN' : 'STOPPED', o.t1 ? 'BREAKEVEN' : 'STOP', b, o.stopNow, o.t1 ? 'Runner stopped at breakeven' : 'Stop hit');
          open = null;
        } else if (sign * ((up ? b.high : b.low) - t.target2) >= 0) {
          if (!o.t1) {
            o.t1 = true;
            t.events.push({ type: 'T1', at: closeIso(b), price: t.target1, note: 'Target 1 — take half' });
          }
          close(o, 'TARGET HIT', 'T2', b, t.target2, 'Target 2 — exit the rest');
          open = null;
        } else {
          if (!o.t1 && sign * ((up ? b.high : b.low) - t.target1) >= 0) {
            o.t1 = true;
            o.stopNow = t.entry;
            t.status = 'T1 HIT';
            t.events.push({ type: 'T1', at: closeIso(b), price: t.target1, note: 'Target 1 — take half, stop to breakeven' });
          }
          if (minute >= exitRel) {
            close(o, 'TIME EXIT', 'TIME EXIT', b, b.close, `Closed at ${hhmm(opts.exitMinute)} ET time exit`);
            open = null;
          }
        }
      }
      // Either still open, or it closed on this bar — the next setup starts from the next bar.
      continue;
    }

    // A setup needs at least one more minute to trigger before the entry window shuts.
    if (minute + 1 >= lastEntryMinute) continue;
    if (earliestRel !== undefined && minute < earliestRel) continue;

    const medVol = median(bars.slice(5, i).map((x) => x.volume));
    const mr = detectReversion(bars, i, side, vwaps, sds, medVol, start);
    // Evaluate every candidate before filtering. A disabled/cooling-down or
    // geometrically invalid strategy must not mask another eligible one.
    const candidates = [...(mr ? [mr] : []), ...detect(bars, i, side, vwaps, medVol, start, openingRange)];
    if (opts.trendFilter) {
      const now = sma30(i);
      const before = sma30(i - 10);
      if (now === null || before === null || !(sign * (b.close - now) > 0 && sign * (now - before) > 0)) continue;
    }
    const eligible = candidates.flatMap(c => {
      if ((cooldownUntil.get(c.strategy) ?? -1) > i || (opts.strategies && !opts.strategies.includes(c.strategy))) return [];
      const entry = ROUND(c.entry);
      const atrStop = opts.minRiskAtr ? c.entry - sign * opts.minRiskAtr * atr[i] : c.stop;
      const stop = ROUND(up ? Math.min(c.stop, atrStop) : Math.max(c.stop, atrStop));
      const risk = sign * (entry - stop);
      if (!(risk >= 0.02) || sign * (b.close - entry) > risk * 1.5) return [];
      return [{ c, entry, stop, risk }];
    });
    if (!eligible.length) continue;
    const { c, entry, stop, risk } = eligible[0];
    const t: PlannedTrade = {
      id: `${side}-${b.time}`,
      side,
      strategy: c.strategy,
      kind: c.kind,
      entryType: c.entryType,
      entry,
      stop,
      target1: ROUND(entry + sign * risk),
      target2: ROUND(c.target2 ?? entry + sign * (opts.target2R ?? 2) * risk),
      exitBy: hhmm(opts.exitMinute) + ' ET',
      reasons: c.reasons,
      footprint: {
        volumeX: c.volumeX === null ? null : ROUND(c.volumeX),
        vwap: ROUND(vwaps[i]),
        priceVsVwapPct: ROUND((b.close / vwaps[i] - 1) * 100),
      },
      createdAt: closeIso(b),
      status: 'SETUP',
      active: true,
      events: [{ type: 'SETUP', at: closeIso(b), price: ROUND(b.close), note: c.strategy }],
      exitPrice: null,
      resultR: null,
    };
    trades.push(t);
    open = { t, createdIdx: i, entered: false, t1: false, stopNow: stop };
  }
  return trades;
}

/** Newest first, active trades ahead of closed ones. */
export function sortTrades(trades: PlannedTrade[]): PlannedTrade[] {
  return [...trades].sort((a, b) => Number(b.active) - Number(a.active) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

