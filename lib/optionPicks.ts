import type { TradierContract } from './tradier';

/** Lowest |delta| shown. Below 0.20 a contract is far out of the money and mostly decays. */
export const MIN_PICK_DELTA = 0.2;

/**
 * Liquid contracts for one side, highest delta first. Range: |delta|
 * MIN_PICK_DELTA–0.70. Same-day expirations are kept only while at least an
 * hour of the session remains. Liquidity: two-sided market, volume ≥ 50,
 * open interest ≥ 100, spread no wider than 25% of the ask (or 5 cents).
 *
 * Freshness: when `fresh` is given, the bid AND ask must each carry a
 * provider timestamp no older than `fresh.maxAgeSec` — a contract with a
 * missing or old quote time is dropped, never shown as current.
 */
export function pickContracts(
  all: TradierContract[],
  side: 'call' | 'put',
  today: string,
  minutesToClose: number,
  fresh?: { now: Date; maxAgeSec: number },
): TradierContract[] {
  const recent = (iso: string | null | undefined) => {
    if (!fresh) return true;
    if (!iso) return false;
    const age = (fresh.now.getTime() - Date.parse(iso)) / 1000;
    return Number.isFinite(age) && age >= -5 && age <= fresh.maxAgeSec;
  };
  return all
    .filter(
      (c) =>
        c.type === side &&
        c.bid != null &&
        c.ask != null &&
        c.bid > 0 &&
        c.ask >= c.bid &&
        c.ask >= 0.05 &&
        c.ask - c.bid <= Math.max(0.05, c.ask * 0.25) &&
        c.delta != null &&
        Math.abs(c.delta) >= MIN_PICK_DELTA &&
        Math.abs(c.delta) <= 0.7 &&
        (c.volume ?? 0) >= 50 &&
        (c.openInterest ?? 0) >= 100 &&
        recent(c.bidTime) &&
        recent(c.askTime) &&
        (c.expiration > today || (c.expiration === today && minutesToClose >= 60)),
    )
    .sort((a, b) => Math.abs(b.delta!) - Math.abs(a.delta!) || a.ask! - a.bid! - (b.ask! - b.bid!))
    .slice(0, 40);
}

export function contractForBudget(contracts: readonly TradierContract[], budget: number, today?: string): TradierContract | null {
  // Round to cents: 0.1 * 100 is 10.000000000000002 in floating point.
  const fits = (c: TradierContract) => c.ask != null && Math.round(c.ask * 10000) / 100 <= budget;
  return contracts.find((c) => fits(c) && c.expiration !== today) ?? contracts.find(fits) ?? null;
}

/** Cheapest liquid ask × 100, or null when there are none. */
export function cheapestCost(contracts: readonly TradierContract[]): number | null {
  const asks = contracts.map((c) => c.ask).filter((a): a is number => a != null);
  return asks.length ? Math.round(Math.min(...asks) * 10000) / 100 : null;
}
