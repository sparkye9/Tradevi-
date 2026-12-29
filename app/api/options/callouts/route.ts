import { scanSmartFlowV4, type V4Read } from '@/lib/smartFlowV4';
import { scanSmartFlow, type FlowRead } from '@/lib/smartFlow';
import { gexRead, type GexRead } from '@/lib/gexCallouts';
import { scanGR, type GRReport } from '@/lib/grStrategy';
import { gammaConcentration, timeMatchedVolume, type GammaResearch, type TimeMatchedVolume } from '@/lib/intradayOptionResearch';
import { historicalVolume, priorSessionLevels } from '@/lib/marketData/volumeHistory';
import { tapeActivity, type ActivitySummary, type TapeActivity } from '@/lib/activity';
import { NextResponse } from 'next/server';
import { fetchTradierQuotes, fetchTradierOptions, getToken, tradierGet, type TradierContract } from '@/lib/tradier';
import { rateLimit } from '@/lib/rateLimit';
import { etWallClock, regularCloseMinutes, isQuarterlyExpiration } from '@/lib/marketData/session';
import { boatsCalloutSession, calloutSession, inCalloutSession, type CalloutSessionKind } from '@/lib/overnightSession';
import { MIN_PICK_DELTA, pickContracts, canOpenPlan } from '@/lib/optionPicks';
import { REGISTRY } from '@/lib/overnightSwing/hours';
import { OVERNIGHT_EXIT_MINUTE, PREMARKET_SCAN_START, scanPaused } from '@/lib/scanHours';
import { TIINGO_REFRESH_S, TIINGO_SYMBOLS, fetchTiingoOvernightBars, tiingoKey } from '@/lib/marketData/tiingo';
import { LIVE_PLAN, planTrades, sortTrades, type PlanBar, type PlannedTrade } from '@/lib/tradePlan';
import {timedPlans} from '@/lib/sessionDesk';
import {researchIdeas} from '@/lib/watchResearch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const SYMBOLS = ['SPY', 'QQQ', 'IWM', 'XLF', 'NVDA', 'TSLA', 'AMD', 'AAPL', 'META', 'MSFT', 'AMZN', 'PLTR', 'IBIT', 'MARA', 'RIOT', 'CLSK'];
const CORE_PREP = new Set(['SPY', 'QQQ', 'IWM', 'XLF']);
const DEFAULT_REFRESH_S = 30;
const QUOTE_MAX_AGE_S = 45;
const BAR_MAX_AGE_S = 90;
// Pre-market, after-hours and overnight trade thinly: a minute can pass with no print.
const EXT_QUOTE_MAX_AGE_S = 300;
const EXT_BAR_MAX_AGE_S = 600;
const SESSION_NAME: Record<CalloutSessionKind, string> = {
  REGULAR: 'Regular session',
  PREMARKET: 'Pre-market',
  AFTER_HOURS: 'After hours',
  OVERNIGHT: 'Overnight session',
  CLOSED: 'Closed',
};

type Row = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };

export interface ScanRow {
  symbol: string;
  price: number | null;
  quoteTime: string | null;
  /** Close timestamp of the latest completed underlying minute, for display-time freshness checks. */
  completedBarTime?: string;
  /** LIVE only: recent quote and recent completed bars. */
  fresh: boolean;
  reason: string;
  tape: TapeActivity | null;
  activity: ActivitySummary | null;
  trades: PlannedTrade[];
  powerTrades: PlannedTrade[];
  morningTrades?: PlannedTrade[];
  afternoonTrades?: PlannedTrade[];
  /** Completed same-session minute bars, not live/forming or synthetic candles. */
  chartBars?: PlanBar[];
  /** Liquid contracts (|delta| 0.20–0.70, fresh bid/ask timestamps) for sides with an active trade, highest delta first. Budget is applied by the page. */
  contracts: { call: TradierContract[]; put: TradierContract[] };
  /** Options tradable for this symbol right now (regular session, or the 7:30–9:25 ET extended options session for broker-eligible symbols). */
  optionsOpen?: boolean;
  gammaResearch?: GammaResearch[];
  gex?: GexRead;
  timeMatchedVolume?: TimeMatchedVolume | null;
  watchContracts?: { call: TradierContract[]; put: TradierContract[] };
  watchChain?: {status:'NOT_REQUESTED'|'SAMPLED'|'PARTIAL'|'UNAVAILABLE'|'STALE'|'CLOSED';reason:string;checkedAt?:string};
  gr?: GRReport;
  smartFlow?: FlowRead;
  smartFlowV4?: V4Read;
}

