/**
 * Replays the trade-plan engine over downloaded history (see fetch.ts) and
 * scores every trade that filled. Not part of the app.
 * Usage: npx tsx scripts/backtest/run.ts <dataDir> [variant]
 *
 * Sessions are built exactly as production scans them:
 *   regular   9:30 → close, plans out 10 min before the close
 *   overnight 8:00 PM → midnight, plans out by 11:55 PM (Tiingo BOATS)
 * Fills are optimistic (retests fill exactly at the level), so treat the
 * numbers as an upper bound and compare variants against each other.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTiingoBars } from '../../lib/marketData/tiingo';
import { etWallClock, regularCloseMinutes } from '../../lib/marketData/session';
import { LIVE_PLAN, planTrades, type PlanBar, type PlanOptions, type PlannedTrade } from '../../lib/tradePlan';

const [dir, variant = 'baseline'] = process.argv.slice(2);
if (!dir) throw new Error('usage: run.ts <dataDir> [variant]');

/**
 * Variant = '+'-joined knobs, e.g. "nosweep+atr2+t2=1.5+trend":
 *   atrN     minRiskAtr N          t2=X   target2R X        trend  trendFilter
 *   nosweep  drop Liquidity sweep  boxes  only quiet-box + volume breakdown/breakout setups
 *   live     the production rule set (LIVE_PLAN)
 *   no=<substring>  drop strategies whose name contains it (spaces as _)
 */
const ALL = [
  'Mean reversion · 15m oversold', 'Mean reversion · 15m overbought', 'Institutional volume breakout', 'Institutional volume breakdown',
  'Quiet accumulation (pre-breakout)', 'Quiet distribution (pre-breakdown)', 'Opening range breakout', 'VWAP reclaim', 'VWAP rejection',
  'Liquidity sweep and reclaim',
];
function parseVariant(v: string): Partial<PlanOptions> {
  const o: Partial<PlanOptions> = {};
  let allow = [...ALL];
  for (const k of v.split('+')) {
    if (k === 'baseline') continue;
    else if (k === 'live') {
      Object.assign(o, { minRiskAtr: LIVE_PLAN.minRiskAtr, trendFilter: LIVE_PLAN.trendFilter });
      allow = allow.filter((s) => LIVE_PLAN.strategies.includes(s));
    }
    else if (/^atr[\d.]+$/.test(k)) o.minRiskAtr = Number(k.slice(3));
    else if (/^t2=[\d.]+$/.test(k)) o.target2R = Number(k.slice(3));
    else if (k === 'trend') o.trendFilter = true;
    else if (k === 'nosweep') allow = allow.filter((s) => !s.startsWith('Liquidity sweep'));
    else if (k === 'boxes') allow = allow.filter((s) => s.startsWith('Quiet') || s.startsWith('Institutional'));
    else if (k.startsWith('no=')) allow = allow.filter((s) => !s.includes(k.slice(3).replace(/_/g, ' ')));
    else throw new Error(`unknown knob ${k}`);
  }
  if (allow.length !== ALL.length) o.strategies = allow;
  return o;
}
const extra = parseVariant(variant.split('+').filter((k) => !/^m\d+$/.test(k)).join('+') || 'baseline');
/** mN = run the engine on N-minute candles built from the 1-minute bars (clock-aligned). */
const tf = Number((variant.match(/(?:^|\+)m(\d+)(?:\+|$)/) ?? [])[1] ?? 1);
function aggregate(bars: PlanBar[], n: number): PlanBar[] {
  if (n === 1) return bars;
  const out: PlanBar[] = [];
  for (const b of bars) {
    const t = Math.floor(b.time / (n * 60)) * n * 60;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ ...b, time: t });
  }
  return out;
}

interface Row extends PlannedTrade {
  symbol: string;
  session: 'regular' | 'overnight';
  day: string;
}

