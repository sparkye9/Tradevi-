/**
 * Direct Yahoo Finance v8 chart API — no API key required.
 * Used as a fallback when Finnhub is unavailable or not configured.
 * Data is ~15-20 minutes delayed for US markets.
 */

const YF_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';

const YF_INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '2m': '2m', '5m': '5m', '15m': '15m', '30m': '30m',
  '60m': '60m', '1h': '60m', '1d': '1d', '5d': '5d', '1wk': '1wk', '1mo': '1mo',
};

const PERIOD_TO_DAYS: Record<string, number> = {
  '1d': 1, '5d': 5, '10d': 10, '1mo': 30, '59d': 59, '3mo': 90,
  '6mo': 180, '1y': 365, '2y': 730, '5y': 1825,
};

export interface YFCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export async function fetchYahooCandles(
  symbol: string,
  period = '3mo',
  interval = '1d',
  includePrePost = false,
  signal?: AbortSignal,
): Promise<{ candles: YFCandle[]; dataSource: 'yahoo_delayed' }> {
  const yfInterval = YF_INTERVAL_MAP[interval] ?? '1d';
  const days = PERIOD_TO_DAYS[period] ?? 90;
  const now  = Math.floor(Date.now() / 1000);
  const from = now - days * 86400;

  const url = `${YF_BASE}/${encodeURIComponent(symbol)}?period1=${from}&period2=${now}&interval=${yfInterval}&includePrePost=${includePrePost ? 'true' : 'false'}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; TradingApp/1.0)',
      'Accept': 'application/json',
    },
    cache: 'no-store', signal,
  });

  if (!res.ok) {
    throw new Error(`Yahoo Finance ${res.status} for ${symbol} — market may be closed or symbol invalid`);
  }

  const text = await res.text();
  if (text.trimStart().startsWith('<')) {
    throw new Error(`Yahoo Finance returned an HTML page for ${symbol} — rate-limited or blocked`);
  }
  const json = JSON.parse(text);
  const result = json?.chart?.result?.[0];
  if (!result) {
    const errMsg = json?.chart?.error?.description ?? 'No data returned';
    throw new Error(`Yahoo Finance: ${errMsg}`);
  }

  const timestamps: number[] = result.timestamp ?? [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const opens:   (number | null)[] = quote.open   ?? [];
  const highs:   (number | null)[] = quote.high   ?? [];
  const lows:    (number | null)[] = quote.low    ?? [];
  const closes:  (number | null)[] = quote.close  ?? [];
  const volumes: (number | null)[] = quote.volume ?? [];

  const candles = parseYahooBars(timestamps, opens, highs, lows, closes, volumes);

  if (candles.length === 0) {
    throw new Error(`No valid candles for ${symbol} — market may be closed`);
  }

  return { candles, dataSource: 'yahoo_delayed' };
}

/**
 * Build candles from Yahoo's parallel arrays. A bar is kept only when all four
 * prices are finite and positive and high ≥ max(open, close) ≥ min(open, close)
 * ≥ low — a null high/low used to slip through as 0 and corrupt swings / ATR.
 */
export function parseYahooBars(
  timestamps: number[],
  opens: (number | null)[],
  highs: (number | null)[],
  lows: (number | null)[],
  closes: (number | null)[],
  volumes: (number | null)[],
): YFCandle[] {
  const out: YFCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i], h = highs[i], l = lows[i], c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (![o, h, l, c].every((n) => Number.isFinite(n) && n > 0)) continue;
    if (h < Math.max(o, c) - 1e-9 || l > Math.min(o, c) + 1e-9 || h < l) continue;
    out.push({ time: timestamps[i], open: o, high: h, low: l, close: c, volume: volumes[i] ?? 0 });
  }
  return out;
}

