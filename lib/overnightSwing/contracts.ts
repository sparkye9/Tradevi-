/**
 * Overnight swing contract engine. Every gate is explicit and every rejected
 * contract carries the reason it failed — filters are never relaxed silently.
 * When nothing passes the answer is NO_CONTRACT_MESSAGE.
 */
import type { OptionRow } from '../tradier';
import { bsPrice, yearsToExpiry } from './blackScholes';
import { daysBetween, roundToTick } from './hours';
import { etDaytimeMs } from '../marketData/session';

export const NO_CONTRACT_MESSAGE = 'NO QUALIFYING CONTRACT — PRESERVE CAPITAL.';
export const BUDGETS = [10, 20, 30, 35, 40, 50, 75, 100] as const;
export const DEFAULT_BUDGET = 50;
/**
 * Robinhood charges no commission; regulatory/exchange fees (ORF, OCC, and
 * FINRA TAF on sells) are a few cents per contract. Estimated conservatively.
 */
export const FEE_PER_CONTRACT_PER_SIDE = 0.05;

export interface ContractRules {
  minDte: number;
  maxDte: number;
  minDelta: number;
  maxDelta: number;
  preferDelta: [number, number];
  minVolume: number;
  minOpenInterest: number;
  preferSpread: number;
  maxSpread: number;
  maxSpreadPctOfAsk: number;
  /** Max age (s) of the bid and ask timestamps. */
  maxQuoteAgeSec: number;
}
export const DEFAULT_RULES: Readonly<ContractRules> = Object.freeze({
  minDte: 1,
  maxDte: 14,
  minDelta: 0.2,
  maxDelta: 0.8,
  preferDelta: [0.25, 0.6] as [number, number],
  minVolume: 50,
  minOpenInterest: 100,
  preferSpread: 0.03,
  maxSpread: 0.05,
  maxSpreadPctOfAsk: 0.2,
  maxQuoteAgeSec: 180,
});

export interface ContractCandidate {
  /** OCC option symbol (e.g. SPY261218C00700000). */
  contract: string;
  underlying: string;
  type: 'call' | 'put';
  strike: number;
  expiration: string;
  dte: number;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  bidTime: string;
  askTime: string;
  quoteAgeSec: number;
  delta: number;
  gamma: number | null;
  theta: number | null;
  iv: number | null;
  volume: number;
  openInterest: number;
  /** Recommended limit: mid nudged a quarter-spread toward the ask, rounded to the nearest valid tick, within bid–ask. */
  limit: number;
  /** Worst-case cost to open 1 contract (ask × 100 + fee). Used for the budget gate. */
  costAtAsk: number;
  /** Cost at the recommended limit (limit × 100 + fee). */
  costAtLimit: number;
  /** Max possible loss: premium paid at the limit plus round-trip fees. */
  maxLoss: number;
  /** Underlying move (in $) needed overnight to cover half the spread plus one day of theta at this delta. */
  requiredMove: number | null;
  /** Greeks/expiration sub-score 0–10 and liquidity sub-score 0–20. */
  greeksScore: number;
  liquidityScore: number;
  notes: string[];
}

export interface Rejection {
  contract: string;
  reason: string;
}

