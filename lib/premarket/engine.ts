/**
 * Two independent callout engines: Quick scalp and Hold into open.
 *
 * Each callout is a small state machine that walks forward one completed
 * 1-minute bar at a time and logs a timestamped event at every change:
 *
 *   SETUP DETECTED → PREPARE ENTRY → ENTRY TRIGGERED → HOLD / TAKE PARTIAL
 *   → EXIT (target, stop, momentum, time) — or MISSED / INVALIDATED / EXPIRED.
 *
 * The prepare alert always comes BEFORE the entry: it names a limit price
 * where a pullback would fill. If price runs away without pulling back, the
 * callout is marked MISSED (not chased). If price is already stretched when
 * the setup completes, the callout is flagged "extended — don't chase".
 *
 * The engines never share state. A scalp that is losing can never become a
 * hold-into-open trade: runHold() does not see scalp callouts at all.
 *
 * Paper only. Nothing here places or routes an order.
 */
import type { CalloutConfig, SessionKey, SessionWindow } from './config';
import { atrK, emaLast, resampleMinutes, trendAt, type BarSignals, type DaySeries, type Dir, type EtBar } from './levels';

export type Engine = 'scalp' | 'hold';
export type Side = 'long' | 'short';
export type Bias = 'bullish' | 'bearish' | 'mixed' | 'unknown';
export type CalloutStatus = 'SETUP' | 'PREPARE' | 'ACTIVE' | 'CLOSED' | 'MISSED' | 'INVALIDATED' | 'EXPIRED';

export type EventKind =
  | 'SETUP DETECTED' | 'PREPARE ENTRY' | 'ENTRY TRIGGERED' | 'HOLD' | 'TAKE PARTIAL PROFIT'
  | 'REDUCE' | 'TRAIL STOP' | 'MONITOR' | 'EXIT REMAINING POSITION' | 'STOPPED OUT' | 'TARGET HIT'
  | 'TIME EXIT' | 'MISSED (NOT CHASED)' | 'INVALIDATED' | 'EXPIRED';

export interface CalloutEvent {
  time: number;
  mins: number;
  kind: EventKind;
  price: number | null;
  note: string;
}

export interface Fill {
  time: number;
  side: 'entry' | 'exit';
  price: number;
  /** Fraction of the planned full position. */
  share: number;
  /** limit = resting order at the stated price; stop/market = can slip. */
  type: 'limit' | 'stop' | 'market';
  reason: string;
}

export interface Callout {
  id: string;
  engine: Engine;
  /** Trading session the callout belongs to (scalps run in every session). */
  session: SessionKey;
  symbol: string;
  day: string;
  side: Side;
  status: CalloutStatus;
  createdAt: number;
  createdMins: number;
  reason: string;
  detectors: string[];
  /** Limit entry (scalp) or top/bottom of the starter zone that fills first (hold). */
  entry: number | null;
  entryZone: [number, number] | null;
  stop: number | null;
  initialStop: number | null;
  targets: number[];
  /** Prepare alert expires at this ET minute. */
  expiresMins: number | null;
  /** Position must be closed by this ET minute. */
  exitDeadlineMins: number;
  /** Share of the planned full size this callout opens (1 for scalps). */
  allocation: number;
  extendedAtPrepare: boolean;
  preparedAt: number | null;
  filledAt: number | null;
  closedAt: number | null;
  events: CalloutEvent[];
  fills: Fill[];
  /** Best and worst price seen while in the trade. */
  mfePrice: number | null;
  maePrice: number | null;
  biasAtSetup: Bias;
}

export type BiasFn = (time: number) => Bias;

