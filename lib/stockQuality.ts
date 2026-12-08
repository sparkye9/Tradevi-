import type { FinvizQuote } from './finviz';

export type StockVerdict = 'LOOK' | 'NO_TRADE';
export type StockSide = 'long' | 'short' | 'none';

export interface StockQuality {
  score: number;
  label: StockVerdict;
  side: StockSide;
  headline: string;
  reasons: string[];
}

const HONEST_GAPS = [
  'SMA alignment is not ICT structure. CHOCH, BOS, FVG, and VWAP are not computed here.',
  'No options flow and no GEX. Confirm the contract on your broker chain.',
  'Tradevi is not responsible for any trade you place. Verify every setup on your chart first.',
];

export const STOCK_HONEST_GAPS = HONEST_GAPS;

/**
 * Volume + SMA tape quality. A LOOK requires volume evidence and a side.
 * Weak RVOL, mixed SMAs, or no directional lean is a hard NO TRADE.
 */
/** Plain label for a quote-gate state, for pills and reasons. */
export const GATE_LABEL: Record<NonNullable<FinvizQuote['gate']>['state'], string> = {
  live: 'LIVE',
  delayed: 'DELAYED',
  closed: 'MARKET CLOSED',
  stale: 'STALE',
  unavailable: 'DATA UNAVAILABLE',
  unverified: 'EXCHANGE UNVERIFIED',
  inactive: 'DELISTED',
};

export function stockQuality(q: FinvizQuote, rvolThreshold: number): StockQuality {
  // Hard gate first: no LOOK / LONG / SHORT on a quote that is not current,
  // not timestamped, on an unverified venue, or for a delisted ticker.
  if (!q.gate || !q.gate.tradeable) {
    const why = q.gate ? `${GATE_LABEL[q.gate.state]} — ${q.gate.detail}` : 'Quote not checked for freshness.';
    return { score: 0, label: 'NO_TRADE', side: 'none', headline: `NO TRADE — ${q.gate ? GATE_LABEL[q.gate.state] : 'DATA UNAVAILABLE'}`, reasons: [why] };
  }

  const rvol = q.rvol ?? 0;
  const chg = q.changePercent;
  const reasons: string[] = [];
  let score = 0;

  if (rvol >= rvolThreshold * 2) {
    score += 35;
    reasons.push(`RVOL ${rvol.toFixed(1)}x`);
  } else if (rvol >= rvolThreshold) {
    score += 20;
    reasons.push(`RVOL ${rvol.toFixed(1)}x meets threshold`);
  } else {
    reasons.push(rvol ? `RVOL ${rvol.toFixed(1)}x below ${rvolThreshold}` : 'RVOL unavailable');
  }

  if (q.unusualVolume) {
    score += 20;
    reasons.push('Unusual volume flag');
  }
  if (q.newHighDay) {
    score += 15;
    reasons.push('Printing at the session high (fresh last trade)');
  }

  const smaUp = q.sma50rel === 'above' && q.sma200rel === 'above';
  const smaDown = q.sma50rel === 'below' && q.sma200rel === 'below';
  if (smaUp) {
    score += 15;
    reasons.push('Above SMA 50 & 200 (moving averages, not structure)');
  } else if (smaDown) {
    score += 15;
    reasons.push('Below SMA 50 & 200 (moving averages, not structure)');
  }

  if (q.groupStrength === 'strong' && smaUp) {
    score += 10;
    reasons.push('Group strong');
  } else if (q.groupStrength === 'weak' && smaDown) {
    score += 10;
    reasons.push('Group weak');
  }

  // Direction needs today's move from the same fresh quote. A flat or
  // missing change % never picks a side, and the moving averages must not
  // contradict it (no LONG under both SMAs, no SHORT above both).
  let side: StockSide = 'none';
  if (chg == null) reasons.push('Change % unavailable — no direction');
  else if (smaUp && chg > 0) side = 'long';
  else if (smaDown && chg < 0) side = 'short';
  else if (!smaDown && rvol >= rvolThreshold && chg >= 1) side = 'long';
  else if (!smaUp && rvol >= rvolThreshold && chg <= -1) side = 'short';

  const volumeOk = rvol >= rvolThreshold || q.unusualVolume === true;
  if (!volumeOk || side === 'none' || score < 40) {
    return {
      score: Math.min(score, 35),
      label: 'NO_TRADE',
      side: 'none',
      headline: 'NO TRADE — volume or direction is not enough',
      reasons,
    };
  }

  return {
    score: Math.min(100, score),
    label: 'LOOK',
    side,
    headline: side === 'long' ? 'LOOK LONG — confirm structure on TradingView' : 'LOOK SHORT — confirm structure on TradingView',
    reasons,
  };
}

/** SMA 50 and 200 agree. Used by the swing desk after a LOOK verdict. */
export function smaTrendAligned(q: FinvizQuote): boolean {
  return (
    (q.sma50rel === 'above' && q.sma200rel === 'above') ||
    (q.sma50rel === 'below' && q.sma200rel === 'below')
  );
}

/** Volume evidence for the same-session desk. LOOK still required. */
export function intradayTape(q: FinvizQuote, rvolThreshold: number): boolean {
  return (q.rvol ?? 0) >= rvolThreshold || q.newHighDay === true || q.unusualVolume === true;
}

/** Plain-English checklist behind a verdict, for students. */
export function plainReasons(q: FinvizQuote, rvolThreshold: number): { ok: boolean; text: string }[] {
  const out: { ok: boolean; text: string }[] = [];
  const rvol = q.rvol;
  if (rvol == null) {
    out.push({ ok: false, text: 'Volume data not available.' });
  } else if (rvol >= rvolThreshold) {
    out.push({ ok: true, text: `Trading ${rvol.toFixed(1)}× its normal volume — people are paying attention.` });
  } else {
    out.push({ ok: false, text: `Only ${rvol.toFixed(1)}× normal volume — not much interest yet (needs ${rvolThreshold}×).` });
  }
  if (q.unusualVolume) out.push({ ok: true, text: 'Flagged for unusual volume today.' });

  const up = q.sma50rel === 'above' && q.sma200rel === 'above';
  const down = q.sma50rel === 'below' && q.sma200rel === 'below';
  if (up) out.push({ ok: true, text: 'Above its 50- and 200-day averages — longer-term uptrend.' });
  else if (down) out.push({ ok: true, text: 'Below its 50- and 200-day averages — longer-term downtrend.' });
  else out.push({ ok: false, text: 'Moving averages disagree — no clear longer-term trend.' });

  if (q.changePercent != null) {
    const c = q.changePercent;
    out.push({
      ok: Math.abs(c) >= 1,
      text: `${c >= 0 ? 'Up' : 'Down'} ${Math.abs(c).toFixed(2)}% today${Math.abs(c) < 1 ? ' — a small move' : ''}.`,
    });
  }
  if (q.newHighDay) out.push({ ok: true, text: 'Trading at today’s high right now (checked on a fresh last trade).' });
  if (q.near52wHigh) out.push({ ok: true, text: 'Near its 52-week high (daily data).' });
  if (q.gate && !q.gate.tradeable) out.push({ ok: false, text: `${GATE_LABEL[q.gate.state]}: ${q.gate.detail}` });
  return out;
}
