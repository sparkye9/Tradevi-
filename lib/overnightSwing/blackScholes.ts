/**
 * Black-Scholes pricing used ONLY for clearly-labeled theoretical estimates
 * (overnight scenarios, overnight option-value estimates). Never shown as a
 * quote. European exercise, no dividends — an approximation for American
 * equity/ETF options over a horizon of hours to days.
 */
export const RISK_FREE = 0.04;

function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26 (max error 1.5e-7).
  const s = Math.sign(x), a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
export const normCdf = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2));

/** Option value per share. `years` ≤ 0 returns intrinsic value. */
export function bsPrice(type: 'call' | 'put', spot: number, strike: number, years: number, iv: number, r = RISK_FREE): number {
  if (!(spot > 0 && strike > 0)) return NaN;
  if (years <= 0 || iv <= 0) return Math.max(0, type === 'call' ? spot - strike : strike - spot);
  const sq = iv * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (r + (iv * iv) / 2) * years) / sq;
  const d2 = d1 - sq;
  return type === 'call'
    ? spot * normCdf(d1) - strike * Math.exp(-r * years) * normCdf(d2)
    : strike * Math.exp(-r * years) * normCdf(-d2) - spot * normCdf(-d1);
}

export function bsDelta(type: 'call' | 'put', spot: number, strike: number, years: number, iv: number, r = RISK_FREE): number {
  if (years <= 0 || iv <= 0) return type === 'call' ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
  const d1 = (Math.log(spot / strike) + (r + (iv * iv) / 2) * years) / (iv * Math.sqrt(years));
  return type === 'call' ? normCdf(d1) : normCdf(d1) - 1;
}

/** Years from `from` to 4:00 PM ET on expiration day (approximated as 21:00 UTC). */
export function yearsToExpiry(from: Date, expiration: string): number {
  const exp = Date.parse(expiration + 'T21:00:00Z');
  return Math.max(0, (exp - from.getTime()) / (365 * 86_400_000));
}
