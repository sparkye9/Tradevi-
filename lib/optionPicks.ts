import type { TradierContract } from './tradier';
import type { PlannedTrade } from './tradePlan';
import { equitySession, isEquityTradingDay, nextTradingDay } from './marketData/session';

/** Lowest |delta| shown. Below 0.20 a contract is far out of the money and mostly decays. */
export const MIN_PICK_DELTA = 0.2;

/**
 * Liquid contracts for one side, highest delta first. Range: |delta|
 * MIN_PICK_DELTA–0.70. Same-day expirations are kept only while at least an
 * hour of the session remains. Liquidity: two-sided market, volume ≥ 50,
 * open interest ≥ 100, spread no wider than BOTH 25% of the ask and 5 cents.
 *
 * Freshness: when `fresh` is given, the bid AND ask must each carry a
 * provider timestamp no older than `fresh.maxAgeSec` — a contract with a
 * missing or old quote time is dropped, never shown as current.
 */
export type ContractFreshness = { now: Date; maxAgeSec: number };

export function hasFreshContractQuote(c: TradierContract, fresh: ContractFreshness): boolean {
  return [c.bidTime, c.askTime].every((iso) => {
    const age = iso ? (fresh.now.getTime() - Date.parse(iso)) / 1000 : NaN;
    return Number.isFinite(age) && age >= -5 && age <= fresh.maxAgeSec;
  });
}

/** New entry only near its original trigger; runners are position management, not new buys. */
export function canOpenPlan(t: PlannedTrade, spot: number | null, now: Date): boolean {
  if (!t.active || spot == null || !Number.isFinite(spot) || (t.status !== 'SETUP' && t.status !== 'ENTERED')) return false;
  const risk = Math.abs(t.entry - t.stop);
  const sign = t.side === 'call' ? 1 : -1;
  if (!(risk > 0) || sign * (spot - t.stop) <= 0 || sign * (spot - t.entry) > risk * 0.25) return false;
  if (t.status === 'SETUP') return true;
  const entry = t.events.find((e) => e.type === 'ENTRY');
  const age = entry ? (now.getTime() - Date.parse(entry.at)) / 1000 : NaN;
  return Number.isFinite(age) && age >= -5 && age <= 120 && Date.parse(entry!.at) >= Date.parse(t.createdAt);
}

export function pickContracts(
  all: TradierContract[],
  side: 'call' | 'put',
  today: string,
  minutesToClose: number,
  fresh?: { now: Date; maxAgeSec: number },
): TradierContract[] {
  return all
    .filter(
      (c) =>
        c.type === side &&
        c.bid != null &&
        c.ask != null &&
        Number.isFinite(c.bid) && Number.isFinite(c.ask) &&
        c.bid > 0 &&
        c.ask >= c.bid &&
        c.ask >= 0.05 &&
        c.ask - c.bid <= Math.min(0.05, c.ask * 0.25) + 1e-9 &&
        c.delta != null && Number.isFinite(c.delta) && (side === 'call' ? c.delta > 0 : c.delta < 0) &&
        Math.abs(c.delta) >= MIN_PICK_DELTA &&
        Math.abs(c.delta) <= 0.7 &&
        Number.isFinite(c.volume) && (c.volume ?? 0) >= 50 &&
        Number.isFinite(c.openInterest) && (c.openInterest ?? 0) >= 100 &&
        (!fresh || hasFreshContractQuote(c, fresh)) &&
        (c.expiration > today || (c.expiration === today && minutesToClose >= 60)),
    )
    .sort((a, b) => Math.abs(b.delta!) - Math.abs(a.delta!) || a.ask! - a.bid! - (b.ask! - b.bid!))
    ; // Do not truncate higher-ranked expensive contracts before applying the user's budget.
}

export function contractForBudget(contracts: readonly TradierContract[], budget: number, today?: string, fresh?: ContractFreshness): TradierContract | null {
  // Round to cents: 0.1 * 100 is 10.000000000000002 in floating point.
  const fits = (c: TradierContract) => c.ask != null && Math.round(c.ask * 10000) / 100 <= budget && (!fresh || hasFreshContractQuote(c, fresh));
  return contracts.find((c) => fits(c) && c.expiration !== today) ?? contracts.find(fits) ?? null;
}

/** Cheapest liquid ask × 100, or null when there are none. */
export function cheapestCost(contracts: readonly TradierContract[]): number | null {
  const asks = contracts.map((c) => c.ask).filter((a): a is number => a != null);
  return asks.length ? Math.round(Math.min(...asks) * 10000) / 100 : null;
}


/** Display/selection modes use actual NY calendar DTE, not nearest listed expiry. */
export type ExpiryMode = 'all' | '0dte' | '1dte' | 'next-session';

export function calendarDte(today: string, expiration: string): number {
  return (Date.parse(expiration + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000;
}

/** Conservative research defaults, not a proven trading edge. Re-evaluate at display time. */
export function expiryCandidates(
  contracts: readonly TradierContract[],
  mode: ExpiryMode,
  freshness: ContractFreshness,
): TradierContract[] {
  const s = equitySession(freshness.now);
  const today = s.todayEt;
  const next = nextTradingDay(today);
  return contracts.filter(c => {
    const d = calendarDte(today, c.expiration);
    if (!Number.isInteger(d) || d < 0 || !isEquityTradingDay(c.expiration)) return false;
    if (mode === '0dte' && d !== 0 || mode === '1dte' && d !== 1 ||
        mode === 'next-session' && c.expiration !== next) return false;
    if (!hasFreshContractQuote(c, freshness)) return false;
    if (d !== 0) return true;
    // Same-day purchases need time to develop. This intentionally excludes
    // opening auction, pre-market and the last hour (also on early closes).
    return s.session === 'REGULAR' && s.minutesEt >= 580 &&
      s.closeMin != null && s.closeMin - s.minutesEt >= 60 &&
      c.delta != null && Math.abs(c.delta) >= 0.25 &&
      (c.volume ?? 0) >= 100 &&
      c.bid != null && c.ask != null && c.bid > 0 && c.ask >= c.bid &&
      c.ask - c.bid <= Math.min(0.03, c.ask * 0.15) + 1e-9;
  });
}

export function expiryLabel(today: string, expiration: string): string {
  const d = calendarDte(today, expiration);
  return Number.isInteger(d) && d >= 0 ? `${d}DTE` : 'Expiry unavailable';
}

