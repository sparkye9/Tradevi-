/**
 * Deterministic checks for Crash Intelligence: pricing, point-in-time guard,
 * risk score coverage rules, regimes, contract evaluation, setups, sizing,
 * TradingView CSV parsing. Synthetic series only — never presented as market data.
 * Run: npx tsx scripts/check-crash.ts
 */
import { americanPrice, blackScholes, impliedVolAmerican, yearsToExpiry, daysToExpiry } from '../lib/crash/pricing';
import { yearsToExpiry as swingYearsToExpiry } from '../lib/overnightSwing/blackScholes';
import { etDaytimeMs, isQuarterlyExpiration } from '../lib/marketData/session';
import { PointInTime, type Bar, type LevelSeries, type MarketDataset } from '../lib/crash/series';
import { computeRiskScore, riskAcceleration } from '../lib/crash/riskScore';
import { classifyRegime, regimeFacts } from '../lib/crash/regime';
import { evaluateContract, type PutContract } from '../lib/crash/contracts';
import { RESEARCH_SHORT_FILTERS, SHORT_TERM_FILTERS, TAIL_FILTERS, TAIL_SHOCKS, smallAccountFilters } from '../lib/crash/config';
import { beta as trajBeta, bestIntrinsicOnPath, currentFall, findEpisodes, fromHere, putAtExpiry, worseThanEver } from '../lib/crash/trajectory';
import { evaluateSetup } from '../lib/crash/setup';
import { runScenarios } from '../lib/crash/scenarios';
import { sizePosition, exposureByGroup } from '../lib/crash/sizing';
import { parseTradingViewCsv } from '../lib/crash/providers/tradingview';
import { parseCboeCsv, parseFredCsv, parseTreasuryCsv } from '../lib/crash/providers/fetchers';
import { parseGreeksStamp } from '../lib/crash/providers/chains';
import { runSection as historyChecks } from './check-crash-history';
import { findAnalogs, historicalPayoff, learnBucket } from '../lib/crash/analogs';
import type { TimelinePoint } from '../lib/crash/history/timeline';

