/**
 * Checks for the Tiingo BOATS overnight bar source: forward-filled
 * zero-volume minutes and malformed rows are dropped (never shown as prints),
 * and a missing BOATS entitlement becomes a clear reason, not empty data.
 * Run: npx tsx scripts/check-tiingo.ts
 */
import { SCAN_PAUSE_MESSAGE, scanPaused } from '../lib/scanHours';
import { boatsCalloutSession, calloutSession, inCalloutSession } from '../lib/overnightSession';
import { HOURLY_BUDGET, SNAPSHOT_HOURLY_BUDGET, PAUSE_MS, TIINGO_REFRESH_S, TIINGO_SYMBOLS, addDays, fetchTiingoOvernightBars, tiingoBarsUrl, parseTiingoBars, resetTiingoGuards, tiingoErrorText, tiingoKey, tiingoGetJson, fetchBoatsSnapshots } from '../lib/marketData/tiingo';

import {readRadarNews,readTickerRadarNews} from '../lib/radarNewsSource';
import {finnhubSetupMessage} from '../lib/finnhubAccess';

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
  resetTiingoGuards();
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
  check('requests BOATS 1-minute bars from the session start date', !!s && s.url.startsWith('https://api.tiingo.com/boats/aapl/prices?startDate=2026-12-08&endDate=2026-12-10&resampleFreq=1min'), s);
  check('endDate reaches past the UTC midnight of an 8 PM ET start', !!s && s.url.includes('endDate=2026-12-10'), s);
  check('addDays crosses month and year ends', addDays('2026-12-31', 2) === '2027-01-02' && addDays('2026-02-27', 2) === '2026-03-01');
  check('url for a Friday-evening session start', tiingoBarsUrl('IBIT', '2026-12-11').includes('/boats/ibit/prices?startDate=2026-12-11&endDate=2026-12-13'));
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

  // ── Free-plan guards: 50 requests/hour ──
  let calls = 0;
  const counting = (status: number, body: string) =>
    (async () => {
      calls += 1;
      return new Response(body, { status });
    }) as typeof fetch;
  const H = Date.parse('2026-12-09T03:00:00Z');

  resetTiingoGuards();
  calls = 0;
  globalThis.fetch = counting(200, JSON.stringify(rows));
  for (let i = 0; i < 60; i++) await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H + i * 1000);
  check(`never more than ${HOURLY_BUDGET} requests in one clock hour`, calls === HOURLY_BUDGET, calls);
  check('existing minute-bar budget remains 45/hour', HOURLY_BUDGET === 45);
  const over = await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H + 59 * 60_000);
  check('over budget → no bars + reason, no request', over.bars.length === 0 && /budget/.test(over.error ?? '') && calls === HOURLY_BUDGET);
  const next = await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H + 60 * 60_000);
  check('budget resets at the next hour', next.error === null && calls === HOURLY_BUDGET + 1);
  const scansPerClockHour = Math.ceil(3600 / TIINGO_REFRESH_S);
  check(`${TIINGO_SYMBOLS.length} tickers every ${TIINGO_REFRESH_S / 60} min fits the budget in any clock hour`, TIINGO_SYMBOLS.length * scansPerClockHour <= HOURLY_BUDGET, TIINGO_SYMBOLS.length * scansPerClockHour);
  check('overnight tickers', TIINGO_SYMBOLS.join() === 'SPY,QQQ,IWM,IBIT');

  resetTiingoGuards();
  calls = 0;
  globalThis.fetch = counting(403, JSON.stringify({ detail: ent }));
  await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H);
  for (const sym of ['QQQ', 'IWM', 'IBIT']) await fetchTiingoOvernightBars(sym, '2026-12-08', 'k', H + 1000);
  check('after a 403, later calls are paused (1 request, not 4)', calls === 1, calls);
  const stillPaused = await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H + PAUSE_MS - 1000);
  check('paused calls still explain why', /BOATS add-on/.test(stillPaused.error ?? '') && calls === 1);
  globalThis.fetch = counting(200, JSON.stringify(rows));
  const resumed = await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H + PAUSE_MS + 1000);
  check('calls resume after the pause', resumed.error === null && calls === 2);

  resetTiingoGuards();
  calls = 0;
  globalThis.fetch = counting(429, '');
  await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H);
  await fetchTiingoOvernightBars('QQQ', '2026-12-08', 'k', H + 5000);
  check('after a 429, later calls are paused', calls === 1);

  resetTiingoGuards();
  calls = 0;
  globalThis.fetch = counting(502, '');
  await fetchTiingoOvernightBars('SPY', '2026-12-08', 'k', H);
  await fetchTiingoOvernightBars('QQQ', '2026-12-08', 'k', H + 5000);
  check('a 5xx does not pause (transient)', calls === 2);
  resetTiingoGuards();
  globalThis.fetch = realFetch;

  // Batched quote requests have a distinct budget: frequent snapshots cannot starve bars.
  resetTiingoGuards();
  calls=0;globalThis.fetch=counting(200,JSON.stringify([{ticker:'spy',last:600}]));
  for(let i=0;i<SNAPSHOT_HOURLY_BUDGET;i++)await fetchBoatsSnapshots(['SPY','QQQ'],'boats-key',H+i);
  const exhausted=await fetchBoatsSnapshots(['SPY'],'boats-key',H+SNAPSHOT_HOURLY_BUDGET);
  check('snapshot hourly cap enforced',calls===SNAPSHOT_HOURLY_BUDGET&&!!exhausted.error);
  globalThis.fetch=counting(200,JSON.stringify(rows));
  const separateBars=await fetchTiingoOvernightBars('SPY','2026-12-08','boats-key',H+1000);
  check('snapshot saturation does not consume the minute-bar budget',separateBars.error===null&&calls===SNAPSHOT_HOURLY_BUDGET+1);
  resetTiingoGuards();globalThis.fetch=realFetch;

  // News errors must never spend or pause the BOATS request budget.
  resetTiingoGuards();
  const seenProviders: {url:string;auth:string|null;finn:string|null}[]=[];
  const stamp=Date.now();
  globalThis.fetch=(async (url:RequestInfo|URL,init?:RequestInit)=>{
    const u=String(url),h=new Headers(init?.headers);
    seenProviders.push({url:u,auth:h.get('Authorization'),finn:h.get('X-Finnhub-Token')});
    if(u.startsWith('https://finnhub.io/'))return new Response('{}',{status:401});
    if(u.startsWith('https://feeds.finance.yahoo.com/'))return new Response('<rss><channel><item><title>RKLB announces contract</title><link>https://example.test/story</link><pubDate>'+new Date(stamp-60000).toUTCString()+'</pubDate></item></channel></rss>');
    return new Response(JSON.stringify([{ticker:'spy',last:600,bidPrice:599.99,askPrice:600.01,lastSaleTimestamp:new Date(stamp).toISOString(),quoteTimestamp:new Date(stamp).toISOString()}]));
  }) as typeof fetch;
  const publicNews=await readRadarNews(new Date(stamp),null);
  check('public headline scan cannot call licensed providers',publicNews.rows.length===0&&seenProviders.length===0);
  const invalidNews=await tiingoGetJson('/tiingo/news?limit=100','boats-only',stamp);
  const invalidCrypto=await tiingoGetJson('/tiingo/crypto/prices','boats-only',stamp);
  check('non-BOATS paths blocked before request / quota',!!invalidNews.error&&!!invalidCrypto.error&&seenProviders.length===0);
  const rejectedNews=await readRadarNews(new Date(stamp),'finn-only');
  check('Finnhub handles news errors using only Finnhub token',!!rejectedNews.error&&seenProviders[0]?.finn==='finn-only'&&seenProviders[0]?.auth===null);
  const backup=await readTickerRadarNews('RKLB',null,stamp,AbortSignal.timeout(4000),null);
  check('public ticker fallback uses no private credentials',backup.news?.symbol==='RKLB'&&seenProviders[1]?.finn===null&&seenProviders[1]?.auth===null);
  const boats=await fetchBoatsSnapshots(['SPY'],'boats-only',stamp);
  check('BOATS snapshots still succeed immediately after Finnhub 401',boats.error===null&&boats.snapshots[0]?.last===600&&seenProviders[2]?.auth==='Token boats-only'&&seenProviders[2]?.finn===null);
  check('missing config diagnostics identify variable but not value',finnhubSetupMessage(null,'secret')?.includes('FINNHUB_API_KEY')===true&&finnhubSetupMessage('finn-only','short')?.includes('MOONSHOT_PRIVATE_ACCESS_KEY')===true&&finnhubSetupMessage('finn-only','valid-private-secret-1234')===null);
  resetTiingoGuards();
  globalThis.fetch=realFetch;

  // ── 8 PM start with BOATS (ET = UTC-5 in December) ──
  const bs = (iso: string) => boatsCalloutSession(new Date(iso));
  const wed830 = bs('2026-12-10T01:30:00Z'); // Wed Dec 9, 8:30 PM ET
  check('BOATS: Wed 8:30 PM ET is overnight for Thu', wed830.kind === 'OVERNIGHT' && wed830.tradingDate === '2026-12-10' && wed830.startDate === '2026-12-09' && wed830.startMinute === 1200);
  check('without BOATS, 8:30 PM stays the pause', calloutSession(new Date('2026-12-10T01:30:00Z')).kind === 'CLOSED');
  const wed10 = bs('2026-12-10T03:00:00Z');
  check('BOATS: 10 PM session starts at 8 PM', wed10.kind === 'OVERNIGHT' && wed10.startMinute === 1200 && wed10.deadlineMinute === 235);
  check('without BOATS, 10 PM session still starts at 9 PM', calloutSession(new Date('2026-12-10T03:00:00Z')).startMinute === 1260);
  const thu2am = bs('2026-12-10T07:00:00Z');
  check('BOATS: 2 AM keeps the 8 PM start of the night before', thu2am.kind === 'OVERNIGHT' && thu2am.startDate === '2026-12-09' && thu2am.startMinute === 1200);
  check('BOATS: Wed 7:59 PM is still after-hours', bs('2026-12-10T00:59:00Z').kind === 'AFTER_HOURS');
  check('BOATS: Fri 8:30 PM closed (no Saturday session)', bs('2026-12-12T01:30:00Z').kind === 'CLOSED');
  check('BOATS: Sun 8:30 PM opens the week', bs('2026-12-14T01:30:00Z').kind === 'OVERNIGHT');
  check('BOATS: 4:30 AM is pre-market', bs('2026-12-10T09:30:00Z').kind === 'PREMARKET');
  const sec = (iso: string) => Date.parse(iso) / 1000;
  check('BOATS session includes the 8:05 PM bar', inCalloutSession(sec('2026-12-10T01:05:00Z'), wed10));
  check('BOATS session includes the 3:59 AM bar', inCalloutSession(sec('2026-12-10T08:59:00Z'), wed10));
  check('BOATS session excludes 7:59 PM and 4:00 AM', !inCalloutSession(sec('2026-12-10T00:59:00Z'), wed10) && !inCalloutSession(sec('2026-12-10T09:00:00Z'), wed10));
  check('plain overnight session still excludes the 8:05 PM bar', !inCalloutSession(sec('2026-12-10T01:05:00Z'), calloutSession(new Date('2026-12-10T03:00:00Z'))));

  // ── Scanner hours: 8 PM–midnight, paused midnight–6 AM ──
  check('scan: overnight 8:00 PM on', scanPaused('OVERNIGHT', 1200) === null);
  check('scan: overnight 11:59 PM on', scanPaused('OVERNIGHT', 1439) === null);
  check('scan: overnight 12:00 AM paused', scanPaused('OVERNIGHT', 0) === SCAN_PAUSE_MESSAGE);
  check('scan: overnight 3:59 AM paused', scanPaused('OVERNIGHT', 239) !== null);
  check('scan: pre-market 4:00–5:59 AM paused', scanPaused('PREMARKET', 240) !== null && scanPaused('PREMARKET', 359) !== null);
  check('scan: pre-market 6:00 AM on', scanPaused('PREMARKET', 360) === null);
  check('scan: regular and after-hours never paused', scanPaused('REGULAR', 600) === null && scanPaused('AFTER_HOURS', 1100) === null);

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall Tiingo checks passed');
}
main();
