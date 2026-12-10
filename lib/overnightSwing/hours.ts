/**
 * Overnight options swing — session clock and per-symbol options eligibility.
 *
 * All times are America/New_York wall-clock minutes (DST handled by
 * etWallClock / Intl). Holidays and early closes come from
 * lib/marketHolidays.ts via isEquityTradingDay / regularCloseMinutes.
 *
 * Eligibility registry: Robinhood's own option-chain flags, read on
 * ELIGIBILITY_VERIFIED. `lateClose` = chain `late_close_state: enabled`
 * (options on that underlying trade until 4:15 PM ET at Robinhood);
 * `extendedHours` = chain `extended_hours_state: enabled`. These flags can
 * change — the registry must be re-verified, and a symbol not listed here is
 * treated as 4:00 PM only and never as late-close eligible.
 */
import { etWallClock, isEquityTradingDay, regularCloseMinutes } from '../marketData/session';
import { earlyCloseOn } from '../marketHolidays';

export const ELIGIBILITY_VERIFIED = '2026-12-10';
export const ELIGIBILITY_SOURCE =
  'Robinhood option-chain flags (late_close_state, extended_hours_state, min_ticks) read 2026-12-10. Re-verify at your broker before trading.';

export type Group = 'Broad market' | 'Crypto' | 'Financials' | 'Semis / tech' | 'Volatility';
export interface Eligibility {
  symbol: string;
  group: Group;
  /** Options trade until 4:15 PM ET (1:15 PM on early-close days) at Robinhood. */
  lateClose: boolean;
  /** Robinhood extended-hours options flag (pre-market 7:30–9:25 ET session). */
  extendedHours: boolean;
  /** Price increment for option orders: below $3 / at or above $3. */
  tick: { below: number; above: number };
  /** Market driver used to measure alignment. */
  driver: string;
}

const P = { below: 0.01, above: 0.01 }; // penny-wide classes
const N = { below: 0.01, above: 0.05 }; // nickel above $3
export const REGISTRY: Record<string, Eligibility> = Object.fromEntries(
  (
    [
      ['SPY', 'Broad market', true, true, P, 'ES'],
      ['QQQ', 'Broad market', true, true, P, 'NQ'],
      ['IWM', 'Broad market', true, true, P, 'RTY'],
      ['DIA', 'Broad market', true, false, N, 'YM'],
      ['IBIT', 'Crypto', true, false, N, 'BTC'],
      ['BITO', 'Crypto', false, false, N, 'BTC'],
      ['MARA', 'Crypto', false, false, N, 'BTC'],
      ['RIOT', 'Crypto', false, false, N, 'BTC'],
      ['CLSK', 'Crypto', false, false, N, 'BTC'],
      ['COIN', 'Crypto', false, false, N, 'BTC'],
      ['XLF', 'Financials', true, true, N, 'ES'],
      ['KRE', 'Financials', true, false, N, 'RTY'],
      ['SMH', 'Semis / tech', true, false, N, 'NQ'],
      ['SOXL', 'Semis / tech', true, false, N, 'NQ'],
      ['SOXS', 'Semis / tech', false, false, N, 'NQ-inverse'],
      ['XLK', 'Semis / tech', true, false, N, 'NQ'],
      ['NVDA', 'Semis / tech', false, true, N, 'NQ'],
      ['AMD', 'Semis / tech', false, true, N, 'NQ'],
      ['VIXY', 'Volatility', true, false, { below: 0.05, above: 0.1 }, 'VIX'],
      ['UVXY', 'Volatility', true, false, N, 'VIX'],
    ] as const
  ).map(([symbol, group, lateClose, extendedHours, tick, driver]) => [symbol, { symbol, group, lateClose, extendedHours, tick, driver }]),
);
export const WATCHLIST = Object.keys(REGISTRY);
/** Minutes before the options cutoff after which no new entry is recommended. */
export const ENTRY_BUFFER_MIN = 3;
/** Default next-day exit window, 9:30–10:00 AM ET. */
export const EXIT_START = 570;
export const EXIT_END = 600;

export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function nextTradingDay(ymd: string): string {
  let d = addDays(ymd, 1);
  for (let i = 0; i < 15 && !isEquityTradingDay(d); i++) d = addDays(d, 1);
  return d;
}
/** Calendar days from a to b (YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

/** Options cutoff for a symbol on a trading day (minutes ET), or null when the day is not a trading day. */
export function optionsCutoffMinute(symbol: string, ymd: string): number | null {
  if (!isEquityTradingDay(ymd)) return null;
  const close = regularCloseMinutes(ymd);
  return REGISTRY[symbol]?.lateClose ? close + 15 : close;
}

export type SwingPhase = 'A_INTEL' | 'B_DISCOVERY' | 'C_SELECTION' | 'D_OVERNIGHT' | 'E_EXIT' | 'IDLE' | 'CLOSED';
export const PHASE_LABEL: Record<SwingPhase, string> = {
  A_INTEL: 'Market intelligence (A)',
  B_DISCOVERY: 'Opportunity discovery (B)',
  C_SELECTION: 'Contract selection (C)',
  D_OVERNIGHT: 'Overnight monitoring (D)',
  E_EXIT: 'Next-day exit window (E)',
  IDLE: 'Between sessions — research only',
  CLOSED: 'Market closed (weekend / holiday)',
};

