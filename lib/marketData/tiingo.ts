import type { PlanBar } from '@/lib/tradePlan';

/**
 * Tiingo BOATS (Blue Ocean ATS) — the venue for US overnight stock trading,
 * 8 PM–4 AM ET. Tradier does not carry it. Needs TIINGO_API_KEY and the
 * BOATS add-on on the Tiingo account; without either, callers get an
 * explicit error and show no overnight plans (never synthetic bars).
 */
const BASE = 'https://api.tiingo.com';

/**
 * BOATS is a paid entitlement. Keep the existing conservative 45/hour bar
 * budget and a separate 180/hour snapshot allowance per server instance.
 * This permits one batched quote request every 20 seconds without starving
 * the four-symbol overnight bar scanner. Provider limits still apply.
 *  - after a 401/403/429, no Tiingo calls for PAUSE_MS.
 */
export const HOURLY_BUDGET = 45;
export const SNAPSHOT_HOURLY_BUDGET = 180;
/** Overnight scan: 4 tickers every 6 minutes — at most 10 scans (40 requests) in any clock hour. */
export const TIINGO_SYMBOLS = ['SPY', 'QQQ', 'IWM', 'IBIT'];
export const TIINGO_REFRESH_S = 360;
export const PAUSE_MS = 30 * 60_000;
let budget = { hour: -1, used: 0, snapshots: 0 };
let paused: { until: number; reason: string } | null = null;

export function resetTiingoGuards() {
  budget = { hour: -1, used: 0, snapshots: 0 };
  paused = null;
}

/** Takes one request from the hourly budget; null when allowed, else the reason. */
function spend(nowMs: number, kind: 'bar'|'snapshot' = 'bar'): string | null {
  if (paused && nowMs < paused.until) return paused.reason;
  paused = null;
  const hour = Math.floor(nowMs / 3_600_000);
  if (budget.hour !== hour) budget = { hour, used: 0, snapshots: 0 };
  if (kind === 'snapshot') {
    if (budget.snapshots >= SNAPSHOT_HOURLY_BUDGET) return 'BOATS snapshot budget used — wait until the next hour.';
    budget.snapshots++;
    return null;
  }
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

/** One budgeted BOATS GET. Refuse other products before spending BOATS capacity. */
export async function tiingoGetJson(
  path: string,
  key: string,
  nowMs = Date.now(),
): Promise<{ json: unknown; error: null; status: number } | { json: null; error: string; status: number | null }> {
  if (!path.startsWith('/boats/')) return {json:null,error:'TIINGO_API_KEY is reserved for BOATS; non-BOATS request blocked.',status:null};
  const blocked = spend(nowMs, 'snapshot');
  if (blocked) return { json: null, error: blocked, status: null };
  try {
    const res = await fetch(BASE + path, {
      headers: { Authorization: `Token ${key}`, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) {
      const error = tiingoErrorText(res.status, text);
      if (res.status === 401 || res.status === 403 || res.status === 429) paused = { until: nowMs + PAUSE_MS, reason: error };
      return { json: null, error, status: res.status };
    }
    try {
      return { json: JSON.parse(text), error: null, status: res.status };
    } catch {
      return { json: null, error: 'Tiingo returned an unreadable response.', status: res.status };
    }
  } catch (e) {
    return { json: null, error: e instanceof Error && e.name === 'TimeoutError' ? 'Tiingo timed out.' : 'Tiingo unavailable.', status: null };
  }
}

export interface BoatsSnapshot {
  ticker: string;
  last: number | null;
  lastSaleTimestamp: string | null;
  bid: number | null;
  ask: number | null;
  quoteTimestamp: string | null;
  prevClose: number | null;
  prevDate: string | null;
  volume: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

export function parseBoatsSnapshots(json: unknown): BoatsSnapshot[] {
  if (!Array.isArray(json)) return [];
  return json
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof (r as { ticker?: unknown }).ticker === 'string' && /^[A-Z][A-Z0-9.-]{0,14}$/i.test(String((r as {ticker:string}).ticker)))
    .map((r) => ({
      ticker: String(r.ticker).toUpperCase(),
      last: num(r.last),
      lastSaleTimestamp: str(r.lastSaleTimestamp),
      bid: num(r.bidPrice),
      ask: num(r.askPrice),
      quoteTimestamp: str(r.quoteTimestamp),
      prevClose: num(r.prevClose),
      prevDate: str(r.prevDate),
      volume: num(r.volume),
      open: num(r.open),
      high: num(r.high),
      low: num(r.low),
    }));
}

/**
 * Blue Ocean ATS (BOATS) top-of-book + last sale for MANY tickers in ONE
 * request (`/boats/?tickers=a,b,c`) — one unit of the hourly budget, however
 * many symbols. Underlying (stock/ETF) prices only: BOATS carries no options.
 */
export async function fetchBoatsSnapshots(symbols: string[], key: string, nowMs = Date.now()): Promise<{ snapshots: BoatsSnapshot[]; error: string | null }> {
  const r = await tiingoGetJson(`/boats/?tickers=${symbols.map((s) => encodeURIComponent(s.toLowerCase())).join(',')}`, key, nowMs);
  return r.error ? { snapshots: [], error: r.error } : { snapshots: parseBoatsSnapshots(r.json), error: null };
}


