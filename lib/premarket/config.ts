/**
 * Pre-Market Trade Callouts — configurable defaults.
 *
 * Every number here is a starting point for paper testing, not a trading
 * rule. The page lets the user change them (Risk & scanner settings) and the
 * engines read only from a CalloutConfig, so nothing is hard-wired.
 *
 * Times are New York minutes after midnight (7:00 AM = 420).
 */

export const hm = (h: number, m = 0) => h * 60 + m;

export interface ScalpConfig {
  scanStart: number;
  entryStart: number;
  entryEnd: number;
  /** Every open scalp is closed by this time — before the 9:30 bell. */
  exitDeadline: number;
  maxHoldMin: number;
  /** A prepare-to-enter alert expires if the limit is not touched within this many minutes. */
  prepareValidMin: number;
  /** Bars after a sweep in which a displacement must appear. */
  sweepToDisplacementBars: number;
  /** Displacement bar: body ≥ this × ATR(14, 1m). */
  displacementAtr: number;
  /** …and body ≥ this fraction of the bar's range. */
  displacementBodyShare: number;
  /** Minimum reward:risk to the final target. */
  minRR: number;
  /** Share of the position closed at target 1. */
  partialShare: number;
}

export interface HoldConfig {
  scanStart: number;
  entryStart: number;
  entryEnd: number;
  /** Starter entry = this fraction of the planned full size. */
  starterShare: number;
  /** Pullback zone width around VWAP / FVG, in ATR(14, 5m). */
  zoneAtr: number;
  minRR: number;
  /** Anything still open is closed at this time. */
  finalExit: number;
  checkpoints: number[];
}

export interface RiskConfig {
  accountBalance: number;
  /** Max loss per trade as a percent of the balance. */
  riskPct: number;
  /** Paper fills: added to a buy, taken from a sell, per share. */
  slippagePerShare: number;
  /** Paper fills: half the assumed bid/ask spread, as a fraction of price. */
  halfSpreadPct: number;
  /** A limit fills only if price trades through it by at least this much. */
  tradeThrough: number;
}

export interface SmallAccountConfig {
  balance: number;
  /** Max dollars at risk in one trade (premium + fees for a long option). */
  maxRiskUsd: number;
  feePerContract: number;
  /** Spread must be ≤ max(minSpreadUsd, maxSpreadPct × mid). */
  maxSpreadPct: number;
  minSpreadUsd: number;
  minOpenInterest: number;
  minVolume: number;
  /** |delta| below this = far OTM; rejected even when affordable. */
  minAbsDelta: number;
  maxDte: number;
}

export type SessionKey = 'overnight' | 'premarket' | 'regular' | 'afterhours';

/**
 * Quick-scalp windows for every session, in ET minutes. Overnight runs from
 * 9 PM on the previous date and uses a continuous clock past midnight
 * (4:00 AM = 240 + 1440 = 1680). Pre-market uses the editable scalp settings.
 * Hold-into-open stays a pre-market-only setup.
 */
export interface SessionWindow { key: SessionKey; label: string; start: number; end: number; entryStart: number; entryEnd: number; exitDeadline: number }
export const SESSION_WINDOWS: Record<Exclude<SessionKey, 'premarket'>, SessionWindow> = {
  overnight: { key: 'overnight', label: 'Overnight', start: hm(21), end: hm(28), entryStart: hm(21, 15), entryEnd: hm(27, 40), exitDeadline: hm(27, 55) },
  regular: { key: 'regular', label: 'Regular hours', start: hm(9, 30), end: hm(16), entryStart: hm(9, 35), entryEnd: hm(15, 40), exitDeadline: hm(15, 55) },
  afterhours: { key: 'afterhours', label: 'After-hours', start: hm(16), end: hm(20), entryStart: hm(16, 5), entryEnd: hm(19, 40), exitDeadline: hm(19, 55) },
};
export const ALL_SESSIONS: SessionKey[] = ['overnight', 'premarket', 'regular', 'afterhours'];