export interface ContractSelection {
  best: ContractCandidate | null;
  /** Other qualifying contracts, best first (max 4). */
  alternatives: ContractCandidate[];
  rejectionCounts: Record<string, number>;
  /** A few concrete examples per reason (contract → reason). */
  rejectionExamples: Rejection[];
  message: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Evaluate one row; returns the candidate or the first gate it fails. */
export function evaluateContract(
  o: OptionRow,
  side: 'call' | 'put',
  ctx: { underlying: string; today: string; exitDate: string; now: Date; budget: number; spot: number; rules?: Partial<ContractRules> },
): ContractCandidate | { reject: string } {
  const r = { ...DEFAULT_RULES, ...ctx.rules };
  if (o.option_type !== side) return { reject: 'wrong side' };
  const dte = daysBetween(ctx.today, o.expiration_date);
  if (o.expiration_date <= ctx.today) return { reject: 'same-day or past expiration' };
  if (o.expiration_date <= ctx.exitDate) return { reject: 'expires on/before the planned exit day' };
  if (dte < r.minDte || dte > r.maxDte) return { reject: `outside ${r.minDte}–${r.maxDte} DTE` };
  const bid = o.bid, ask = o.ask;
  if (!(typeof bid === 'number' && Number.isFinite(bid) && typeof ask === 'number' && Number.isFinite(ask))) return { reject: 'missing bid/ask' };
  if (!(bid > 0)) return { reject: 'no bid (one-sided market)' };
  if (ask < bid) return { reject: 'crossed market' };
  const bt = o.bid_date, at = o.ask_date;
  if (!(typeof bt === 'number' && Number.isFinite(bt) && bt > 0 && typeof at === 'number' && Number.isFinite(at) && at > 0)) return { reject: 'missing quote timestamp' };
  if (Math.max(bt, at) > ctx.now.getTime() + 5000) return { reject: 'future quote timestamp' };
  const age = (ctx.now.getTime() - Math.min(bt, at)) / 1000;
  if (age > r.maxQuoteAgeSec) return { reject: `stale quote (> ${r.maxQuoteAgeSec}s)` };
  const delta = o.greeks?.delta;
  if (typeof delta !== 'number' || !Number.isFinite(delta) || (side === 'call' ? delta <= 0 : delta >= 0)) return { reject: 'missing delta' };
  const ad = Math.abs(delta);
  if (ad < r.minDelta) return { reject: `|delta| < ${r.minDelta}` };
  if (ad > r.maxDelta) return { reject: `|delta| > ${r.maxDelta}` };
  if (typeof o.volume !== 'number' || !Number.isFinite(o.volume)) return { reject: 'missing volume' };
  if (typeof o.open_interest !== 'number' || !Number.isFinite(o.open_interest)) return { reject: 'missing open interest' };
  if (o.volume < r.minVolume) return { reject: `volume < ${r.minVolume}` };
  if (o.open_interest < r.minOpenInterest) return { reject: `open interest < ${r.minOpenInterest}` };
  const spread = round2(ask - bid);
  if (spread > r.maxSpread) return { reject: `spread > $${r.maxSpread.toFixed(2)}` };
  if (spread > ask * r.maxSpreadPctOfAsk) return { reject: `spread > ${Math.round(r.maxSpreadPctOfAsk * 100)}% of ask` };
  const costAtAsk = round2(ask * 100 + FEE_PER_CONTRACT_PER_SIDE);
  if (costAtAsk > ctx.budget) return { reject: 'over budget at the ask' };

  const mid = round2((bid + ask) / 2);
  const limit = roundToTick(ctx.underlying, mid + spread / 4, ask, bid);
  const theta = o.greeks?.theta ?? null;
  const iv = o.greeks?.mid_iv ?? null;
  const requiredMove = ad > 0 ? round2((spread / 2 + Math.abs(theta ?? 0)) / ad) : null;
  const notes: string[] = [];
  // Liquidity 0–20: spread 0–8, volume 0–6, OI 0–6.
  const spreadPts = spread <= 0.01 ? 8 : spread <= r.preferSpread ? 6 : 3;
  const volPts = o.volume >= 1000 ? 6 : o.volume >= 300 ? 4 : 2;
  const oiPts = o.open_interest >= 2000 ? 6 : o.open_interest >= 500 ? 4 : 2;
  if (spread > r.preferSpread) notes.push(`spread $${spread.toFixed(2)} is above the preferred $${r.preferSpread.toFixed(2)}`);
  // Greeks/expiration 0–10: delta band 0–4, DTE 0–3, overnight theta as % of premium 0–3.
  const inBand = ad >= r.preferDelta[0] && ad <= r.preferDelta[1];
  if (!inBand) notes.push(`delta ${ad.toFixed(2)} is outside the preferred ${r.preferDelta[0]}–${r.preferDelta[1]}`);
  const dtePts = dte >= 2 && dte <= 7 ? 3 : dte <= 10 ? 2 : 1;
  const thetaPct = theta !== null && mid > 0 ? Math.abs(theta) / mid : null;
  const thetaPts = thetaPct === null ? 0 : thetaPct <= 0.05 ? 3 : thetaPct <= 0.1 ? 2 : thetaPct <= 0.2 ? 1 : 0;
  if (thetaPct !== null && thetaPct > 0.1) notes.push(`theta costs ~${Math.round(thetaPct * 100)}% of the premium per day`);
  if (thetaPct === null) notes.push('theta not reported');
  return {
    contract: o.symbol,
    underlying: ctx.underlying,
    type: side,
    strike: o.strike,
    expiration: o.expiration_date,
    dte,
    bid,
    ask,
    mid,
    spread,
    bidTime: new Date(bt).toISOString(),
    askTime: new Date(at).toISOString(),
    quoteAgeSec: Math.max(0, Math.round(age)),
    delta,
    gamma: o.greeks?.gamma ?? null,
    theta,
    iv,
    volume: o.volume,
    openInterest: o.open_interest,
    limit,
    costAtAsk,
    costAtLimit: round2(limit * 100 + FEE_PER_CONTRACT_PER_SIDE),
    maxLoss: round2(limit * 100 + 2 * FEE_PER_CONTRACT_PER_SIDE),
    requiredMove,
    greeksScore: (inBand ? 4 : 2) + dtePts + thetaPts,
    liquidityScore: spreadPts + volPts + oiPts,
    notes,
  };
}

export function selectContract(
  rows: OptionRow[],
  side: 'call' | 'put',
  ctx: Parameters<typeof evaluateContract>[2],
): ContractSelection {
  const ok: ContractCandidate[] = [];
  const counts: Record<string, number> = {};
  const examples: Rejection[] = [];
  for (const o of rows) {
    if (o.option_type !== side) continue;
    const e = evaluateContract(o, side, ctx);
    if ('reject' in e) {
      counts[e.reject] = (counts[e.reject] ?? 0) + 1;
      if (examples.filter((x) => x.reason === e.reject).length < 2) examples.push({ contract: o.symbol, reason: e.reject });
    } else ok.push(e);
  }
  // Best: highest combined liquidity + greeks score, then delta closest to 0.40, then cheaper.
  ok.sort(
    (a, b) =>
      b.liquidityScore + b.greeksScore - (a.liquidityScore + a.greeksScore) ||
      Math.abs(Math.abs(a.delta) - 0.4) - Math.abs(Math.abs(b.delta) - 0.4) ||
      a.costAtLimit - b.costAtLimit,
  );
  return {
    best: ok[0] ?? null,
    alternatives: ok.slice(1, 5),
    rejectionCounts: counts,
    rejectionExamples: examples.slice(0, 12),
    message: ok.length ? `${ok.length} contract(s) passed every gate.` : NO_CONTRACT_MESSAGE,
  };
}

export interface Scenario {
  name: 'bear' | 'neutral' | 'bull';
  underlyingMovePct: number;
  underlyingAt: number;
  /** Theoretical exit value per share (Black-Scholes at the exit time, IV unchanged, less half the entry spread). */
  optionValue: number;
  pnl: number;
  pnlPct: number;
}

/**
 * THEORETICAL bear / neutral / bull outcomes at the planned exit (exitDate
 * 9:45 ET), using the contract's IV and a one-standard-deviation
 * implied move over the holding time, applied as a CHANGE to today's market
 * mid. Exit value is reduced by half the current spread (you sell at the
 * bid). Not a forecast, not a promise.
 */
export function scenarios(c: ContractCandidate, spot: number, now: Date, exitDate: string): Scenario[] | null {
  if (!c.iv || !(c.iv > 0) || !(spot > 0)) return null;
  const exitAt = new Date(etDaytimeMs(exitDate, 9 * 60 + 45));
  if (!Number.isFinite(exitAt.getTime()) || exitAt <= now) return null;
  const holdYears = Math.max(1 / (365 * 24), (exitAt.getTime() - now.getTime()) / (365 * 86_400_000));
  const sigmaMove = c.iv * Math.sqrt(holdYears);
  const tExit = yearsToExpiry(exitAt, c.expiration);
  const paid = c.costAtLimit;
  const theoNow = bsPrice(c.type, spot, c.strike, yearsToExpiry(now, c.expiration), c.iv);
  const mk = (name: Scenario['name'], k: number): Scenario => {
    const move = name === 'neutral' ? 0 : k * sigmaMove * (name === 'bull' ? 1 : -1);
    const at = spot * (1 + move);
    // Anchored to the market: today's mid plus the model's CHANGE in value, so a
    // model-vs-market pricing gap never shows up as profit.
    const theo = bsPrice(c.type, at, c.strike, tExit, c.iv!);
    const value = Math.max(0, c.mid + (theo - theoNow) - c.spread / 2);
    const pnl = round2(value * 100 - FEE_PER_CONTRACT_PER_SIDE - paid);
    return { name, underlyingMovePct: round2(move * 100), underlyingAt: round2(at), optionValue: round2(value), pnl, pnlPct: round2((pnl / paid) * 100) };
  };
  // bull/bear are the underlying's direction; for a put the "bear" case is the favourable one.
  return [mk('bear', 1), mk('neutral', 0), mk('bull', 1)];
}

