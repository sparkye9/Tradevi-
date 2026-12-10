/**
 * Overnight swing — underlying setup analysis, market classification and the
 * provisional setup score. Inputs are real provider bars; nothing is
 * defaulted to a bias. Observations (measured) are kept apart from
 * inferences (interpretations).
 *
 * The score is a RANKING of setup quality against the rules below — it is
 * NOT a probability of profit and has not been calibrated.
 */
export interface Bar {
  time: number; // epoch seconds (bar start)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
export interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const SCORE_WEIGHTS = { structure: 25, momentum: 20, liquidity: 20, drivers: 15, greeks: 10, rewardRisk: 10 } as const;
export const SCORE_BANDS = { strong: 80, watch: 65 } as const;
export type Band = 'STRONG' | 'WATCH' | 'NO TRADE';
export const band = (score: number): Band => (score >= SCORE_BANDS.strong ? 'STRONG' : score >= SCORE_BANDS.watch ? 'WATCH' : 'NO TRADE');

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? ((a - b) / b) * 100 : 0);

export function vwap(bars: Bar[]): number | null {
  let pv = 0, v = 0;
  for (const b of bars) {
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    v += b.volume;
  }
  return v > 0 ? pv / v : null;
}

export type Regime = 'CONTINUATION_UP' | 'CONTINUATION_DOWN' | 'REVERSAL_UP' | 'REVERSAL_DOWN' | 'CONSOLIDATION' | 'CONFLICTING' | 'UNKNOWN';

export interface IndexRead {
  symbol: string;
  dayChangePct: number;
  lastHourPct: number;
  closingRangePos: number;
  aboveVwap: boolean;
  regime: Regime;
}

/** Classify one index from today's regular-session bars and the prior close. */
export function classifyIndex(symbol: string, bars: Bar[], prevClose: number | null): IndexRead | null {
  if (bars.length < 6 || !(prevClose && prevClose > 0)) return null;
  const last = bars[bars.length - 1].close;
  const hi = Math.max(...bars.map((b) => b.high)), lo = Math.min(...bars.map((b) => b.low));
  const cutoff = bars[bars.length - 1].time - 3600;
  const hourAgo = bars.find((b) => b.time >= cutoff)?.open ?? bars[0].open;
  const day = pct(last, prevClose), hour = pct(last, hourAgo);
  const crp = hi > lo ? (last - lo) / (hi - lo) : 0.5;
  const vw = vwap(bars);
  let regime: Regime;
  if (Math.abs(day) < 0.25 && Math.abs(hour) < 0.1) regime = 'CONSOLIDATION';
  else if (Math.sign(hour) !== Math.sign(day) && Math.abs(hour) >= 0.15 && Math.abs(hour) >= 0.3 * Math.abs(day)) regime = hour > 0 ? 'REVERSAL_UP' : 'REVERSAL_DOWN';
  else if (day > 0 && hour >= 0 && crp >= 0.6) regime = 'CONTINUATION_UP';
  else if (day < 0 && hour <= 0 && crp <= 0.4) regime = 'CONTINUATION_DOWN';
  else regime = 'CONSOLIDATION';
  return { symbol, dayChangePct: r2(day), lastHourPct: r2(hour), closingRangePos: r2(crp), aboveVwap: vw !== null && last > vw, regime };
}

export type Bias = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFLICTING' | 'UNKNOWN';
export interface MarketRead {
  bias: Bias;
  regime: Regime;
  indices: IndexRead[];
  breadth: { up: number; down: number; total: number } | null;
  vix: { last: number; changePct: number | null } | null;
  notes: string[];
}

const dirOf = (r: Regime): 1 | -1 | 0 => (r === 'CONTINUATION_UP' || r === 'REVERSAL_UP' ? 1 : r === 'CONTINUATION_DOWN' || r === 'REVERSAL_DOWN' ? -1 : 0);

