/**
 * End-to-end check of the overnight swing scan with provider responses
 * stubbed at the HTTP layer (shape of real Tradier / Yahoo / calendar
 * responses). Verifies multi-expiration fetching, the exit-day exclusion,
 * budget/freshness gates, provider health, and that no secret is echoed.
 * Run: npx tsx scripts/check-overnight-swing-scan.ts
 */
import { runScan } from '../lib/overnightSwing/scan';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`, extra ?? '');
  }
}

const NOW = new Date('2026-12-10T15:50:00-05:00');
const nowMs = NOW.getTime();
const SECRET = 'tradier-secret-token-xyz';
const calls: string[] = [];

function bars(symbol: string): object[] {
  // 9:30 → 15:45 ET, 5-minute bars. IBIT trends up into the close with rising volume; others drift flat.
  const start = Date.parse('2026-12-10T09:30:00-05:00') / 1000;
  const out: object[] = [];
  const base = symbol === 'IBIT' ? 26 : 100;
  for (let i = 0; i < 76; i++) {
    const step = symbol === 'IBIT' ? 0.012 : 0;
    const o = base + step * i, c = o + step;
    out.push({ time: '', timestamp: start + i * 300, open: o, high: Math.max(o, c) + 0.01, low: Math.min(o, c) - 0.01, close: c, volume: i >= 70 ? 3000 : 1000 });
  }
  return out;
}
function daily(symbol: string) {
  const base = symbol === 'IBIT' ? 25.9 : 100;
  return Array.from({ length: 25 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, open: base, high: base + 0.1, low: base - 0.2, close: base, volume: 76_000 }));
}
function chain(symbol: string, exp: string) {
  if (symbol !== 'IBIT') return [];
  const ts = nowMs - 20_000;
  const mk = (strike: number, delta: number, bid: number, ask: number, extra: object = {}) => ({
    symbol: `IBIT${exp.slice(2).replace(/-/g, '')}C${String(strike * 1000).padStart(8, '0')}`,
    expiration_date: exp, strike, option_type: 'call', bid, ask, volume: 800, open_interest: 3000, bid_date: ts, ask_date: ts,
    greeks: { delta, gamma: 0.3, theta: -0.03, mid_iv: 0.45 }, ...extra,
  });
  return [mk(27, 0.42, 0.4, 0.42), mk(28, 0.18, 0.12, 0.13), mk(26, 0.7, 0.95, 0.97), mk(27.5, 0.3, 0.25, 0.27, { bid_date: nowMs - 3_600_000 })];
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push(url);
  const auth = new Headers(init?.headers).get('authorization') ?? '';
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  if (url.startsWith('https://api.tradier.com/v1/')) {
    if (auth !== `Bearer ${SECRET}`) return json({ fault: 'unauthorized' }, 401);
    const u = new URL(url);
    const sym = u.searchParams.get('symbol') ?? '';
    if (u.pathname.endsWith('/markets/quotes')) {
      const syms = (u.searchParams.get('symbols') ?? '').split(',');
      return json({ quotes: { quote: syms.map((s) => ({ symbol: s, last: s === 'IBIT' ? 26.9 : s === 'VIX' ? 17 : 100, change: 0, change_percentage: 0.1, volume: 1, average_volume: 1, high: 1, low: 1, open: 1, trade_date: nowMs - 10_000, prevclose: 100 })) } });
    }
    if (u.pathname.endsWith('/markets/timesales')) return json({ series: { data: bars(sym) } });
    if (u.pathname.endsWith('/markets/history')) return json({ history: { day: daily(sym) } });
    if (u.pathname.endsWith('/markets/options/expirations')) return json({ expirations: { date: ['2026-12-10', '2026-12-11', '2026-12-18', '2026-12-24', '2026-12-31', '2027-01-15'] } });
    if (u.pathname.endsWith('/markets/options/chains')) return json({ options: { option: chain(sym, u.searchParams.get('expiration') ?? '') } });
    return json({}, 404);
  }
  return json({ error: 'offline' }, 503); // Yahoo, calendar: unavailable in this test
}) as typeof fetch;

(async () => {
  delete process.env.TRADIER_TOKEN;
  const none = await runScan({ budget: 50, symbol: null, minDte: 1, maxDte: 14, minDelta: 0.2 }, NOW);
  check('no Tradier token → UNAVAILABLE, no candidates', none.status === 'UNAVAILABLE' && none.candidates.length === 0, none.status);

  process.env.TRADIER_TOKEN = SECRET;
  process.env.TIINGO_API_KEY = 'boats-only-secret';
  calls.length = 0;
  const r = await runScan({ budget: 50, symbol: null, minDte: 1, maxDte: 14, minDelta: 0.2 }, NOW);
  const text = JSON.stringify(r);
  check('report never contains the token', !text.includes(SECRET));
  check('phase C at 3:50 PM', r.session.phase === 'C_SELECTION', r.session.phase);
  check('exit date Fri 2026-12-11', r.session.exitDate === '2026-12-11');
  const ibit = r.candidates.find((c) => c.symbol === 'IBIT');
  check('IBIT call found', !!ibit && ibit.direction === 'CALL', r.candidates.map((c) => c.symbol + c.direction));
  const chainCalls = calls.filter((u) => u.includes('/options/chains') && u.includes('IBIT')).map((u) => new URL(u).searchParams.get('expiration'));
  check('multi-expiration: fetched 12-18, 12-24 (and later) — never 12-10 or the 12-11 exit day', chainCalls.includes('2026-12-18') && chainCalls.includes('2026-12-24') && !chainCalls.includes('2026-12-10') && !chainCalls.includes('2026-12-11'), chainCalls);
  check('multi-expiration: 1–14 DTE only (no 2027-01-15)', !chainCalls.includes('2027-01-15'));
  const k = ibit?.contract;
  check('contract chosen within budget at the ask', !!k && k.costAtAsk <= 50, k);
  check('contract |delta| ≥ 0.20 (0.18 strike excluded)', !!k && Math.abs(k.delta) >= 0.2 && k.strike !== 28, k?.strike);
  check('stale-quoted strike excluded', !!k && k.strike !== 27.5);
  check('over-budget ITM strike excluded', !!k && k.strike !== 26);
  check('contract carries quote timestamps', !!k && !!k.bidTime && !!k.askTime && k.quoteAgeSec <= 180);
  check('limit on the IBIT tick, ≤ ask', !!k && k.limit <= k.ask && Math.round(k.limit * 100) % 1 === 0);
  check('scenarios present and labeled theoretical', !!ibit?.scenarios && /THEORETICAL/.test(ibit.scenarioNote));
  check('gates listed', !!ibit && ibit.gates.length === 6);
  check('historical-evidence gate blocks all entry callouts even with a liquid contract', r.status === 'RESEARCH' && r.candidates.every(c => c.status !== 'ACTIONABLE' && !c.callout && c.gates.some(g => g.name === 'Historical evidence' && !g.pass)));
  check('ACTIONABLE requires STRONG band', !ibit || ibit.status !== 'ACTIONABLE' || ibit.band === 'STRONG');
  check('callout only when actionable', !ibit || (ibit.status === 'ACTIONABLE') === !!ibit.callout);
  check('Yahoo marked Disconnected (supplemental, failed)', r.providers.some((p) => p.provider === 'Yahoo Finance' && p.state === 'Disconnected'));
  check('BTC uses supplemental Yahoo, never sends BOATS key to other products', calls.some(u=>u.includes('/BTC-USD?')) && !calls.some(u=>u.includes('api.tiingo.com')) && r.providers.some(p=>p.role.includes('BTC driver')&&p.state==='Disconnected'));
  check('calendar marked Disconnected', r.providers.some((p) => p.provider === 'Economic calendar' && p.state === 'Disconnected'));
  check('flat symbols rejected with a reason', r.rejections.some((x) => x.symbol === 'SPY' && x.reason.length > 10), r.rejections.slice(0, 3));
  check('score is not called a probability', r.rules.scoreIsProbability === false && r.disclosures.some((d) => /NOT probabilities/.test(d)));
  check('top 3 at most', r.candidates.length <= 3);

  // Bad token → Tradier 401 → UNAVAILABLE, Unauthorized
  process.env.TRADIER_TOKEN = 'wrong';
  const bad = await runScan({ budget: 50, symbol: 'IBIT', minDte: 1, maxDte: 14, minDelta: 0.2 }, NOW);
  check('rejected token → UNAVAILABLE + Unauthorized', bad.status === 'UNAVAILABLE' && bad.providers.some((p) => p.state === 'Unauthorized'), bad.providers);

  // Weekend → no live options, research only
  process.env.TRADIER_TOKEN = SECRET;
  const sat = await runScan({ budget: 50, symbol: 'IBIT', minDte: 1, maxDte: 14, minDelta: 0.2 }, new Date('2026-12-12T15:50:00-05:00'));
  check('weekend → RESEARCH, no contract', sat.status === 'RESEARCH' && sat.candidates.every((c) => !c.contract), sat.status);

  globalThis.fetch = realFetch;
  if (failed) {
    console.error(`\n${failed} overnight swing scan check(s) FAILED`);
    process.exit(1);
  }
  console.log('\nAll overnight swing scan checks passed.');
})();
