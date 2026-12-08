/**
 * Deterministic checks for Pre-Market Trade Callouts: engines, no-lookahead,
 * engine independence, paper fills, small-account screen and tape.
 * Run: npx tsx scripts/check-premarket.ts
 */
import { DEFAULT_CONFIG, sanitizeConfig, type CalloutConfig } from '../lib/premarket/config';
import { buildDay, tagEt, type EtBar } from '../lib/premarket/levels';
import { runHold, runScalp, remainingShare, type Bias } from '../lib/premarket/engine';
import { paperResult, paperStats } from '../lib/premarket/paper';
import { screenOption, shareSizing } from '../lib/premarket/smallAccount';
import { summarizeTape } from '../lib/premarket/tape';
import { combinedBias, futuresBiasAt } from '../lib/premarket/context';
import { analyzeMorning } from '../lib/premarket/run';
import { calloutSession } from '../lib/overnightSession';
import type { Candle } from '../lib/indicators';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else { failed++; console.error(`FAIL ${name}`, extra ?? ''); }
}

// December → New York is UTC−5.
const sec = (ymd: string, mins: number) => Date.parse(`${ymd}T00:00:00Z`) / 1000 + (mins + 300) * 60;
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const bar = (ymd: string, mins: number, o: number, h: number, l: number, c: number, v = 1000): Candle => ({ time: sec(ymd, mins), open: o, high: h, low: l, close: c, volume: v });
const noise = (ymd: string, from: number, to: number, mid: number, half = 0.08, v = 1000): Candle[] => {
  const out: Candle[] = [];
  for (let m = from; m < to; m++) {
    const o = mid + (rnd() - 0.5) * half, c = mid + (rnd() - 0.5) * half;
    out.push(bar(ymd, m, o, Math.max(o, c) + 0.02, Math.min(o, c) - 0.02, c, v));
  }
  return out;
};

const D1 = '2026-12-03', D2 = '2026-12-04';
function scalpDay(): Candle[] {
  const b: Candle[] = [...noise(D1, 240, 1200, 100, 0.2)];
  b.push(...noise(D2, 240, 420, 100.5, 0.2));
  // 7:00–7:09 drift lower inside the range
  for (let m = 420; m < 430; m++) b.push(bar(D2, m, 100.45, 100.5, 100.38, 100.42));
  b.push(bar(D2, 430, 100.42, 100.45, 100.15, 100.4, 5000)); // 7:10 sweep of the pre-market low, close back in
  b.push(bar(D2, 431, 100.4, 100.5, 100.38, 100.45));
  b.push(bar(D2, 432, 100.45, 101.05, 100.44, 101.0, 8000)); // 7:12 displacement
  b.push(bar(D2, 433, 101.0, 101.1, 100.9, 101.05, 4000)); // 7:13 completes FVG 100.5–100.9
  b.push(bar(D2, 434, 101.05, 101.08, 100.95, 101.0));
  b.push(bar(D2, 435, 101.0, 101.0, 100.8, 100.92)); // 7:15 retrace fills 100.90
  let p = 100.92;
  for (let m = 436; m < 452; m++) { const n = p + 0.1; b.push(bar(D2, m, p, n + 0.02, p - 0.02, n)); p = n; } // rally to ~102.5
  b.push(...noise(D2, 452, 1200, p, 0.05));
  return b;
}

const flat: (t: number) => Bias = () => 'mixed';
const cfg: CalloutConfig = sanitizeConfig({ symbols: ['TEST'] });

