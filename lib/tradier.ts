import { summarizeActivity, type ActivitySummary } from './activity';
import type { GammaLeg } from './intradayOptionResearch';
import { etWallClock, liveExpirations } from './marketData/session';
// lib/tradier.ts — Tradier API options fetcher

export interface TradierContract {
  symbol: string;
  expiration: string;
  strike: number;
  type: 'call' | 'put';
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  iv: number | null;
  volume: number | null;
  openInterest: number | null;
  bid: number | null;
  ask: number | null;
  greeksUpdated: string; // ISO
  /** Time of the current bid / ask (ISO, from Tradier bid_date / ask_date), null when not reported. */
  bidTime?: string | null;
  askTime?: string | null;
}

export interface TradierOptionsResult {
  contracts: TradierContract[];
  activity?: ActivitySummary;
  sourceError?: string;
  source: string;
  lastUpdated: string;
  failedExpirations?: string[];
  gammaLegs?: GammaLeg[];
}

export interface TradierOptionsFilter {
  minDelta?: number;   // abs delta lower bound (default 0.20)
  maxDelta?: number;   // abs delta upper bound (default 0.70)
  minAsk?: number;     // min ASK per share (default none) — affordability is decided by what you pay
  maxAsk?: number;     // max ASK per share (default none)
  includeGamma?: boolean; // raw chain concentration, independent of entry filters
  signal?: AbortSignal; // optional caller deadline
  pennyMode?: boolean; // relax volume/OI, fetch the nearest PENNY_EXPIRATIONS expirations
}

export interface TradierQuote {
  symbol: string;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  volume: number | null;
  avgVolume: number | null;
  high: number | null;
  low: number | null;
  open: number | null;
  quoteTime: string | null; // ISO, from Tradier's trade_date (epoch ms)
  /** Tradier single-letter listing-venue code (Q, N, P …). */
  exchange?: string | null;
  prevClose?: number | null;
}

export interface TradierQuotesResult {
  quotes: TradierQuote[];
  sourceError?: string;
  source: string;
  lastUpdated: string;
}

function getBaseUrl(): string {
  const env = process.env.TRADIER_ENV ?? 'production';
  return env === 'sandbox'
    ? 'https://sandbox.tradier.com/v1'
    : 'https://api.tradier.com/v1';
}

export function getToken(): string | null {
  return process.env.TRADIER_TOKEN ?? null;
}

export async function tradierGet<T>(path: string, token: string, signal?: AbortSignal): Promise<T> {
  const base = getBaseUrl();
  const resp = await fetch(`${base}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Tradier HTTP ${resp.status} for ${path}`);
  }
  return resp.json() as Promise<T>;
}

export type OptionRow = {
  symbol: string;
  expiration_date: string;
  strike: number;
  option_type: string;
  bid: number;
  ask: number;
  volume: number;
  open_interest: number;
  /** Epoch ms of the current bid / ask / last trade. */
  bid_date?: number | null;
  ask_date?: number | null;
  trade_date?: number | null;
  last?: number | null;
  underlying?: string;
  contract_size?: number;
  greeks?: {
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
    mid_iv?: number;
    updated_at?: string;
  };
};

export async function fetchChain(symbol: string, expiration: string, token: string, signal?: AbortSignal): Promise<OptionRow[]> {
  const chainData = await tradierGet<{
    options: { option: OptionRow[] | OptionRow } | null;
  }>(
    `/markets/options/chains?symbol=${encodeURIComponent(symbol)}&expiration=${expiration}&greeks=true`,
    token, signal
  );
  const raw=chainData.options?.option;
  return Array.isArray(raw)?raw:raw?[raw]:[];
}

