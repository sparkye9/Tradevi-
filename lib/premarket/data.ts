/**
 * Free data sources for Pre-Market Trade Callouts (server side only).
 *
 *  1-minute bars incl. pre/after-hours  Yahoo chart API (includePrePost=true);
 *                                       Tradier time & sales (session_filter=all) as backup.
 *  ES=F, NQ=F, ^VIX                     Yahoo chart API (CME data is delayed ~10 min).
 *  International indices                Yahoo daily bars.
 *  Trade prints (tape)                  Tradier time & sales, tick interval — real-time
 *                                       only if the Tradier token is entitled to it.
 *  Headlines                            Yahoo Finance search (free, unofficial).
 *
 * Every fetch reports its source and age; callers must not treat a stale
 * series as live.
 */
import { parseYahooBars, type YFCandle } from '../yahooChart';
import { getToken, tradierGet } from '../tradier';

const YF = 'https://query1.finance.yahoo.com/v8/finance/chart';
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; Tradevi/3.0)', Accept: 'application/json' };

export interface SeriesResult {
  symbol: string;
  bars: YFCandle[];
  source: 'yahoo' | 'tradier' | 'none';
  error?: string;
}

async function yahooBars(symbol: string, interval: '1m' | '5m' | '1d', rangeDays: number, prePost: boolean, endSec?: number): Promise<YFCandle[]> {
  const p2 = endSec ?? Math.floor(Date.now() / 1000);
  const p1 = p2 - rangeDays * 86400;
  const url = `${YF}/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=${interval}&includePrePost=${prePost}`;
  const res = await fetch(url, { headers: UA, cache: 'no-store' });
  if (!res.ok) throw new Error(`Yahoo ${res.status} for ${symbol}`);
  const text = await res.text();
  if (text.trimStart().startsWith('<')) throw new Error(`Yahoo returned HTML for ${symbol}`);
  const r = JSON.parse(text)?.chart?.result?.[0];
  if (!r) throw new Error(`Yahoo: no data for ${symbol}`);
  const q = r.indicators?.quote?.[0] ?? {};
  return parseYahooBars(r.timestamp ?? [], q.open ?? [], q.high ?? [], q.low ?? [], q.close ?? [], q.volume ?? []);
}

interface TradierTsRow { time?: string; timestamp?: number; price?: number; open?: number; high?: number; low?: number; close?: number; volume?: number }