// ─── Scalp lifecycle ────────────────────────────────────────────────────────
const all = tagEt(scalpDay()) as EtBar[];
const day = buildDay(all, D2);
const scalps = runScalp('TEST', day, cfg, flat);
const main = scalps.find((c) => c.createdMins === 430);
check('scalp: sweep at 7:10 creates a callout', !!main, scalps.map((c) => c.createdMins));
if (main) {
  const kinds = main.events.map((e) => e.kind);
  check('scalp: setup → prepare → entry → partial → target', JSON.stringify(kinds.filter((k) => k !== 'HOLD')) === JSON.stringify(['SETUP DETECTED', 'PREPARE ENTRY', 'ENTRY TRIGGERED', 'TAKE PARTIAL PROFIT', 'TARGET HIT']), kinds);
  check('scalp: prepare alert comes before the entry', main.preparedAt! < main.filledAt!);
  check('scalp: entry at the near edge of the gap (100.90)', main.entry === 100.9, main.entry);
  check('scalp: stop below the sweep low', main.stop! <= 100.9 && main.initialStop! < 100.15, main.initialStop);
  check('scalp: closed with nothing left open', main.status === 'CLOSED' && remainingShare(main) === 0);
  check('scalp: not flagged extended', !main.extendedAtPrepare);
  const pr = paperResult(main, cfg.risk);
  check('paper: winner in R after costs', (pr.netR ?? 0) > 1 && (pr.netR ?? 0) < 2.2, pr.netR);
  check('paper: actual entry worse than expected by half-spread', (pr.entrySlip ?? 0) > 0 && (pr.entrySlip ?? 1) < 0.03, pr.entrySlip);
  check('paper: marked early (prepare ≥1 min before fill)', pr.early === true, pr.leadMinutes);
}
check('scalp: every scalp closes by the 9:25 deadline', scalps.every((c) => c.closedAt == null || c.events.every((e) => e.kind === 'TIME EXIT' ? e.mins <= cfg.scalp.exitDeadline + 1 : true)));
check('scalp: no scalp fill after the entry window', scalps.every((c) => c.fills.filter((f) => f.side === 'entry').every((f) => (f.time - sec(D2, 0)) / 60 <= cfg.scalp.entryEnd + cfg.scalp.prepareValidMin + 1)));

// ─── Missed (not chased) ────────────────────────────────────────────────────
{
  const b = scalpDay().filter((x) => !(x.time >= sec(D2, 434) && x.time < sec(D2, 1200)));
  let p = 101.05;
  for (let m = 434; m < 450; m++) { const n = p + 0.12; b.push(bar(D2, m, p, n + 0.01, p - 0.0, n)); p = n; } // never retraces
  b.push(...noise(D2, 450, 1200, p, 0.05));
  const c = runScalp('TEST', buildDay(tagEt(b) as EtBar[], D2), cfg, flat).find((x) => x.createdMins === 430);
  check('missed: runaway move without retrace is MISSED, never filled', c?.status === 'MISSED' && c.fills.length === 0, c?.events.map((e) => e.kind));
}

// ─── Bias gate ──────────────────────────────────────────────────────────────
{
  const bearish = runScalp('TEST', day, cfg, () => 'bearish');
  check('bias: bearish ES/NQ blocks the long sweep', !bearish.some((c) => c.createdMins === 430 && c.side === 'long'));
}

// ─── No lookahead: a run cut at 7:16 matches the full run up to then ────────
{
  const cut = runScalp('TEST', buildDay(all, D2, 436), cfg, flat).find((c) => c.createdMins === 430)!;
  const full = main!;
  const upto = full.events.filter((e) => e.mins < 436).map((e) => e.kind + e.price);
  check('no lookahead: events before 7:16 identical when later bars are hidden', JSON.stringify(cut.events.map((e) => e.kind + e.price)) === JSON.stringify(upto), [cut.events.map((e) => e.kind), upto]);
  check('no lookahead: cut run shows the trade still ACTIVE', cut.status === 'ACTIVE');
}

// ─── Hold into open ─────────────────────────────────────────────────────────
function holdDay(): Candle[] {
  const b: Candle[] = [...noise(D1, 240, 1200, 100, 0.2)];
  // Steady stair-step uptrend all pre-market with pullbacks.
  let p = 100.2;
  for (let m = 240; m < 570; m++) {
    const n = p + 0.004 + 0.035 * Math.sin((2 * Math.PI * m) / 60) + (rnd() - 0.5) * 0.01;
    b.push(bar(D2, m, p, Math.max(p, n) + 0.01, Math.min(p, n) - 0.01, n, 1500));
    p = n;
  }
  for (let m = 570; m < 700; m++) { const n = p + 0.01; b.push(bar(D2, m, p, n + 0.03, p - 0.03, n, 5000)); p = n; }
  b.push(...noise(D2, 700, 1200, p, 0.05));
  return b;
}
{
  const hb = tagEt(holdDay()) as EtBar[];
  const hd = buildDay(hb, D2);
  const holds = runHold('TEST', hd, cfg, flat);
  check('hold: at most one hold callout per symbol per morning', holds.length <= 1, holds.length);
  const h = holds[0];
  if (process.env.DBG) console.log(h?.events.map((e) => `${e.mins} ${e.kind} ${e.price} ${e.note}`).join("\n"));
  check('hold: long setup detected on an uptrend', !!h && h.side === 'long', h?.events.map((e) => e.kind));
  if (h) {
    check('hold: starter allocation is 25% of planned size', h.allocation === 0.25 && (h.fills[0]?.share ?? 0.25) === 0.25);
    const cps = h.events.filter((e) => /check|bell|decision/i.test(e.note)).map((e) => e.mins);
    if (h.filledAt) check('hold: checkpoints only after the entry, in time order', cps.every((m, i) => i === 0 || m >= cps[i - 1]), cps);
    check('hold: never past the final exit', h.closedAt == null || (h.closedAt - sec(D2, 0)) / 60 <= cfg.hold.finalExit + 1);
  }
  // Independence: changing every scalp setting does not change hold callouts.
  const cfg2 = sanitizeConfig({ symbols: ['TEST'], scalp: { ...cfg.scalp, minRR: 5, maxHoldMin: 2, partialShare: 0, prepareValidMin: 1 } });
  const holds2 = runHold('TEST', hd, cfg2, flat);
  check('independence: hold engine ignores scalp settings and scalp state', JSON.stringify(holds) === JSON.stringify(holds2));
  check('independence: hold callout ids never reuse scalp ids', holds.every((x) => x.id.startsWith('hold-')));
}