// Tradier documents epoch seconds in chain responses; some quote feeds emit ms.
export function tradierEpochIso(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const ms = value < 1e12 ? value * 1000 : value;
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** Open (unexpired) expirations for a symbol, ascending. */
export async function fetchExpirations(symbol: string, token: string, now = new Date(), signal?: AbortSignal): Promise<string[]> {
  const expData = await tradierGet<{ expirations: { date: string[] | string } | null }>(
    `/markets/options/expirations?symbol=${encodeURIComponent(symbol)}`,
    token, signal,
  );
  const raw = expData.expirations?.date;
  return liveExpirations((Array.isArray(raw) ? raw : raw ? [raw] : []).slice().sort(), now);
}

/** Calendar days between two YYYY-MM-DD dates. */
function dte(from: string, to: string): number {
  const t = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((t(to) - t(from)) / 86_400_000);
}

export interface ChainRangeResult {
  rows: OptionRow[];
  /** Expirations requested (within the DTE range). */
  expirations: string[];
  /** Expirations whose chain request failed. */
  failed: { expiration: string; error: string }[];
  error?: string;
}

/**
 * Chains for EVERY open expiration whose days-to-expiration from `today`
 * falls in [minDte, maxDte] and that is after `notBefore` (if given), capped
 * at `maxExpirations` nearest. Requests run in parallel; a failed
 * expiration is reported, never silently dropped.
 */
export async function fetchChainsInRange(
  symbol: string,
  opts: { today: string; minDte: number; maxDte: number; notBefore?: string; maxExpirations?: number; now?: Date; signal?: AbortSignal },
): Promise<ChainRangeResult> {
  const token = getToken();
  if (!token) return { rows: [], expirations: [], failed: [], error: 'Tradier not connected (TRADIER_TOKEN missing)' };
  let all: string[];
  try {
    all = await fetchExpirations(symbol, token, opts.now, opts.signal);
  } catch (e) {
    return { rows: [], expirations: [], failed: [], error: `Tradier expirations failed: ${String(e)}` };
  }
  const expirations = all
    .filter((e) => dte(opts.today, e) >= opts.minDte && dte(opts.today, e) <= opts.maxDte && (!opts.notBefore || e > opts.notBefore))
    .slice(0, opts.maxExpirations ?? 6);
  const settled = await Promise.allSettled(expirations.map((e) => fetchChain(symbol, e, token, opts.signal)));
  const rows: OptionRow[] = [];
  const failed: ChainRangeResult['failed'] = [];
  settled.forEach((r, i) => (r.status === 'fulfilled' ? rows.push(...r.value) : failed.push({ expiration: expirations[i], error: String(r.reason) })));
  return { rows, expirations, failed, error: expirations.length && failed.length === expirations.length ? 'All chain requests failed' : undefined };
}

/** Nearest expirations fetched in penny mode. */
export const PENNY_EXPIRATIONS = 3;

export async function fetchTradierOptions(
  symbol: string,
  filter?: TradierOptionsFilter
): Promise<TradierOptionsResult> {
  const token = getToken();
  if (!token) {
    return {
      contracts: [],
      sourceError: 'Tradier not connected',
      source: 'Tradier',
      lastUpdated: new Date().toISOString(),
    };
  }

  const now = new Date().toISOString();

  let expirations: string[];
  try {
    const expData = await tradierGet<{
      expirations: { date: string[] | string } | null;
    }>(`/markets/options/expirations?symbol=${encodeURIComponent(symbol)}`, token, filter?.signal);
    const raw=expData.expirations?.date;
    // Never pick a past or already-closed expiration as "nearest".
    expirations=liveExpirations((Array.isArray(raw)?raw:raw?[raw]:[]).slice().sort());
  } catch (err) {
    return {
      contracts: [],
      sourceError: `Tradier expirations failed: ${String(err)}`,
      source: 'Tradier',
      lastUpdated: now,
    };
  }

  if (!expirations.length) {
    return {
      contracts: [],
      sourceError: `No open (unexpired) expirations found for ${symbol}`,
      source: 'Tradier',
      lastUpdated: now,
    };
  }

  // Penny mode: the nearest PENNY_EXPIRATIONS expirations within 14 calendar days (cheap contracts
  // often sit one or two weeklies out); otherwise the nearest expiration only.
  const todayEt = etWallClock(new Date()).ymd;
  const near = expirations.filter((e) => dte(todayEt, e) <= 14);
  const expirationsToFetch = filter?.pennyMode ? (near.length ? near : expirations).slice(0, PENNY_EXPIRATIONS) : [expirations[0]];

  // Fetch the expirations in parallel — serial requests made every scan slow.
  const settled = await Promise.allSettled(expirationsToFetch.map((exp) => fetchChain(symbol, exp, token, filter?.signal)));
  const allOptions: OptionRow[] = [];
  for (const s of settled) if (s.status === 'fulfilled') allOptions.push(...s.value);
  // In penny mode one failed expiration is tolerated; with a single expiration it is an error.
  if (settled.every((r) => r.status === 'rejected')) {
    return {
      contracts: [],
      sourceError: `Tradier chain fetch failed: ${settled.map((r) => r.status === 'rejected' ? String(r.reason) : '').join('; ')}`,
      source: 'Tradier',
      lastUpdated: now,
    };
  }

  const minDelta = filter?.minDelta ?? 0.20;
  const maxDelta = filter?.maxDelta ?? 0.70;
  const minVol = filter?.pennyMode ? 1 : 50;
  const minOI = filter?.pennyMode ? 10 : 100;

  const contracts: TradierContract[] = [];

  for (const opt of allOptions) {
    if (opt.contract_size !== 100 || (opt.option_type !== 'call' && opt.option_type !== 'put')) continue;
    const delta = opt.greeks?.delta ?? null;
    const volume = opt.volume ?? null;
    const oi = opt.open_interest ?? null;

    if (delta === null || !Number.isFinite(delta)) continue;
    const absDelta = Math.abs(delta);
    if (absDelta < minDelta || absDelta > maxDelta) continue;
    // Missing liquidity data is a rejection, not a pass.
    if (volume === null || volume < minVol) continue;
    if (oi === null || oi < minOI) continue;

    if (filter?.minAsk !== undefined || filter?.maxAsk !== undefined) {
      // Price filters use the ASK — what a buyer actually pays — never the mid.
      const ask = opt.ask ?? null;
      if (ask === null || !(opt.bid > 0)) continue;
      if (filter.minAsk !== undefined && ask < filter.minAsk) continue;
      if (filter.maxAsk !== undefined && ask > filter.maxAsk) continue;
    }

    contracts.push({
      symbol: opt.symbol,
      expiration: opt.expiration_date,
      strike: opt.strike,
      type: opt.option_type === 'call' ? 'call' : 'put',
      delta,
      gamma: opt.greeks?.gamma ?? null,
      theta: opt.greeks?.theta ?? null,
      vega: opt.greeks?.vega ?? null,
      iv: opt.greeks?.mid_iv ?? null,
      volume,
      openInterest: oi,
      bid: opt.bid ?? null,
      ask: opt.ask ?? null,
      greeksUpdated: opt.greeks?.updated_at ?? '',
      bidTime: tradierEpochIso(opt.bid_date),
      askTime: tradierEpochIso(opt.ask_date),
    });
  }

  contracts.sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));

  return { contracts, source: 'Tradier', lastUpdated: now, gammaLegs: filter?.includeGamma ? allOptions.filter(o=>o.option_type==='call'||o.option_type==='put').map(o=>({strike:o.strike,expiration:o.expiration_date,side:o.option_type==='call'?'call':'put',gamma:o.greeks?.gamma??null,openInterest:o.open_interest??null,updatedAt:o.greeks?.updated_at??null,multiplier:o.contract_size})) : undefined, failedExpirations: expirationsToFetch.filter((_, i) => settled[i].status === 'rejected'), activity:summarizeActivity(allOptions.filter(o=>o.option_type==='call'||o.option_type==='put').map(o=>({strike:o.strike,side:o.option_type==='call'?'call':'put',expiration:o.expiration_date,volume:o.volume??null,openInterest:o.open_interest??null,bid:o.bid??null,ask:o.ask??null}))) };
}

