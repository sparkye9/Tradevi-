import type { PlanBar } from '@/lib/tradePlan';

/**
 * Tiingo BOATS (Blue Ocean ATS) — the venue for US overnight stock trading,
 * 8 PM–4 AM ET. Tradier does not carry it. Needs TIINGO_API_KEY and the
 * BOATS add-on on the Tiingo account; without either, callers get an
 * explicit error and show no overnight plans (never synthetic bars).
 */
const BASE = 'https://api.tiingo.com';

export function tiingoKey(): string | null {
  return process.env.TIINGO_API_KEY?.trim() || null;
}

export interface TiingoBarsResult {
  bars: PlanBar[];
  error: string | null;
}

/**
 * Tiingo bar rows → plan bars. Rows with no volume are forward-filled
 * placeholders (Tiingo repeats the last price for minutes with no trade),
 * not prints, so they are dropped; so is anything malformed.
 */
export function parseTiingoBars(json: unknown): PlanBar[] {
  if (!Array.isArray(json)) return [];
  const out: PlanBar[] = [];
  for (const r of json) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const ms = typeof o.date === 'string' ? Date.parse(o.date) : NaN;
    const bar = {
      time: ms / 1000,
      open: Number(o.open),
      high: Number(o.high),
      low: Number(o.low),
      close: Number(o.close),
      volume: Number(o.volume),
    };
    if (
      o.open == null ||
      o.high == null ||
      o.low == null ||
      o.close == null ||
      o.volume == null
    )
      continue;
    if (!Object.values(bar).every(Number.isFinite)) continue;
    if (
      bar.volume <= 0 ||
      bar.low <= 0 ||
      bar.high < bar.low ||
      bar.open > bar.high ||
      bar.open < bar.low ||
      bar.close > bar.high ||
      bar.close < bar.low
    )
      continue;
    out.push(bar);
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Readable reason for a Tiingo error response. */
export function tiingoErrorText(status: number, body: string): string {
  if (status === 403 && /BOATS/i.test(body))
    return 'Overnight prices need the Tiingo BOATS add-on (tiingo.com → Account → Billing → Add-ons).';
  if (status === 401 || status === 403)
    return 'Tiingo rejected the API key (check TIINGO_API_KEY).';
  if (status === 429) return 'Tiingo rate limit reached — try again shortly.';
  return `Tiingo overnight data unavailable (HTTP ${status}).`;
}

/** Completed-or-forming 1-minute BOATS bars for one symbol from startDate (YYYY-MM-DD, ET evening the session began). */
export async function fetchTiingoOvernightBars(
  symbol: string,
  startDate: string,
  key: string,
): Promise<TiingoBarsResult> {
  const url = `${BASE}/boats/${encodeURIComponent(symbol.toLowerCase())}/prices?startDate=${startDate}&resampleFreq=1min&columns=open,high,low,close,volume`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Token ${key}`, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) return { bars: [], error: tiingoErrorText(res.status, text) };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { bars: [], error: 'Tiingo returned an unreadable response.' };
    }
    return { bars: parseTiingoBars(json), error: null };
  } catch (e) {
    return {
      bars: [],
      error:
        e instanceof Error && e.name === 'TimeoutError'
          ? 'Tiingo timed out.'
          : 'Tiingo overnight data unavailable.',
    };
  }
}