// ─── Hold filled and managed through the bell ──────────────────────────────
{
  const raw = holdDay();
  const hb = tagEt(raw) as EtBar[];
  const first = runHold('TEST', buildDay(hb, D2), cfg, flat)[0];
  const P = first?.preparedAt ? (first.preparedAt - sec(D2, 0)) / 60 : null;
  check('hold-managed: a prepare alert exists to build on', P != null);
  if (P != null && first.entry != null) {
    const keep = raw.filter((x) => x.time <= sec(D2, P));
    const e = first.entry;
    keep.push(bar(D2, P + 1, e + 0.02, e + 0.03, e - 0.03, e + 0.01, 3000));
    let p = e + 0.01;
    for (let m = P + 2; m < 700; m++) { const n = p + 0.0012; keep.push(bar(D2, m, p, n + 0.01, p - 0.01, n, 2000)); p = n; }
    const h = runHold('TEST', buildDay(tagEt(keep) as EtBar[], D2), cfg, flat)[0];
    const kinds = h.events.map((e2) => `${e2.mins}:${e2.kind}`);
    if (process.env.DBG) console.log(h.events.map((x) => `${x.mins} ${x.kind} ${x.note}`).join('\n'));
    check('hold-managed: starter filled', h.filledAt != null && h.fills[0].share === 0.25, kinds);
    for (const cp of cfg.hold.checkpoints) check(`hold-managed: checkpoint at ${Math.floor(cp / 60)}:${String(cp % 60).padStart(2, '0')} logged`, h.events.some((x) => x.mins >= cp && x.mins <= cp + 1), kinds);
    check('hold-managed: 9:25 issues a hold/reduce/exit decision', h.events.some((x) => /9:25 decision/.test(x.note)));
    check('hold-managed: closed by the final exit', h.status === 'CLOSED' && remainingShare(h) === 0);
  }
}

// ─── Paper stats ────────────────────────────────────────────────────────────
{
  const rows = scalps.map((c) => paperResult(c, cfg.risk));
  const st = paperStats(rows);
  check('stats: counts add up', st.callouts === scalps.length && st.wins <= st.closed && st.closed <= st.filled);
  const tiny = paperResult(main!, { ...cfg.risk, accountBalance: 35, riskPct: 10 });
  check('paper: $35 balance sizes 0 shares of a $100 stock and says so', tiny.shares === 0 && /too small/.test(tiny.note), tiny);
}

// ─── Small account screen ───────────────────────────────────────────────────
{
  const s = DEFAULT_CONFIG.small;
  const base = { symbol: 'X', underlying: 'NVDA', type: 'call' as const, strike: 150, expiration: '2026-12-11', dte: 4, volume: 500, openInterest: 2000 };
  const good = screenOption({ ...base, bid: 0.25, ask: 0.27, delta: 0.3 }, s, 8 * 60);
  check('small: affordable, tight, liquid, near-money contract passes', good.ok, good.reasons);
  check('small: NVDA tagged pre-market (check broker) at 8:00 AM', good.tradable === 'pre-market (check broker)');
  check('small: rejects unaffordable', !screenOption({ ...base, bid: 1.2, ask: 1.25, delta: 0.45 }, s).ok);
  check('small: rejects wide spread', screenOption({ ...base, bid: 0.1, ask: 0.3, delta: 0.3 }, s).reasons.some((r) => r.startsWith('Wide')));
  check('small: rejects illiquid', screenOption({ ...base, bid: 0.25, ask: 0.27, delta: 0.3, openInterest: 5 }, s).reasons.some((r) => r.startsWith('Illiquid')));
  check('small: rejects far OTM even when cheap', screenOption({ ...base, bid: 0.02, ask: 0.03, delta: 0.04 }, s).reasons.some((r) => r.startsWith('Far OTM')));
  check('small: non-listed underlying is opening-bell only', screenOption({ ...base, underlying: 'SOFI', bid: 0.25, ask: 0.27, delta: 0.3 }, s, 8 * 60).tradable === 'opening bell only');
  check('small: outside 7:30–9:25 even SPY is opening-bell only', screenOption({ ...base, underlying: 'SPY', bid: 0.25, ask: 0.27, delta: 0.3 }, s, 7 * 60).tradable === 'opening bell only');
  const sh = shareSizing(150.2, 149.95, s);
  check('small: share sizing capped by cash', sh.shares === 0 && /more than/.test(sh.note));
  check('small: share sizing by risk', shareSizing(10, 9.5, s).shares === 3);
}

