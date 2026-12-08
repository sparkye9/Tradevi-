/**
 * Server-side loader: fetches free data, picks the morning to show and runs
 * the engines. Used by /api/premarket/engine and the daily record cron.
 */
import { equitySession } from '../marketData/session';
import type { CalloutConfig } from './config';
import { INTL_MARKETS, type IntlMarket } from './context';
import { dailyCloses, intradayAllHours, intradayWithExtended, overnightBars } from './data';
import { calloutSession, type CalloutSessionKind } from '../overnightSession';
import type { SessionKey } from './config';
import { tagEt, type EtBar } from './levels';
import { analyzeMorning, tradingDates, type MorningResult, type SymbolInput } from './run';

const TTL_MS = 55_000;
const cache = new Map<string, { at: number; data: SymbolInput }>();

async function load(symbol: string, kind: 'equity' | 'all'): Promise<SymbolInput> {
  const key = `${kind}:${symbol}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const r = kind === 'equity' ? await intradayWithExtended(symbol) : await intradayAllHours(symbol);
  let bars = r.bars;
  let source: string = r.source;
  // Yahoo has no 9 PM–4 AM overnight bars; add Tradier's where it has them.
  if (kind === 'equity') {
    const night = await overnightBars(symbol);
    if (night.length) {
      const seen = new Set(bars.map((b) => b.time));
      bars = [...bars, ...night.filter((b) => !seen.has(b.time))].sort((a, b) => a.time - b.time);
      source = `${source}+tradier overnight`;
    }
  }
  const data: SymbolInput = { symbol, bars: tagEt(bars) as EtBar[], source, error: r.error };
  cache.set(key, { at: Date.now(), data });
  return data;
}

let intlCache: { at: number; data: IntlMarket[] } | null = null;
export async function intlMarkets(): Promise<IntlMarket[]> {
  if (intlCache && Date.now() - intlCache.at < 15 * 60_000) return intlCache.data;
  const data = await Promise.all(INTL_MARKETS.map(async (m) => {
    try {
      const d = await dailyCloses(m.symbol);
      const a = d[d.length - 1], b = d[d.length - 2];
      return { symbol: m.symbol, name: m.name, changePct: a && b ? (a.close / b.close - 1) * 100 : null, date: a?.date ?? null };
    } catch {
      return { symbol: m.symbol, name: m.name, changePct: null, date: null };
    }
  }));
  intlCache = { at: Date.now(), data };
  return data;
}

export interface LoadedMorning {
  result: MorningResult;
  dates: string[];
  history: MorningResult[];
  sources: Record<string, string>;
  errors: string[];
  session: ReturnType<typeof equitySession>;
  calloutSession: CalloutSessionKind;
}

const SESSION_KEY: Record<CalloutSessionKind, SessionKey | null> = { OVERNIGHT: 'overnight', PREMARKET: 'premarket', REGULAR: 'regular', AFTER_HOURS: 'afterhours', CLOSED: null };

/**
 * @param date  a specific past morning to replay, or undefined for "now"
 *              (live if today's pre-market has started, else the latest morning).
 * @param withHistory also replay every other morning in the data (performance tab).
 */
export async function loadMorning(cfg: CalloutConfig, date?: string, withHistory = false, now = new Date()): Promise<LoadedMorning> {
  const session = equitySession(now);
  const [symbols, es, nq, vix] = await Promise.all([
    Promise.all(cfg.symbols.map((s) => load(s, 'equity'))),
    load('ES=F', 'all'), load('NQ=F', 'all'), load('^VIX', 'all'),
  ]);
  const errors = [...symbols, es, nq, vix].filter((s) => s.error).map((s) => `${s.symbol}: ${s.error}`);
  const sources = Object.fromEntries([...symbols, es, nq, vix].map((s) => [s.symbol, s.source]));
  const dates = tradingDates(symbols);
  const nowSec = Math.floor(now.getTime() / 1000);
  // Live around the clock: overnight (for the next trading date), pre-market,
  // regular and after-hours. Weekends, holidays and the 8–9 PM pause are closed.
  const cs = calloutSession(now);
  const liveKey = SESSION_KEY[cs.kind];
  const liveDay = liveKey ? cs.tradingDate : null;

  const run = (day: string): MorningResult => {
    const live = liveDay === day;
    // Live: only bars that have finished (a 1m bar at minute m closes at m+1).
    const untilMins = !live ? 20 * 60 : cs.kind === 'OVERNIGHT' ? 0 : session.minutesEt;
    const asOf = live ? nowSec : endOfDaySec(symbols, day);
    return analyzeMorning({ day, untilMins, untilSec: live ? nowSec - (nowSec % 60) : undefined, liveSession: live ? liveKey : null, asOf, mode: live ? 'live' : 'replay', cfg, symbols, es: es.bars, nq: nq.bars, vix: vix.bars });
  };

  let day = date && (dates.includes(date) || date === liveDay) ? date : liveDay ?? dates[dates.length - 1];
  if (!day) day = session.todayEt;
  const result = run(day);
  const history = withHistory ? dates.filter((d) => d !== day).map(run) : [];
  return { result, dates: liveDay && !dates.includes(liveDay) ? [...dates, liveDay] : dates, history, sources, errors, session, calloutSession: cs.kind };
}

function endOfDaySec(symbols: SymbolInput[], day: string): number {
  let t = 0;
  for (const s of symbols) for (const b of s.bars) if (b.ymd === day && b.time > t) t = b.time;
  return t ? t + 60 : Math.floor(Date.now() / 1000);
}