let failed = 0;
export function check(name: string, cond: boolean) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`);
  }
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

check('risk acceleration compares slopes', near(riskAcceleration(0.6, 0.4, 0.1)!, 2, 1e-9));
check('risk acceleration rejects missing data', riskAcceleration(0.6, null, 0.1) === null);

// ─── Pricing ────────────────────────────────────────────────────────────────
const bsPut = blackScholes({ type: 'put', S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.2 });
check('BS put 100/100/1y/5%/20% = 5.5735', near(bsPut.price, 5.5735, 0.001));
const bsCall = blackScholes({ type: 'call', S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.2 });
check('BS call = 10.4506', near(bsCall.price, 10.4506, 0.001));
check('put-call parity', near(bsCall.price - bsPut.price, 100 - 100 * Math.exp(-0.05), 1e-6));
check('BS put delta in (−1, 0)', bsPut.delta < 0 && bsPut.delta > -1);
const amPut = americanPrice({ type: 'put', S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.2 }, 400);
check('American put ≈ 6.09 (early-exercise premium over BS)', near(amPut, 6.09, 0.02) && amPut > bsPut.price);
const amCallNoDiv = americanPrice({ type: 'call', S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.2 }, 400);
check('American call without dividends ≈ European', near(amCallNoDiv, bsCall.price, 0.03));
const iv = impliedVolAmerican({ type: 'put', S: 500, K: 470, T: 30 / 365, r: 0.045, q: 0.012 }, americanPrice({ type: 'put', S: 500, K: 470, T: 30 / 365, r: 0.045, q: 0.012, sigma: 0.22 }, 150), 150);
check('implied vol round-trips (22%)', iv != null && near(iv, 0.22, 0.002));
check('implied vol null below intrinsic', impliedVolAmerican({ type: 'put', S: 90, K: 100, T: 0.1, r: 0.04, q: 0 }, 5) === null);

// Expiration clock: winter/summer, DST transitions, early close, and 0DTE.
const minutesToExpiry = (date: string, instant: string) =>
  yearsToExpiry(date, new Date(instant)) * 365 * 24 * 60;
check('winter 0DTE 3:30 PM ET has 30 minutes left', near(minutesToExpiry('2026-12-17', '2026-12-17T20:30:00Z'), 30, 1e-9));
check('winter 0DTE 3:45 PM ET has 15 minutes left', near(minutesToExpiry('2026-12-17', '2026-12-17T20:45:00Z'), 15, 1e-9));
check('summer 0DTE 3:45 PM ET has 15 minutes left', near(minutesToExpiry('2026-07-17', '2026-07-17T19:45:00Z'), 15, 1e-9));
check('spring DST transition uses correct offsets', near(minutesToExpiry('2026-03-06', '2026-03-06T20:45:00Z'), 15, 1e-9) && near(minutesToExpiry('2026-03-09', '2026-03-09T19:45:00Z'), 15, 1e-9));
check('fall DST transition uses correct offsets', near(minutesToExpiry('2026-10-30', '2026-10-30T19:45:00Z'), 15, 1e-9) && near(minutesToExpiry('2026-11-02', '2026-11-02T20:45:00Z'), 15, 1e-9));
check('Christmas Eve early close uses 1 PM ET', near(minutesToExpiry('2026-12-24', '2026-12-24T17:45:00Z'), 15, 1e-9) && minutesToExpiry('2026-12-24', '2026-12-24T18:00:00Z') === 0);
check('expiry and past expiry clamp to zero', minutesToExpiry('2026-12-17', '2026-12-17T21:00:00Z') === 0 && minutesToExpiry('2026-12-17', '2026-12-17T21:15:00Z') === 0);
check('rounded days use same close as year fraction', daysToExpiry('2026-12-17', new Date('2026-12-17T20:45:00Z')) === 1 && daysToExpiry('2026-12-17', new Date('2026-12-17T21:00:00Z')) === 0);
check('invalid dates are rejected', minutesToExpiry('2026-02-30', '2026-02-28T12:00:00Z') === 0 && daysToExpiry('bad-date', new Date('2026-12-17T20:45:00Z')) === 0);

check('overnight pricing shares summer expiry clock', near(swingYearsToExpiry(new Date('2026-07-17T19:45:00Z'), '2026-07-17') * 365 * 24 * 60, 15, 1e-9));
check('overnight 9:45 ET converts in winter and summer', etDaytimeMs('2026-12-18', 585) === Date.parse('2026-12-18T14:45:00Z') && etDaytimeMs('2026-07-17', 585) === Date.parse('2026-07-17T13:45:00Z'));
check('quarterly expiration recognizes Dec 18 and holiday-adjusted June 18', isQuarterlyExpiration('2026-12-18') && isQuarterlyExpiration('2026-06-18') && !isQuarterlyExpiration('2026-12-17'));
// ─── Synthetic dataset ──────────────────────────────────────────────────────
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function dates(n: number, start = '2020-01-01'): string[] {
  const out: string[] = [];
  let t = Date.parse(`${start}T12:00:00Z`);
  while (out.length < n) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
    t += 86_400_000;
  }
  return out;
}
const D = dates(600);
function barsFrom(path: (i: number) => number, seed: number): Bar[] {
  const r = rng(seed);
  return D.map((date, i) => {
    const c = path(i) * (1 + (r() - 0.5) * 0.004);
    return { date, open: c, high: c * 1.003, low: c * 0.997, close: c, volume: 1e6 * (1 + r()) };
  });
}
function bars(id: string, b: Bar[]) {
  return { kind: 'bars' as const, meta: { id, label: id, source: 'synthetic', unit: '$', freshness: 'test' }, bars: b };
}
function level(id: string, f: (i: number) => number, availLag = 0): LevelSeries {
  return { kind: 'level', meta: { id, label: id, source: 'synthetic', unit: 'x', freshness: 'test' }, points: D.map((date, i) => ({ date, value: f(i), availableOn: availLag ? D[Math.min(D.length - 1, i + availLag)] : undefined })) };
}

const calmUp = (i: number) => 300 * (1 + i * 0.0006);
const calm: MarketDataset = {
  errors: [],
  series: {
    SPY: bars('SPY', barsFrom(calmUp, 1)),
    QQQ: bars('QQQ', barsFrom(calmUp, 2)),
    IWM: bars('IWM', barsFrom(calmUp, 3)),
    RSP: bars('RSP', barsFrom(calmUp, 4)),
    VIX: level('VIX', () => 13),
    VIX3M: level('VIX3M', () => 16),
  },
};
const sCalm = computeRiskScore(calm);
check('calm market scores low', sCalm.score != null && sCalm.score < 20);
check('calm market: partial coverage reported, not treated as full', sCalm.coverage < 0.7 && sCalm.coverage > 0);
check('missing credit category is insufficient, not zero', sCalm.categories.find((c) => c.id === 'credit')!.insufficient === true && sCalm.categories.find((c) => c.id === 'credit')!.risk === null);
check('missing indicators carry a reason', sCalm.indicators.filter((i) => i.status === 'missing').every((i) => !!i.missingReason));
const fCalm = regimeFacts(calm, sCalm.asOf, 'close', sCalm);
check('calm market regime is NORMAL', classifyRegime(fCalm, sCalm.score).regime === 'NORMAL');

// Narrowing market: SPY flat near highs, small caps and equal-weight fall, credit widens, VIX still low.
const narrow: MarketDataset = {
  errors: [],
  series: {
    ...calm.series,
    SPY: bars('SPY', barsFrom((i) => 300 * (1 + Math.min(i, 520) * 0.0006), 1)),
    IWM: bars('IWM', barsFrom((i) => (i < 520 ? calmUp(i) : calmUp(520) * (1 - (i - 520) * 0.0015)), 3)),
    RSP: bars('RSP', barsFrom((i) => (i < 520 ? calmUp(i) : calmUp(520) * (1 - (i - 520) * 0.0008)), 4)),
    XLF: bars('XLF', barsFrom((i) => (i < 520 ? calmUp(i) : calmUp(520) * (1 - (i - 520) * 0.0015)), 5)),
    HYG: bars('HYG', barsFrom((i) => (i < 520 ? 80 : 80 * (1 - (i - 520) * 0.0008)), 6)),
    IEF: bars('IEF', barsFrom(() => 100, 7)),
    LQD: bars('LQD', barsFrom((i) => (i < 520 ? 110 : 110 * (1 - (i - 520) * 0.0004)), 8)),
    HY_OAS: level('HY_OAS', (i) => (i < 520 ? 3.2 : 3.2 + (i - 520) * 0.02), 1),
    IG_OAS: level('IG_OAS', (i) => (i < 520 ? 1.0 : 1.0 + (i - 520) * 0.006), 1),
    T10Y3M: level('T10Y3M', (i) => (i < 300 ? 1 : i < 450 ? -0.8 : -0.8 + (i - 450) * 0.01), 1),
    STLFSI: level('STLFSI', (i) => (i < 520 ? -0.5 : -0.5 + (i - 520) * 0.02), 5),
    NFCI: level('NFCI', (i) => (i < 520 ? -0.5 : -0.5 + (i - 520) * 0.01), 5),
    ...Object.fromEntries(
      ['XLK', 'XLF2', 'XLV', 'XLY', 'XLP', 'XLE', 'XLI', 'XLB', 'XLU', 'XLRE', 'XLC'].map((sym, k) => {
        const id = sym === 'XLF2' ? 'XLF' : sym;
        const defensive = id === 'XLU' || id === 'XLP' || id === 'XLV';
        const path = (i: number) => (i < 520 ? calmUp(i) : defensive ? calmUp(i) * (1 + (i - 520) * 0.001) : calmUp(520) * (1 - (i - 520) * 0.0012));
        return [id, bars(id, barsFrom(path, 20 + k))];
      }),
    ),
  },
};
const sNarrow = computeRiskScore(narrow);
check('narrowing market scores higher than calm', (sNarrow.score ?? 0) > (sCalm.score ?? 0) + 10);
check('HY spread widening reads as high risk', (sNarrow.indicators.find((i) => i.id === 'hy_oas')!.risk ?? 0) >= 0.9);
check('HY spread deteriorating versus 60 sessions of calm', computeRiskScore(narrow, { asOf: D[545] }).indicators.find((i) => i.id === 'hy_oas')!.direction5 === 'deteriorating');
const fNarrow = regimeFacts(narrow, sNarrow.asOf, 'close', sNarrow);
const rNarrow = classifyRegime(fNarrow, sNarrow.score);
if (process.env.DEBUG_CRASH) console.log(JSON.stringify({ score: sNarrow.score, cats: sNarrow.categories.map((c) => [c.id, c.risk]), facts: fNarrow }, null, 1));
check(`narrowing + low VIX → PRE-CRASH WATCH (got ${rNarrow.regime})`, rNarrow.regime === 'PRE-CRASH WATCH');

// Panic: VIX 45.
const panic: MarketDataset = { errors: [], series: { ...narrow.series, VIX: level('VIX', (i) => (i < 590 ? 14 : 45)), VIX3M: level('VIX3M', (i) => (i < 590 ? 17 : 35)) } };
const sPanic = computeRiskScore(panic);
check('VIX 45 → PANIC / LATE ENTRY', classifyRegime(regimeFacts(panic, sPanic.asOf, 'close', sPanic), sPanic.score).regime === 'PANIC / LATE ENTRY');

const empty: MarketDataset = { errors: [], series: {} };
const sEmpty = computeRiskScore(empty, { asOf: '2026-11-20' });
const rEmpty = classifyRegime(regimeFacts(empty, '2026-11-20', 'close', sEmpty), sEmpty.score);
check('no data → score null, regime flagged insufficient (not "NORMAL")', sEmpty.score === null && rEmpty.insufficient);

// ─── Point-in-time guard ────────────────────────────────────────────────────
const cut = D[400];
const pit = new PointInTime(narrow, cut, 'close');
check('no bar after the as-of date', pit.bars('SPY').every((b) => b.date <= cut) && pit.bars('SPY').length === 401);
const pitOpen = new PointInTime(narrow, cut, 'open');
check('"open" cut excludes that day’s bar', pitOpen.bars('SPY').every((b) => b.date < cut));
check('FRED value dated D (published D+1) hidden on D', pit.latest('HY_OAS')!.date === D[399]);
check('weekly value hidden until its release', pit.latest('STLFSI')!.date === D[395]);
const futureLeak = computeRiskScore(narrow, { asOf: D[450] });
const truncated: MarketDataset = { errors: [], series: Object.fromEntries(Object.entries(narrow.series).map(([k, s]) => [k, s.kind === 'bars' ? { ...s, bars: s.bars.filter((b) => b.date <= D[450]) } : { ...s, points: s.points.filter((p) => p.date <= D[450]) }])) };
check('score on day D is identical whether or not future data exists', futureLeak.score === computeRiskScore(truncated, { asOf: D[450] }).score);

// ─── Contract evaluation ────────────────────────────────────────────────────
const now = new Date('2026-11-20T18:00:00Z');
const put: PutContract = {
  symbol: 'SPY261218P00600000', underlying: 'SPY', type: 'put', strike: 600, expiration: '2026-12-18', dte: 28,
  bid: 0.18, ask: 0.22, last: 0.2, volume: 500, openInterest: 4000, delta: -0.12, gamma: 0.004, theta: -0.006, vega: 0.25, iv: 0.19,
  greeksUpdatedAt: '2026-11-20T17:30:00Z', source: 'test',
};
const ctx = { underlyingPrice: 660, realizedVol20: 0.12, atmIv: 0.14, sessionOpen: true, now };
const ev = evaluateContract(put, ctx, RESEARCH_SHORT_FILTERS);
check('mid = 0.20', near(ev.mid ?? 0, 0.2, 1e-9));
check('cost at mid = $20 per contract', near(ev.costAtMid ?? 0, 20, 1e-9));
check('breakeven at mid = strike − 0.20', near(ev.breakevenAtMid ?? 0, 599.8, 1e-9));
check('decline to breakeven measured at the ask', near(ev.declineToBreakeven ?? 0, 1 - 599.78 / 660, 1e-9));
check('spread 20% passes 25% max', ev.passes && near(ev.spreadPct ?? 0, 0.2, 1e-9));
check('theta dollars/day = −$0.60', near(ev.thetaDollarsPerDay ?? 0, -0.6, 1e-9));
check('+5 vol points ≈ +$125 from vega', near(ev.vegaGain5 ?? 0, 125, 1e-9));
check('quality is 0–100', ev.quality != null && ev.quality >= 0 && ev.quality <= 100);
check('moneyness deep OTM', ev.moneyness === 'Deep OTM');
const budgetScreen = smallAccountFilters(20);
check('small account rejects a $22 ask even when midpoint is $20', !evaluateContract(put, ctx, budgetScreen).passes);
check('all-in fee is included in affordability', evaluateContract(put, ctx, {...smallAccountFilters(22), entryFeeUsd: 0.65}).rejections.some(r => r.startsWith('All-in ask')));
const zeroBid = evaluateContract({ ...put, bid: 0 }, ctx, SHORT_TERM_FILTERS);
check('zero bid is rejected', !zeroBid.passes && zeroBid.rejections.some((r) => r.startsWith('Zero bid')));
const noGreeks = evaluateContract({ ...put, vega: null }, ctx, SHORT_TERM_FILTERS);
check('missing Greeks → rejected and unscored', !noGreeks.passes && noGreeks.quality === null);
const stale = evaluateContract({ ...put, greeksUpdatedAt: '2026-11-20T14:00:00Z' }, ctx, SHORT_TERM_FILTERS);
check('stale Greeks rejected during the session', stale.rejections.some((r) => r.startsWith('Stale Greeks')));
const wide = evaluateContract({ ...put, bid: 0.1, ask: 0.3 }, ctx, RESEARCH_SHORT_FILTERS);
check('100% spread rejected by the strict research limits', wide.rejections.some((r) => r.startsWith('Spread')));
const wideLive = evaluateContract({ ...put, bid: 0.1, ask: 0.3, openInterest: 20 }, ctx, SHORT_TERM_FILTERS);
check('live defaults flag a wide, thin put as Thin instead of hiding it', wideLive.passes && wideLive.flags.some((f) => f.startsWith('Thin: Spread')) && wideLive.flags.some((f) => f.startsWith('Thin: Open interest')));
check('zero bid still hides a put under the live defaults', !evaluateContract({ ...put, bid: 0 }, ctx, SHORT_TERM_FILTERS).passes);
// High-VIX day: a 0.15-delta, 40-day put costs $7. The old $0.50 cap hid every such put.
const pricey = evaluateContract({ ...put, dte: 40, bid: 6.9, ask: 7.1, delta: -0.15, iv: 0.4 }, ctx, SHORT_TERM_FILTERS);
check('live short-term defaults keep a $7 put on a high-VIX day', pricey.passes);
check('the old limits would have hidden it', !evaluateContract({ ...put, dte: 40, bid: 6.9, ask: 7.1, delta: -0.15, iv: 0.4 }, ctx, RESEARCH_SHORT_FILTERS).passes);
check('short-term defaults include this week (3 days left)', evaluateContract({ ...put, dte: 3 }, ctx, SHORT_TERM_FILTERS).passes);

// ─── Cheap tail puts ────────────────────────────────────────────────────────
// Shaped like the SPY 500 put of Nov 2026: 40 days, $0.20, delta about −0.01.
const tailPut: PutContract = { ...put, symbol: 'SPY261231P00500000', strike: 500, expiration: '2026-12-31', dte: 40, bid: 0.19, ask: 0.21, delta: -0.012, iv: 0.42, openInterest: 3606, volume: 386 };
const tailCtx = { ...ctx, underlyingPrice: 690 };
check('a 0.01-delta put is rejected by the standard scan', evaluateContract(tailPut, tailCtx, SHORT_TERM_FILTERS).rejections.some((r) => r.startsWith('|Delta|')));
check('a $0.96 tail put passes (cap is $1.00)', evaluateContract({ ...tailPut, bid: 0.92, ask: 0.96, delta: -0.04 }, tailCtx, TAIL_FILTERS).passes);
check('the same put passes the Cheap tail puts scan', evaluateContract(tailPut, tailCtx, TAIL_FILTERS).passes);
const pennyWide = evaluateContract({ ...tailPut, bid: 0.07, ask: 0.1 }, tailCtx, TAIL_FILTERS);
check('a $0.03-wide spread passes even when it is 35%+ of mid', pennyWide.passes);
const tooWide = evaluateContract({ ...tailPut, bid: 0.05, ask: 0.15 }, tailCtx, TAIL_FILTERS);
check('a spread over 40% and over $0.03 is flagged Thin', tooWide.passes && tooWide.flags.some((f) => f.startsWith('Thin: Spread')));
check('tail scan flags open interest under 250 as Thin', evaluateContract({ ...tailPut, openInterest: 100 }, tailCtx, TAIL_FILTERS).flags.some((f) => f.startsWith('Thin: Open interest')));
const tailScen = runScenarios({ type: 'put', S: 690, K: 500, dte: 40, entry: 0.21, mid: 0.2, iv: 0.42, r: 0.04, q: 0.013, holdDays: 3, steps: 120 }, TAIL_SHOCKS.map((t) => t.price), TAIL_SHOCKS.map((t) => t.ivPts));
const tailMult = TAIL_SHOCKS.map((t) => tailScen.hold.find((h) => h.priceShock === t.price && h.ivShock === t.ivPts)!.value / 0.21);
check('tail multiples grow with the size of the shock', tailMult[0] < tailMult[1] && tailMult[1] < tailMult[2]);
check('a 5% drop with VIX +10 multiplies a far OTM put', tailMult[1] > 1.5);

// ─── Setups ─────────────────────────────────────────────────────────────────
const scen = runScenarios({ type: 'put', S: 660, K: 600, dte: 28, entry: 0.22, mid: 0.2, iv: 0.19, r: 0.045, q: 0.012, holdDays: 14, steps: 120 }, [-0.1, 0, 0.05], [0, 5]);
check('scenario max loss = premium paid', near(scen.maxLoss, 22, 1e-9));
check('expiration payoff at −10% is intrinsic', near(scen.expiry[0].value, Math.max(600 - 594, 0), 1e-9));
check('IV +5 raises value (same price, today)', scen.now[3].value > scen.now[2].value);
check('flat price, hold 14d loses to decay', scen.hold[2].pnl < 0);
check('model reproduces the mid at entry', scen.ivSource === 'mid-implied' && near(scen.now.find((c) => c.priceShock === 0 && c.ivShock === 0)!.value, 0.2, 0.002));
const sNormal = evaluateSetup({ marketScore: sCalm.score, regime: 'NORMAL', facts: fCalm, ev, scenario: scen, catalystsBeforeExpiry: 0 });
check('NORMAL regime never gives STRONG WATCH', sNormal.label !== 'STRONG WATCH');
const sPre = evaluateSetup({ marketScore: 55, regime: 'PRE-CRASH WATCH', facts: fNarrow, ev, scenario: scen, catalystsBeforeExpiry: 1 });
check('every label has why and risks', sPre.why.length > 0 && sPre.risks.length > 0 && sPre.risks[0].includes('expire worthless'));
const sLate = evaluateSetup({ marketScore: 85, regime: 'PANIC / LATE ENTRY', facts: fNarrow, ev, catalystsBeforeExpiry: 0 });
check('panic regime → IN A FALL, not NO TRADE', sLate.label === 'IN A FALL');
check('IN A FALL keeps the expensive-protection and bounce warnings on top', sLate.risks[0].includes('already expensive') && sLate.risks[1].includes('bounce'));
check('breakdown regime → IN A FALL', evaluateSetup({ marketScore: 70, regime: 'BREAKDOWN CONFIRMED', facts: fNarrow, ev, catalystsBeforeExpiry: 0 }).label === 'IN A FALL');
check('rejected contract → AVOID', evaluateSetup({ marketScore: 55, regime: 'PRE-CRASH WATCH', facts: fNarrow, ev: zeroBid, catalystsBeforeExpiry: 0 }).label === 'AVOID');

// ─── Sizing ─────────────────────────────────────────────────────────────────
const sz = sizePosition(0.22, { accountEquity: 2000, maxRiskPerTrade: 50, feePerContract: 0.65 });
check('affordable contracts within $50 budget = 2', sz.affordable === 2);
check('default sizing is one contract, not "as many as cheap allows"', near(sz.premiumAtRisk, 22.65, 1e-9));
const ex = exposureByGroup([{ id: 'a', underlying: 'SPY', description: '', contracts: 1, premiumPerShare: 0.2 }, { id: 'b', underlying: 'QQQ', description: '', contracts: 1, premiumPerShare: 0.3 }], { accountEquity: 2000, maxRiskPerTrade: 50, feePerContract: 0.65 });
check('SPY and QQQ puts grouped as one correlated bet', ex.length === 1 && ex[0].count === 2 && !!ex[0].warning);

// ─── Parsers ────────────────────────────────────────────────────────────────
const tv = parseTradingViewCsv('time,open,high,low,close\n1731974400,60,61,59,60.5\n1732060800,58,59,57,57.2\n');
check('TradingView CSV parsed (unix seconds)', tv.length === 2 && tv[1].value === 57.2);
let threw = false;
try { parseTradingViewCsv('a,b\n1,2'); } catch { threw = true; }
check('TradingView CSV without time/close is refused', threw);
check('Cboe CSV parsed', parseCboeCsv('DATE,OPEN,HIGH,LOW,CLOSE\n01/02/1990,17.24,17.24,17.24,17.24\n01/03/1990,18.19,18.19,18.19,18.19').length === 2);
check('FRED CSV skips "." values', parseFredCsv('observation_date,BAMLH0A0HYM2\n2026-11-18,3.01\n2026-11-19,.\n2026-11-20,3.05').length === 2);
check('Treasury CSV parsed', parseTreasuryCsv('Date,"1 Mo","3 Mo","2 Yr","10 Yr"\n11/20/2026,4.1,4.0,3.6,4.2').get('2026-11-20')?.['10 Yr'] === 4.2);
check('Greeks stamp read as New York time', parseGreeksStamp('2026-11-20 14:59:08', new Date('2026-11-20T21:00:00Z')) === '2026-11-20T19:59:08.000Z');
check('future Greeks stamp treated as unknown', parseGreeksStamp('2026-11-21 14:59:08', new Date('2026-11-20T21:00:00Z')) === null);

// ─── Days like today ────────────────────────────────────────────────────────
{
  const days: TimelinePoint[] = [];
  const start = Date.UTC(2005, 0, 3);
  let spy = 100;
  for (let i = 0; i < 2000; i++) {
    const date = new Date(start + i * 86400000).toISOString().slice(0, 10);
    // Every 100 sessions: 10 calm-but-warning days (score 60, VIX 20), then a 12% drop with VIX doubling.
    const phase = i % 100;
    const warn = phase >= 80 && phase < 90;
    if (phase >= 90 && phase < 95) spy *= 0.975;
    else spy *= 1.0005;
    const vix = phase >= 90 ? 40 : warn ? 20 : 14;
    days.push({ date, score: warn ? 60 : 20, categories: {} as TimelinePoint['categories'], regime: warn ? 'ELEVATED RISK' : 'NORMAL', insufficient: false, spy, vix });
  }
  const todayDate = days[1990].date;
  const an = findAnalogs({ tl: days, today: { date: todayDate, score: 60, vix: 20, regime: 'ELEVATED RISK' }, holdSessions: 10 });
  check('analogs match only similar days', an.days.length > 0 && an.days.every((d) => days.find((p) => p.date === d.date)!.score === 60));
  check('analogs need a complete forward window', an.days.every((d) => days.findIndex((p) => p.date === d.date) < days.length - 20));
  check('analogs are all before today', an.days.every((d) => d.date < todayDate));
  check('analog episodes are merged runs', an.episodes > 0 && an.episodes < an.days.length);
  check('warning days in this series were followed by 10% drops', (an.stats.pDrop10in20 ?? 0) > 0.5);
  const pay = historicalPayoff({ S: 100, K: 92, dte: 40, entry: 0.4, iv: 0.22, r: 0.04, q: 0, analogs: an });
  check('a put re-priced on drops pays on average', pay != null && pay.meanMultiple > 1 && pay.label === 'THEORETICAL');
  const calm = findAnalogs({ tl: days, today: { date: todayDate, score: 20, vix: 14, regime: 'NORMAL' }, holdSessions: 10 });
  const payCalm = historicalPayoff({ S: 100, K: 92, dte: 40, entry: 0.4, iv: 0.22, r: 0.04, q: 0, analogs: calm });
  check('the same put pays less after calm days', pay != null && payCalm != null && payCalm.meanMultiple < pay.meanMultiple);
  const lb = learnBucket([
    { absDelta: 0.03, dte: 30, payoff: { n: 50, meanMultiple: 3, medianMultiple: 0, hitRate: 0.2, p3x: 0.1, meanBefore: 3, meanAfter: 2, label: 'THEORETICAL' } },
    { absDelta: 0.25, dte: 30, payoff: { n: 50, meanMultiple: 1, medianMultiple: 1, hitRate: 0.5, p3x: 0, meanBefore: 1.1, meanAfter: 1.0, label: 'THEORETICAL' } },
  ]);
  check('learned bucket chosen on early days and checked on later ones', lb.best?.label.startsWith('|Δ| 0.02–0.05') === true && lb.heldUp === true);
}

historyChecks(check);

// ─── Small account trajectory ───────────────────────────────────────────────
{
  // Synthetic index: rises, a −50% crash (prices around 100), recovery to new highs
  // at a much higher level, a −30% crash (prices around 1,000), recovery, then a fall in progress.
  const closes: number[] = [];
  const seg = (from: number, to: number, n: number) => { for (let i = 1; i <= n; i++) closes.push(from * Math.pow(to / from, i / n)); };
  closes.push(100);
  seg(100, 120, 50); seg(120, 60, 200); seg(60, 130, 200);
  seg(130, 1000, 300); seg(1000, 700, 60); seg(700, 1100, 120);
  seg(1100, 990, 30);
  const bars = closes.map((c, i) => ({ date: new Date(Date.UTC(2000, 0, 1) + i * 86400000).toISOString().slice(0, 10), open: c, high: c, low: c, close: c, volume: 0 }));
  const eps = findEpisodes(bars);
  check('finds both finished crashes', eps.length === 2);
  check('crash depth is % from its own peak, not dollars', near(eps[0].depth, -0.5, 1e-9) && near(eps[1].depth, -0.3, 1e-9));
  const cur = currentFall(bars)!;
  check('current fall is measured from the latest high', near(cur.depth, -0.1, 1e-9) && cur.sessions === 30);
  const fh = fromHere(eps, cur.depth);
  check('both past crashes fell past today\'s depth and are used', fh.used.length === 2);
  check('worst path from here is the deeper crash', Math.min(...fh.worst) < Math.min(...fh.median) + 1e-12);
  check('1-month further-fall stats exist', fh.horizons[0].worst != null && fh.horizons[0].worst! < 0);
  const sc = worseThanEver(eps, cur.depth)!;
  check('worse-than-ever trough is 1.25× the worst past crash', near(sc.troughFromPeak, -0.625, 1e-9));
  check('scenario path ends at that trough', near((1 + cur.depth) * Math.min(...sc.rel) - 1, -0.625, 1e-6));
  check('scenario is deeper than every past path', Math.min(...sc.rel) < Math.min(...fh.worst));
  check('scenario is faster than the worst past crash', sc.rel.findIndex((x) => x <= Math.min(...sc.rel) + 1e-9) < 200);
  check('scenario never bounces (each day at or below the day before)', sc.rel.every((x, i) => i === 0 || x <= sc.rel[i - 1] + 1e-12));
  // Puts on the paths
  const v = putAtExpiry({ S: 100, K: 90, dte: 30, beta: 1, rel: [1, 0.9, 0.8, ...Array(30).fill(0.8)] });
  check('put at expiry on a −20% path is worth strike − price', near(v, 10, 1e-9));
  check('low-beta fund falls less on the same path', putAtExpiry({ S: 100, K: 90, dte: 30, beta: 0.4, rel: Array(40).fill(0.8) }) === 0);
  check('best intrinsic on the way counts an early dip', bestIntrinsicOnPath({ S: 100, K: 95, dte: 30, beta: 1, rel: [1, 0.8, ...Array(30).fill(1)] }) > 14);
  const f = bars.slice(0, 300);
  check('beta of a fund to itself is 1', near(trajBeta(f, f) ?? 0, 1, 1e-9));
  check('small-account filters cap the premium at the budget', smallAccountFilters(50).maxPremium === 0.5 && smallAccountFilters(25).maxPremium === 0.25);
}

if (failed) {
  console.error(`\n${failed} crash check(s) failed`);
  process.exit(1);
}
console.log('\nAll crash checks passed');