// ─── Tape ───────────────────────────────────────────────────────────────────
{
  const prints = [
    { time: 1, price: 10, size: 100 }, { time: 2, price: 10.01, size: 100 }, { time: 3, price: 10.02, size: 100 },
    { time: 4, price: 10.02, size: 100 }, { time: 5, price: 10.01, size: 100 }, { time: 6, price: 10.03, size: 50_000 },
  ];
  const t = summarizeTape(prints, { largeMultiple: 20, minNotional: 100_000 });
  check('tape: tick rule classifies the upticks as buys (imbalance > 0)', (t.imbalance ?? 0) > 0.9, t.imbalance);
  check('tape: 50k-share print flagged large', t.largePrints.length === 1 && t.largePrints[0].side === 'buy');
}

// ─── Bias ───────────────────────────────────────────────────────────────────
{
  const fut = tagEt([...noise(D1, 0, 1440, 6000, 1), ...Array.from({ length: 400 }, (_, i) => bar(D2, i, 6000 + i, 6001 + i, 5999 + i, 6000 + i))]) as EtBar[];
  check('bias: rising futures read bullish', futuresBiasAt('ES', fut, D2, sec(D2, 399)).bias === 'bullish');
  check('bias: combined disagreement is mixed', combinedBias('bullish', 'bearish') === 'mixed');
}

// ─── Whole-morning run ──────────────────────────────────────────────────────
{
  const m = analyzeMorning({ day: D2, untilMins: 1200, asOf: sec(D2, 1200), mode: 'replay', cfg, symbols: [{ symbol: 'TEST', bars: all, source: 'test' }], es: [], nq: [], vix: [] });
  check('morning: produces callouts and a readout', m.callouts.length > 0 && m.symbols.length === 1);
  check('morning: unknown futures bias when ES/NQ missing', m.overview.bias === 'unknown');
  check('morning: activity lists the 7:10 sweep', m.symbols[0].activity.some((a) => a.kind === 'sweep'));
  const live = analyzeMorning({ day: D2, untilMins: 436, asOf: sec(D2, 446), mode: 'live', cfg, symbols: [{ symbol: 'TEST', bars: all, source: 'test' }], es: [], nq: [], vix: [] });
  check('freshness: live data 10 min old is flagged stale', live.symbols[0].stale === true, live.symbols[0].ageMin);
}

