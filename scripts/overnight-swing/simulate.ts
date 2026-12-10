/**
 * Overnight swing historical simulator — UNDERLYING-ONLY plus THEORETICAL
 * option estimates. There are NO historical option quotes in this dataset,
 * so nothing here is a real options result.
 *
 * Data: Tiingo IEX 1-minute bars (regular session only, IEX-only volume) as
 * JSON arrays in $DATA/regular-<SYM>.*.json (several chunks are merged).
 *
 * For each trading day and entry time (3:30 / 3:45 / 3:55 PM ET — 4:05 and
 * 4:12 need post-close bars that IEX does not carry, so they are skipped and
 * reported as such), the live setup engine (analyzeSetup) runs on bars up to
 * the entry. Exits at 9:30 / 9:35 / 9:45 / 10:00 / 10:30 ET on the next
 * trading day present in the data.
 *
 * Theoretical option track (per budget, $30 and $50 separately): IV = 20-day
 * realized volatility × 1.1 (ASSUMPTION), expiration = first Friday after the
 * exit day within 14 DTE, $1 strikes, the highest-|delta| (≥ 0.20) strike
 * whose model ask (theo + $0.015) × 100 + $0.05 fits the budget, exit at the
 * model value − $0.015 with IV unchanged. Slippage/spread $0.03 round trip,
 * fees $0.05 per side. Results are labeled THEORETICAL.
 *
 * Chronological split: first 60% of days vs the last 40% (out-of-sample).
 * Run: DATA=/path/to/bt npx tsx scripts/overnight-swing/simulate.ts
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { analyzeSetup, classifyIndex, marketRead, type Bar, type DailyBar } from '../../lib/overnightSwing/setup';
import { bsDelta, bsPrice, yearsToExpiry } from '../../lib/overnightSwing/blackScholes';
import { etWallClock } from '../../lib/marketData/session';

const DATA = process.env.DATA ?? '';
if (!DATA) {
  console.error('Set DATA to the folder holding regular-<SYM>.*.json Tiingo IEX 1-minute bars.');
  process.exit(1);
}
const SYMBOLS = (process.env.SYMBOLS ?? 'SPY,QQQ,IWM,NVDA,AMD,IBIT,XLF,KRE,MARA,RIOT,SOXS').split(',');
const EXITS = [930, 935, 945, 1000, 1030];
const toMin = (hhmm: number) => Math.floor(hhmm / 100) * 60 + (hhmm % 100);
const ENTRY_MIN = [1530, 1545, 1555].map(toMin);
const EXIT_MIN = EXITS.map(toMin);

type Raw = { date: string; open: number; high: number; low: number; close: number; volume: number };
function load(sym: string): Map<string, { m: number; b: Bar }[]> {
  const files = readdirSync(DATA).filter((f) => f.startsWith(`regular-${sym}.`) && f.endsWith('.json'));
  const seen = new Map<number, Bar>();
  for (const f of files)
    for (const r of JSON.parse(readFileSync(join(DATA, f), 'utf8')) as Raw[]) {
      const t = Date.parse(r.date) / 1000;
      if ([r.open, r.high, r.low, r.close, r.volume].every(Number.isFinite) && r.low > 0) seen.set(t, { time: t, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume });
    }
  const days = new Map<string, { m: number; b: Bar }[]>();
  for (const b of Array.from(seen.values()).sort((a, b) => a.time - b.time)) {
    const { ymd, minutes } = etWallClock(new Date(b.time * 1000));
    if (minutes < 570 || minutes >= 960) continue;
    if (!days.has(ymd)) days.set(ymd, []);
    days.get(ymd)!.push({ m: minutes, b });
  }
  return days;
}
function to5m(rows: { m: number; b: Bar }[], upToMin: number): Bar[] {
  const out: Bar[] = [];
  for (const { m, b } of rows) {
    if (m >= upToMin) break;
    const slot = Math.floor((m - 570) / 5);
    const last = out[out.length - 1];
    if (last && Math.floor((etWallClock(new Date(last.time * 1000)).minutes - 570) / 5) === slot) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ ...b });
  }
  return out;
}
function dailyOf(rows: { m: number; b: Bar }[], date: string): DailyBar {
  return { date, open: rows[0].b.open, high: Math.max(...rows.map((r) => r.b.high)), low: Math.min(...rows.map((r) => r.b.low)), close: rows[rows.length - 1].b.close, volume: rows.reduce((a, r) => a + r.b.volume, 0) };
}
/** Open of the bar at `min` (within 2 minutes), else null — a gap in the data is never filled with a later price. */
const priceAt = (rows: { m: number; b: Bar }[], min: number) => {
  const r = rows.find((x) => x.m >= min);
  return r && r.m - min <= 2 ? r.b.open : null;
};
/** A session counts only when it starts by 9:35 (chunk boundaries can cut a morning). */
const complete = (rows: { m: number; b: Bar }[] | undefined): rows is { m: number; b: Bar }[] => !!rows && rows.length > 300 && rows[0].m <= 575;

