/**
 * Checks for lib/tradePlan.ts — setup detection, entry/exit lifecycle and
 * no look-ahead. Run: npx tsx scripts/check-trade-plan.ts
 */
import assert from 'node:assert/strict';
import { LIVE_PLAN, LIVE_STRATEGIES, planTrades, etMinute, type PlanBar } from '../lib/tradePlan';

// 2026-12-08 09:30 ET = 14:30 UTC (EST).
const OPEN = Date.UTC(2026, 11, 8, 14, 30) / 1000;
assert.equal(etMinute(OPEN), 570, 'session anchor is 9:30 ET');

type Spec = Partial<PlanBar> & { c: number };
function bar(i: number, s: Spec): PlanBar {
  const open = s.open ?? s.c;
  return {
    time: OPEN + i * 60,
    open,
    high: s.high ?? Math.max(open, s.c) + 0.05,
    low: s.low ?? Math.min(open, s.c) - 0.05,
    close: s.c,
    volume: s.volume ?? 1000,
  };
}
/** n flat bars at 100 (range 99.75–100.25, close = VWAP, so nothing qualifies). */
function quiet(n = 30): PlanBar[] {
  return Array.from({ length: n }, (_, i) => bar(i, { open: 100, c: 100, high: 100.25, low: 99.75 }));
}
/** Surge bar: 5× volume, closes through the 15-bar high (100.25) near its own high. */
const SURGE = { open: 100.2, c: 100.32, high: 100.34, low: 100.15, volume: 5000 };
const RETEST = { open: 100.32, c: 100.3, high: 100.33, low: 100.22 };
const DRIFT = { open: 100.3, c: 100.31, high: 100.33, low: 100.28 };
const opts = { exitMinute: 950 };
let checks = 0;
const ok = (name: string, cond: boolean) => {
  assert.ok(cond, name);
  checks++;
  console.log('ok  ' + name);
};

// ── 1. Volume breakout → retest entry → T1 → T2 ────────────────────────────
{
  const bars = quiet();
  // Surge bar: 5× volume, closes through the 15-bar high near its own high.
  bars.push(bar(30, SURGE));
  bars.push(bar(31, RETEST)); // retest of the 100.25 level
  bars.push(bar(32, { open: 100.3, c: 100.38, high: 100.4, low: 100.28 })); // T1 100.35
  bars.push(bar(33, { open: 100.38, c: 100.48, high: 100.5, low: 100.36 })); // T2 100.45
  const trades = planTrades(bars, 'call', opts);
  const t = trades[0];
  ok('volume breakout detected as "with institutions"', t?.kind === 'with' && t.strategy === 'Institutional volume breakout');
  ok('entry is the broken 15-bar high (retest)', t.entry === 100.25 && t.entryType === 'retest');
  ok('stop is the surge bar low', t.stop === 100.15);
  ok('targets are 1R and 2R', t.target1 === 100.35 && t.target2 === 100.45);
  ok('lifecycle SETUP → ENTRY → T1 → T2', t.events.map((e) => e.type).join(',') === 'SETUP,ENTRY,T1,T2');
  ok('closed at target with +1.5R (half at 1R, rest at 2R)', t.status === 'TARGET HIT' && t.resultR === 1.5 && !t.active);
  ok('no put plan from a bullish surge', !planTrades(bars, 'put', opts).some((x) => x.kind === 'with'));
}

// ── 2. Entry then stop ──────────────────────────────────────────────────────
{
  const bars = quiet();
  bars.push(bar(30, SURGE));
  bars.push(bar(31, RETEST)); // entry
  bars.push(bar(32, { open: 100.3, c: 100.0, high: 100.3, low: 99.9 })); // stop 100.15
  const t = planTrades(bars, 'call', opts)[0];
  ok('stop after entry → STOPPED at −1R', t.status === 'STOPPED' && t.resultR === -1 && t.exitPrice === 100.15);
}

// ── 3. Runs to T1 without a retest → MISSED, not chased ───────────────────
{
  const bars = quiet();
  bars.push(bar(30, SURGE));
  bars.push(bar(31, { open: 100.32, c: 100.4, high: 100.42, low: 100.3 }));
  const t = planTrades(bars, 'call', opts)[0];
  ok('never retested and passed T1 → MISSED with no result', t.status === 'MISSED' && t.resultR === null);
}

