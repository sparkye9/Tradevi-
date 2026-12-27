/**
 * Small-account filter for option contracts behind a callout.
 *
 * A contract is REJECTED (with every reason listed) when it is:
 *  - unaffordable: ask × 100 + fee > max risk or > balance
 *  - wide: bid/ask spread > max(minSpreadUsd, maxSpreadPct × mid), or no bid
 *  - illiquid: open interest or today's/last volume below the minimum
 *  - far OTM: |delta| below minAbsDelta — cheap only because it is unlikely to pay
 *
 * And tagged with WHEN it can trade:
 *  - "pre-market" if the underlying is on the likely extended-hours options
 *    list and the time is inside 7:30–9:25 AM ET (broker must confirm)
 *  - "opening bell" otherwise — prepare the order, send at 9:30
 * Shares of the underlying trade pre-market with extended-hours limit orders.
 */
import { PREMARKET_OPTIONS_HOURS, PREMARKET_OPTIONS_LIKELY, type SmallAccountConfig } from './config';

export interface OptionQuote {
  symbol: string;
  underlying: string;
  type: 'call' | 'put';
  strike: number;
  expiration: string;
  dte: number;
  bid: number;
  ask: number;
  volume: number;
  openInterest: number;
  delta: number | null;
}

export type Tradable = 'pre-market (check broker)' | 'opening bell only';

export interface ScreenedOption extends OptionQuote {
  mid: number;
  spread: number;
  spreadPct: number | null;
  costUsd: number;
  ok: boolean;
  reasons: string[];
  tradable: Tradable;
}

export function premarketOptionsEligible(underlying: string, etMins: number | null): boolean {
  if (!PREMARKET_OPTIONS_LIKELY.has(underlying.toUpperCase())) return false;
  if (etMins == null) return true;
  return etMins >= PREMARKET_OPTIONS_HOURS.start && etMins < PREMARKET_OPTIONS_HOURS.end;
}

export function screenOption(q: OptionQuote, cfg: SmallAccountConfig, etMins: number | null = null): ScreenedOption {
  const reasons: string[] = [];
  const mid = q.bid > 0 && q.ask > 0 ? (q.bid + q.ask) / 2 : q.ask;
  const spread = q.ask - q.bid;
  const spreadPct = mid > 0 ? spread / mid : null;
  const costUsd = q.ask * 100 + cfg.feePerContract;
  const cap = Math.min(cfg.maxRiskUsd, cfg.balance);
  if (!Number.isFinite(q.ask) || !(q.ask > 0)) reasons.push('No ask quote');
  if (costUsd > cap) reasons.push(`Unaffordable: $${costUsd.toFixed(2)} per contract > $${cap.toFixed(2)} max`);
  if (!Number.isFinite(q.bid) || !(q.bid > 0)) reasons.push('No bid — you may not be able to sell it');
  else if (q.ask < q.bid) reasons.push('Crossed market (ask below bid)');
  else if (spread > Math.max(cfg.minSpreadUsd, cfg.maxSpreadPct * mid)) reasons.push(`Wide spread: $${spread.toFixed(2)} (${spreadPct != null ? Math.round(spreadPct * 100) : '?'}% of mid)`);
  if (!Number.isFinite(q.openInterest) || q.openInterest < cfg.minOpenInterest) reasons.push(`Illiquid: open interest ${q.openInterest} < ${cfg.minOpenInterest}`);
  if (!Number.isFinite(q.volume) || q.volume < cfg.minVolume) reasons.push(`Illiquid: volume ${q.volume} < ${cfg.minVolume}`);
  if (q.delta == null || !Number.isFinite(q.delta) || (q.type === 'call' ? q.delta <= 0 : q.delta >= 0)) reasons.push('No delta — cannot rule out far OTM');
  else if (Math.abs(q.delta) < cfg.minAbsDelta) reasons.push(`Far OTM: |delta| ${Math.abs(q.delta).toFixed(2)} < ${cfg.minAbsDelta} — cheap because it is unlikely to pay`);
  if (!Number.isInteger(q.dte) || q.dte < 0 || q.dte > cfg.maxDte) reasons.push(`Expires in ${q.dte} days (> ${cfg.maxDte})`);
  return {
    ...q, mid, spread, spreadPct, costUsd, ok: reasons.length === 0, reasons,
    tradable: premarketOptionsEligible(q.underlying, etMins) ? 'pre-market (check broker)' : 'opening bell only',
  };
}

/** Shares sizing for a stock/ETF callout on a small balance. */
export function shareSizing(price: number, stop: number, cfg: SmallAccountConfig): { shares: number; costUsd: number; riskUsd: number; note: string } {
  const per = Math.abs(price - stop);
  const byRisk = per > 0 ? Math.floor(cfg.maxRiskUsd / per) : 0;
  const byCash = Math.floor(cfg.balance / price);
  const shares = Math.max(0, Math.min(byRisk, byCash));
  return {
    shares,
    costUsd: shares * price,
    riskUsd: shares * per,
    note: shares === 0 ? (byCash === 0 ? `One share costs $${price.toFixed(2)} — more than the $${cfg.balance} balance (fractional shares may be possible at some brokers, often not in extended hours).` : 'Risk per share is above the max risk.') : '',
  };
}