export interface ScanReport {
  schema: 'tradevi.trade-plans.v2';
  status: 'LIVE' | 'RECAP' | 'UNAVAILABLE';
  /** Which 23/5 stock session is scanned. */
  session: CalloutSessionKind;
  /** Listed stock options trade only in the regular session; outside it, plans are on the shares. */
  optionsOpen: boolean;
  /** Seconds between provider scans; the page treats the report as stale after this plus 60 s. */
  refreshSec: number;
  /** A row's price older than this (checked when viewed, not only when scanned) means no acting on it. */
  maxDataAgeSec: number;
  sessionDate: string | null;
  quarterlyExpiration?: boolean;
  sessionLabel: string;
  message: string;
  asOf: string;
  source: string;
  rows: ScanRow[];
}

let cache: { ts: number; report: ScanReport } | null = null;
let inflight: Promise<ScanReport> | null = null;


const pad = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Scans whichever US stock session is running — regular, pre-market,
 * after-hours or overnight (23/5). Options contracts are attached in the
 * regular session and, for underlyings Robinhood flags as extended-hours
 * options eligible, in the 7:30–9:25 AM ET extended options session — always
 * behind a per-quote bid/ask freshness gate.
 */
async function scan(now: Date): Promise<ScanReport> {
  const token = getToken();
  // With a Tiingo BOATS feed, overnight starts at 8 PM (when Blue Ocean opens) instead of 9 PM.
  const key = tiingoKey();
  const sess = key ? boatsCalloutSession(now) : calloutSession(now);
  const regular = sess.kind === 'REGULAR';
  const live = sess.kind !== 'CLOSED';
  const date = sess.tradingDate;
  const clock = etWallClock(now);
  const closeMin = regular ? regularCloseMinutes(date) : 0;
  // 15:50 (12:50 early close); overnight plans close by 11:55 PM; other extended sessions: session deadline.
  const exitMinute = regular ? closeMin - 10 : sess.kind === 'OVERNIGHT' ? OVERNIGHT_EXIT_MINUTE : sess.deadlineMinute;
  // Pre-market setups from 6 AM only.
  const earliestSetupMinute = sess.kind === 'PREMARKET' ? PREMARKET_SCAN_START : undefined;
  // Overnight (Blue Ocean ATS) prints come from Tiingo BOATS when a key is set; Tradier does not carry them.
  const tiingo = sess.kind === 'OVERNIGHT' ? key : null;
  const symbols = tiingo ? TIINGO_SYMBOLS : SYMBOLS;
  const base = {
    schema: 'tradevi.trade-plans.v2' as const,
    session: sess.kind,
    optionsOpen: regular,
    refreshSec: tiingo ? TIINGO_REFRESH_S : DEFAULT_REFRESH_S,
    maxDataAgeSec: regular ? QUOTE_MAX_AGE_S : EXT_QUOTE_MAX_AGE_S,
    quarterlyExpiration: isQuarterlyExpiration(date),
    sessionDate: date,
    sessionLabel: SESSION_NAME[sess.kind],
    asOf: now.toISOString(),
    source: regular
      ? 'Tradier 1-minute bars (regular session) and quotes'
      : tiingo
        ? 'Tiingo BOATS 1-minute bars (Blue Ocean ATS overnight trades)'
        : 'Tradier 1-minute bars (extended / overnight session) and quotes',
  };
  if (!token || process.env.TRADIER_ENV === 'sandbox') {
    return { ...base, status: 'UNAVAILABLE', message: 'A production Tradier token (TRADIER_TOKEN, TRADIER_ENV=production) is required. No simulated trades are shown.', rows: [] };
  }
  if (!live) {
    return {
      ...base,
      status: 'RECAP',
      message: 'US stocks are between sessions (weekend, holiday or the 8–9 PM ET pause). Scanning resumes when the next session opens.',
      rows: [],
    };
  }

  // Overnight with Tiingo: Tradier's quote is the 8 PM after-hours print, so it is not used.
  const paused = scanPaused(sess.kind, clock.minutes);
  if (paused) return { ...base, status: 'RECAP', message: paused, rows: [] };

  const quotes = tiingo ? { quotes: [] as Awaited<ReturnType<typeof fetchTradierQuotes>>['quotes'], sourceError: undefined } : await fetchTradierQuotes(symbols);
  const start = `${sess.startDate} ${pad(sess.startMinute)}`;
  const researchStart = regular ? date+' 04:00' : start;
  const end = `${clock.ymd} ${pad(clock.minutes)}`;
  const nowSec = now.getTime() / 1000;
  const deadline=AbortSignal.timeout(19_000);
  const maxQuoteAge = regular ? QUOTE_MAX_AGE_S : EXT_QUOTE_MAX_AGE_S;
  const maxBarAge = regular ? BAR_MAX_AGE_S : EXT_BAR_MAX_AGE_S;

  // Extended options session (7:30–9:25 ET) for broker-eligible underlyings only.
  const extOptions = sess.kind === 'PREMARKET' && clock.minutes >= 450 && clock.minutes < 565;
  const optionsCloseMin = regular ? closeMin : 565;
  const rows = await Promise.all(
    symbols.map(async (symbol): Promise<ScanRow> => {
      const q = quotes.quotes.find((x) => x.symbol === symbol);
      let quoteAge = q?.quoteTime ? nowSec - Date.parse(q.quoteTime) / 1000 : Infinity;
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
        watchChain:{status:'NOT_REQUESTED',reason:'No near structure or active trade plan sampled for this symbol.'},
        optionsOpen: regular || (extOptions && !!REGISTRY[symbol]?.extendedHours),
      };
      const fetchOptions = () => fetchTradierOptions(symbol, { minDelta: MIN_PICK_DELTA, maxDelta: 0.7, pennyMode: true, includeGamma: CORE_PREP.has(symbol), signal:deadline });
      // Start core chain requests concurrently with bar reads, before a trigger is confirmed.
      const historical = regular && CORE_PREP.has(symbol) ? historicalVolume(symbol,date,token) : null;
      const prefetch = row.optionsOpen && CORE_PREP.has(symbol) ? fetchOptions().catch(() => null) : null;
      try {
        const provider = tiingo ? 'Tiingo BOATS' : 'Tradier';
        let fetched: PlanBar[];
        if (tiingo) {
          const t = await fetchTiingoOvernightBars(symbol, sess.startDate, tiingo, now.getTime());
          if (t.error) {
            row.reason = t.error;
            return row;
          }
          fetched = t.bars;
        } else {
          const data = await tradierGet<{ series: { data: Row[] | Row } | null }>(
            `/markets/timesales?symbol=${symbol}&interval=1min&start=${encodeURIComponent(researchStart)}&end=${encodeURIComponent(end)}&session_filter=all`,
            token, deadline,
          );
          const raw = data.series?.data;
          const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
          fetched = list.map((b) => ({ time: b.timestamp > 1e12 ? b.timestamp / 1000 : b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
        }
        const bars: PlanBar[] = fetched
          // Completed bars of this session only — the forming minute would repaint.
          .filter((b) => Object.values(b).every(Number.isFinite) && b.time + 60 <= nowSec && inCalloutSession(b.time, sess))
          .sort((a, b) => a.time - b.time);
        if (!bars.length) {
          row.reason = `No ${SESSION_NAME[sess.kind].toLowerCase()} bars returned by ${provider} yet.${sess.kind === 'OVERNIGHT' && !tiingo ? ' Overnight prices need TIINGO_API_KEY (Tiingo BOATS).' : ''}`;
          return row;
        }
        const last = bars[bars.length - 1];
        row.completedBarTime = new Date((last.time + 60) * 1000).toISOString();
        row.chartBars=bars.slice(-120);
        const lastBarAge = nowSec - (last.time + 60);
        if (tiingo) {
          // No separate overnight quote: the latest completed trade bar is the price, stamped at its close.
          row.price = last.close;
          row.quoteTime = new Date((last.time + 60) * 1000).toISOString();
          quoteAge = lastBarAge;
        }
        row.fresh = quoteAge >= -5 && quoteAge <= maxQuoteAge && lastBarAge <= maxBarAge;
        row.tape = tapeActivity(bars);
        // Research only: do not change existing chain eligibility or callouts.
        if (row.fresh) row.smartFlowV4 = scanSmartFlowV4(bars, now, Math.min(maxBarAge,90));
        row.smartFlow = row.fresh ? scanSmartFlow(bars, now, Math.min(maxBarAge,90)) : {status:'UNAVAILABLE',reason:'Stale underlying data',signal:null};
        const hrows=historical?await historical:[];
        const contextBars=regular?fetched.filter(b=>b.time+60<=nowSec&&etWallClock(new Date(b.time*1000)).ymd===date&&etWallClock(new Date(b.time*1000)).minutes>=240&&etWallClock(new Date(b.time*1000)).minutes<closeMin):bars;
        row.gr = scanGR(contextBars, now, priorSessionLevels(hrows,date));
        if (historical) row.timeMatchedVolume = timeMatchedVolume(bars,hrows,now);
        // Backtested live rule set (see LIVE_PLAN) for every session, Power Hour included.
        const both = (opts: Parameters<typeof planTrades>[2]) => {
          const o = { ...LIVE_PLAN, ...opts };
          return sortTrades([...planTrades(bars, 'call', o), ...planTrades(bars, 'put', o)]);
        };
        row.trades = both({ exitMinute, sessionStart: sess.startMinute, earliestSetupMinute });
        row.powerTrades = regular && closeMin === 960 ? timedPlans(bars,'power') : [];
        row.morningTrades=regular&&closeMin===960?timedPlans(bars,'morning'):[];
        row.afternoonTrades=regular&&closeMin===960?timedPlans(bars,'afternoon'):[];
        const allTrades=row.trades.concat(row.powerTrades,row.morningTrades,row.afternoonTrades);
        row.reason = row.fresh
          ? row.trades.some((t) => t.active)
            ? 'Active plan — follow the entry and exit levels'
            : 'Scanning — no open setup right now'
          : `Data not fresh (quote ${Number.isFinite(quoteAge) ? Math.round(quoteAge) + 's' : 'missing'}, last bar ${Math.round(lastBarAge)}s old) — do not act on active plans`;

        const activeSides = row.optionsOpen && row.fresh ? new Set(allTrades.filter((t) => canOpenPlan(t, row.price, new Date())).map((t) => t.side)) : new Set<string>();
        const grWatch = row.optionsOpen && row.fresh && row.gr.signals.some(s => s.stage === "READY" || s.stage === "CONFIRMED");
        const flowWatch = row.optionsOpen && row.fresh && row.smartFlow?.status === 'WATCH';
        // Also sample current near developing structure / recent V4 trigger. The same
        // existing provider deadline, bounded symbols and liquid contract gates apply.
        const independentWatch=!!(row.optionsOpen&&row.fresh&&researchIdeas(row,now).length);
        const watchRequested=!!(prefetch||activeSides.size||grWatch||flowWatch||independentWatch);
        if(!row.optionsOpen)row.watchChain={status:'CLOSED',reason:'Options session not verified open.'};
        else if(!row.fresh)row.watchChain={status:'STALE',reason:'Underlying quote or completed bar not fresh.'};
        if (watchRequested) {
          row.watchChain={status:'UNAVAILABLE',reason:'Option chain request did not return verified data.'};
          const chain = (prefetch ? await prefetch : null) ?? (activeSides.size || grWatch || flowWatch || independentWatch ? await fetchOptions() : null);
          const checkedAt = new Date();
          const quoteAgeNow = row.quoteTime ? (checkedAt.getTime() - Date.parse(row.quoteTime)) / 1000 : Infinity;
          const barAgeNow = checkedAt.getTime() / 1000 - (last.time + 60);
          row.fresh = row.fresh && quoteAgeNow >= -5 && quoteAgeNow <= maxQuoteAge && barAgeNow <= maxBarAge;
          if (!row.fresh) {row.reason = 'Underlying data aged during the scan — no actionable contract.';row.watchChain={status:'STALE',reason:'Underlying data aged during chain scan.',checkedAt:checkedAt.toISOString()};}
          if (chain && !chain.sourceError && row.fresh) {
            row.activity = chain.activity ?? null;
            if (chain.gammaLegs && row.price != null) {
              row.gammaResearch = gammaConcentration(chain.gammaLegs,row.price);
              if (regular && CORE_PREP.has(symbol)) row.gex = gexRead(chain.gammaLegs,bars,row.price,checkedAt,row.timeMatchedVolume?.ratio??null,!chain.failedExpirations?.includes(date));
            }
            const fresh = { now: checkedAt, maxAgeSec: regular ? 60 : 180 };
            const checkedClock = etWallClock(checkedAt);
            const minutesLeft = checkedClock.ymd === date ? optionsCloseMin - checkedClock.minutes : 0;
            const open = minutesLeft > 0 && (regular || checkedClock.minutes >= 450);
            if (open) {
              const watch = {
                call: pickContracts(chain.contracts, 'call', date, minutesLeft, fresh),
                put: pickContracts(chain.contracts, 'put', date, minutesLeft, fresh),
              };
              row.watchContracts=watch;
              row.watchChain={status:chain.failedExpirations?.length?'PARTIAL':'SAMPLED',reason:chain.failedExpirations?.length?'Some sampled expirations were unavailable; only verified returned contracts are shown.':'Sampled chain; only timestamped, liquid eligible quotes returned.',checkedAt:checkedAt.toISOString()};
              for (const side of ['call', 'put'] as const) {
                if (activeSides.has(side) && allTrades.some(t => t.side === side && canOpenPlan(t, row.price, checkedAt))) row.contracts[side] = watch[side];
              }
            } else row.watchChain={status:'CLOSED',reason:'Options window closed during scan.',checkedAt:checkedAt.toISOString()};
            if (chain.failedExpirations?.length) row.reason += ' · Partial chain: ' + chain.failedExpirations.join(', ');
          } else if (chain?.sourceError) {
            row.watchChain={status:'UNAVAILABLE',reason:'Provider chain unavailable; no current option quote shown.',checkedAt:checkedAt.toISOString()};
            row.reason += ' · ' + chain.sourceError;
          }
        }
      } catch (e) {
        row.reason = e instanceof Error ? e.message : 'Provider data unavailable';
      }
      return row;
    }),
  );

  // A successful HTTP response is not proof that market data arrived.
  // Keep individual observations, but do not label an empty provider result LIVE.
  const priced = rows.filter(r => r.price != null && Number.isFinite(r.price) && r.price > 0 && r.quoteTime);
  const freshRows = rows.filter(r => r.fresh);
  const unavailable = priced.length === 0;
  const message = quotes.sourceError || (unavailable
    ? 'No usable timestamped underlying quotes returned by the provider.'
    : freshRows.length === 0
      ? 'Quotes received, but no current completed bars and fresh quotes agree. Observations only.'
      : freshRows.length < rows.length
        ? `Partial scan: ${freshRows.length}/${rows.length} symbols have fresh price and bar data.`
        : '');
  return { ...base, status: unavailable ? 'UNAVAILABLE' : 'LIVE', message, rows };
}

export async function GET(request: Request) {
  const limited = rateLimit(request, 'trade-plans', { capacity: 30, perMinute: 20 });
  if (limited) return limited;
  const fresh = new URL(request.url).searchParams.get('refresh') === '1';
  const ttlMs = (r: ScanReport) => Math.max(r.refreshSec, DEFAULT_REFRESH_S) * 1000 - 10_000;
  // A forced refresh may skip the short Tradier cache, never the metered Tiingo one.
  const metered = (r: ScanReport) => r.refreshSec > DEFAULT_REFRESH_S;
  if (cache && Date.now() - cache.ts < ttlMs(cache.report) && (!fresh || metered(cache.report))) {
    return NextResponse.json(cache.report, { headers: { ...cacheHeaders(cache.report, cache.ts), 'X-Scan-Cache': 'hit' } });
  }
  // One scan at a time: concurrent viewers share it instead of multiplying provider calls.
  inflight ??= scan(new Date()).finally(() => {
    inflight = null;
  });
  const report = await inflight;
  const ts = Date.now();
  if (report.status !== 'UNAVAILABLE') cache = { ts, report };
  return NextResponse.json(report, { headers: cacheHeaders(report, ts) });
}

/**
 * Metered (Tiingo) scans are shared through Vercel's CDN for the rest of their
 * refresh window, so every viewer and server instance reuses one scan.
 * Browsers never cache (Cache-Control stays no-store, as for every API route);
 * Vercel-CDN-Cache-Control applies to Vercel's edge cache only.
 */
function cacheHeaders(r: ScanReport, ts: number): Record<string, string> {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (r.status !== 'LIVE' || r.refreshSec <= DEFAULT_REFRESH_S) return headers;
  const left = Math.floor((ts + r.refreshSec * 1000 - 10_000 - Date.now()) / 1000);
  if (left > 0) headers['Vercel-CDN-Cache-Control'] = `max-age=${left}`;
  return headers;
}