function etDateTime(sec: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

async function tradierTimesales(symbol: string, interval: '1min' | 'tick', startSec: number, endSec: number): Promise<TradierTsRow[]> {
  const token = getToken();
  if (!token) throw new Error('TRADIER_TOKEN not set');
  const path = `/markets/timesales?symbol=${encodeURIComponent(symbol)}&interval=${interval}&start=${encodeURIComponent(etDateTime(startSec))}&end=${encodeURIComponent(etDateTime(endSec))}&session_filter=all`;
  const j = await tradierGet<{ series?: { data?: TradierTsRow | TradierTsRow[] } | null }>(path, token);
  const d = j.series?.data;
  return !d ? [] : Array.isArray(d) ? d : [d];
}

/** Five sessions of 1-minute bars including pre-market and after-hours. */
export async function intradayWithExtended(symbol: string, endSec?: number): Promise<SeriesResult> {
  try {
    const bars = await yahooBars(symbol, '1m', 6, true, endSec);
    if (bars.length) return { symbol, bars, source: 'yahoo' };
  } catch (e) {
    const yErr = e instanceof Error ? e.message : String(e);
    try {
      const end = endSec ?? Math.floor(Date.now() / 1000);
      const rows = await tradierTimesales(symbol, '1min', end - 8 * 86400, end);
      const bars: YFCandle[] = rows
        .filter((r) => r.timestamp && r.open && r.high && r.low && r.close)
        .map((r) => ({ time: r.timestamp!, open: r.open!, high: r.high!, low: r.low!, close: r.close!, volume: r.volume ?? 0 }));
      if (bars.length) return { symbol, bars, source: 'tradier' };
      return { symbol, bars: [], source: 'none', error: `${yErr}; Tradier returned no bars` };
    } catch (e2) {
      return { symbol, bars: [], source: 'none', error: `${yErr}; ${e2 instanceof Error ? e2.message : String(e2)}` };
    }
  }
  return { symbol, bars: [], source: 'none', error: 'No bars returned' };
}

/** Futures / VIX: 1-minute bars, all hours Yahoo provides. */
export async function intradayAllHours(symbol: string, endSec?: number): Promise<SeriesResult> {
  try {
    const bars = await yahooBars(symbol, '1m', 6, true, endSec);
    return { symbol, bars, source: bars.length ? 'yahoo' : 'none' };
  } catch (e) {
    return { symbol, bars: [], source: 'none', error: e instanceof Error ? e.message : String(e) };
  }
}

export async function dailyCloses(symbol: string): Promise<{ date: string; close: number }[]> {
  const bars = await yahooBars(symbol, '1d', 12, false);
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
  return bars.map((b) => ({ date: fmt.format(new Date(b.time * 1000)), close: b.close }));
}

// ─── Tape (trade prints) ────────────────────────────────────────────────────

export interface Print { time: number; price: number; size: number }

/** Tick prints between two times (Tradier). Empty with an error if unavailable. */
export async function tickPrints(symbol: string, startSec: number, endSec: number): Promise<{ prints: Print[]; error?: string }> {
  try {
    const rows = await tradierTimesales(symbol, 'tick', startSec, endSec);
    const prints = rows
      .map((r) => ({ time: r.timestamp ?? (r.time ? Math.floor(Date.parse(r.time) / 1000) : NaN), price: r.price ?? r.close ?? NaN, size: r.volume ?? 0 }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price) && p.price > 0 && p.size > 0);
    return { prints };
  } catch (e) {
    return { prints: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// ─── Headlines ──────────────────────────────────────────────────────────────

export interface Headline { symbol: string; title: string; publisher: string; url: string; time: number }

export async function headlines(symbol: string, count = 5): Promise<{ items: Headline[]; error?: string }> {
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=${count}`;
    const res = await fetch(url, { headers: UA, cache: 'no-store' });
    if (!res.ok) throw new Error(`Yahoo news ${res.status}`);
    const j = await res.json() as { news?: { title?: string; publisher?: string; link?: string; providerPublishTime?: number }[] };
    const items = (j.news ?? [])
      .filter((n) => n.title && n.link && /^https:\/\//.test(n.link))
      .map((n) => ({ symbol, title: String(n.title).slice(0, 240), publisher: String(n.publisher ?? '').slice(0, 80), url: n.link!, time: n.providerPublishTime ?? 0 }));
    return { items };
  } catch (e) {
    return { items: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// ─── Overnight bars ─────────────────────────────────────────────────────────

/**
 * 1-minute bars from Tradier for the 9 PM–4 AM overnight session(s) in the
 * last ~6 days (session_filter=all). Empty when there is no token, the
 * account is not entitled, or Tradier carries no overnight prints.
 */
export async function overnightBars(symbol: string, endSec?: number): Promise<YFCandle[]> {
  if (!getToken()) return [];
  try {
    const end = endSec ?? Math.floor(Date.now() / 1000);
    const rows = await tradierTimesales(symbol, '1min', end - 6 * 86400, end);
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });
    return rows
      .filter((r) => r.timestamp && r.open && r.high && r.low && r.close)
      .map((r) => ({ time: r.timestamp! > 1e12 ? Math.floor(r.timestamp! / 1000) : r.timestamp!, open: r.open!, high: r.high!, low: r.low!, close: r.close!, volume: r.volume ?? 0 }))
      .filter((b) => { const h = Number(fmt.format(new Date(b.time * 1000))); return h >= 21 || h < 4; });
  } catch {
    return [];
  }
}