type QuoteRow = {
  symbol: string;
  last: number | null;
  change: number | null;
  change_percentage: number | null;
  volume: number | null;
  average_volume: number | null;
  high: number | null;
  low: number | null;
  open: number | null;
  trade_date: number | null; // epoch millis
  exch?: string | null;
  prevclose?: number | null;
};

/**
 * Live equity quotes straight from Tradier's brokerage feed — no 15–20 min
 * delay like the Finviz/Yahoo scrape path, since Tradier account holders get
 * real-time NBBO/last-trade data by default.
 */
export async function fetchTradierQuotes(symbols: string[]): Promise<TradierQuotesResult> {
  const now = new Date().toISOString();
  const token = getToken();
  if (!token) {
    return { quotes: [], sourceError: 'Tradier not connected', source: 'Tradier', lastUpdated: now };
  }
  if (symbols.length === 0) {
    return { quotes: [], source: 'Tradier', lastUpdated: now };
  }

  let rows: QuoteRow[];
  try {
    const data = await tradierGet<{ quotes: { quote: QuoteRow | QuoteRow[] } | null }>(
      `/markets/quotes?symbols=${encodeURIComponent(symbols.join(','))}&greeks=false`,
      token, AbortSignal.timeout(6000)
    );
    const raw = data.quotes?.quote;
    rows = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
  } catch (err) {
    return { quotes: [], sourceError: `Tradier quotes failed: ${String(err)}`, source: 'Tradier', lastUpdated: now };
  }

  const quotes: TradierQuote[] = rows.map((r) => ({
    symbol: r.symbol,
    price: r.last ?? null,
    change: r.change ?? null,
    changePercent: r.change_percentage ?? null,
    volume: r.volume ?? null,
    avgVolume: r.average_volume ?? null,
    high: r.high ?? null,
    low: r.low ?? null,
    open: r.open ?? null,
    quoteTime: tradierEpochIso(r.trade_date),
    exchange: r.exch ?? null,
    prevClose: r.prevclose ?? null,
  }));

  return { quotes, source: 'Tradier', lastUpdated: now };
}