/** Combine index reads, breadth and VIX. Disagreement yields CONFLICTING — never a forced bias. */
export function marketRead(indices: IndexRead[], breadth: MarketRead['breadth'], vix: MarketRead['vix']): MarketRead {
  const notes: string[] = [];
  if (!indices.length) return { bias: 'UNKNOWN', regime: 'UNKNOWN', indices, breadth, vix, notes: ['Index data unavailable — no market read.'] };
  const dirs = indices.map((i) => dirOf(i.regime));
  const ups = dirs.filter((d) => d > 0).length, downs = dirs.filter((d) => d < 0).length;
  let bias: Bias;
  let regime: Regime;
  if (ups && downs) {
    bias = 'CONFLICTING';
    regime = 'CONFLICTING';
    notes.push('Indices disagree on direction into the close.');
  } else if (ups >= Math.ceil(indices.length / 2)) {
    bias = 'BULLISH';
    regime = indices.some((i) => i.regime === 'REVERSAL_UP') ? 'REVERSAL_UP' : 'CONTINUATION_UP';
  } else if (downs >= Math.ceil(indices.length / 2)) {
    bias = 'BEARISH';
    regime = indices.some((i) => i.regime === 'REVERSAL_DOWN') ? 'REVERSAL_DOWN' : 'CONTINUATION_DOWN';
  } else {
    bias = 'NEUTRAL';
    regime = 'CONSOLIDATION';
  }
  if (breadth && breadth.total >= 4) {
    const share = breadth.up / breadth.total;
    notes.push(`Watchlist breadth: ${breadth.up} up / ${breadth.down} down.`);
    if ((bias === 'BULLISH' && share < 0.4) || (bias === 'BEARISH' && share > 0.6)) {
      notes.push('Breadth disagrees with the index read — treated as conflicting.');
      bias = 'CONFLICTING';
    }
  }
  if (vix && vix.changePct !== null) {
    notes.push(`VIX ${vix.last.toFixed(2)} (${vix.changePct >= 0 ? '+' : ''}${vix.changePct.toFixed(1)}%).`);
    if (bias === 'BULLISH' && vix.changePct > 5) notes.push('VIX rising sharply against a bullish read — lower confidence.');
    if (bias === 'BEARISH' && vix.changePct < -5) notes.push('VIX falling sharply against a bearish read — lower confidence.');
  }
  return { bias, regime, indices, breadth, vix, notes };
}

export interface DriverRead {
  name: string;
  /** % change over the last hour (or the session when that is all that exists). */
  changePct: number | null;
  source: string;
  /** -1 when the instrument moves opposite its driver (e.g. SOXS vs NQ). */
  sign: 1 | -1;
}

export interface SetupInput {
  symbol: string;
  bars: Bar[]; // today's regular-session bars (5-minute)
  daily: DailyBar[]; // completed daily bars BEFORE today, oldest first
  spyBars?: Bar[];
  driver: DriverRead | null;
  market: MarketRead;
  /** High-impact events between now and the end of the exit window. */
  eventsBeforeExit: string[];
}

export interface SetupAnalysis {
  symbol: string;
  price: number;
  direction: 'call' | 'put' | null;
  levels: { vwap: number | null; sessionHigh: number; sessionLow: number; priorHigh: number | null; priorLow: number | null; priorClose: number | null };
  metrics: {
    dayChangePct: number | null;
    last30Pct: number;
    closingRangePos: number;
    rvol: number | null;
    rangeExpansion: number | null;
    rsVsSpyPct: number | null;
    avgAbsGapPct: number | null;
    gapUpRate: number | null;
  };
  scores: { structure: number; momentum: number; drivers: number; rewardRisk: number };
  /** Score without the contract components (max 70). */
  preContractScore: number;
  entryTrigger: string | null;
  entryLevel: number | null;
  invalidation: number | null;
  target: number | null;
  targetBasis: string | null;
  observed: string[];
  inferred: string[];
  reasons: string[];
  noTradeReason: string | null;
  driverAlignment: 'ALIGNED' | 'OPPOSED' | 'FLAT' | 'UNAVAILABLE';
}

interface SideScore {
  structure: number;
  momentum: number;
  observed: string[];
  inferred: string[];
}

