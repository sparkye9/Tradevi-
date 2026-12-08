import { summarizeActivity, type ActivitySummary } from './activity';
import { liveExpirations } from './marketData/session';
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
}

export interface TradierOptionsResult {
  contracts: TradierContract[];
  activity?: ActivitySummary;
  sourceError?: string;
  source: string;
  lastUpdated: string;
}

export interface TradierOptionsFilter {
  minDelta?: number;   // abs delta lower bound (default 0.20)
  maxDelta?: number;   // abs delta upper bound (default 0.70)
  minMid?: number;     // min mid price per share (default none)
  maxMid?: number;     // max mid price per share (default none)
  pennyMode?: boolean; // relax volume/OI, fetch 2 nearest expirations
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

export async function tradierGet<T>(path: string, token: string): Promise<T> {
  const base = getBaseUrl();
  const resp = await fetch(`${base}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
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
  greeks?: {
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
    mid_iv?: number;
    updated_at?: string;
  };
};

export async function fetchChain(symbol: string, expiration: string, token: string): Promise<OptionRow[]> {
  const chainData = await tradierGet<{
    options: { option: OptionRow[] | OptionRow } | null;
  }>(
    `/markets/options/chains?symbol=${encodeURIComponent(symbol)}&expiration=${expiration}&greeks=true`,
    token
  );
  const raw=chainData.options?.option;
  return Array.isArray(raw)?raw:raw?[raw]:[];
}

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
    }>(`/markets/options/expirations?symbol=${encodeURIComponent(symbol)}`, token);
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

  // Penny mode: fetch nearest 2 expirations to find more cheap OTM options
  const expirationsToFetch = filter?.pennyMode ? expirations.slice(0, 2) : [expirations[0]];

  // Fetch the expirations in parallel — serial requests made every scan slow.
  const settled = await Promise.allSettled(expirationsToFetch.map((exp) => fetchChain(symbol, exp, token)));
  const allOptions: OptionRow[] = [];
  for (const s of settled) if (s.status === 'fulfilled') allOptions.push(...s.value);
  // In penny mode one failed expiration is tolerated; with a single expiration it is an error.
  if (expirationsToFetch.length === 1 && settled[0].status === 'rejected') {
    return {
      contracts: [],
      sourceError: `Tradier chain fetch failed: ${String(settled[0].reason)}`,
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
    const delta = opt.greeks?.delta ?? null;
    const volume = opt.volume ?? null;
    const oi = opt.open_interest ?? null;

    if (delta === null) continue;
    const absDelta = Math.abs(delta);
    if (absDelta < minDelta || absDelta > maxDelta) continue;
    if (volume !== null && volume < minVol) continue;
    if (oi !== null && oi < minOI) continue;

    if (filter?.minMid !== undefined || filter?.maxMid !== undefined) {
      const mid = opt.bid !== null && opt.ask !== null ? (opt.bid + opt.ask) / 2 : null;
      if (mid === null) continue;
      if (filter.minMid !== undefined && mid < filter.minMid) continue;
      if (filter.maxMid !== undefined && mid > filter.maxMid) continue;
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
      greeksUpdated: opt.greeks?.updated_at ?? now,
    });
  }

  contracts.sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));

  return { contracts, source: 'Tradier', lastUpdated: now, activity:summarizeActivity(allOptions.filter(o=>o.option_type==='call'||o.option_type==='put').map(o=>({strike:o.strike,side:o.option_type==='call'?'call':'put',expiration:o.expiration_date,volume:o.volume??null,openInterest:o.open_interest??null,bid:o.bid??null,ask:o.ask??null}))) };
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
      token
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
    quoteTime: r.trade_date ? new Date(r.trade_date).toISOString() : null,
    exchange: r.exch ?? null,
    prevClose: r.prevclose ?? null,
  }));

  return { quotes, source: 'Tradier', lastUpdated: now };
}