// ── 4. Still waiting → SETUP is active ────────────────────────────────────
{
  const bars = quiet();
  bars.push(bar(30, SURGE));
  bars.push(bar(31, DRIFT));
  const t = planTrades(bars, 'call', opts)[0];
  ok('pending setup stays visible as SETUP and active', t.status === 'SETUP' && t.active);
}

// ── 5. No trigger in 20 minutes → EXPIRED ─────────────────────────────────
{
  const bars = quiet();
  bars.push(bar(30, SURGE));
  for (let i = 31; i < 55; i++) bars.push(bar(i, DRIFT));
  const t = planTrades(bars, 'call', opts)[0];
  ok('no retest within 20 bars → EXPIRED', t.status === 'EXPIRED' && !t.active);
}

// ── 6. Open trade is closed at the time exit ──────────────────────────────
{
  // Session starts at 15:00 ET so the exit (15:50) arrives within the fixture.
  const shift = 330; // minutes after 9:30 → 15:00
  const bars = quiet().map((b, i) => ({ ...b, time: OPEN + (shift + i) * 60 }));
  bars.push({ ...bar(30, SURGE), time: OPEN + (shift + 30) * 60 });
  bars.push({ ...bar(31, RETEST), time: OPEN + (shift + 31) * 60 });
  for (let i = 32; i < 52; i++) bars.push({ ...bar(i, DRIFT), time: OPEN + (shift + i) * 60 });
  const t = planTrades(bars, 'call', opts)[0];
  ok('open trade closed at the 15:50 time exit', t.status === 'TIME EXIT' && t.events.at(-1)?.type === 'TIME EXIT');
  ok('no new entries in the last 10 minutes', planTrades(bars, 'call', opts).every((x) => etMinute(Date.parse(x.createdAt) / 1000 - 60) < 940));
}

// ── 7. Quiet accumulation (before institutions) → buy-stop entry ──────────
{
  // Rally then a tight 10-minute box well above VWAP on building volume.
  const bars: PlanBar[] = [];
  for (let i = 0; i < 25; i++) bars.push(bar(i, { open: 100 + i * 0.1, c: 100.1 + i * 0.1 }));
  for (let i = 25; i < 40; i++) bars.push(bar(i, { open: 102.5, c: i % 2 ? 102.6 : 102.55, high: 102.65, low: 102.45, volume: 2200 }));
  const trades = planTrades(bars, 'call', opts);
  const acc = trades.find((t) => t.kind === 'before');
  ok('accumulation box detected as "before institutions"', !!acc && acc.strategy.startsWith('Quiet accumulation'));
  ok('accumulation entry is a buy stop above the box', acc!.entryType === 'breakout' && acc!.entry === 102.66);
  bars.push(bar(40, { open: 102.6, c: 102.8, high: 102.85, low: 102.55, volume: 3000 }));
  const after = planTrades(bars, 'call', opts).find((t) => t.id === acc!.id)!;
  ok('break above the box triggers the entry', after.events.some((e) => e.type === 'ENTRY'));
}

// ── 8. No look-ahead: a plan seen at bar k is identical when later bars exist ─
{
  const bars = quiet();
  bars.push(bar(30, SURGE));
  bars.push(bar(31, RETEST));
  bars.push(bar(32, { open: 100.3, c: 100.38, high: 100.4, low: 100.28 }));
  const early = planTrades(bars.slice(0, 31), 'call', opts)[0];
  const late = planTrades(bars, 'call', opts)[0];
  ok('setup levels do not change when later bars arrive', early.id === late.id && early.entry === late.entry && early.stop === late.stop && early.createdAt === late.createdAt);
}

// ── 9. Bad data is ignored, not guessed ───────────────────────────────────
{
  ok('fewer than 16 bars → no plans', planTrades(quiet(10), 'call', opts).length === 0);
  const broken = quiet().map((b, i) => (i === 20 ? { ...b, high: b.low - 1 } : b));
  ok('malformed bar is dropped, engine still runs', Array.isArray(planTrades(broken, 'call', opts)));
}