function sideScore(dir: 1 | -1, bars: Bar[], ctx: { vw: number | null; hi: number; lo: number; pH: number | null; pL: number | null; last30: number; crp: number; rangeX: number | null; volX: number | null; rs: number | null }): SideScore {
  const price = bars[bars.length - 1].close;
  const observed: string[] = [];
  const inferred: string[] = [];
  let s = 0, m = 0;
  const up = dir === 1;
  if (ctx.vw !== null && (up ? price > ctx.vw : price < ctx.vw)) {
    s += 6;
    observed.push(`Price ${up ? 'above' : 'below'} session VWAP ${ctx.vw.toFixed(2)}.`);
  }
  if (up ? ctx.crp >= 0.7 : ctx.crp <= 0.3) {
    s += 5;
    observed.push(`Closing in the ${up ? 'top' : 'bottom'} ${up ? Math.round((1 - ctx.crp) * 100) : Math.round(ctx.crp * 100)}% of the day's range.`);
  }
  // Break of structure: through the prior-day extreme.
  const lvl = up ? ctx.pH : ctx.pL;
  if (lvl !== null && (up ? price > lvl : price < lvl)) {
    s += 6;
    observed.push(`Trading ${up ? 'above prior-day high' : 'below prior-day low'} ${lvl.toFixed(2)} (break of structure).`);
    // Breakout/retest: last 30 minutes came back within 0.15% of the level and held.
    const recent = bars.slice(-6);
    const touch = up ? Math.min(...recent.map((b) => b.low)) : Math.max(...recent.map((b) => b.high));
    if (Math.abs(touch - lvl) / lvl <= 0.0015) {
      s += 4;
      observed.push('Retested the broken level in the last 30 minutes and held.');
    }
  }
  // Failed breakout the other way supports this side.
  const opp = up ? ctx.pL : ctx.pH;
  if (opp !== null && (up ? ctx.lo < opp && price > opp : ctx.hi > opp && price < opp)) {
    s += 6;
    observed.push(`Swept ${up ? 'below prior-day low' : 'above prior-day high'} ${opp.toFixed(2)} and closed back ${up ? 'above' : 'below'} it.`);
    inferred.push(`Failed ${up ? 'breakdown' : 'breakout'} — trapped ${up ? 'sellers' : 'buyers'} may fuel a move ${up ? 'up' : 'down'} (inference).`);
  }
  // Change of character: day moved one way, last hour reclaimed VWAP the other way.
  const hourBars = bars.slice(-12);
  if (ctx.vw !== null && hourBars.length >= 6) {
    const startedOpp = up ? hourBars[0].open < ctx.vw : hourBars[0].open > ctx.vw;
    const endsWith = up ? price > ctx.vw : price < ctx.vw;
    if (startedOpp && endsWith) {
      s += 4;
      observed.push(`Reclaimed VWAP ${up ? 'from below' : 'from above'} in the last hour (change of character).`);
    }
  }
  // Momentum
  const mv = dir * ctx.last30;
  if (mv >= 0.3) m += 8;
  else if (mv >= 0.15) m += 5;
  else if (mv > 0) m += 2;
  if (mv > 0) observed.push(`Last 30 min ${ctx.last30 >= 0 ? '+' : ''}${ctx.last30.toFixed(2)}%.`);
  if (ctx.rangeX !== null && ctx.rangeX >= 1.3 && mv > 0) {
    m += 4;
    observed.push(`Closing range expansion ${ctx.rangeX.toFixed(1)}× the session's average 30-min range.`);
  }
  if (ctx.volX !== null && ctx.volX >= 1.3 && mv > 0) {
    m += 4;
    observed.push(`Last-30-min volume ${ctx.volX.toFixed(1)}× the session's 30-min average.`);
    inferred.push('Rising closing volume suggests participation; volume alone does not show whether positions are being opened or closed.');
  }
  if (ctx.rs !== null && dir * ctx.rs >= 0.3) {
    m += 4;
    observed.push(`Relative ${up ? 'strength' : 'weakness'} vs SPY: ${ctx.rs >= 0 ? '+' : ''}${ctx.rs.toFixed(2)}% on the day.`);
  }
  return { structure: Math.min(25, s), momentum: Math.min(20, m), observed, inferred };
}

