import { tapeActivity, type ActivitySummary, type TapeActivity } from '@/lib/activity';
import { NextResponse } from 'next/server';
import { fetchTradierQuotes, fetchTradierOptions, getToken, tradierGet, type TradierContract } from '@/lib/tradier';
import { rateLimit } from '@/lib/rateLimit';
import { equitySession, regularCloseMinutes } from '@/lib/marketData/session';
import { planTrades, sortTrades, type PlanBar, type PlannedTrade } from '@/lib/tradePlan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const SYMBOLS = ['SPY', 'QQQ', 'IWM', 'NVDA', 'TSLA', 'AMD', 'AAPL', 'META', 'MSFT', 'AMZN', 'PLTR', 'IBIT', 'MARA', 'RIOT', 'CLSK'];
const POWER_START = 878; // 14:38 ET
const POWER_EXIT = 920; // 15:20 ET
const QUOTE_MAX_AGE_S = 90;
const BAR_MAX_AGE_S = 180;
const CACHE_TTL_MS = 20_000;

type Row = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };

export interface ScanRow {
  symbol: string;
  price: number | null;
  quoteTime: string | null;
  /** LIVE only: recent quote and recent completed bars. */
  fresh: boolean;
  reason: string;
  tape: TapeActivity | null;
  activity: ActivitySummary | null;
  trades: PlannedTrade[];
  powerTrades: PlannedTrade[];
  /** Liquid contracts for sides with an active trade, best first. Budget is applied by the page. */
  contracts: { call: TradierContract[]; put: TradierContract[] };
}

export interface ScanReport {
  schema: 'tradevi.trade-plans.v2';
  status: 'LIVE' | 'RECAP' | 'UNAVAILABLE';
  sessionDate: string | null;
  sessionLabel: string;
  message: string;
  asOf: string;
  source: string;
  rows: ScanRow[];
}

let cache: { ts: number; report: ScanReport } | null = null;
let inflight: Promise<ScanReport> | null = null;

function pickContracts(all: TradierContract[], side: 'call' | 'put', today: string): TradierContract[] {
  return all
    .filter(
      (c) =>
        c.type === side &&
        c.bid != null &&
        c.ask != null &&
        c.bid > 0 &&
        c.ask >= c.bid &&
        c.ask >= 0.05 &&
        c.ask - c.bid <= Math.max(0.05, c.ask * 0.15) &&
        c.delta != null &&
        Math.abs(c.delta) >= 0.3 &&
        Math.abs(c.delta) <= 0.7 &&
        (c.volume ?? 0) >= 50 &&
        (c.openInterest ?? 0) >= 100 &&
        c.expiration > today,
    )
    .sort((a, b) => Math.abs(Math.abs(a.delta!) - 0.5) - Math.abs(Math.abs(b.delta!) - 0.5) || a.ask! - a.bid! - (b.ask! - b.bid!))
    .slice(0, 6);
}