// ── 10. Mean reversion on 15-minute candles ──────────────────────────────
{
  // 9:30–9:58 heavy, flat at 100 (VWAP ≈ 99.9). 9:59 flushes to 98.5. The
  // 10:00–10:14 candle stretches to 98.20 (far below VWAP − 2σ) and closes
  // back at 98.50, upper half of its range. Then price recovers toward VWAP.
  const flushDay = (): PlanBar[] => {
    const b: PlanBar[] = [];
    for (let i = 0; i < 29; i++) b.push(bar(i, { open: 100, c: 100, high: 100.1, low: 99.9, volume: 5000 }));
    b.push(bar(29, { open: 100, c: 98.5, high: 100, low: 98.45, volume: 3000 }));
    const candle: Spec[] = [
      { open: 98.5, c: 98.4, high: 98.55, low: 98.35 },
      { open: 98.4, c: 98.25, high: 98.45, low: 98.2 },
      { open: 98.25, c: 98.3, high: 98.35, low: 98.22 },
    ];
    for (let k = 0; k < 15; k++) {
      const spec = candle[k] ?? { open: 98.4, c: k === 14 ? 98.5 : 98.45, high: 98.52, low: 98.38 };
      b.push(bar(30 + k, { ...spec, volume: 1500 }));
    }
    return b;
  };
  const bars = flushDay();
  const atClose = planTrades(bars, 'call', opts).find((t) => t.kind === 'reversion');
  ok('15m flush + reclaim → mean-reversion call setup', !!atClose && atClose.status === 'SETUP' && atClose.entryType === 'breakout');
  ok('MR entry is a buy-stop above the candle high, stop below its low', atClose!.entry === 98.56 && atClose!.stop === 98.19);
  ok('MR final target is capped at VWAP', atClose!.target2 <= atClose!.footprint.vwap && atClose!.target2 > atClose!.target1);
  ok('MR setup only appears once the 15m candle has closed', !planTrades(bars.slice(0, 44), 'call', opts).some((t) => t.kind === 'reversion'));
  ok('no mean-reversion put on a flush', !planTrades(bars, 'put', opts).some((t) => t.kind === 'reversion'));

  // Recovery: break the candle high, then grind back to VWAP.
  const run = [...bars];
  let px = 98.5;
  for (let k = 0; k < 20; k++) {
    px += 0.08;
    run.push(bar(45 + k, { open: px - 0.08, c: px, high: px + 0.02, low: px - 0.1, volume: 1500 }));
  }
  const done = planTrades(run, 'call', opts).find((t) => t.kind === 'reversion')!;
  ok('MR trade enters on the break and exits at the VWAP target', done.status === 'TARGET HIT' && (done.resultR ?? 0) > 0);

  // Mirror image (price p → 200 − p): blow-off spike above VWAP + 2σ that is rejected → put.
  const mirror = (b: PlanBar): PlanBar => ({ ...b, open: 200 - b.open, close: 200 - b.close, high: 200 - b.low, low: 200 - b.high });
  const spike = planTrades(bars.map(mirror), 'put', opts).find((t) => t.kind === 'reversion');
  ok('15m spike + rejection → mean-reversion put (sell-stop below the candle)', !!spike && spike.entry === 101.44 && spike.stop === 101.81 && spike.target2 >= spike.footprint.vwap);

  // 23/5: the same flush in the overnight session (starts 9 PM ET) and in a
  // session that crosses midnight (starts 11:30 PM) — timing counts from the session start.
  const shift = (b: PlanBar, min: number): PlanBar => ({ ...b, time: b.time + min * 60 });
  const night = run.map((b) => shift(b, 690)); // 9:30 AM → 9:00 PM
  const nightMR = planTrades(night, 'call', { exitMinute: 235, sessionStart: 1260 }).find((t) => t.kind === 'reversion');
  ok('overnight session (9 PM start): MR setup found and runs to target', !!nightMR && nightMR.status === 'TARGET HIT' && nightMR.exitBy === '03:55 ET');
  const midnight = run.map((b) => shift(b, 840)); // 9:30 AM → 11:30 PM, crosses midnight
  const midMR = planTrades(midnight, 'call', { exitMinute: 235, sessionStart: 1410 }).find((t) => t.kind === 'reversion');
  ok('session crossing midnight: no false time exit, MR still hits target', !!midMR && midMR.status === 'TARGET HIT');
  ok('extended sessions skip the 9:30 opening-range rule', !planTrades(night, 'call', { exitMinute: 235, sessionStart: 1260 }).some((t) => t.strategy === 'Opening range breakout'));
  const mrAt = (shiftMin: number) =>
    planTrades(bars.map((b) => shift(b, 690 + shiftMin)), 'call', { exitMinute: 235, sessionStart: 1260 }).some((t) => t.kind === 'reversion');
  ok('overnight: candle closing 3:30 AM → setup', mrAt(345));
  ok('overnight: candle closing 3:45 AM (last 10 min before 3:55 deadline) → no new entry', !mrAt(360));

  // Scanner hours: overnight 8 PM–midnight (plans out by 11:55 PM), pre-market setups from 6 AM.
  const eve = planTrades(run.map((b) => shift(b, 630)), 'call', { exitMinute: 1435, sessionStart: 1200 }).find((t) => t.kind === 'reversion');
  ok('8 PM start: MR setup found and closed by 11:55 PM', !!eve && eve.exitBy === '23:55 ET' && eve.status === 'TARGET HIT');
  const eveAt = (shiftMin: number) =>
    planTrades(bars.map((b) => shift(b, shiftMin)), 'call', { exitMinute: 1435, sessionStart: 1200 }).some((t) => t.kind === 'reversion');
  ok('8 PM start: candle closing 11:30 PM → setup', eveAt(795));
  ok('8 PM start: candle closing 11:45 PM (10 min before 11:55 exit) → no new entry', !eveAt(810));
  const preAt = (shiftMin: number, earliest?: number) =>
    planTrades(bars.map((b) => shift(b, shiftMin)), 'call', { exitMinute: 565, sessionStart: 240, earliestSetupMinute: earliest }).some((t) => t.kind === 'reversion');
  ok('pre-market: candle closing 5:45 AM is a setup without the 6 AM rule', preAt(-270));
  ok('pre-market: candle closing 5:45 AM → no setup before 6 AM', !preAt(-270, 360));
  ok('pre-market: candle closing 6:15 AM → setup', preAt(-240, 360));

  // Stretched but closed on its low (no rejection) → no setup.
  const weak = bars.slice(0, 44);
  weak.push(bar(44, { open: 98.4, c: 98.2, high: 98.42, low: 98.18, volume: 1500 }));
  ok('stretch that closes on its low (no rejection) → no MR setup', !planTrades(weak, 'call', opts).some((t) => t.kind === 'reversion'));

  // ── Live rule set (backtested) ──
  ok('live set: only opening-range breakouts and volume breakdowns', LIVE_STRATEGIES.join() === 'Opening range breakout,Institutional volume breakdown');
  ok('live set: mean reversion is not shown', !planTrades(bars, 'call', { ...opts, ...LIVE_PLAN }).some((t) => t.kind === 'reversion'));
  ok('strategies filter: only allowed names fire', planTrades(bars, 'call', { ...opts, strategies: ['VWAP reclaim'] }).every((t) => t.strategy === 'VWAP reclaim'));
  // A steady downtrend: no call may pass the trend filter.
  const down = Array.from({ length: 90 }, (_, k) => bar(k, { open: 110 - k * 0.05, c: 110 - k * 0.05 - 0.02, volume: k % 7 === 0 ? 4000 : 1000 }));
  ok('trend filter: no calls in a steady downtrend', planTrades(down, 'call', { ...opts, trendFilter: true }).length === 0);
  // ATR stop: never tighter than the setup's own stop, and ≥ 2 ATR where it widens.
  const plain = planTrades(bars, 'call', opts);
  const wide = planTrades(bars, 'call', { ...opts, minRiskAtr: 2 });
  const same = wide.filter((w) => plain.some((p) => p.id === w.id));
  ok('ATR stop: same setups get a stop at least as wide', same.length > 0 && same.every((w) => {
    const p = plain.find((x) => x.id === w.id)!;
    return Math.abs(w.entry - w.stop) >= Math.abs(p.entry - p.stop) - 1e-9;
  }));
}

console.log(`\nall ${checks} trade-plan checks passed`);