export function sessionWindow(key: SessionKey, cfg: CalloutConfig, earlyClose = false): SessionWindow {
  if (key === 'premarket') return { key, label: 'Pre-market', start: hm(4), end: hm(9, 30), entryStart: cfg.scalp.entryStart, entryEnd: cfg.scalp.entryEnd, exitDeadline: cfg.scalp.exitDeadline };
  const w = SESSION_WINDOWS[key];
  if (!earlyClose) return w;
  if (key === 'regular') return { ...w, end: hm(13), entryEnd: hm(12, 40), exitDeadline: hm(12, 55) };
  if (key === 'afterhours') return { ...w, start: hm(13), end: hm(17), entryStart: hm(13, 5), entryEnd: hm(16, 40), exitDeadline: hm(16, 55) };
  return w;
}

export interface CalloutConfig {
  /** Sessions the quick-scalp engine calls out in. */
  sessions: SessionKey[];
  symbols: string[];
  scalp: ScalpConfig;
  hold: HoldConfig;
  risk: RiskConfig;
  small: SmallAccountConfig;
}

export const DEFAULT_SYMBOLS = ['SPY', 'QQQ', 'IWM', 'NVDA', 'TSLA', 'AAPL', 'AMD', 'META'];

export const DEFAULT_CONFIG: CalloutConfig = {
  sessions: ALL_SESSIONS,
  symbols: DEFAULT_SYMBOLS,
  scalp: {
    scanStart: hm(4),
    entryStart: hm(4, 15),
    entryEnd: hm(9, 15),
    exitDeadline: hm(9, 25),
    maxHoldMin: 20,
    prepareValidMin: 10,
    sweepToDisplacementBars: 8,
    displacementAtr: 1.5,
    displacementBodyShare: 0.6,
    minRR: 1.5,
    partialShare: 0.5,
  },
  hold: {
    scanStart: hm(4),
    entryStart: hm(7),
    entryEnd: hm(9, 25),
    starterShare: 0.25,
    zoneAtr: 0.3,
    minRR: 2,
    finalExit: hm(10, 30),
    checkpoints: [hm(9), hm(9, 15), hm(9, 25), hm(9, 30), hm(9, 35), hm(9, 45), hm(10)],
  },
  risk: {
    accountBalance: 35,
    riskPct: 10,
    slippagePerShare: 0.01,
    halfSpreadPct: 0.0002,
    tradeThrough: 0.01,
  },
  small: {
    balance: 35,
    maxRiskUsd: 35,
    feePerContract: 0.65,
    maxSpreadPct: 0.1,
    minSpreadUsd: 0.05,
    minOpenInterest: 100,
    minVolume: 10,
    minAbsDelta: 0.2,
    maxDte: 7,
  },
};

/**
 * Underlyings whose options are reported to trade in the Cboe / NYSE American
 * 7:30–9:25 AM ET pre-market options session (launched Oct 2026; Cboe says the
 * list is ~20–30 names and is reviewed twice a year). This is a hint only:
 * the broker's own extended-hours list decides. Anything not here is treated
 * as "prepare for the opening bell".
 */
export const PREMARKET_OPTIONS_LIKELY = new Set([
  'SPY', 'QQQ', 'IWM', 'GLD', 'XLF',
  'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'GOOG', 'META', 'TSLA',
  'AMD', 'AVGO', 'PLTR', 'ORCL',
]);
export const PREMARKET_OPTIONS_HOURS = { start: hm(7, 30), end: hm(9, 25) };
export const PREMARKET_OPTIONS_SOURCES = [
  { label: 'Cboe: extended hours for select single stock options', url: 'https://ir.cboe.com/news/news-details/2026/Cboe-Receives-SEC-Approval-to-Offer-Extended-Trading-Hours-for-Select-Multi-Listed-Single-Stock-Options/default.aspx' },
  { label: 'Robinhood options trading hours', url: 'https://robinhood.com/support/articles/options-trading-hours' },
];

