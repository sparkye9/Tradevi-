/**
 * Downloads 1-minute history from Tiingo for the backtest (not part of the app).
 *   overnight: BOATS (Blue Ocean ATS) bars — the exact feed the overnight scan uses.
 *   regular:   IEX bars — IEX-only volume, so volume ratios and VWAP are approximate.
 * Usage: TIINGO_API_KEY=… npx tsx scripts/backtest/fetch.ts <outDir> <startDate> <endDate>
 * Each ticker/feed is one request. Keep total requests well under the 50/hour free limit.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [outDir, startDate, endDate] = process.argv.slice(2);
const key = process.env.TIINGO_API_KEY;
if (!outDir || !startDate || !endDate || !key) throw new Error('usage: TIINGO_API_KEY=… fetch.ts <outDir> <startDate> <endDate>');
// Tiingo returns at most 10,000 rows per request: ~20 overnight sessions or ~25 regular days.
// Fetch longer periods in date chunks with a different SUFFIX each; run.ts merges them.
const list = (v: string | undefined, d: string) => (v ?? d).split(',').filter(Boolean);
const OVERNIGHT = list(process.env.OVERNIGHT, 'SPY,QQQ,IWM,IBIT');
const REGULAR = list(process.env.REGULAR, 'SPY,QQQ,IWM,NVDA,TSLA,AMD,AAPL,META,MSFT,AMZN,PLTR,IBIT,MARA,RIOT,CLSK');
const SUFFIX = process.env.SUFFIX ? `.${process.env.SUFFIX}` : '';
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS ?? 25);

async function get(path: string) {
  const res = await fetch(`https://api.tiingo.com/${path}`, { headers: { Authorization: `Token ${key}` } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as unknown[];
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  let n = 0;
  const jobs: [string, string][] = [
    ...OVERNIGHT.map((s): [string, string] => [`overnight-${s}`, `boats/${s.toLowerCase()}/prices?startDate=${startDate}&endDate=${endDate}&resampleFreq=1min&columns=open,high,low,close,volume`]),
    ...REGULAR.map((s): [string, string] => [`regular-${s}`, `iex/${s.toLowerCase()}/prices?startDate=${startDate}&endDate=${endDate}&resampleFreq=1min&columns=open,high,low,close,volume`]),
  ];
  for (const [name, path] of jobs) {
    if (n >= MAX_REQUESTS) {
      console.log('request cap reached; stopping');
      break;
    }
    n += 1;
    try {
      const rows = await get(path);
      writeFileSync(join(outDir, `${name}${SUFFIX}.json`), JSON.stringify(rows));
      console.log(`${name}${SUFFIX}: ${rows.length} rows${rows.length >= 10000 ? ' (CAPPED — use a shorter date range)' : ''}`);
    } catch (e) {
      console.log(`${name}: ${(e as Error).message}`);
      if (/HTTP 429/.test((e as Error).message)) break;
    }
  }
  console.log(`${n} requests`);
}
main();