function sessions(file: string, bars: PlanBar[]): { day: string; bars: PlanBar[]; opts: PlanOptions; session: Row['session'] }[] {
  const by = new Map<string, PlanBar[]>();
  const overnight = file.startsWith('overnight-');
  for (const b of bars) {
    const { ymd, minutes } = etWallClock(new Date(b.time * 1000));
    if (overnight ? minutes < 1200 : minutes < 570 || minutes >= regularCloseMinutes(ymd)) continue;
    const list = by.get(ymd) ?? [];
    list.push(b);
    by.set(ymd, list);
  }
  return Array.from(by).map(([day, list]) => ({
    day,
    bars: list,
    session: overnight ? 'overnight' : 'regular',
    opts: overnight ? { exitMinute: 1435, sessionStart: 1200, ...extra } : { exitMinute: regularCloseMinutes(day) - 10, sessionStart: 570, ...extra },
  }));
}

// Merge date chunks (overnight-SPY.json, overnight-SPY.2.json, …) per feed+symbol, de-duplicated by minute.
const feeds = new Map<string, Map<number, PlanBar>>();
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const name = f.replace(/(\.[^.]+)?\.json$/, '');
  const m = feeds.get(name) ?? new Map<number, PlanBar>();
  for (const b of parseTiingoBars(JSON.parse(readFileSync(join(dir, f), 'utf8')))) m.set(b.time, b);
  feeds.set(name, m);
}
// Optional date window (for tune / confirm splits): FROM=YYYY-MM-DD TO=YYYY-MM-DD (inclusive, session date).
const FROM = process.env.FROM ?? '0000-00-00';
const TO = process.env.TO ?? '9999-99-99';

const rows: Row[] = [];
let setups = 0;
let sessionsN = 0;
for (const [name, m] of Array.from(feeds)) {
  const f = name;
  const symbol = name.replace(/^(overnight|regular)-/, '');
  const bars = Array.from(m.values()).sort((a, b) => a.time - b.time);
  for (const s of sessions(f, bars)) {
    if (s.day < FROM || s.day > TO) continue;
    sessionsN += 1;
    for (const side of ['call', 'put'] as const) {
      for (const t of planTrades(aggregate(s.bars, tf), side, s.opts)) {
        setups += 1;
        if (t.resultR !== null) rows.push({ ...t, symbol, session: s.session, day: s.day });
      }
    }
  }
}

function stats(label: string, list: Row[]) {
  const n = list.length;
  if (!n) return;
  const wins = list.filter((t) => (t.resultR ?? 0) > 0).length;
  const total = list.reduce((s, t) => s + (t.resultR ?? 0), 0);
  const t1 = list.filter((t) => t.events.some((e) => e.type === 'T1')).length;
  console.log(
    `${label.padEnd(46)} n=${String(n).padStart(4)}  win ${((wins / n) * 100).toFixed(0).padStart(3)}%  T1 ${((t1 / n) * 100).toFixed(0).padStart(3)}%  avg ${(total / n).toFixed(2).padStart(5)}R  total ${total.toFixed(1).padStart(6)}R`,
  );
}
const group = (key: (t: Row) => string) => {
  const m = new Map<string, Row[]>();
  for (const t of rows) m.set(key(t), [...(m.get(key(t)) ?? []), t]);
  return Array.from(m).sort((a, b) => b[1].length - a[1].length);
};

console.log(`variant ${variant}: ${sessionsN} sessions, ${setups} setups, ${rows.length} filled\n`);
stats('ALL', rows);
for (const [k, v] of group((t) => t.session)) stats(`session: ${k}`, v);
console.log('');
for (const [k, v] of group((t) => `${t.session} · ${t.strategy}`)) stats(k, v);
console.log('');
for (const [k, v] of group((t) => `${t.session} · ${t.status}`)) stats(k, v);
console.log('');
const etHour = (iso: string) => etWallClock(new Date(iso)).minutes;
const bucket = (m: number) => (m < 600 ? '9:30-10:00' : m < 660 ? '10-11' : m < 840 ? '11-14' : m < 900 ? '14-15' : m < 1200 ? '15-close' : m < 1320 ? '20-22' : '22-24');
for (const [k, v] of group((t) => `${t.session} · ${bucket(etHour(t.createdAt))}`)) stats(k, v);