async function scan(now: Date): Promise<ScanReport> {
  const token = getToken();
  const s = equitySession(now);
  const live = s.session === 'REGULAR';
  const date = live ? s.todayEt : s.lastCompletedSession;
  const closeMin = regularCloseMinutes(date);
  const exitMinute = closeMin - 10; // 15:50, or 12:50 on early-close days
  const base = {
    schema: 'tradevi.trade-plans.v2' as const,
    sessionDate: date,
    sessionLabel: s.label,
    asOf: now.toISOString(),
    source: 'Tradier 1-minute bars (regular session) and quotes',
  };
  if (!token || process.env.TRADIER_ENV === 'sandbox') {
    return { ...base, status: 'UNAVAILABLE', message: 'A production Tradier token (TRADIER_TOKEN, TRADIER_ENV=production) is required. No simulated trades are shown.', rows: [] };
  }

  const quotes = await fetchTradierQuotes(SYMBOLS);
  const endMin = live ? s.minutesEt : closeMin;
  const end = `${date} ${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
  const nowSec = now.getTime() / 1000;

  const rows = await Promise.all(
    SYMBOLS.map(async (symbol): Promise<ScanRow> => {
      const q = quotes.quotes.find((x) => x.symbol === symbol);
      const quoteAge = q?.quoteTime ? nowSec - Date.parse(q.quoteTime) / 1000 : Infinity;
      const row: ScanRow = {
        symbol,
        price: q?.price ?? null,
        quoteTime: q?.quoteTime ?? null,
        fresh: false,
        reason: '',
        tape: null,
        activity: null,
        trades: [],
        powerTrades: [],
        contracts: { call: [], put: [] },
      };
      try {
        const data = await tradierGet<{ series: { data: Row[] | Row } | null }>(
          `/markets/timesales?symbol=${symbol}&interval=1min&start=${encodeURIComponent(date + ' 09:30')}&end=${encodeURIComponent(end)}&session_filter=open`,
          token,
        );
        const raw = data.series?.data;
        const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
        const bars: PlanBar[] = list
          .map((b) => ({ time: b.timestamp > 1e12 ? b.timestamp / 1000 : b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }))
          // Completed bars only — the forming minute would repaint.
          .filter((b) => Object.values(b).every(Number.isFinite) && b.time + 60 <= nowSec)
          .sort((a, b) => a.time - b.time);
        if (!bars.length) {
          row.reason = 'No session bars returned by Tradier.';
          return row;
        }
        const lastBarAge = nowSec - (bars[bars.length - 1].time + 60);
        row.fresh = live && quoteAge >= 0 && quoteAge <= QUOTE_MAX_AGE_S && lastBarAge <= BAR_MAX_AGE_S;
        row.tape = tapeActivity(bars);
        const both = (opts: Parameters<typeof planTrades>[2]) => sortTrades([...planTrades(bars, 'call', opts), ...planTrades(bars, 'put', opts)]);
        row.trades = both({ exitMinute });
        row.powerTrades = closeMin === 960 ? both({ exitMinute: POWER_EXIT, earliestSetupMinute: POWER_START }) : [];
        if (!live) {
          // A recap is history: nothing in it is actionable now.
          for (const t of [...row.trades, ...row.powerTrades]) t.active = false;
        }
        row.reason = live
          ? row.fresh
            ? row.trades.some((t) => t.active)
              ? 'Active plan — follow the entry and exit levels'
              : 'Scanning — no open setup right now'
            : `Data not fresh (quote ${Number.isFinite(quoteAge) ? Math.round(quoteAge) + 's' : 'missing'}, last bar ${Math.round(lastBarAge)}s old) — do not act on active plans`
          : 'Session recap';

        const activeSides = live && row.fresh ? new Set(row.trades.concat(row.powerTrades).filter((t) => t.active).map((t) => t.side)) : new Set<string>();
        if (activeSides.size) {
          const chain = await fetchTradierOptions(symbol, { minDelta: 0.3, maxDelta: 0.7, pennyMode: true });
          if (!chain.sourceError) {
            row.activity = chain.activity ?? null;
            if (activeSides.has('call')) row.contracts.call = pickContracts(chain.contracts, 'call', date);
            if (activeSides.has('put')) row.contracts.put = pickContracts(chain.contracts, 'put', date);
          }
        }
      } catch (e) {
        row.reason = e instanceof Error ? e.message : 'Provider data unavailable';
      }
      return row;
    }),
  );

  return {
    ...base,
    status: live ? 'LIVE' : 'RECAP',
    message: live
      ? quotes.sourceError ?? ''
      : `${s.label}. Showing the ${date} session as a recap — these trades are history, not live entries.`,
    rows,
  };
}

export async function GET(request: Request) {
  const limited = rateLimit(request, 'trade-plans', { capacity: 30, perMinute: 20 });
  if (limited) return limited;
  const fresh = new URL(request.url).searchParams.get('refresh') === '1';
  if (!fresh && cache && Date.now() - cache.ts < CACHE_TTL_MS) {
    return NextResponse.json(cache.report, { headers: { 'Cache-Control': 'no-store', 'X-Scan-Cache': 'hit' } });
  }
  // One scan at a time: concurrent viewers share it instead of multiplying provider calls.
  inflight ??= scan(new Date()).finally(() => {
    inflight = null;
  });
  const report = await inflight;
  if (report.status !== 'UNAVAILABLE') cache = { ts: Date.now(), report };
  return NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } });
}