const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => `$${x.toFixed(2)}`;
const sideOf = (d: Dir): Side => (d === 'bull' ? 'long' : 'short');
const dirOf = (s: Side): Dir => (s === 'long' ? 'bull' : 'bear');
const minsLabel = (m0: number) => {
  const m = ((m0 % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60;
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

function newCallout(engine: Engine, symbol: string, day: string, side: Side, b: EtBar, reason: string, deadline: number, allocation: number, bias: Bias, session: SessionKey = 'premarket'): Callout {
  return {
    id: `${engine}-${symbol}-${day}-${b.mins}-${side}`,
    engine, session, symbol, day, side, status: 'SETUP', createdAt: b.time, createdMins: b.mins, reason, detectors: [],
    entry: null, entryZone: null, stop: null, initialStop: null, targets: [], expiresMins: null, exitDeadlineMins: deadline,
    allocation, extendedAtPrepare: false, preparedAt: null, filledAt: null, closedAt: null, events: [], fills: [],
    mfePrice: null, maePrice: null, biasAtSetup: bias,
  };
}

function log(c: Callout, b: EtBar, kind: EventKind, price: number | null, note: string) {
  c.events.push({ time: b.time, mins: b.mins, kind, price: price == null ? null : r2(price), note });
}

export function remainingShare(c: Callout): number {
  let s = 0;
  for (const f of c.fills) s += f.side === 'entry' ? f.share : -f.share;
  return Math.max(0, Math.round(s * 1e6) / 1e6);
}

function exitAll(c: Callout, b: EtBar, price: number, type: Fill['type'], kind: EventKind, note: string) {
  const rem = remainingShare(c);
  if (rem > 0) c.fills.push({ time: b.time, side: 'exit', price: r2(price), share: rem, type, reason: kind });
  log(c, b, kind, price, note);
  c.status = 'CLOSED';
  c.closedAt = b.time;
}

function end(c: Callout, b: EtBar, status: 'MISSED' | 'INVALIDATED' | 'EXPIRED', note: string) {
  c.status = status;
  c.closedAt = b.time;
  log(c, b, status === 'MISSED' ? 'MISSED (NOT CHASED)' : status, b.close, note);
}

function trackExcursion(c: Callout, b: EtBar) {
  const fav = c.side === 'long' ? b.high : b.low;
  const adv = c.side === 'long' ? b.low : b.high;
  if (c.mfePrice == null || (c.side === 'long' ? fav > c.mfePrice : fav < c.mfePrice)) c.mfePrice = fav;
  if (c.maePrice == null || (c.side === 'long' ? adv < c.maePrice : adv > c.maePrice)) c.maePrice = adv;
}

/** Nearest liquidity beyond `from` in the trade direction that pays at least minDist. */
function liquidityTarget(side: Side, from: number, minDist: number, maxDist: number, candidates: (number | null)[]): number | null {
  const ok = candidates
    .filter((x): x is number => x != null && Number.isFinite(x))
    .filter((x) => (side === 'long' ? x - from >= minDist && x - from <= maxDist : from - x >= minDist && from - x <= maxDist))
    .sort((a, b) => (side === 'long' ? a - b : b - a));
  return ok[0] ?? null;
}

const against = (side: Side, bias: Bias) => (side === 'long' && bias === 'bearish') || (side === 'short' && bias === 'bullish');

/** Fill check for a resting limit: price must trade through it by `tt`. */
const limitTouched = (side: Side, b: EtBar, px: number, tt: number) => (side === 'long' ? b.low <= px - tt : b.high >= px + tt);
const stopHit = (side: Side, b: EtBar, stop: number) => (side === 'long' ? b.low <= stop : b.high >= stop);
const reached = (side: Side, b: EtBar, px: number) => (side === 'long' ? b.high >= px : b.low <= px);

// ─── Quick scalp ────────────────────────────────────────────────────────────

/**
 * Template: liquidity sweep of a known level → displacement in the opposite
 * direction that leaves a fair value gap → limit order at the near edge of
 * the gap for the retrace. Stop beyond the sweep. Target 1 = 1R (partial),
 * final target = nearest opposite liquidity paying ≥ minRR.
 */
export function runScalp(symbol: string, series: DaySeries, cfg: CalloutConfig, bias: BiasFn, window?: SessionWindow): Callout[] {
  const sc = window
    ? { ...cfg.scalp, scanStart: window.start, entryStart: window.entryStart, entryEnd: window.entryEnd, exitDeadline: window.exitDeadline }
    : cfg.scalp;
  const sessionKey: SessionKey = window?.key ?? 'premarket';
  const tt = cfg.risk.tradeThrough;
  const { bars, signals, levels } = series;
  const out: Callout[] = [];
  let cur: Callout | null = null;
  let sweepIdx = -1;
  let sweepExtreme = 0;
  let sweptLevel = 0;
  let lastEventMins = 0;
  let partialTaken = false;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const s = signals[i];
    if (b.mins < sc.scanStart) continue;

    // A fresh sweep replaces a setup that has not reached "prepare" yet.
    if (cur && cur.status === 'SETUP' && s.sweep && i > sweepIdx && (sideOf(s.sweep.dir) !== cur.side || (cur.side === 'long' ? bars[i].low < sweepExtreme : bars[i].high > sweepExtreme))) {
      end(cur, b, 'EXPIRED', 'Superseded by a newer liquidity sweep.');
      cur = null;
    }

    if (cur) {
      const c: Callout = cur;
      const side = c.side;
      if (c.status === 'SETUP') {
        sweepExtreme = side === 'long' ? Math.min(sweepExtreme, b.low) : Math.max(sweepExtreme, b.high);
        const dispHere = s.displacement === dirOf(side) || (i > 0 && signals[i - 1].displacement === dirOf(side));
        if (side === 'long' ? b.close < sweptLevel : b.close > sweptLevel) {
          end(c, b, 'INVALIDATED', `Closed back ${side === 'long' ? 'below' : 'above'} the swept level — the sweep failed.`);
        } else if (s.fvg && s.fvg.dir === dirOf(side) && dispHere) {
          if (b.mins < sc.entryStart || b.mins > sc.entryEnd) {
            end(c, b, 'EXPIRED', `Displacement came at ${minsLabel(b.mins)}, outside the ${minsLabel(sc.entryStart)}–${minsLabel(sc.entryEnd)} entry window.`);
          } else {
            const atr = s.atr ?? (b.high - b.low);
            const entry = side === 'long' ? s.fvg.top : s.fvg.bottom;
            const stop = side === 'long' ? sweepExtreme - 0.1 * atr : sweepExtreme + 0.1 * atr;
            const R = Math.abs(entry - stop);
            if (!(R > 0)) { end(c, b, 'INVALIDATED', 'Entry and stop overlap — no defined risk.'); }
            else {
              const t1 = side === 'long' ? entry + R : entry - R;
              const liq = liquidityTarget(side, entry, sc.minRR * R, 4 * R, [
                side === 'long' ? s.pmHigh : s.pmLow,
                side === 'long' ? levels.priorHigh : levels.priorLow,
                side === 'long' ? levels.postHigh : levels.postLow,
              ]);
              const t2 = liq ?? (side === 'long' ? entry + Math.max(sc.minRR, 2) * R : entry - Math.max(sc.minRR, 2) * R);
              const ext = (side === 'long' ? b.close - entry : entry - b.close) / R;
              c.entry = r2(entry);
              c.stop = c.initialStop = r2(stop);
              c.targets = [r2(t1), r2(t2)];
              c.entryZone = [r2(Math.min(s.fvg.top, s.fvg.bottom)), r2(Math.max(s.fvg.top, s.fvg.bottom))];
              c.expiresMins = Math.min(b.mins + sc.prepareValidMin, sc.entryEnd);
              c.status = 'PREPARE';
              c.preparedAt = b.time;
              c.extendedAtPrepare = ext > 1;
              c.detectors.push(`${side === 'long' ? 'Bullish' : 'Bearish'} displacement + fair value gap ${fmt(c.entryZone[0])}–${fmt(c.entryZone[1])}`);
              for (let j = sweepIdx; j <= i; j++) {
                const ev = signals[j].structure;
                if (ev && ev.direction === (side === 'long' ? 'bullish' : 'bearish')) { c.detectors.push(`${ev.type} at ${fmt(ev.level)}`); break; }
              }
              if (s.rvol != null) c.detectors.push(`Relative volume ${s.rvol.toFixed(1)}×`);
              if (s.vwap != null) c.detectors.push(`${b.close >= s.vwap ? 'Above' : 'Below'} pre-market VWAP ${fmt(s.vwap)}`);
              c.reason += ` ${side === 'long' ? 'Bullish' : 'Bearish'} displacement left a gap; waiting for a retrace into it.`;
              log(c, b, 'PREPARE ENTRY', entry,
                `${side === 'long' ? 'Buy' : 'Sell short'} limit ${fmt(entry)}, stop ${fmt(stop)}, targets ${fmt(t1)} / ${fmt(t2)}. Valid until ${minsLabel(c.expiresMins)}.` +
                (c.extendedAtPrepare ? ` Price is already ${ext.toFixed(1)}R past the entry — extended, don't chase; only a retrace fills.` : ''));
              lastEventMins = b.mins;
            }
          }
        } else if (i - sweepIdx > sc.sweepToDisplacementBars) {
          end(c, b, 'EXPIRED', 'No displacement followed the sweep.');
        }
      } else if (c.status === 'PREPARE') {
        const entry = c.entry!, stop = c.stop!;
        if (limitTouched(side, b, entry, tt)) {
          c.fills.push({ time: b.time, side: 'entry', price: entry, share: 1, type: 'limit', reason: 'ENTRY TRIGGERED' });
          c.status = 'ACTIVE';
          c.filledAt = b.time;
          log(c, b, 'ENTRY TRIGGERED', entry, `Retrace filled the limit at ${fmt(entry)}. Stop ${fmt(stop)}. Exit by ${minsLabel(c.exitDeadlineMins)} at the latest.`);
          lastEventMins = b.mins;
          trackExcursion(c, b);
          if (stopHit(side, b, stop)) exitAll(c, b, stop, 'stop', 'STOPPED OUT', 'Filled and stopped in the same minute.');
        } else if (reached(side, b, c.targets[0])) {
          end(c, b, 'MISSED', `Reached target 1 ${fmt(c.targets[0])} without pulling back to ${fmt(entry)}. Not chased.`);
        } else if (stopHit(side, b, stop)) {
          end(c, b, 'INVALIDATED', `Broke the stop level ${fmt(stop)} before the entry filled.`);
        } else if (b.mins > (c.expiresMins ?? sc.entryEnd)) {
          end(c, b, 'EXPIRED', 'Limit not filled before the alert expired.');
        }
      } else if (c.status === 'ACTIVE') {
        trackExcursion(c, b);
        const entry = c.entry!;
        const [t1, t2] = c.targets;
        if (stopHit(side, b, c.stop!)) {
          exitAll(c, b, c.stop!, 'stop', partialTaken ? 'EXIT REMAINING POSITION' : 'STOPPED OUT', partialTaken ? 'Back to breakeven after the partial — rest closed.' : `Stop ${fmt(c.stop!)} hit.`);
        } else {
          if (!partialTaken && sc.partialShare > 0 && reached(side, b, t1)) {
            partialTaken = true;
            c.fills.push({ time: b.time, side: 'exit', price: t1, share: sc.partialShare, type: 'limit', reason: 'TAKE PARTIAL PROFIT' });
            c.stop = entry;
            log(c, b, 'TAKE PARTIAL PROFIT', t1, `First target ${fmt(t1)} reached. Took ${Math.round(sc.partialShare * 100)}%; stop moved to breakeven ${fmt(entry)}.`);
            lastEventMins = b.mins;
          }
          const opp = side === 'long' ? 'bearish' : 'bullish';
          if (reached(side, b, t2)) {
            exitAll(c, b, t2, 'limit', 'TARGET HIT', `Final target ${fmt(t2)} reached.`);
          } else if (partialTaken && ((s.structure && s.structure.direction === opp) || s.displacement === (side === 'long' ? 'bear' : 'bull') || s.exhaustion === (side === 'long' ? 'bear' : 'bull'))) {
            exitAll(c, b, b.close, 'market', 'EXIT REMAINING POSITION', `Momentum weakening (${s.structure?.direction === opp ? `${s.structure.type} against the trade` : s.exhaustion ? 'exhaustion wick' : 'opposite displacement'}).`);
          } else if (b.mins >= c.exitDeadlineMins || (b.time - c.filledAt!) / 60 >= sc.maxHoldMin) {
            exitAll(c, b, b.close, 'market', 'TIME EXIT', b.mins >= c.exitDeadlineMins ? `Exit deadline ${minsLabel(c.exitDeadlineMins)} — scalps never ride into the next session.` : `Max hold ${sc.maxHoldMin} min reached.`);
          } else if (b.mins - lastEventMins >= 5) {
            const ok = s.vwap == null ? true : side === 'long' ? b.close >= s.vwap : b.close <= s.vwap;
            log(c, b, 'HOLD', b.close, ok ? `Structure remains ${side === 'long' ? 'bullish' : 'bearish'}; ${side === 'long' ? 'above' : 'below'} VWAP.` : `Holding, but price is ${side === 'long' ? 'under' : 'over'} VWAP — respect the stop.`);
            lastEventMins = b.mins;
          }
        }
      }
      if (c.status !== 'SETUP' && c.status !== 'PREPARE' && c.status !== 'ACTIVE') {
        cur = null;
        partialTaken = false;
      }
      continue;
    }

    // No callout open: look for a new sweep.
    if (b.mins > sc.entryEnd || !s.sweep) continue;
    const side = sideOf(s.sweep.dir);
    const bz = bias(b.time);
    if (against(side, bz)) continue;
    const c = newCallout('scalp', symbol, series.day, side, b,
      `Swept the ${s.sweep.level.name} (${fmt(s.sweep.level.price)}) and closed back ${side === 'long' ? 'above' : 'below'} it.`,
      sc.exitDeadline, 1, bz, sessionKey);
    c.detectors.push(`Liquidity sweep of the ${s.sweep.level.name}`);
    if (s.unusualVolume) c.detectors.push('Unusual volume on the sweep bar');
    log(c, b, 'SETUP DETECTED', b.close, `${c.reason} Watching for displacement${bz === 'unknown' ? '' : ` (ES/NQ ${bz})`}.`);
    sweepIdx = i;
    sweepExtreme = side === 'long' ? b.low : b.high;
    sweptLevel = s.sweep.level.price;
    partialTaken = false;
    lastEventMins = b.mins;
    out.push(c);
    cur = c;
  }
  return out;
}

// ─── Hold into open ─────────────────────────────────────────────────────────

/**
 * Template: 15-minute structure trend agrees with the ES/NQ bias and price
 * holds the pre-market VWAP → wait for a pullback into a starter zone at
 * VWAP → small starter (25% of planned size) → reassess at the fixed
 * checkpoints around the bell → time exit at finalExit.
 */
export function runHold(symbol: string, series: DaySeries, cfg: CalloutConfig, bias: BiasFn): Callout[] {
  const hc = cfg.hold;
  const tt = cfg.risk.tradeThrough;
  const { bars, signals, levels } = series;
  const out: Callout[] = [];
  let cur: Callout | null = null;
  const done = new Set<number>();
  let lastEventMins = 0;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const s = signals[i];
    if (b.mins < hc.scanStart) continue;
    const fiveClose = (b.mins + 1) % 5 === 0;

    if (!cur) {
      if (out.length || b.mins < hc.entryStart || b.mins > hc.entryEnd || !fiveClose || s.vwap == null) continue;
      const t15 = trendAt(bars, b.time, 15);
      const bz = bias(b.time);
      let side: Side | null = null;
      if (t15 === 'bullish' && b.close > s.vwap && bz !== 'bearish') side = 'long';
      else if (t15 === 'bearish' && b.close < s.vwap && bz !== 'bullish') side = 'short';
      if (!side) continue;
      const atr5 = atrK(bars, b.time, 5) ?? s.atr ?? (b.high - b.low);
      const c = newCallout('hold', symbol, series.day, side, b,
        `15-minute structure ${t15}, ${side === 'long' ? 'holding above' : 'holding below'} pre-market VWAP${bz === 'unknown' ? '' : `, ES/NQ ${bz}`}.`,
        hc.finalExit, hc.starterShare, bz);
      c.detectors.push(`15m trend ${t15}`, `Pre-market VWAP ${fmt(s.vwap)}`);
      if (s.rvol != null) c.detectors.push(`Relative volume ${s.rvol.toFixed(1)}×`);
      setZone(c, s, atr5, b.time);
      log(c, b, 'SETUP DETECTED', b.close, `${c.reason} Watching for a pullback into the starter zone ${fmt(c.entryZone![0])}–${fmt(c.entryZone![1])}.`);
      lastEventMins = b.mins;
      out.push(c);
      cur = c;
      continue;
    }

    const c: Callout = cur;
    const side = c.side;
    if (c.status === 'SETUP' || c.status === 'PREPARE') {
      if (c.status === 'PREPARE' && limitTouched(side, b, c.entry!, tt)) {
        c.fills.push({ time: b.time, side: 'entry', price: c.entry!, share: hc.starterShare, type: 'limit', reason: 'ENTRY TRIGGERED' });
        c.status = 'ACTIVE';
        c.filledAt = b.time;
        log(c, b, 'ENTRY TRIGGERED', c.entry!, `Starter (${Math.round(hc.starterShare * 100)}% of planned size) filled at ${fmt(c.entry!)}. Invalidation ${fmt(c.stop!)}.`);
        lastEventMins = b.mins;
        trackExcursion(c, b);
        if (stopHit(side, b, c.stop!)) exitAll(c, b, c.stop!, 'stop', 'STOPPED OUT', 'Filled and invalidated in the same minute.');
      } else if (c.status === 'PREPARE' && reached(side, b, c.targets[0])) {
        end(c, b, 'MISSED', `Ran to ${fmt(c.targets[0])} without a pullback into the zone. Not chased.`);
      } else if (b.mins > hc.entryEnd) {
        end(c, b, 'EXPIRED', `No fill by ${minsLabel(hc.entryEnd)}.`);
      } else if (fiveClose && s.vwap != null) {
        const atr5 = atrK(bars, b.time, 5) ?? s.atr ?? (b.high - b.low);
        const t15 = trendAt(bars, b.time, 15);
        const bz = bias(b.time);
        const lost = side === 'long' ? b.close < s.vwap - atr5 : b.close > s.vwap + atr5;
        if (lost || t15 === (side === 'long' ? 'bearish' : 'bullish') || against(side, bz)) {
          end(c, b, 'INVALIDATED', lost ? 'Lost VWAP by more than one 5-minute ATR.' : t15 !== 'range' && t15 !== (side === 'long' ? 'bullish' : 'bearish') ? '15-minute structure flipped.' : 'ES/NQ bias turned against the trade.');
        } else if (c.status === 'SETUP') {
          setZone(c, s, atr5, b.time);
          const dist = side === 'long' ? b.close - c.entry! : c.entry! - b.close;
          if (dist <= atr5) {
            c.status = 'PREPARE';
            c.preparedAt = b.time;
            c.expiresMins = hc.entryEnd;
            log(c, b, 'PREPARE ENTRY', c.entry!, `Pulling back toward the zone. Starter ${side === 'long' ? 'buy' : 'sell'} limit ${fmt(c.entry!)} (zone ${fmt(c.entryZone![0])}–${fmt(c.entryZone![1])}), invalidation ${fmt(c.stop!)}, potential exit ${fmt(c.targets[0])}.`);
            lastEventMins = b.mins;
          } else if (dist > 2 * atr5 && !c.extendedAtPrepare) {
            c.extendedAtPrepare = true;
            log(c, b, 'HOLD', b.close, `Extended ${(dist / atr5).toFixed(1)} ATR from the zone — don't chase; waiting for a pullback.`);
            lastEventMins = b.mins;
          }
        }
      }
    } else if (c.status === 'ACTIVE') {
      trackExcursion(c, b);
      const R = Math.abs(c.entry! - c.initialStop!);
      if (stopHit(side, b, c.stop!)) {
        exitAll(c, b, c.stop!, 'stop', c.stop === c.initialStop ? 'STOPPED OUT' : 'EXIT REMAINING POSITION', c.stop === c.initialStop ? `Invalidation ${fmt(c.stop!)} hit.` : `Trailing stop ${fmt(c.stop!)} hit.`);
      } else if (reached(side, b, c.targets[0])) {
        exitAll(c, b, c.targets[0], 'limit', 'TARGET HIT', `Potential exit ${fmt(c.targets[0])} reached.`);
      } else if (b.mins >= hc.finalExit) {
        exitAll(c, b, b.close, 'market', 'TIME EXIT', `Final exit time ${minsLabel(hc.finalExit)}.`);
      } else {
        for (const cp of hc.checkpoints) {
          if (done.has(cp) || b.mins < cp) continue;
          done.add(cp);
          checkpoint(c, cp, b, s, bars, bias, R);
          lastEventMins = b.mins;
          if (c.status !== 'ACTIVE') break;
        }
      }
    }
    if (c.status !== 'SETUP' && c.status !== 'PREPARE' && c.status !== 'ACTIVE') cur = null;
  }
  void lastEventMins;
  return out;

  /**
   * Starter zone at the pullback anchor: the 5-minute EMA(20) when price is
   * trending away from VWAP, else VWAP itself (whichever is nearer price).
   */
  function setZone(c: Callout, s: BarSignals, atr5: number, time: number) {
    const vwap = s.vwap!;
    const ema = emaLast(resampleMinutes(bars.filter((x) => x.time <= time), 5).map((x) => x.close), 20);
    const px = s.close;
    // Nearest of EMA / VWAP that is still on the right side of price.
    const anchor = ema == null ? vwap
      : c.side === 'long' ? (ema < px ? Math.max(vwap, ema) : vwap)
      : (ema > px ? Math.min(vwap, ema) : vwap);
    const w = hc.zoneAtr * atr5;
    const zone: [number, number] = c.side === 'long' ? [anchor, anchor + w] : [anchor - w, anchor];
    const entry = c.side === 'long' ? zone[1] : zone[0];
    const stop = c.side === 'long' ? anchor - atr5 : anchor + atr5;
    const R = Math.abs(entry - stop);
    const liq = liquidityTarget(c.side, entry, hc.minRR * R, 8 * R, [
      c.side === 'long' ? s.pmHigh : s.pmLow,
      c.side === 'long' ? levels.priorHigh : levels.priorLow,
      c.side === 'long' ? levels.postHigh : levels.postLow,
    ]);
    const tgt = liq ?? (c.side === 'long' ? entry + hc.minRR * R : entry - hc.minRR * R);
    c.entryZone = [r2(zone[0]), r2(zone[1])];
    c.entry = r2(entry);
    c.stop = c.initialStop = r2(stop);
    c.targets = [r2(tgt)];
  }

  function checkpoint(c: Callout, cp: number, b: EtBar, s: BarSignals, all: EtBar[], biasFn: BiasFn, R: number) {
    const side = c.side;
    const good = (x: number, ref: number) => (side === 'long' ? x >= ref : x <= ref);
    const bz = biasFn(b.time);
    const pnlR = (side === 'long' ? b.close - c.entry! : c.entry! - b.close) / (R || 1);
    const vwapOk = s.vwap == null || good(b.close, s.vwap);
    const reduce = (why: string) => {
      const rem = remainingShare(c);
      const cut = Math.round((rem / 2) * 1e6) / 1e6;
      c.fills.push({ time: b.time, side: 'exit', price: r2(b.close), share: cut, type: 'market', reason: 'REDUCE' });
      log(c, b, 'REDUCE', b.close, `${minsLabel(cp)} check: ${why} Closed half of the remaining position.`);
    };
    if (cp === hm(9)) {
      if (against(side, bz)) reduce(`ES/NQ bias turned ${bz}.`);
      else log(c, b, 'HOLD', b.close, `9:00 check: directional bias ${bz === 'unknown' ? 'unavailable' : `still ${bz}`}; ${pnlR >= 0 ? '+' : ''}${pnlR.toFixed(1)}R.`);
    } else if (cp === hm(9, 15)) {
      const rv = s.rvol;
      if (!vwapOk) reduce('price is on the wrong side of VWAP.');
      else log(c, b, 'HOLD', b.close, `9:15 check: momentum holding (${side === 'long' ? 'above' : 'below'} VWAP${rv != null ? `, relative volume ${rv.toFixed(1)}×` : ''}).`);
    } else if (cp === hm(9, 25)) {
      if (!vwapOk && pnlR < 0) exitAll(c, b, b.close, 'market', 'EXIT REMAINING POSITION', '9:25 decision: EXIT — under water and lost VWAP before the bell.');
      else if (pnlR >= 0 && vwapOk && !against(side, bz)) log(c, b, 'HOLD', b.close, `9:25 decision: HOLD into the open (${pnlR.toFixed(1)}R, bias ${bz}).`);
      else reduce('mixed signals before the bell — REDUCE.');
    } else if (cp === hm(9, 30)) {
      log(c, b, 'MONITOR', b.close, 'Opening bell: monitoring opening volatility; stop unchanged.');
    } else if (cp === hm(9, 35)) {
      const or = all.filter((x) => x.mins >= hm(9, 30) && x.mins < hm(9, 35));
      if (or.length) {
        const orLow = Math.min(...or.map((x) => x.low)), orHigh = Math.max(...or.map((x) => x.high));
        const broke = side === 'long' ? b.close < orLow : b.close > orHigh;
        if (broke) exitAll(c, b, b.close, 'market', 'EXIT REMAINING POSITION', `9:35 check: broke the opening range ${side === 'long' ? 'low' : 'high'} ${fmt(side === 'long' ? orLow : orHigh)}.`);
        else log(c, b, 'HOLD', b.close, `9:35 check: opening range ${fmt(orLow)}–${fmt(orHigh)}; holding.`);
      } else log(c, b, 'HOLD', b.close, '9:35 check: no opening-range bars yet.');
    } else if (cp === hm(9, 45)) {
      const mfeR = c.mfePrice == null ? 0 : (side === 'long' ? c.mfePrice - c.entry! : c.entry! - c.mfePrice) / (R || 1);
      if (mfeR >= 1) {
        const or = all.filter((x) => x.mins >= hm(9, 30) && x.mins < hm(9, 35));
        const orEdge = or.length ? (side === 'long' ? Math.min(...or.map((x) => x.low)) : Math.max(...or.map((x) => x.high))) : c.entry!;
        const trail = side === 'long' ? Math.max(c.stop!, c.entry!, orEdge) : Math.min(c.stop!, c.entry!, orEdge);
        c.stop = r2(trail);
        log(c, b, 'TRAIL STOP', trail, `9:45 check: +${mfeR.toFixed(1)}R seen; stop trailed to ${fmt(trail)}.`);
      } else log(c, b, 'HOLD', b.close, `9:45 check: targets unchanged (${fmt(c.targets[0])}).`);
    } else if (cp === hm(10)) {
      if (!vwapOk) exitAll(c, b, b.close, 'market', 'EXIT REMAINING POSITION', '10:00 check: lost VWAP — closing the rest.');
      else {
        const last15 = all.filter((x) => x.mins >= hm(9, 45) && x.mins <= b.mins);
        if (last15.length) {
          const edge = side === 'long' ? Math.min(...last15.map((x) => x.low)) : Math.max(...last15.map((x) => x.high));
          const trail = side === 'long' ? Math.max(c.stop!, edge) : Math.min(c.stop!, edge);
          c.stop = r2(trail);
        }
        log(c, b, 'HOLD', b.close, `10:00 check: remaining position held; stop ${fmt(c.stop!)} until ${minsLabel(hc.finalExit)}.`);
      }
    }
  }
}

const hm = (h: number, m = 0) => h * 60 + m;

/** Every event from both engines, newest last. */
export function feed(callouts: Callout[]): (CalloutEvent & { id: string; symbol: string; engine: Engine; side: Side })[] {
  return callouts
    .flatMap((c) => c.events.map((e) => ({ ...e, id: c.id, symbol: c.symbol, engine: c.engine, side: c.side })))
    .sort((a, b) => a.time - b.time);
}

export { resampleMinutes };
