/**
 * Quote gate for the stock scanners (Power Hour, Stocks, Intraday,
 * Opportunity Finder, Desk). Turns one screener row into a yes/no on
 * "can a LOOK / LONG / SHORT be built on this?", with the reason.
 *
 * Rules (all must hold for `tradeable`):
 *  1. The symbol is not in the reviewed lifecycle list (delisted / acquired /
 *     renamed — lib/securities/registry.ts).
 *  2. The listing venue is known and on the US equity calendar, and the
 *     provider venue does not contradict the reviewed one.
 *  3. The row carries a provider last-trade timestamp. A fetch time is not a
 *     trade time, so a row without one is UNAVAILABLE, never fresh.
 *  4. The freshness engine (lib/marketData/freshness.ts) rates the quote
 *     live or delayed for the current session. "closed" is shown but not
 *     tradeable — nothing is signalled off a prior session's print.
 */
import type { FinvizQuote, QuoteGate } from '../finviz';
import { exchangeFromTradier, normalizeExchange, tradingViewSymbol } from '../securities/exchanges';
import { assessQuote, resolveFreshnessLimits, type FreshnessLimits } from './freshness';

export function gateQuote(
  q: Pick<FinvizQuote, 'symbol' | 'price' | 'quoteTime' | 'exchangeCode' | 'declaredDelaySec' | 'priceSource'>,
  now: Date = new Date(),
  limits: FreshnessLimits = resolveFreshnessLimits(),
): QuoteGate {
  const tradierVenue = q.priceSource === 'tradier' ? exchangeFromTradier(q.exchangeCode) : null;
  const exchangeCode = tradierVenue ?? normalizeExchange(q.exchangeCode) ?? null;
  const ts = q.quoteTime ? Date.parse(q.quoteTime) : NaN;
  const f = assessQuote(
    {
      symbol: q.symbol,
      price: q.price,
      lastTradeMs: Number.isFinite(ts) ? ts : null,
      exchange: exchangeCode,
      declaredDelaySec: q.declaredDelaySec ?? null,
    },
    now,
    limits,
  );

  let detail = f.detail;
  if (f.exchangeMismatch) detail = `Provider venue ${f.exchange} disagrees with the reviewed listing — blocked until checked. ${detail}`;
  if (!q.quoteTime && f.state === 'unavailable') detail = 'Provider gave no last-trade time — price age unknown, so no signal.';

  const tradeable = (f.state === 'live' || f.state === 'delayed') && !f.exchangeMismatch;
  return {
    state: f.state,
    tradeable,
    detail,
    ageSec: f.ageSec == null ? null : Math.round(f.ageSec),
    exchange: f.exchange,
    tvSymbol: f.state === 'inactive' || f.exchangeMismatch ? null : tradingViewSymbol(q.symbol, f.exchange),
  };
}

/** Max age of the last trade for "at the session high right now" (seconds). */
export const SESSION_HIGH_MAX_AGE_SEC = 120;

/**
 * True when a fresh intraday quote prints at the session high: last within
 * one cent or 0.05% of the day's high, made in the regular session, and the
 * high is above the open (a flat open-equals-high print is not a new high).
 */
export function atSessionHigh(
  price: number | null | undefined,
  high: number | null | undefined,
  open: number | null | undefined,
  gate: QuoteGate,
): boolean {
  if (!gate.tradeable) return false;
  if (gate.ageSec == null || gate.ageSec > SESSION_HIGH_MAX_AGE_SEC) return false;
  if (price == null || high == null || !(price > 0) || !(high > 0)) return false;
  if (open != null && !(high > open)) return false;
  const tol = Math.max(0.01, high * 0.0005);
  return price >= high - tol;
}