const data = new Map(Array.from(new Set([...SYMBOLS, 'SPY', 'QQQ', 'IWM'])).map((s) => [s, load(s)]));
const allDays = Array.from(data.get('SPY')!.keys()).sort();
const splitAt = allDays[Math.floor(allDays.length * 0.6)];

interface Trade {
  sym: string;
  day: string;
  entryMin: number;
  exitMin: number;
  side: 'call' | 'put';
  regime: string;
  retPct: number; // underlying, in trade direction
  r: number; // in units of |entry − invalidation|
  mae: number;
  mfe: number;
  pre: number; // pre-contract setup score (max 70)
  opt: Record<number, number | null>; // budget → theoretical $ P&L (null = nothing affordable)
  oos: boolean;
}
const trades: Trade[] = [];
const BUDGETS = [30, 50];
function nextFriday(after: string): string {
  const d = new Date(after + 'T12:00:00Z');
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== 5);
  return d.toISOString().slice(0, 10);
}
for (let di = 20; di < allDays.length - 1; di++) {
  const day = allDays[di], next = allDays[di + 1];
  const spyRows = data.get('SPY')!.get(day);
  if (!spyRows) continue;
  for (const entryMin of ENTRY_MIN) {
    const idx = ['SPY', 'QQQ', 'IWM']
      .map((s) => {
        const rows = data.get(s)!.get(day), prev = data.get(s)!.get(allDays[di - 1]);
        return rows && prev ? classifyIndex(s, to5m(rows, entryMin), prev[prev.length - 1].b.close) : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    const market = marketRead(idx, null, null);
    for (const sym of SYMBOLS) {
      const days = data.get(sym)!;
      const rows = days.get(day), nrows = days.get(next);
      if (!complete(rows) || !complete(nrows)) continue;
      const hist = allDays.slice(Math.max(0, di - 20), di).map((d) => days.get(d)).filter((r): r is { m: number; b: Bar }[] => !!r).map((r, i) => dailyOf(r, allDays[di - 20 + i]));
      const bars = to5m(rows, entryMin);
      const a = analyzeSetup({ symbol: sym, bars, daily: hist, spyBars: to5m(spyRows, entryMin), driver: null, market, eventsBeforeExit: [] });
      if (!a.direction || a.invalidation === null) continue;
      const entry = bars[bars.length - 1].close;
      const dir = a.direction === 'call' ? 1 : -1;
      const risk = Math.abs(entry - a.invalidation);
      // Realized vol (daily closes) × 1.1 as the IV assumption.
      const closes = hist.map((h) => h.close);
      const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
      const mean = rets.reduce((x, y) => x + y, 0) / Math.max(1, rets.length);
      const rv = Math.sqrt(rets.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, rets.length - 1)) * Math.sqrt(252);
      const iv = Math.max(0.1, rv * 1.1);
      const exp = nextFriday(next);
      const entryAt = new Date(rows.find((r) => r.m >= entryMin - 1)!.b.time * 1000);
      for (const exitMin of EXIT_MIN) {
        const px = priceAt(nrows, exitMin);
        if (px === null) continue;
        const path = [...rows.filter((r) => r.m >= entryMin), ...nrows.filter((r) => r.m < exitMin)].map((r) => r.b);
        const fav = path.map((b) => (dir === 1 ? b.high - entry : entry - b.low));
        const adv = path.map((b) => (dir === 1 ? entry - b.low : b.high - entry));
        const opt: Record<number, number | null> = {};
        const exitAt = new Date(nrows.find((r) => r.m >= exitMin)!.b.time * 1000);
        for (const budget of BUDGETS) {
          let best: { k: number; ask: number; d: number } | null = null;
          for (let k = Math.round(entry * 0.85); k <= Math.round(entry * 1.15); k++) {
            const t = yearsToExpiry(entryAt, exp);
            const theo = bsPrice(a.direction, entry, k, t, iv);
            const d = Math.abs(bsDelta(a.direction, entry, k, t, iv));
            const ask = Math.round((theo + 0.015) * 100) / 100;
            if (d >= 0.2 && d <= 0.8 && ask >= 0.05 && ask * 100 + 0.05 <= budget && (!best || d > best.d)) best = { k, ask, d };
          }
          if (!best) opt[budget] = null;
          else {
            const exitVal = Math.max(0, bsPrice(a.direction, px, best.k, yearsToExpiry(exitAt, exp), iv) - 0.015);
            opt[budget] = Math.round((exitVal * 100 - best.ask * 100 - 0.1) * 100) / 100;
          }
        }
        trades.push({
          sym, day, entryMin, exitMin, side: a.direction, regime: market.bias,
          retPct: ((px - entry) / entry) * 100 * dir,
          r: risk > 0 ? ((px - entry) * dir) / risk : 0,
          mae: Math.max(0, ...adv) / entry * 100,
          mfe: Math.max(0, ...fav) / entry * 100,
          opt, oos: day >= splitAt, pre: a.preContractScore,
        });
      }
    }
  }
}

function stats(xs: number[]) {
  const n = xs.length;
  if (!n) return null;
  const w = xs.filter((x) => x > 0), l = xs.filter((x) => x <= 0);
  let eq = 0, peak = 0, dd = 0, sw = 0, sl = 0, cw = 0, cl = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    if (x > 0) { cw++; cl = 0; } else { cl++; cw = 0; }
    sw = Math.max(sw, cw);
    sl = Math.max(sl, cl);
  }
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const f = (v: number) => (Math.round(v * 1000) / 1000).toString();
  return { n, win: f(w.length / n), avgW: w.length ? f(sum(w) / w.length) : '—', avgL: l.length ? f(sum(l) / l.length) : '—', exp: f(sum(xs) / n), pf: l.length && sum(l) !== 0 ? f(sum(w) / -sum(l)) : '∞', maxDD: f(dd), streakW: sw, streakL: sl };
}
const fmtT = (m: number) => `${Math.floor(m / 60) - (m >= 780 ? 12 : 0)}:${String(m % 60).padStart(2, '0')}`;
function table(title: string, pick: (t: Trade) => number | null, filter: (t: Trade) => boolean = () => true) {
  console.log(`\n### ${title}\n`);
  console.log('| Entry → Exit | Sample | n | Win rate | Avg win | Avg loss | Expectancy | PF | Max DD | Win/loss streak |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const em of ENTRY_MIN)
    for (const xm of EXIT_MIN)
      for (const oos of [false, true]) {
        const xs = trades.filter((t) => filter(t) && t.entryMin === em && t.exitMin === xm && t.oos === oos).map(pick).filter((v): v is number => v !== null);
        const s = stats(xs);
        if (s) console.log(`| ${fmtT(em)} → ${fmtT(xm)} | ${oos ? 'OOS' : 'IS'} | ${s.n} | ${s.win} | ${s.avgW} | ${s.avgL} | ${s.exp} | ${s.pf} | ${s.maxDD} | ${s.streakW}/${s.streakL} |`);
      }
}

console.log(`# Overnight swing simulation (${allDays[20]} → ${allDays[allDays.length - 1]}, split ${splitAt})`);
console.log(`Symbols: ${SYMBOLS.join(', ')}. Signals: ${new Set(trades.map((t) => t.sym + t.day + t.entryMin)).size}. Entries at 4:05 / 4:12 PM SKIPPED — IEX has no post-close bars.`);
console.log('**No historical option quotes: underlying results are real price moves; option results are THEORETICAL (model IV = realized vol × 1.1).**');
table('Underlying move in the trade direction (%)', (t) => t.retPct);
table('Underlying R (move ÷ distance to invalidation)', (t) => t.r);
for (const b of BUDGETS) table(`THEORETICAL option P&L ($), budget $${b}`, (t) => t.opt[b]);
for (const side of ['call', 'put'] as const) table(`Underlying move (%) — ${side}s only, 3:55 entry`, (t) => t.retPct, (t) => t.side === side && t.entryMin === ENTRY_MIN[2]);
console.log('\n### By market regime (underlying move %, 3:55 → 9:45, all days)\n');
for (const reg of Array.from(new Set(trades.map((t) => t.regime)))) {
  const s = stats(trades.filter((t) => t.regime === reg && t.entryMin === ENTRY_MIN[2] && t.exitMin === toMin(945)).map((t) => t.retPct));
  if (s) console.log(`- ${reg}: n ${s.n}, win ${s.win}, expectancy ${s.exp}%, PF ${s.pf}`);
}
console.log('\n### By pre-contract setup score (max 70; underlying move %, 3:55 → 9:45) — calibration\n');
for (const [lo, hi] of [[0, 30], [30, 40], [40, 50], [50, 71]]) {
  for (const oos of [false, true]) {
    const s = stats(trades.filter((t) => t.pre >= lo && t.pre < hi && t.entryMin === ENTRY_MIN[2] && t.exitMin === toMin(945) && t.oos === oos).map((t) => t.retPct));
    if (s) console.log(`- score ${lo}–${hi - 1} ${oos ? 'OOS' : 'IS'}: n ${s.n}, win ${s.win}, expectancy ${s.exp}%, PF ${s.pf}`);
  }
}
const pool = trades.filter((t) => t.exitMin === toMin(945));
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000 : NaN);
console.log(`\nMAE / MFE (underlying %, entry → 9:45): avg MAE ${avg(pool.map((t) => t.mae))}%, avg MFE ${avg(pool.map((t) => t.mfe))}%.`);
for (const b of BUDGETS) {
  const none = pool.filter((t) => t.opt[b] === null).length;
  console.log(`Budget $${b}: no affordable |delta| ≥ 0.20 contract (model) in ${none}/${pool.length} signals.`);
}
