import type { PlanBar } from '@/lib/tradePlan';

/**
 * Tiingo BOATS (Blue Ocean ATS) — the venue for US overnight stock trading,
 * 8 PM–4 AM ET. Tradier does not carry it. Needs TIINGO_API_KEY and the
 * BOATS add-on on the Tiingo account; without either, callers get an
 * explicit error and show no overnight plans (never synthetic bars).
 */
const BASE = 'https://api.tiingo.com';

/**
 * Free Tiingo plan: 50 requests/hour, 1,000/day. The overnight scan makes 4
 * requests every 6 minutes (40/hour). These guards keep a bug, a cold-start
 * burst or a bad key from spending the allowance:
 *  - hard cap of HOURLY_BUDGET requests per clock hour (per server instance);
 *  - after a 401/403/429, no Tiingo calls for PAUSE_MS.
 */
export const HOURLY_BUDGET = 45;
/** Overnight scan: 6 tickers every 9 minutes — at most 7 scans (42 requests) in any clock hour. */
export const TIINGO_SYMBOLS = ['SPY', 'QQQ', 'IWM', 'IBIT', 'NVDA', 'TSLA'];
export const TIINGO_REFRESH_S = 540;
export const PAUSE_MS = 30 * 60_000;
let budget = { hour: -1, used: 0 };
let paused: { until: number; reason: string } | null = null;

export function resetTiingoGuards() {
  budget = { hour: -1, used: 0 };
  paused = null;
}

/** Takes one request from the hourly budget; null when allowed, else the reason. */
function spend(nowMs: number): string | null {
  if (paused && nowMs < paused.until) return paused.reason;
  paused = null;
  const hour = Math.floor(nowMs / 3_600_000);
  if (budget.hour !== hour) budget = { hour, used: 0 };
  if (budget.used >= HOURLY_BUDGET) return 'Tiingo hourly request budget used — overnight scanning resumes at the top of the hour.';
  budget.used += 1;
  return null;
}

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

/** YYYY-MM-DD plus n calendar days. */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Tiingo filters bars by UTC date, and leaving endDate out stops at the ET
 * calendar day. The overnight session that starts 8 PM ET is already the next
 * UTC day, so endDate must reach two days past the ET evening it began.
 */
export function tiingoBarsUrl(symbol: string, startDate: string): string {
  return `${BASE}/boats/${encodeURIComponent(symbol.toLowerCase())}/prices?startDate=${startDate}&endDate=${addDays(startDate, 2)}&resampleFreq=1min&columns=open,high,low,close,volume`;
}

/** Completed-or-forming 1-minute BOATS bars for one symbol from startDate (YYYY-MM-DD, ET evening the session began). */
export async function fetchTiingoOvernightBars(
  symbol: string,
  startDate: string,
  key: string,
  nowMs = Date.now(),
): Promise<TiingoBarsResult> {
  const blocked = spend(nowMs);
  if (blocked) return { bars: [], error: blocked };
  const url = tiingoBarsUrl(symbol, startDate);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Token ${key}`, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) {
      const error = tiingoErrorText(res.status, text);
      // Retrying a refused key or a rate limit only burns the allowance.
      if (res.status === 401 || res.status === 403 || res.status === 429) paused = { until: nowMs + PAUSE_MS, reason: error };
      return { bars: [], error };
    }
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
