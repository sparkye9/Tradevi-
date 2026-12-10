/**
 * Checks for the Overnight Swing engine: session clock (DST, weekends,
 * holidays, early closes), per-symbol options cutoffs, the contract gates,
 * setup analysis, market read, monitoring and the BOATS snapshot parser.
 * Run: npx tsx scripts/check-overnight-swing.ts
 */
import { entryWindow, optionsCutoffMinute, roundToTick, swingClock, nextTradingDay } from '../lib/overnightSwing/hours';
import { NO_CONTRACT_MESSAGE, evaluateContract, scenarios, selectContract } from '../lib/overnightSwing/contracts';
import { analyzeSetup, band, classifyIndex, marketRead, type Bar, type DailyBar } from '../lib/overnightSwing/setup';
import { bsPrice, RISK_FREE } from '../lib/overnightSwing/blackScholes';
import { exitPlan, monitorPosition } from '../lib/overnightSwing/monitor';
import { parseBoatsSnapshots } from '../lib/marketData/tiingo';
import type { OptionRow } from '../lib/tradier';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`, extra ?? '');
  }
}
// EST (UTC-5) in December; EDT (UTC-4) in July.
const est = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00-05:00`);
const edt = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00-04:00`);

// ── Session clock ──
check('15:10 → A (market intelligence)', swingClock(est('2026-12-10', '15:10')).phase === 'A_INTEL');
check('15:35 → B (discovery)', swingClock(est('2026-12-10', '15:35')).phase === 'B_DISCOVERY');
check('15:50 → C (selection)', swingClock(est('2026-12-10', '15:50')).phase === 'C_SELECTION');
check('16:11 → C (late-close names still open)', swingClock(est('2026-12-10', '16:11')).phase === 'C_SELECTION');
check('16:12 → D (3 min before 4:15)', swingClock(est('2026-12-10', '16:12')).phase === 'D_OVERNIGHT');
check('Thu entry → exits Fri', swingClock(est('2026-12-10', '15:50')).exitDate === '2026-12-11');
check('Fri entry → exits Mon (weekend)', swingClock(est('2026-12-11', '15:50')).exitDate === '2026-12-14');
check('Christmas Eve (early close) entry → exits Mon Dec 28 (holiday skipped)', swingClock(est('2026-12-24', '12:50')).exitDate === '2026-12-28');
check('early close: 12:50 → C', swingClock(est('2026-12-24', '12:50')).phase === 'C_SELECTION');
check('early close: 13:13 → D', swingClock(est('2026-12-24', '13:13')).phase === 'D_OVERNIGHT');
check('early close: 11:30 → IDLE', swingClock(est('2026-12-24', '11:30')).phase === 'IDLE');
check('holiday → CLOSED', swingClock(est('2026-12-25', '15:50')).phase === 'CLOSED');
check('Saturday → CLOSED, held position exits Monday', swingClock(est('2026-12-12', '10:00')).phase === 'CLOSED' && swingClock(est('2026-12-12', '10:00')).heldExitDate === '2026-12-14');
check('DST (July, EDT): 15:50 → C', swingClock(edt('2026-07-15', '15:50')).phase === 'C_SELECTION');
check('DST: 9:45 → E exit window', swingClock(edt('2026-07-15', '09:45')).phase === 'E_EXIT');
check('pre-open 7:00 → D, held exit today', (() => { const c = swingClock(est('2026-12-11', '07:00')); return c.phase === 'D_OVERNIGHT' && c.heldExitDate === '2026-12-11'; })());
check('nextTradingDay over July 4th (observed Jul 5 2027)', nextTradingDay('2027-07-02') === '2027-07-06');

// ── Cutoffs / entry window ──
check('SPY cutoff 4:15', optionsCutoffMinute('SPY', '2026-12-10') === 975);
check('NVDA cutoff 4:00', optionsCutoffMinute('NVDA', '2026-12-10') === 960);
check('SPY early-close cutoff 1:15', optionsCutoffMinute('SPY', '2026-12-24') === 795);
check('holiday cutoff null', optionsCutoffMinute('SPY', '2026-12-25') === null);
check('SPY 15:44 → not yet', !entryWindow('SPY', est('2026-12-10', '15:44')).allowed);
check('SPY 15:45 → allowed', entryWindow('SPY', est('2026-12-10', '15:45')).allowed);
check('SPY 16:05 → allowed (late close)', entryWindow('SPY', est('2026-12-10', '16:05')).allowed);
check('SPY 16:12 → closed (3-min buffer)', !entryWindow('SPY', est('2026-12-10', '16:12')).allowed);
check('NVDA 15:56 → allowed', entryWindow('NVDA', est('2026-12-10', '15:56')).allowed);
check('NVDA 15:57 → closed (3 min before 4:00)', !entryWindow('NVDA', est('2026-12-10', '15:57')).allowed);
check('NVDA 16:05 → closed, says not late-close eligible', /not late-close/.test(entryWindow('NVDA', est('2026-12-10', '16:05')).reason));
check('unknown symbol → no entry', !entryWindow('TSLA', est('2026-12-10', '15:50')).allowed);
check('weekend → no entry', !entryWindow('SPY', est('2026-12-12', '15:50')).allowed);
check('tick: IBIT 3.12 → 3.10 (nickel above $3)', roundToTick('IBIT', 3.12, 9) === 3.1);
check('tick: IBIT 3.13 → 3.15', roundToTick('IBIT', 3.13, 9) === 3.15);
check('tick: capped at ask', roundToTick('IBIT', 3.13, 3.13) === 3.13);
check('tick: floored at bid', roundToTick('IBIT', 3.12, 9, 3.11) === 3.11);
check('tick: SPY pennies 1.234 → 1.23', roundToTick('SPY', 1.234, 9) === 1.23);

// ── Contract gates ──
const NOW = est('2026-12-10', '15:50');
const ms = (secAgo: number) => NOW.getTime() - secAgo * 1000;
function row(p: Partial<OptionRow> & { delta?: number }): OptionRow {
  const { delta, ...rest } = p;
  return {
    symbol: 'IBIT261218C00027000', expiration_date: '2026-12-18', strike: 27, option_type: 'call', bid: 0.4, ask: 0.42, volume: 500, open_interest: 2000,
    bid_date: ms(10), ask_date: ms(15), greeks: { delta: delta ?? 0.4, theta: -0.02, gamma: 0.2, mid_iv: 0.5 }, ...rest,
  } as OptionRow;
}
const ctx = { underlying: 'IBIT', today: '2026-12-10', exitDate: '2026-12-11', now: NOW, budget: 50, spot: 26.8 };
const ev = (p: Partial<OptionRow> & { delta?: number }) => evaluateContract(row(p), 'call', ctx);
const rej = (p: Partial<OptionRow> & { delta?: number }) => { const e = ev(p); return 'reject' in e ? e.reject : 'PASS'; };
const good = ev({});
check('good contract passes', !('reject' in good), good);
if (!('reject' in good)) {
  check('limit between mid and ask, on tick', good.limit >= good.mid && good.limit <= good.ask, good);
  check('cost at ask = ask×100 + fee', good.costAtAsk === 42.05, good.costAtAsk);
  check('max loss = limit×100 + 2 fees', Math.abs(good.maxLoss - (good.limit * 100 + 0.1)) < 1e-9, good.maxLoss);
  const sc = scenarios(good, 26.8, NOW, '2026-12-11');
  check('scenarios: 3 theoretical cases, bull > neutral > bear for a call', !!sc && sc.length === 3 && sc[2].pnl > sc[1].pnl && sc[1].pnl > sc[0].pnl, sc);
  check('scenarios: neutral loses a little to theta + spread', !!sc && sc[1].pnl < 0, sc?.[1]);
  check('scenarios: neutral loss is small (≤ 30% of premium)', !!sc && sc[1].pnlPct > -30, sc?.[1]);
}
check('missing timestamps rejected', rej({ bid_date: null, ask_date: null }) === 'missing quote timestamp');
check('stale ask rejected', /stale quote/.test(rej({ ask_date: ms(600) })));
check('no bid rejected', rej({ bid: 0 }) === 'no bid (one-sided market)');
check('spread > $0.05 rejected', rej({ bid: 1.0, ask: 1.07 }) === 'spread > $0.05');
check('spread > 20% of ask rejected', rej({ bid: 0.1, ask: 0.14 }) === 'spread > 20% of ask');
check('delta 0.12 rejected', rej({ delta: 0.12 }) === '|delta| < 0.2');
check('delta 0.20 passes', rej({ delta: 0.2 }) === 'PASS');
check('volume 20 rejected', rej({ volume: 20 }) === 'volume < 50');
check('missing volume rejected', rej({ volume: undefined as unknown as number }) === 'missing volume');
check('OI 50 rejected', rej({ open_interest: 50 }) === 'open interest < 100');
check('over budget at the ask', rej({ bid: 0.6, ask: 0.62 }) === 'over budget at the ask');
check('same-day expiration rejected', rej({ expiration_date: '2026-12-10' }) === 'same-day or past expiration');
check('expires on exit day rejected', rej({ expiration_date: '2026-12-11' }) === 'expires on/before the planned exit day');
check('beyond 14 DTE rejected', /DTE/.test(rej({ expiration_date: '2027-01-15' })));
check('missing delta rejected', rej({ greeks: {} }) === 'missing delta');
const none = selectContract([row({ volume: 1 }), row({ bid: 0 })], 'call', ctx);
check('nothing qualifies → NO QUALIFYING CONTRACT — PRESERVE CAPITAL.', none.best === null && none.message === NO_CONTRACT_MESSAGE, none);
check('rejection counts recorded', none.rejectionCounts['volume < 50'] === 1 && none.rejectionCounts['no bid (one-sided market)'] === 1);
const pick = selectContract([row({ symbol: 'A', bid: 0.3, ask: 0.34 }), row({ symbol: 'B' }), row({ symbol: 'P', option_type: 'put' })], 'call', ctx);
check('picks the tighter, better contract; ignores puts', pick.best?.contract === 'B', pick.best);

// ── Setup analysis ──
const T0 = Date.parse('2026-12-10T14:30:00Z') / 1000;
function trend(step: number, n = 72, base = 100, vol = 1000, finalVolX = 1): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const o = base + step * i, c = o + step;
    return { time: T0 + i * 300, open: o, high: Math.max(o, c) + 0.02, low: Math.min(o, c) - 0.02, close: c, volume: i >= n - 6 ? vol * finalVolX : vol };
  });
}
const daily: DailyBar[] = Array.from({ length: 20 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, open: 99 + (i % 2 ? 0.3 : -0.3), high: 100.5, low: 98.5, close: 99.5, volume: 72_000 }));
const mkt = marketRead([], null, null);
const up = analyzeSetup({ symbol: 'SPY', bars: trend(0.03, 72, 100, 1000, 2), daily, driver: { name: 'ES', changePct: 0.3, source: 't', sign: 1 }, market: mkt, eventsBeforeExit: [] });
check('steady uptrend closing strong → CALL', up.direction === 'call', up.noTradeReason);
check('uptrend: invalidation below price, entry level set', up.invalidation !== null && up.invalidation < up.price && up.entryLevel !== null);
check('uptrend: driver aligned', up.driverAlignment === 'ALIGNED');
check('uptrend: observations separate from inferences', up.observed.length > 0 && up.inferred.every((s) => /infer|suggest|does not/i.test(s)));
const flat = analyzeSetup({ symbol: 'SPY', bars: trend(0, 72), daily, driver: null, market: mkt, eventsBeforeExit: [] });
check('flat tape → no direction (no forced bias)', flat.direction === null && !!flat.noTradeReason, flat);
const short = analyzeSetup({ symbol: 'SPY', bars: trend(0.03, 6), daily, driver: null, market: mkt, eventsBeforeExit: [] });
check('too few bars → no trade', short.direction === null);
const dn = analyzeSetup({ symbol: 'SPY', bars: trend(-0.03, 72, 103, 1000, 2), daily, driver: { name: 'ES', changePct: 0.4, source: 't', sign: 1 }, market: mkt, eventsBeforeExit: ['CPI (Fri 8:30 AM ET)'] });
check('downtrend → PUT', dn.direction === 'put', dn.noTradeReason);
check('opposed driver flagged', dn.driverAlignment === 'OPPOSED');
check('event before exit noted', dn.reasons.some((r) => /CPI/.test(r)));
check('bands: 80 strong, 65 watch, 64 no trade', band(80) === 'STRONG' && band(65) === 'WATCH' && band(64) === 'NO TRADE');

// ── Market read ──
const iUp = classifyIndex('SPY', trend(0.03), 99.5)!;
const iDn = classifyIndex('QQQ', trend(-0.03, 72, 103), 103.5)!;
check('index continuation up', iUp.regime === 'CONTINUATION_UP', iUp);
check('index continuation down', iDn.regime === 'CONTINUATION_DOWN', iDn);
check('indices disagree → CONFLICTING', marketRead([iUp, iDn], null, null).bias === 'CONFLICTING');
check('no data → UNKNOWN', marketRead([], null, null).bias === 'UNKNOWN');
check('breadth against index → CONFLICTING', marketRead([iUp, classifyIndex('IWM', trend(0.03), 99.5)!], { up: 2, down: 8, total: 10 }, null).bias === 'CONFLICTING');

// ── Black-Scholes sanity: put-call parity ──
{
  const S = 100, K = 101, T = 7 / 365, v = 0.3;
  const lhs = bsPrice('call', S, K, T, v) - bsPrice('put', S, K, T, v);
  const rhs = S - K * Math.exp(-RISK_FREE * T);
  check('put-call parity', Math.abs(lhs - rhs) < 1e-4, { lhs, rhs });
}

// ── Monitor / exit plan ──
const pos = { symbol: 'SPY', side: 'call' as const, strike: 700, expiration: '2026-12-18', entryPrice: 0.45, entryUnderlying: 701, invalidation: 699, target: 705, iv: 0.18 };
const t = est('2026-12-10', '22:00');
const mOk = monitorPosition(pos, { price: 702, time: new Date(t.getTime() - 60_000).toISOString(), source: 'test' }, t);
check('monitor: intact', mOk.status === 'INTACT');
check('monitor: theoretical value is labeled THEORETICAL', !!mOk.theoretical && /THEORETICAL/.test(mOk.theoretical.label));
const mBad = monitorPosition(pos, { price: 698, time: new Date(t.getTime() - 60_000).toISOString(), source: 'test' }, t);
check('monitor: invalidated → exit at the open', mBad.status === 'INVALIDATED' && exitPlan(pos, mBad, '2026-12-11').action === 'EXIT AT THE OPEN');
const mOld = monitorPosition(pos, { price: 702, time: new Date(t.getTime() - 3_600_000).toISOString(), source: 'test' }, t);
check('monitor: 60-min-old print → STALE', mOld.status === 'STALE');
{
  // Fill at $0.45 while the model says ~$2+: the estimate must start from the fill, not the model.
  const entered = new Date(t.getTime() - 6 * 3600_000).toISOString();
  const same = monitorPosition({ ...pos, enteredAt: entered }, { price: 701, time: new Date(t.getTime() - 60_000).toISOString(), source: 'test' }, t);
  check('monitor: unchanged underlying → estimate ≤ fill (anchored, time decay only)', !!same.theoretical && same.theoretical.value <= 0.45 && same.theoretical.value > 0.2, same.theoretical);
  const upP = monitorPosition({ ...pos, enteredAt: entered }, { price: 703, time: new Date(t.getTime() - 60_000).toISOString(), source: 'test' }, t);
  check('monitor: underlying up → call estimate above the fill', !!upP.theoretical && upP.theoretical.value > 0.45, upP.theoretical);
}
check('monitor: no print → NO DATA', monitorPosition(pos, null, t).status === 'NO DATA');
check('exit plan window is 9:30–10:00 on the exit date', /9:30 AM ET–10:00 AM ET on 2026-12-11/.test(exitPlan(pos, mOk, '2026-12-11').window));

// ── BOATS snapshot parser ──
const snaps = parseBoatsSnapshots([
  { ticker: 'qqq', last: 632.43, lastSaleTimestamp: '2026-12-10T16:11:59-05:00', bidPrice: 632.18, askPrice: 632.26, quoteTimestamp: 'x', prevClose: 653.69, prevDate: '2026-12-09', volume: 1858900 },
  { nope: 1 },
  { ticker: 'IBIT', last: null },
]);
check('BOATS: parses valid rows, skips junk', snaps.length === 2 && snaps[0].ticker === 'QQQ' && snaps[0].bid === 632.18 && snaps[1].last === null);

if (failed) {
  console.error(`\n${failed} overnight swing check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll overnight swing checks passed.');