/** Clamp user-supplied settings to sane ranges (also used by the API). */
export function sanitizeConfig(raw: Partial<CalloutConfig> | undefined): CalloutConfig {
  const d = DEFAULT_CONFIG;
  const num = (v: unknown, lo: number, hi: number, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb);
  const s = { ...d.scalp, ...(raw?.scalp ?? {}) };
  const h = { ...d.hold, ...(raw?.hold ?? {}) };
  const r = { ...d.risk, ...(raw?.risk ?? {}) };
  const m = { ...d.small, ...(raw?.small ?? {}) };
  const symbols = (raw?.symbols ?? d.symbols).map((x) => String(x).toUpperCase().trim()).filter((x) => /^[A-Z.]{1,6}$/.test(x)).slice(0, 12);
  const scalp: ScalpConfig = {
    scanStart: num(s.scanStart, hm(4), hm(9), d.scalp.scanStart),
    entryStart: num(s.entryStart, hm(4), hm(9, 20), d.scalp.entryStart),
    entryEnd: num(s.entryEnd, hm(4), hm(9, 25), d.scalp.entryEnd),
    exitDeadline: num(s.exitDeadline, hm(4), hm(9, 29), d.scalp.exitDeadline),
    maxHoldMin: num(s.maxHoldMin, 1, 60, d.scalp.maxHoldMin),
    prepareValidMin: num(s.prepareValidMin, 1, 60, d.scalp.prepareValidMin),
    sweepToDisplacementBars: num(s.sweepToDisplacementBars, 1, 30, d.scalp.sweepToDisplacementBars),
    displacementAtr: num(s.displacementAtr, 0.5, 5, d.scalp.displacementAtr),
    displacementBodyShare: num(s.displacementBodyShare, 0.3, 1, d.scalp.displacementBodyShare),
    minRR: num(s.minRR, 0.5, 10, d.scalp.minRR),
    partialShare: num(s.partialShare, 0, 1, d.scalp.partialShare),
  };
  if (scalp.entryEnd <= scalp.entryStart) scalp.entryEnd = d.scalp.entryEnd;
  if (scalp.exitDeadline <= scalp.entryEnd) scalp.exitDeadline = Math.min(hm(9, 29), scalp.entryEnd + 10);
  const hold: HoldConfig = {
    scanStart: num(h.scanStart, hm(4), hm(9), d.hold.scanStart),
    entryStart: num(h.entryStart, hm(4), hm(9, 25), d.hold.entryStart),
    entryEnd: num(h.entryEnd, hm(4), hm(9, 29), d.hold.entryEnd),
    starterShare: num(h.starterShare, 0.05, 1, d.hold.starterShare),
    zoneAtr: num(h.zoneAtr, 0.05, 3, d.hold.zoneAtr),
    minRR: num(h.minRR, 0.5, 10, d.hold.minRR),
    finalExit: num(h.finalExit, hm(9, 31), hm(15, 55), d.hold.finalExit),
    checkpoints: d.hold.checkpoints,
  };
  if (hold.entryEnd <= hold.entryStart) hold.entryEnd = d.hold.entryEnd;
  const risk: RiskConfig = {
    accountBalance: num(r.accountBalance, 1, 10_000_000, d.risk.accountBalance),
    riskPct: num(r.riskPct, 0.1, 100, d.risk.riskPct),
    slippagePerShare: num(r.slippagePerShare, 0, 5, d.risk.slippagePerShare),
    halfSpreadPct: num(r.halfSpreadPct, 0, 0.05, d.risk.halfSpreadPct),
    tradeThrough: num(r.tradeThrough, 0, 1, d.risk.tradeThrough),
  };
  const small: SmallAccountConfig = {
    balance: num(m.balance, 1, 10_000_000, d.small.balance),
    maxRiskUsd: num(m.maxRiskUsd, 1, 10_000_000, d.small.maxRiskUsd),
    feePerContract: num(m.feePerContract, 0, 10, d.small.feePerContract),
    maxSpreadPct: num(m.maxSpreadPct, 0.01, 1, d.small.maxSpreadPct),
    minSpreadUsd: num(m.minSpreadUsd, 0, 1, d.small.minSpreadUsd),
    minOpenInterest: num(m.minOpenInterest, 0, 100_000, d.small.minOpenInterest),
    minVolume: num(m.minVolume, 0, 100_000, d.small.minVolume),
    minAbsDelta: num(m.minAbsDelta, 0, 0.9, d.small.minAbsDelta),
    maxDte: num(m.maxDte, 0, 60, d.small.maxDte),
  };
  const sessions = Array.isArray(raw?.sessions) ? ALL_SESSIONS.filter((k) => raw!.sessions!.includes(k)) : d.sessions;
  return { sessions, symbols: symbols.length ? symbols : d.symbols, scalp, hold, risk, small };
}
