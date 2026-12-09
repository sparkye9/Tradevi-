/**
 * Checks for the Tiingo BOATS overnight bar source: forward-filled
 * zero-volume minutes and malformed rows are dropped (never shown as prints),
 * and a missing BOATS entitlement becomes a clear reason, not empty data.
 * Run: npx tsx scripts/check-tiingo.ts
 */
import { fetchTiingoOvernightBars, parseTiingoBars, tiingoErrorText, tiingoKey } from '../lib/marketData/tiingo';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`, extra ?? '');
  }
}

// Shape captured from Tiingo's /iex/<t>/prices (BOATS uses the same bar endpoint pattern).
const rows = [
  { date: '2026-12-09T03:02:00.000Z', open: 353.32, high: 353.4, low: 353.3, close: 353.35, volume: 80.0 },
  { date: '2026-12-09T03:00:00.000Z', open: 354.0, high: 354.1, low: 353.9, close: 354.05, volume: 1200.0 },
  { date: '2026-12-09T03:01:00.000Z', open: 354.05, high: 354.05, low: 354.05, close: 354.05, volume: 0.0 }, // forward fill
  { date: 'not a date', open: 1, high: 1, low: 1, close: 1, volume: 5 },
  { date: '2026-12-09T03:03:00.000Z', open: 353, high: 352, low: 353.5, close: 353, volume: 10 }, // high < low
  { date: '2026-12-09T03:04:00.000Z', open: 353, high: 354, low: 352, close: 355, volume: 10 }, // close above high
  { date: '2026-12-09T03:05:00.000Z', open: 353, high: 354, low: 352, close: 353 }, // no volume
  { date: '2026-12-09T03:06:00.000Z', open: null, high: 354, low: 352, close: 353, volume: 3 },
  null,
];
const bars = parseTiingoBars(rows);
check('keeps only real, well-formed trade bars', bars.length === 2, bars);
check('sorted by time ascending', bars[0]?.time < bars[1]?.time);
check('first bar time is epoch seconds of the date', bars[0]?.time === Date.parse('2026-12-09T03:00:00Z') / 1000);
check('zero-volume forward-filled minute dropped', !bars.some((b) => b.time === Date.parse('2026-12-09T03:01:00Z') / 1000));
check('OHLCV carried through unchanged', bars[1]?.close === 353.35 && bars[1]?.volume === 80);
check('non-array payload → no bars', parseTiingoBars({ detail: 'x' }).length === 0 && parseTiingoBars(null).length === 0);

const ent = 'You do not have the BOATS entitlement. Individuals can activate it here';
check('missing BOATS add-on is named', /BOATS add-on/.test(tiingoErrorText(403, JSON.stringify({ detail: ent }))));
check('bad key is named', /rejected the API key/.test(tiingoErrorText(401, '')));
check('rate limit is named', /rate limit/.test(tiingoErrorText(429, '')));
check('other HTTP errors carry the status', /HTTP 502/.test(tiingoErrorText(502, '')));

const prevKey = process.env.TIINGO_API_KEY;
delete process.env.TIINGO_API_KEY;
check('no key → null', tiingoKey() === null);
process.env.TIINGO_API_KEY = '  ';
check('blank key → null', tiingoKey() === null);
if (prevKey === undefined) delete process.env.TIINGO_API_KEY;
else process.env.TIINGO_API_KEY = prevKey;

async function main() {
  const realFetch = globalThis.fetch;
  let seen: { url: string; auth: string | null } | null = null;
  const fake = (status: number, body: string) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(url), auth: new Headers(init?.headers).get('authorization') };
      return new Response(body, { status });
    }) as typeof fetch;

  globalThis.fetch = fake(200, JSON.stringify(rows));
  const ok = await fetchTiingoOvernightBars('AAPL', '2026-12-08', 'k123');
  const s = seen as { url: string; auth: string | null } | null;
  check('requests BOATS 1-minute bars from the session start date', !!s && s.url.startsWith('https://api.tiingo.com/boats/aapl/prices?startDate=2026-12-08&resampleFreq=1min'), s);
  check('key sent in the Authorization header, not the URL', !!s && s.auth === 'Token k123' && !s.url.includes('k123'));
  check('success returns parsed bars', ok.error === null && ok.bars.length === 2);

  globalThis.fetch = fake(403, JSON.stringify({ detail: ent }));
  const denied = await fetchTiingoOvernightBars('AAPL', '2026-12-08', 'k');
  check('403 without entitlement → no bars + reason', denied.bars.length === 0 && /BOATS add-on/.test(denied.error ?? ''));

  globalThis.fetch = fake(200, '<html>');
  const junk = await fetchTiingoOvernightBars('AAPL', '2026-12-08', 'k');
  check('unparseable body → no bars + reason', junk.bars.length === 0 && !!junk.error);

  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;
  const down = await fetchTiingoOvernightBars('AAPL', '2026-12-08', 'k');
  check('network failure → no bars + reason', down.bars.length === 0 && !!down.error);
  globalThis.fetch = realFetch;

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall Tiingo checks passed');
}
main();