export interface SwingClock {
  now: string;
  todayEt: string;
  minutesEt: number;
  tradingDay: boolean;
  earlyClose: boolean;
  /** Regular close today (minutes ET), null on non-trading days. */
  closeMinute: number | null;
  phase: SwingPhase;
  phaseLabel: string;
  /** The trading day whose close an entry would be made into (today when today trades and phase A–C, else next trading day). */
  entryDate: string;
  /** Next actual trading day after entryDate — the exit session. */
  exitDate: string;
  exitWindow: { date: string; start: string; end: string };
  /** Exit session for a position that is being held right now (overnight / weekend / exit window). */
  heldExitDate: string;
  /** 4:00 / 4:15 cutoffs for entryDate (1:00 / 1:15 on early-close days). */
  cutoffs: { standard: number; lateClose: number };
  /** Seconds until the late-close cutoff (4:15) minus the buffer, ≤0 once passed or not today. */
  secondsToLastEntry: number;
}

const hm = (m: number) => {
  const h = Math.floor(m / 60), mm = m % 60;
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} ET`;
};
export const fmtEt = hm;

export function swingClock(now = new Date()): SwingClock {
  const { ymd, minutes: m } = etWallClock(now);
  const tradingDay = isEquityTradingDay(ymd);
  const close = tradingDay ? regularCloseMinutes(ymd) : null;
  const early = tradingDay && !!earlyCloseOn(ymd);
  let phase: SwingPhase;
  let entryDate = ymd;
  if (!tradingDay) {
    phase = 'CLOSED';
    entryDate = nextTradingDay(ymd);
  } else if (m < EXIT_START) {
    // Before today's open: last night's position (if any) is still overnight.
    phase = 'D_OVERNIGHT';
  } else if (m < EXIT_END) phase = 'E_EXIT';
  else if (m >= close! + 15 - ENTRY_BUFFER_MIN) phase = 'D_OVERNIGHT';
  else if (m < close! - 60) phase = 'IDLE';
  else if (m < close! - 30) phase = 'A_INTEL';
  else if (m < close! - 15) phase = 'B_DISCOVERY';
  else phase = 'C_SELECTION';
  // Before today's open or on a closed day a held position exits at the next session open (today when today trades).
  const heldExitDate = !tradingDay ? entryDate : m < EXIT_END ? ymd : nextTradingDay(ymd);
  const exitDate = nextTradingDay(entryDate);
  const eClose = regularCloseMinutes(entryDate);
  const lastEntry = eClose + 15 - ENTRY_BUFFER_MIN;
  const secondsToLastEntry = entryDate === ymd && tradingDay ? (lastEntry - m) * 60 - now.getUTCSeconds() : 0;
  return {
    now: now.toISOString(),
    todayEt: ymd,
    minutesEt: m,
    tradingDay,
    earlyClose: early,
    closeMinute: close,
    phase,
    phaseLabel: PHASE_LABEL[phase],
    entryDate,
    exitDate,
    exitWindow: { date: exitDate, start: hm(EXIT_START), end: hm(EXIT_END) },
    heldExitDate,
    cutoffs: { standard: eClose, lateClose: eClose + 15 },
    secondsToLastEntry,
  };
}

export interface EntryWindow {
  allowed: boolean;
  cutoffMinute: number | null;
  cutoffLabel: string;
  reason: string;
}
/**
 * May a NEW overnight entry be recommended for this symbol right now?
 * Window: 15 minutes before the regular close until ENTRY_BUFFER_MIN before
 * the symbol's options cutoff. After the regular close only late-close
 * (4:15) eligible underlyings qualify.
 */
export function entryWindow(symbol: string, now = new Date()): EntryWindow {
  const { ymd, minutes: m } = etWallClock(now);
  const cutoff = optionsCutoffMinute(symbol, ymd);
  if (cutoff === null) return { allowed: false, cutoffMinute: null, cutoffLabel: 'closed', reason: 'Not a trading day (weekend or exchange holiday).' };
  const close = regularCloseMinutes(ymd);
  const label = hm(cutoff);
  if (!REGISTRY[symbol]) return { allowed: false, cutoffMinute: cutoff, cutoffLabel: label, reason: `${symbol} is not in the verified eligibility registry.` };
  if (m < close - 15) return { allowed: false, cutoffMinute: cutoff, cutoffLabel: label, reason: `Entry window opens ${hm(close - 15)}; this is research only.` };
  if (m >= cutoff - ENTRY_BUFFER_MIN)
    return {
      allowed: false,
      cutoffMinute: cutoff,
      cutoffLabel: label,
      reason:
        m >= close && !REGISTRY[symbol].lateClose
          ? `${symbol} options stop trading at ${hm(close)} at Robinhood (not late-close eligible).`
          : `Past the last entry time (${hm(cutoff - ENTRY_BUFFER_MIN)}, ${ENTRY_BUFFER_MIN} min before the ${label} cutoff).`,
    };
  return { allowed: true, cutoffMinute: cutoff, cutoffLabel: label, reason: `Entries allowed until ${hm(cutoff - ENTRY_BUFFER_MIN)}.` };
}

/** Round a limit price to the NEAREST valid tick for the symbol, kept within [floor, cap]. */
export function roundToTick(symbol: string, price: number, cap: number, floor = 0): number {
  const t = REGISTRY[symbol]?.tick ?? N;
  const tick = price < 3 ? t.below : t.above;
  const near = Math.round(price / tick + 1e-9) * tick;
  return Math.round(Math.max(floor, Math.min(near, cap)) * 100) / 100;
}
