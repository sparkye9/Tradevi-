/**
 * Paper results for completed callouts, with realistic costs.
 *
 *  - Limit entries fill at the limit plus half the assumed spread (a resting
 *    limit only fills when price trades through it — the engine enforces that).
 *  - Stop and market exits lose slippage plus half the spread.
 *  - Limit exits (targets) lose half the spread.
 *  - Size is risk-based: shares = floor(balance × risk% / risk per share),
 *    capped by what the cash balance can buy. Hold-into-open uses only its
 *    starter share of that.
 *
 * Results are per share (R and $) and for the sized position. Hypothetical.
 */
import type { RiskConfig } from './config';
import type { Callout } from './engine';

export interface PaperResult {
  id: string;
  symbol: string;
  engine: Callout['engine'];
  side: Callout['side'];
  day: string;
  status: Callout['status'];
  filled: boolean;
  expectedEntry: number | null;
  actualEntry: number | null;
  /** actual − expected, in the costly direction (positive = worse). */
  entrySlip: number | null;
  riskPerShare: number | null;
  /** Net result in R for the filled share of the plan. */
  netR: number | null;
  netPerShare: number | null;
  shares: number;
  netUsd: number | null;
  mfeR: number | null;
  maeR: number | null;
  /** Prepare alert arrived before the entry and price was not already extended. */
  early: boolean | null;
  leadMinutes: number | null;
  falseSignal: boolean;
  missed: boolean;
  note: string;
}

export function paperResult(c: Callout, risk: RiskConfig): PaperResult {
  const sign = c.side === 'long' ? 1 : -1;
  const entries = c.fills.filter((f) => f.side === 'entry');
  const exits = c.fills.filter((f) => f.side === 'exit');
  const filled = entries.length > 0;
  const R = c.entry != null && c.initialStop != null ? Math.abs(c.entry - c.initialStop) : null;
  const base: PaperResult = {
    id: c.id, symbol: c.symbol, engine: c.engine, side: c.side, day: c.day, status: c.status, filled,
    expectedEntry: c.entry, actualEntry: null, entrySlip: null, riskPerShare: R, netR: null, netPerShare: null,
    shares: 0, netUsd: null, mfeR: null, maeR: null, early: null, leadMinutes: null,
    falseSignal: c.status === 'INVALIDATED' && c.preparedAt != null,
    missed: c.status === 'MISSED', note: '',
  };
  if (!filled || !R) return base;

  const px = entries[0].price;
  const cost = (p: number) => p * risk.halfSpreadPct;
  const actualEntry = px + sign * cost(px);
  let entryShare = 0, gross = 0;
  for (const f of entries) entryShare += f.share;
  for (const f of exits) {
    const slip = f.type === 'limit' ? cost(f.price) : cost(f.price) + risk.slippagePerShare;
    const exitPx = f.price - sign * slip;
    gross += sign * (exitPx - actualEntry) * f.share;
  }
  const exitedShare = exits.reduce((s, f) => s + f.share, 0);
  const open = entryShare - exitedShare > 1e-9;
  // Per share of the FILLED position (normalise by the share entered).
  const netPerShare = entryShare > 0 ? gross / entryShare : 0;
  const plannedShares = Math.max(0, Math.floor(Math.min((risk.accountBalance * risk.riskPct) / 100 / R, risk.accountBalance / actualEntry)));
  const shares = Math.floor(plannedShares * entryShare);
  const mfeR = c.mfePrice != null ? (sign * (c.mfePrice - px)) / R : null;
  const maeR = c.maePrice != null ? (sign * (c.maePrice - px)) / R : null;
  const lead = c.preparedAt != null && c.filledAt != null ? (c.filledAt - c.preparedAt) / 60 : null;
  return {
    ...base,
    actualEntry: Math.round(actualEntry * 10000) / 10000,
    entrySlip: Math.round(sign * (actualEntry - px) * 10000) / 10000,
    netR: open ? null : netPerShare / R,
    netPerShare: open ? null : netPerShare,
    shares,
    netUsd: open ? null : netPerShare * shares,
    mfeR, maeR,
    early: lead != null ? lead >= 1 && !c.extendedAtPrepare : null,
    leadMinutes: lead,
    falseSignal: !open && (c.events.some((e) => e.kind === 'STOPPED OUT') && !c.events.some((e) => e.kind === 'TAKE PARTIAL PROFIT')),
    note: shares === 0 ? 'Balance too small for one share at this risk — results shown per share.' : open ? 'Still open.' : '',
  };
}

export interface PaperStats {
  callouts: number;
  filled: number;
  closed: number;
  wins: number;
  winRate: number | null;
  netR: number;
  netUsd: number;
  avgEntrySlip: number | null;
  avgMfeR: number | null;
  missed: number;
  falseSignals: number;
  earlyRate: number | null;
  byEngine: Record<'scalp' | 'hold', { closed: number; wins: number; netR: number }>;
}

export function paperStats(rows: PaperResult[]): PaperStats {
  const closed = rows.filter((r) => r.netR != null);
  const wins = closed.filter((r) => (r.netR ?? 0) > 0);
  const slips = rows.map((r) => r.entrySlip).filter((x): x is number => x != null);
  const mfes = closed.map((r) => r.mfeR).filter((x): x is number => x != null);
  const earlies = rows.map((r) => r.early).filter((x): x is boolean => x != null);
  const by = (e: 'scalp' | 'hold') => {
    const c = closed.filter((r) => r.engine === e);
    return { closed: c.length, wins: c.filter((r) => (r.netR ?? 0) > 0).length, netR: c.reduce((s, r) => s + (r.netR ?? 0), 0) };
  };
  return {
    callouts: rows.length,
    filled: rows.filter((r) => r.filled).length,
    closed: closed.length,
    wins: wins.length,
    winRate: closed.length ? wins.length / closed.length : null,
    netR: closed.reduce((s, r) => s + (r.netR ?? 0), 0),
    netUsd: closed.reduce((s, r) => s + (r.netUsd ?? 0), 0),
    avgEntrySlip: slips.length ? slips.reduce((a, b) => a + b, 0) / slips.length : null,
    avgMfeR: mfes.length ? mfes.reduce((a, b) => a + b, 0) / mfes.length : null,
    missed: rows.filter((r) => r.missed).length,
    falseSignals: rows.filter((r) => r.falseSignal).length,
    earlyRate: earlies.length ? earlies.filter(Boolean).length / earlies.length : null,
    byEngine: { scalp: by('scalp'), hold: by('hold') },
  };
}
