/**
 * Tape reading from trade prints: large prints and an approximate
 * buy/sell imbalance.
 *
 * Without quotes at each print the side of a trade is GUESSED with the tick
 * rule (uptick = buyer-initiated, downtick = seller-initiated, unchanged =
 * same as the previous print). Large prints can be either side, opening or
 * closing, and are not proof of institutional buying or selling.
 */
import type { Print } from './data';

export interface LargePrint extends Print { notional: number; side: 'buy' | 'sell' | 'unknown'; multiple: number }

export interface TapeSummary {
  prints: number;
  shares: number;
  /** Buy-classified minus sell-classified shares, over all classified shares (−1…1). */
  imbalance: number | null;
  /** Same, last 15 minutes of prints. */
  recentImbalance: number | null;
  largePrints: LargePrint[];
  /** Share of volume in large prints. */
  largeShare: number | null;
  medianSize: number;
  method: string;
}

export function summarizeTape(prints: Print[], opts: { largeMultiple?: number; minNotional?: number; recentSec?: number } = {}): TapeSummary {
  const largeMultiple = opts.largeMultiple ?? 20;
  const minNotional = opts.minNotional ?? 200_000;
  const recentSec = opts.recentSec ?? 15 * 60;
  const ps = [...prints].sort((a, b) => a.time - b.time);
  const sizes = ps.map((p) => p.size).sort((a, b) => a - b);
  const medianSize = sizes.length ? sizes[sizes.length >> 1] : 0;
  let lastPrice: number | null = null;
  let lastSide: 'buy' | 'sell' | 'unknown' = 'unknown';
  let buy = 0, sell = 0, rBuy = 0, rSell = 0, shares = 0, largeShares = 0;
  const lastTime = ps.length ? ps[ps.length - 1].time : 0;
  const large: LargePrint[] = [];
  for (const p of ps) {
    let side: 'buy' | 'sell' | 'unknown' = lastSide;
    if (lastPrice != null) {
      if (p.price > lastPrice) side = 'buy';
      else if (p.price < lastPrice) side = 'sell';
    }
    lastPrice = p.price;
    lastSide = side;
    shares += p.size;
    if (side === 'buy') buy += p.size;
    if (side === 'sell') sell += p.size;
    if (lastTime - p.time <= recentSec) {
      if (side === 'buy') rBuy += p.size;
      if (side === 'sell') rSell += p.size;
    }
    const notional = p.size * p.price;
    const multiple = medianSize > 0 ? p.size / medianSize : 0;
    if (multiple >= largeMultiple && notional >= minNotional) {
      large.push({ ...p, notional, side, multiple });
      largeShares += p.size;
    }
  }
  return {
    prints: ps.length,
    shares,
    imbalance: buy + sell > 0 ? (buy - sell) / (buy + sell) : null,
    recentImbalance: rBuy + rSell > 0 ? (rBuy - rSell) / (rBuy + rSell) : null,
    largePrints: large.sort((a, b) => b.notional - a.notional).slice(0, 10),
    largeShare: shares > 0 ? largeShares / shares : null,
    medianSize,
    method: `Tick rule on trade prints; large = ≥${largeMultiple}× the median print and ≥$${(minNotional / 1000).toFixed(0)}k.`,
  };
}