// ─── Around the clock ───────────────────────────────────────────────────────
{
  const at = (iso: string) => calloutSession(new Date(iso)).kind;
  check('session: Tue 2:00 AM ET is overnight', at('2026-12-08T07:00:00Z') === 'OVERNIGHT');
  check('session: Tue 5:00 AM ET is pre-market', at('2026-12-08T10:00:00Z') === 'PREMARKET');
  check('session: Tue 10:00 AM ET is regular', at('2026-12-08T15:00:00Z') === 'REGULAR');
  check('session: Tue 5:00 PM ET is after-hours', at('2026-12-08T22:00:00Z') === 'AFTER_HOURS');
  check('session: Tue 8:30 PM ET pause is closed', at('2026-12-09T01:30:00Z') === 'CLOSED');
  check('session: Tue 10:00 PM ET is overnight for Wed', at('2026-12-09T03:00:00Z') === 'OVERNIGHT' && calloutSession(new Date('2026-12-09T03:00:00Z')).tradingDate === '2026-12-09');
  check('session: Saturday noon is closed', at('2026-12-12T17:00:00Z') === 'CLOSED');
  check('session: Friday 10 PM (into Saturday) is closed', at('2026-12-12T03:00:00Z') === 'CLOSED');
  check('session: Christmas Day 10 AM is closed', at('2026-12-25T15:00:00Z') === 'CLOSED');
  check('session: Christmas Eve 2 PM (early close) is after-hours', at('2026-12-24T19:00:00Z') === 'AFTER_HOURS');
  check('session: Christmas Eve 5:30 PM is closed', at('2026-12-24T22:30:00Z') === 'CLOSED');

  // The scalp pattern from above, moved to 11:10 AM (regular) and 10:10 PM the night before (overnight).
  const E1 = '2026-12-09', E2 = '2026-12-10';
  const pattern = (ymd: string, t0: number, base: number): Candle[] => {
    const b: Candle[] = [];
    for (let m = t0 - 10; m < t0; m++) b.push(bar(ymd, m, base + 0.05, base + 0.1, base - 0.02, base + 0.02));
    b.push(bar(ymd, t0, base + 0.02, base + 0.05, base - 0.25, base, 5000));
    b.push(bar(ymd, t0 + 1, base, base + 0.1, base - 0.02, base + 0.05));
    b.push(bar(ymd, t0 + 2, base + 0.05, base + 0.65, base + 0.04, base + 0.6, 8000));
    b.push(bar(ymd, t0 + 3, base + 0.6, base + 0.7, base + 0.5, base + 0.65, 4000));
    b.push(bar(ymd, t0 + 4, base + 0.65, base + 0.68, base + 0.55, base + 0.6));
    b.push(bar(ymd, t0 + 5, base + 0.6, base + 0.6, base + 0.4, base + 0.52));
    let p = base + 0.52;
    for (let m = t0 + 6; m < t0 + 22; m++) { const n = p + 0.1; b.push(bar(ymd, m, p, n + 0.02, p - 0.02, n)); p = n; }
    return b;
  };
  const rawBars: Candle[] = [...noise(E1, 240, 1200, 100, 0.2)];
  rawBars.push(...noise(E1, 1260, 1320, 100.4, 0.2), ...pattern(E1, 1340, 100.4), ...noise(E1, 1362, 1440, 102, 0.05));
  rawBars.push(...noise(E2, 0, 240, 102, 0.05), ...noise(E2, 240, 650, 102, 0.2), ...pattern(E2, 670, 102), ...noise(E2, 692, 1200, 104, 0.05));
  const tagged = tagEt(rawBars) as EtBar[];
  const m = analyzeMorning({ day: E2, untilMins: 1200, asOf: sec(E2, 1200), mode: 'replay', cfg, symbols: [{ symbol: 'TEST', bars: tagged, source: 'test' }], es: [], nq: [], vix: [] });
  const reg = m.callouts.find((c) => c.engine === 'scalp' && c.session === 'regular' && c.createdMins === 670);
  check('regular hours: 11:10 AM sweep becomes a regular-session scalp', !!reg && reg.filledAt != null, m.callouts.filter((c) => c.session === 'regular').map((c) => `${c.createdMins}:${c.status}`));
  check('regular hours: closed by 3:55 PM at the latest', m.callouts.filter((c) => c.session === 'regular').every((c) => c.closedAt == null || (c.closedAt - sec(E2, 0)) / 60 <= 956));
  const night = m.callouts.find((c) => c.engine === 'scalp' && c.session === 'overnight' && c.createdMins === 1340);
  check('overnight: 10:20 PM sweep the evening before becomes an overnight scalp for the next day', !!night && night.day === E2 && night.filledAt != null, m.callouts.filter((c) => c.session === 'overnight').map((c) => `${c.createdMins}:${c.status}`));
  check('overnight: sessions with data include overnight and regular', m.sessionsWithData.includes('overnight') && m.sessionsWithData.includes('regular'));
  const noNight = analyzeMorning({ day: E2, untilMins: 1200, asOf: sec(E2, 1200), mode: 'replay', cfg: sanitizeConfig({ ...cfg, sessions: ['premarket', 'regular', 'afterhours'] }), symbols: [{ symbol: 'TEST', bars: tagged, source: 'test' }], es: [], nq: [], vix: [] });
  check('settings: turning overnight off removes overnight callouts', !noNight.callouts.some((c) => c.session === 'overnight'));
  const pre = analyzeMorning({ day: '2026-12-04', untilMins: 1200, asOf: sec('2026-12-04', 1200), mode: 'replay', cfg, symbols: [{ symbol: 'TEST', bars: tagEt(rawBars.filter((x) => x.time < sec(E1, 0))) as EtBar[], source: 'test' }], es: [], nq: [], vix: [] });
  check('overnight: none before the Dec 6, 2026 launch', !pre.callouts.some((c) => c.session === 'overnight'));
}

if (failed) { console.error(`\n${failed} premarket check(s) failed`); process.exit(1); }
console.log('\nAll premarket checks passed');