export function analyzeSetup(inp: SetupInput): SetupAnalysis {
  const { bars, daily } = inp;
  const empty = (why: string): SetupAnalysis => ({
    symbol: inp.symbol,
    price: bars.length ? bars[bars.length - 1].close : NaN,
    direction: null,
    levels: { vwap: null, sessionHigh: NaN, sessionLow: NaN, priorHigh: null, priorLow: null, priorClose: null },
    metrics: { dayChangePct: null, last30Pct: 0, closingRangePos: 0.5, rvol: null, rangeExpansion: null, rsVsSpyPct: null, avgAbsGapPct: null, gapUpRate: null },
    scores: { structure: 0, momentum: 0, drivers: 0, rewardRisk: 0 },
    preContractScore: 0,
    entryTrigger: null,
    entryLevel: null,
    invalidation: null,
    target: null,
    targetBasis: null,
    observed: [],
    inferred: [],
    reasons: [],
    noTradeReason: why,
    driverAlignment: 'UNAVAILABLE',
  });
  if (bars.length < 12) return empty('Not enough of today\'s regular-session bars (need ≥ 1 hour of 5-minute bars).');
  const price = bars[bars.length - 1].close;
  const hi = Math.max(...bars.map((b) => b.high)), lo = Math.min(...bars.map((b) => b.low));
  const vw = vwap(bars);
  const prior = daily.length ? daily[daily.length - 1] : null;
  const pH = prior?.high ?? null, pL = prior?.low ?? null, pC = prior?.close ?? null;
  const last6 = bars.slice(-6);
  const last30 = pct(price, last6[0].open);
  const crp = hi > lo ? (price - lo) / (hi - lo) : 0.5;
  // 30-minute blocks for range / volume expansion.
  const blocks: Bar[][] = [];
  for (let i = 0; i + 6 <= bars.length; i += 6) blocks.push(bars.slice(i, i + 6));
  const rng = (bs: Bar[]) => Math.max(...bs.map((b) => b.high)) - Math.min(...bs.map((b) => b.low));
  const vol = (bs: Bar[]) => bs.reduce((a, b) => a + b.volume, 0);
  const prev = blocks.slice(0, -1);
  const avgR = prev.length ? prev.reduce((a, b) => a + rng(b), 0) / prev.length : 0;
  const avgV = prev.length ? prev.reduce((a, b) => a + vol(b), 0) / prev.length : 0;
  const rangeX = avgR > 0 ? rng(last6) / avgR : null;
  const volX = avgV > 0 ? vol(last6) / avgV : null;
  // RVOL: today's volume so far vs the 20-day average daily volume scaled by the fraction of the session elapsed.
  const avgDaily = daily.length >= 5 ? daily.slice(-20).reduce((a, d) => a + d.volume, 0) / Math.min(20, daily.length) : null;
  const elapsed = Math.min(1, (bars.length * 5) / 390);
  const rvol = avgDaily && avgDaily > 0 ? r2(vol(bars) / (avgDaily * elapsed)) : null;
  const dayChg = pC ? pct(price, pC) : null;
  let rs: number | null = null;
  if (inp.spyBars && inp.spyBars.length && inp.symbol !== 'SPY') {
    const sOpen = inp.spyBars[0].open, sLast = inp.spyBars[inp.spyBars.length - 1].close;
    rs = r2(pct(price, bars[0].open) - pct(sLast, sOpen));
  }
  // Historical overnight behaviour: prior close → next open over the last 20 sessions.
  const gaps: number[] = [];
  for (let i = Math.max(1, daily.length - 20); i < daily.length; i++) gaps.push(pct(daily[i].open, daily[i - 1].close));
  const avgAbsGap = gaps.length >= 5 ? r2(gaps.reduce((a, g) => a + Math.abs(g), 0) / gaps.length) : null;
  const gapUpRate = gaps.length >= 5 ? r2(gaps.filter((g) => g > 0).length / gaps.length) : null;

  const ctx = { vw, hi, lo, pH, pL, last30, crp, rangeX, volX, rs };
  const bull = sideScore(1, bars, ctx), bear = sideScore(-1, bars, ctx);
  const bullT = bull.structure + bull.momentum, bearT = bear.structure + bear.momentum;
  const base: SetupAnalysis = {
    ...empty(''),
    price: r2(price),
    levels: { vwap: vw !== null ? r2(vw) : null, sessionHigh: r2(hi), sessionLow: r2(lo), priorHigh: pH, priorLow: pL, priorClose: pC },
    metrics: { dayChangePct: dayChg !== null ? r2(dayChg) : null, last30Pct: r2(last30), closingRangePos: r2(crp), rvol, rangeExpansion: rangeX !== null ? r2(rangeX) : null, rsVsSpyPct: rs, avgAbsGapPct: avgAbsGap, gapUpRate },
    noTradeReason: null,
  };
  const best = bullT >= bearT ? 1 : -1;
  const win = best === 1 ? bull : bear, lose = best === 1 ? bear : bull;
  const winT = win.structure + win.momentum, loseT = lose.structure + lose.momentum;
  if (winT < 20) return { ...base, observed: win.observed, noTradeReason: `No clear structure into the close (best side scores ${winT}/45 on structure + momentum; need ≥ 20).` };
  if (winT - loseT < 8) return { ...base, observed: [...bull.observed, ...bear.observed], noTradeReason: `Conflicting structure: calls ${bullT}/45 vs puts ${bearT}/45.` };
  const side: 'call' | 'put' = best === 1 ? 'call' : 'put';
  const reasons: string[] = [];

  // Drivers / catalysts (0–15)
  let drivers = 0;
  let align: SetupAnalysis['driverAlignment'] = 'UNAVAILABLE';
  const d = inp.driver;
  if (d && d.changePct !== null) {
    const eff = d.changePct * d.sign * best;
    if (Math.abs(d.changePct) < 0.05) {
      align = 'FLAT';
      drivers += 3;
    } else if (eff > 0) {
      align = 'ALIGNED';
      drivers += 8;
      reasons.push(`${d.name} ${d.changePct >= 0 ? '+' : ''}${d.changePct.toFixed(2)}% (last hour) agrees.`);
    } else {
      align = 'OPPOSED';
      reasons.push(`${d.name} ${d.changePct >= 0 ? '+' : ''}${d.changePct.toFixed(2)}% (last hour) disagrees — lower confidence.`);
    }
  } else drivers += 2;
  const mDir = inp.market.bias === 'BULLISH' ? 1 : inp.market.bias === 'BEARISH' ? -1 : 0;
  if (mDir === best) drivers += 4;
  else if (mDir === -best) reasons.push(`Setup runs against the ${inp.market.bias.toLowerCase()} market read.`);
  else drivers += 1;
  if (gapUpRate !== null && (best === 1 ? gapUpRate >= 0.6 : gapUpRate <= 0.4)) {
    drivers += 3;
    win.observed.push(`Opened ${best === 1 ? 'higher' : 'lower'} than the prior close in ${Math.round((best === 1 ? gapUpRate : 1 - gapUpRate) * 100)}% of the last ${gaps.length} sessions.`);
  }
  if (inp.eventsBeforeExit.length) {
    drivers = Math.max(0, drivers - 3);
    reasons.push(`Scheduled high-impact event(s) before the exit: ${inp.eventsBeforeExit.join('; ')}.`);
  }
  drivers = Math.min(15, drivers);

  // Levels: entry trigger, invalidation, target, reward:risk (0–10)
  // Invalidation: the last-30-minute extreme, but never closer than one average overnight gap
  // (min 0.3%) — a tighter level is routinely crossed by normal overnight noise.
  const structural = best === 1 ? Math.min(...last6.map((b) => b.low)) : Math.max(...last6.map((b) => b.high));
  const minDist = (price * Math.max(avgAbsGap ?? 0, 0.3)) / 100;
  const widened = Math.abs(price - structural) < minDist;
  const invalidation = r2(widened ? price - best * minDist : structural);
  if (widened) reasons.push(`Invalidation set one average overnight gap (${Math.max(avgAbsGap ?? 0, 0.3)}%) away — the last-30-minute ${best === 1 ? 'low' : 'high'} ${r2(structural)} is inside normal overnight noise.`);
  const entryLevel = vw !== null && (best === 1 ? vw < price : vw > price) && Math.abs(price - vw) / price < 0.01 ? r2(vw) : r2(best === 1 ? Math.max(invalidation, price * 0.999) : Math.min(invalidation, price * 1.001));
  const above = [pH, hi].filter((x): x is number => x !== null && x > price * 1.0005);
  const below = [pL, lo].filter((x): x is number => x !== null && x < price * 0.9995);
  let target: number | null = best === 1 ? (above.length ? Math.min(...above) : null) : below.length ? Math.max(...below) : null;
  let targetBasis = target !== null ? (target === pH || target === pL ? 'prior-day extreme' : 'session extreme') : null;
  if (target === null && avgAbsGap !== null) {
    const g = Math.max(avgAbsGap, 0.3);
    target = r2(price * (1 + (best * g * 1.5) / 100));
    targetBasis = `projected: 1.5× the 20-day average overnight gap (${g}%) — no ${best === 1 ? 'overhead' : 'lower'} level`;
  }
  const risk = Math.abs(price - invalidation);
  const reward = target !== null ? Math.abs(target - price) : 0;
  const rr = risk > 0 ? reward / risk : 0;
  const rewardRisk = rr >= 2 ? 10 : rr >= 1.5 ? 7 : rr >= 1 ? 4 : 0;
  if (rr < 1) reasons.push(`Reward:risk to the ${targetBasis ?? 'target'} is ${rr.toFixed(2)} — weak.`);

  const preContractScore = win.structure + win.momentum + drivers + rewardRisk;
  return {
    ...base,
    direction: side,
    scores: { structure: win.structure, momentum: win.momentum, drivers, rewardRisk },
    preContractScore,
    entryTrigger:
      best === 1
        ? `Enter only while ${inp.symbol} holds above ${entryLevel.toFixed(2)} at the time of entry.`
        : `Enter only while ${inp.symbol} holds below ${entryLevel.toFixed(2)} at the time of entry.`,
    entryLevel,
    invalidation,
    target: target !== null ? r2(target) : null,
    targetBasis,
    observed: win.observed,
    inferred: win.inferred,
    reasons,
    driverAlignment: align,
  };
}
