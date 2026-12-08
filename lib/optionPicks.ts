import type { TradierContract } from './tradier';

/**
 * Liquid contracts for one side, for every budget from $5 up. Cheap
 * contracts are further out of the money (lower delta) or expire sooner, so
 * the range runs from delta 0.08 (below that is a lottery ticket) to 0.70.
 * Same-day expirations are kept only while at least an hour of the session
 * remains. Liquidity: two-sided market, volume and open interest, and a
 * spread no wider than 25% of the ask (or 5 cents). The page picks the
 * highest-delta contract that fits the user's budget.
 */
export function pickContracts(all: TradierContract[], side: 'call' | 'put', today: string, minutesToClose: number): TradierContract[] {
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
        Math.abs(c.delta) >= 0.08 &&
        Math.abs(c.delta) <= 0.7 &&
        (c.volume ?? 0) >= 50 &&
        (c.openInterest ?? 0) >= 100 &&
        (c.expiration > today || (c.expiration === today && minutesToClose >= 60)),
    )
    .sort((a, b) => Math.abs(b.delta!) - Math.abs(a.delta!) || a.ask! - a.bid! - (b.ask! - b.bid!))
    .slice(0, 40);
}

/**
 * The contract to show for a budget: the highest-delta liquid contract whose
 * ask × 100 fits. Higher delta moves more with the stock, so it is the best
 * use of the money. A same-day expiration (`today`, YYYY-MM-DD ET) is used
 * only when nothing with more time fits — it loses value fastest.
 * Input must be sorted by pickContracts.
 */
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
