/**
 * Overnight swing scan — fetches real provider data, runs the setup analysis,
 * the contract engine and the gates, and returns the API payload.
 *
 * Providers: Tradier (quotes, 5-minute bars, daily history, option chains,
 * greeks), Tiingo (BTC crypto bars; BOATS overnight snapshots in monitor
 * mode), Yahoo (index futures — SUPPLEMENTAL, delayed ~10–15 min, labeled),
 * Forex Factory calendar (high-impact events). No secret ever leaves here.
 */
import { fetchChainsInRange, fetchTradierQuotes, getToken, tradierGet, type TradierQuote } from '../tradier';
import { etWallClock, isEquityTradingDay, previousTradingDay } from '../marketData/session';
import { fetchCryptoBars, tiingoKey } from '../marketData/tiingo';
import { fetchYahooCandles } from '../yahooChart';
import { highImpactCalendar } from '../trendBias';
import { REGISTRY, WATCHLIST, addDays, entryWindow, swingClock, ELIGIBILITY_SOURCE, ELIGIBILITY_VERIFIED, ENTRY_BUFFER_MIN, fmtEt, type SwingClock } from './hours';
import { DEFAULT_RULES, NO_CONTRACT_MESSAGE, scenarios, selectContract, type ContractCandidate, type ContractRules, type Scenario } from './contracts';
import { SCORE_BANDS, SCORE_WEIGHTS, analyzeSetup, band, classifyIndex, marketRead, type Band, type Bar, type DailyBar, type DriverRead, type MarketRead, type SetupAnalysis } from './setup';

export const SCHEMA = 'tradevi.overnight-swing.v1' as const;

export type HealthState = 'Connected' | 'Disconnected' | 'Delayed' | 'Rate limited' | 'Unauthorized' | 'Stale' | 'Unsupported';
export interface ProviderHealth {
  provider: string;
  role: string;
  state: HealthState;
  detail: string;
  checkedAt: string;
}

export interface ScanParams {
  budget: number;
  symbol: string | null;
  minDte: number;
  maxDte: number;
  minDelta: number;
}

export type CandidateStatus = 'ACTIONABLE' | 'WATCH' | 'NO TRADE';
export interface Candidate {
  rank: number;
  symbol: string;
  direction: 'CALL' | 'PUT';
  status: CandidateStatus;
  score: number;
  band: Band;
  scoreBreakdown: { structure: number; momentum: number; liquidity: number; drivers: number; greeks: number; rewardRisk: number };
  gates: { name: string; pass: boolean; detail: string }[];
  underlying: { price: number; quoteTime: string | null; source: string; entryTrigger: string | null; entryLevel: number | null; invalidation: number | null; target: number | null; targetBasis: string | null };
  contract: (ContractCandidate & { quoteSource: string }) | null;
  noContractReason: string | null;
  alternatives: ContractCandidate[];
  cutoff: string;
  lastEntry: string;
  exitWindow: string;
  catalysts: string[];
  driver: { name: string; changePct: number | null; source: string; alignment: SetupAnalysis['driverAlignment'] };
  observed: string[];
  inferred: string[];
  reasons: string[];
  maxLoss: number | null;
  scenarios: Scenario[] | null;
  scenarioNote: string;
  callout: string | null;
}

export interface SwingReport {
  schema: typeof SCHEMA;
  status: 'TRADE' | 'NO_TRADE' | 'RESEARCH' | 'UNAVAILABLE';
  message: string;
  generatedAt: string;
  params: ScanParams;
  session: SwingClock & { barsSession: string; recap: boolean };
  bias: MarketRead;
  providers: ProviderHealth[];
  eligibility: { verified: string; source: string; symbols: { symbol: string; group: string; cutoff: string; lateClose: boolean; extendedHours: boolean; entry: { allowed: boolean; reason: string } }[] };
  rules: ContractRules & { budget: number; feePerContractPerSide: number; scoreWeights: typeof SCORE_WEIGHTS; scoreBands: typeof SCORE_BANDS; scoreIsProbability: false };
  candidates: Candidate[];
  rejections: { symbol: string; direction: string | null; reason: string }[];
  events: string[];
  disclosures: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const SINGLE_STOCKS = new Set(['NVDA', 'AMD', 'COIN', 'MARA', 'RIOT', 'CLSK']);
const iso = (d: Date) => d.toISOString();

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

function healthFromError(e: unknown): { state: HealthState; detail: string } {
  const s = String(e instanceof Error ? e.message : e);
  if (/HTTP 401|HTTP 403|rejected the API key/i.test(s)) return { state: 'Unauthorized', detail: 'Provider rejected the credential.' };
  if (/HTTP 429|rate limit|budget/i.test(s)) return { state: 'Rate limited', detail: s.replace(/https?:\/\/\S+/g, '') };
  return { state: 'Disconnected', detail: s.replace(/https?:\/\/\S+/g, '').slice(0, 160) };
}

type TsRow = { time?: string; timestamp?: number; open?: number; high?: number; low?: number; close?: number; volume?: number };
async function fetchSessionBars(symbol: string, day: string, token: string): Promise<Bar[]> {
  const data = await tradierGet<{ series: { data: TsRow[] | TsRow } | null }>(
    `/markets/timesales?symbol=${encodeURIComponent(symbol)}&interval=5min&start=${encodeURIComponent(day + ' 09:30')}&end=${encodeURIComponent(day + ' 16:15')}&session_filter=open`,
    token,
  );
  const raw = data.series?.data;
  const rows = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return rows
    .map((r) => ({ time: Number(r.timestamp), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume) }))
    .filter((b) => Object.values(b).every(Number.isFinite) && b.low > 0 && b.high >= b.low && b.volume >= 0);
}

const dailyCache = new Map<string, DailyBar[]>();
async function fetchDaily(symbol: string, before: string, token: string): Promise<DailyBar[]> {
  const key = symbol + ':' + before;
  const hit = dailyCache.get(key);
  if (hit) return hit;
  type D = { date: string; open: number; high: number; low: number; close: number; volume: number };
  const data = await tradierGet<{ history: { day: D[] | D } | null }>(
    `/markets/history?symbol=${encodeURIComponent(symbol)}&interval=daily&start=${addDays(before, -45)}&end=${addDays(before, -1)}`,
    token,
  );
  const raw = data.history?.day;
  const rows = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((d) => d.date < before && [d.open, d.high, d.low, d.close, d.volume].every(Number.isFinite));
  if (dailyCache.size > 200) dailyCache.clear();
  dailyCache.set(key, rows);
  return rows;
}

const FUTURES: Record<string, string> = { ES: 'ES=F', NQ: 'NQ=F', RTY: 'RTY=F', YM: 'YM=F' };
/** Last-hour % change of each driver. */
async function fetchDrivers(now: Date, vix: TradierQuote | undefined, health: ProviderHealth[]): Promise<Record<string, DriverRead>> {
  const out: Record<string, DriverRead> = {};
  const hourChange = (bars: { time: number; close: number }[]) => {
    if (bars.length < 2) return null;
    const last = bars[bars.length - 1];
    if (now.getTime() / 1000 - last.time > 45 * 60) return null; // too old to compare
    const ref = [...bars].reverse().find((b) => b.time <= last.time - 3600) ?? bars[0];
    return ref.close > 0 ? r2(((last.close - ref.close) / ref.close) * 100) : null;
  };
  const fut = await Promise.allSettled(Object.entries(FUTURES).map(async ([k, y]) => [k, (await fetchYahooCandles(y, '1d', '5m', true)).candles] as const));
  let futOk = 0;
  for (const r of fut) {
    if (r.status !== 'fulfilled') continue;
    const [k, c] = r.value;
    const ch = hourChange(c);
    out[k] = { name: `${k} futures`, changePct: ch, source: 'Yahoo (supplemental, delayed ~10–15 min)', sign: 1 };
    if (ch !== null) futOk++;
  }
  health.push({
    provider: 'Yahoo Finance',
    role: 'Index futures (ES/NQ/RTY/YM) — supplemental only',
    state: futOk ? 'Delayed' : 'Disconnected',
    detail: futOk ? `${futOk}/4 futures read; Yahoo data is delayed and used only for driver alignment.` : 'Futures unavailable — futures alignment not used.',
    checkedAt: iso(now),
  });
  if (out.NQ) out['NQ-inverse'] = { ...out.NQ, name: 'NQ futures (inverse ETF)', sign: -1 };
  const key = tiingoKey();
  if (!key) {
    health.push({ provider: 'Tiingo', role: 'BTC driver, BOATS overnight underlying prices', state: 'Unsupported', detail: 'TIINGO_API_KEY not configured.', checkedAt: iso(now) });
  } else {
    const btc = await cachedBtc(now, key);
    if (btc.error) health.push({ provider: 'Tiingo', role: 'BTC driver (crypto 5-min bars)', ...healthFromError(btc.error), checkedAt: iso(now) });
    else {
      const ch = hourChange(btc.bars);
      health.push({ provider: 'Tiingo', role: 'BTC driver (crypto 5-min bars)', state: ch === null ? 'Stale' : 'Connected', detail: ch === null ? 'No recent BTC bar.' : `BTC last-hour ${ch >= 0 ? '+' : ''}${ch}%.`, checkedAt: iso(now) });
      out.BTC = { name: 'BTC/USD', changePct: ch, source: 'Tiingo crypto (aggregated exchanges)', sign: 1 };
    }
  }
  if (vix?.price && vix.changePercent != null) out.VIX = { name: 'VIX', changePct: r2(vix.changePercent), source: 'Tradier (session change, not last hour)', sign: 1 };
  return out;
}

let btcCache: { at: number; v: Awaited<ReturnType<typeof fetchCryptoBars>> } | null = null;
async function cachedBtc(now: Date, key: string) {
  if (btcCache && now.getTime() - btcCache.at < 5 * 60_000) return btcCache.v;
  const v = await fetchCryptoBars('btcusd', new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10), key, now.getTime());
  if (!v.error) btcCache = { at: now.getTime(), v };
  return v;
}

function calloutText(c: Candidate): string | null {
  if (!c.contract) return null;
  const k = c.contract;
  return [
    `TRADEVI OVERNIGHT SWING — ${c.symbol} ${c.direction} (${c.band}, setup score ${c.score}/100 — not a probability)`,
    `Contract: ${c.symbol} ${k.expiration} $${k.strike} ${k.type.toUpperCase()} (${k.contract})`,
    `Quote: bid $${k.bid.toFixed(2)} / ask $${k.ask.toFixed(2)} (mid $${k.mid.toFixed(2)}) at ${k.askTime} via ${k.quoteSource}`,
    `Limit: $${k.limit.toFixed(2)} → cost ~$${k.costAtLimit.toFixed(2)} (max $${k.costAtAsk.toFixed(2)} at the ask). Max loss $${k.maxLoss.toFixed(2)}.`,
    `Delta ${k.delta.toFixed(2)} · Theta ${k.theta?.toFixed(3) ?? 'n/a'} · IV ${k.iv ? (k.iv * 100).toFixed(1) + '%' : 'n/a'} · Vol ${k.volume} · OI ${k.openInterest}`,
    `Underlying ${c.underlying.price} — ${c.underlying.entryTrigger ?? ''} Invalidation ${c.underlying.invalidation}.${c.underlying.target ? ` Target ${c.underlying.target} (${c.underlying.targetBasis}).` : ''}`,
    `Enter before ${c.lastEntry} (options cutoff ${c.cutoff}). Exit ${c.exitWindow}.`,
    `Manual order at Robinhood — Tradevi never places trades. Verify the quote before sending.`,
  ].join('\n');
}

export async function runScan(p: ScanParams, now = new Date()): Promise<SwingReport> {
  const clock = swingClock(now);
  const health: ProviderHealth[] = [];
  const { ymd, minutes } = etWallClock(now);
  const live = isEquityTradingDay(ymd) && minutes >= 570;
  const barsDay = live ? ymd : previousTradingDay(ymd);
  const rules: ContractRules = { ...DEFAULT_RULES, minDte: p.minDte, maxDte: p.maxDte, minDelta: p.minDelta };
  const symbols = p.symbol ? [p.symbol] : WATCHLIST;
  const disclosures = [
    'Setup scores rank rule-based setup quality; they are NOT probabilities of profit and are provisional. An underlying-only simulation (Oct 29–Dec 10 2026, 11 symbols) showed NO positive out-of-sample edge yet, so only STRONG (80+) setups that pass every gate are marked actionable.',
    'Overnight, listed options do not trade. Overnight values are underlying prices (Tiingo BOATS); any option value shown overnight is a THEORETICAL estimate.',
    'Scenario P&L is THEORETICAL (Black-Scholes at current IV, half-spread exit cost). It is not a forecast or a promise.',
    `Late-close (4:15 PM ET) eligibility comes from Robinhood chain flags read ${ELIGIBILITY_VERIFIED}. Re-verify at your broker.`,
    'Tradevi never places orders. Every entry and exit is a manual limit order you choose to send.',
  ];
  const eligibility = {
    verified: ELIGIBILITY_VERIFIED,
    source: ELIGIBILITY_SOURCE,
    symbols: symbols.map((s) => {
      const e = entryWindow(s, now);
      return { symbol: s, group: REGISTRY[s].group, cutoff: e.cutoffLabel, lateClose: REGISTRY[s].lateClose, extendedHours: REGISTRY[s].extendedHours, entry: { allowed: e.allowed, reason: e.reason } };
    }),
  };
  const base = {
    schema: SCHEMA,
    generatedAt: iso(now),
    params: p,
    session: { ...clock, barsSession: barsDay, recap: !live },
    eligibility,
    rules: { ...rules, budget: p.budget, feePerContractPerSide: 0.05, scoreWeights: SCORE_WEIGHTS, scoreBands: SCORE_BANDS, scoreIsProbability: false as const },
    disclosures,
  };
  const token = getToken();
  if (!token) {
    health.push({ provider: 'Tradier', role: 'Quotes, bars, option chains, greeks', state: 'Disconnected', detail: 'TRADIER_TOKEN not configured.', checkedAt: iso(now) });
    return { ...base, status: 'UNAVAILABLE', message: 'Tradier is not connected — no scan without real quotes.', bias: marketRead([], null, null), providers: health, candidates: [], rejections: [], events: [] };
  }

  const quotes = await fetchTradierQuotes([...symbols, ...(symbols.includes('SPY') ? [] : ['SPY']), 'VIX']);
  if (quotes.sourceError) {
    health.push({ provider: 'Tradier', role: 'Quotes, bars, option chains, greeks', ...healthFromError(quotes.sourceError), checkedAt: iso(now) });
    return { ...base, status: 'UNAVAILABLE', message: 'Tradier quotes failed — no scan without real quotes.', bias: marketRead([], null, null), providers: health, candidates: [], rejections: [], events: [] };
  }
  const q = (s: string) => quotes.quotes.find((x) => x.symbol === s);

  const barSymbols = Array.from(new Set([...symbols, 'SPY', 'QQQ', 'IWM', 'DIA']));
  const barErrors: string[] = [];
  const data = await pool(barSymbols, 6, async (s) => {
    try {
      const [bars, daily] = await Promise.all([fetchSessionBars(s, barsDay, token), fetchDaily(s, barsDay, token)]);
      return { s, bars, daily };
    } catch (e) {
      barErrors.push(`${s}: ${healthFromError(e).detail}`);
      return { s, bars: [] as Bar[], daily: [] as DailyBar[] };
    }
  });
  const by = new Map(data.map((d) => [d.s, d]));
  const lastBarAge = (() => {
    const spy = by.get('SPY')?.bars ?? [];
    return spy.length ? now.getTime() / 1000 - spy[spy.length - 1].time : Infinity;
  })();
  const sessionOpenNow = live && clock.closeMinute !== null && minutes < clock.closeMinute;
  health.push({
    provider: 'Tradier',
    role: 'Quotes, 5-min bars, daily history, option chains, greeks',
    state: barErrors.length === barSymbols.length ? 'Disconnected' : sessionOpenNow && lastBarAge > 15 * 60 ? 'Stale' : 'Connected',
    detail: barErrors.length ? `Bar errors: ${barErrors.slice(0, 3).join('; ')}` : sessionOpenNow ? `Latest SPY 5-min bar ${Math.round(lastBarAge / 60)} min old.` : `Using the ${barsDay} regular session (market not open now).`,
    checkedAt: iso(now),
  });

  // Market intelligence (phase A)
  const idx = ['SPY', 'QQQ', 'IWM', 'DIA']
    .map((s) => classifyIndex(s, by.get(s)?.bars ?? [], by.get(s)?.daily.at(-1)?.close ?? null))
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const changes = symbols
    .map((s) => {
      const d = by.get(s);
      const pc = d?.daily.at(-1)?.close, last = d?.bars.at(-1)?.close;
      return pc && last ? last - pc : null;
    })
    .filter((x): x is number => x !== null);
  const breadth = changes.length ? { up: changes.filter((c) => c > 0).length, down: changes.filter((c) => c < 0).length, total: changes.length } : null;
  const vixQ = q('VIX');
  const market = marketRead(idx, breadth, vixQ?.price ? { last: vixQ.price, changePct: vixQ.changePercent } : null);

  const drivers = live ? await fetchDrivers(now, vixQ, health) : {};
  if (!live) health.push({ provider: 'Drivers', role: 'Futures / BTC alignment', state: 'Stale', detail: 'Market closed — driver alignment is not measured on a recap.', checkedAt: iso(now) });

  // Events between now and the end of the exit window.
  const cal = await highImpactCalendar();
  const exitEnd = Date.parse(`${clock.exitDate}T15:00:00Z`); // ≈10:00 ET (EST); conservative in EDT
  const events = cal.events
    .filter((e) => (e.country === 'USD' || e.country === 'US') && Date.parse(e.at) >= now.getTime() && Date.parse(e.at) <= exitEnd)
    .map((e) => `${e.title} (${new Date(e.at).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })} ET)`);
  health.push({ provider: 'Economic calendar', role: 'High-impact US events before the exit', state: cal.available ? 'Connected' : 'Disconnected', detail: cal.available ? `${events.length} high-impact event(s) before the exit window ends.` : 'Calendar unavailable — event risk unknown.', checkedAt: iso(now) });
  const earningsNote = 'Earnings / company news: no verified earnings feed is connected — check this company\'s earnings date and news at your broker before entering.';

  // Opportunity discovery (phase B)
  const analyses = symbols.map((s) => {
    const d = by.get(s)!;
    const drv = drivers[REGISTRY[s].driver] ?? null;
    return analyzeSetup({ symbol: s, bars: d.bars, daily: d.daily, spyBars: by.get('SPY')?.bars, driver: drv, market, eventsBeforeExit: events });
  });
  const rejections: SwingReport['rejections'] = [];
  for (const a of analyses) if (!a.direction) rejections.push({ symbol: a.symbol, direction: null, reason: a.noTradeReason ?? 'No setup.' });
  const withDir = analyses.filter((a) => a.direction).sort((a, b) => b.preContractScore - a.preContractScore);

  // Contract selection (phase C) — only while option quotes are live.
  const optionsLive = isEquityTradingDay(ymd) && minutes >= 570 && clock.closeMinute !== null && minutes < clock.closeMinute + 15;
  const chainTargets = optionsLive ? withDir.slice(0, 6) : [];
  const chainErrors: string[] = [];
  const selections = new Map<string, ReturnType<typeof selectContract> & { error?: string }>();
  await pool(chainTargets, 3, async (a) => {
    const r = await fetchChainsInRange(a.symbol, { today: ymd, minDte: rules.minDte, maxDte: rules.maxDte, notBefore: clock.exitDate, maxExpirations: 4, now });
    if (r.error) chainErrors.push(`${a.symbol}: ${r.error}`);
    if (r.failed.length) chainErrors.push(`${a.symbol}: ${r.failed.length} expiration(s) failed`);
    const sel = selectContract(r.rows, a.direction!, { underlying: a.symbol, today: ymd, exitDate: clock.exitDate, now, budget: p.budget, spot: q(a.symbol)?.price ?? a.price, rules });
    selections.set(a.symbol, { ...sel, error: r.error ?? (r.expirations.length ? undefined : `No expirations in ${rules.minDte}–${rules.maxDte} DTE after ${clock.exitDate}.`) });
  });
  if (optionsLive) health.push({ provider: 'Tradier options', role: 'Chains (multi-expiration), bid/ask with timestamps, greeks', state: chainErrors.length && !selections.size ? 'Disconnected' : 'Connected', detail: chainErrors.length ? chainErrors.slice(0, 3).join('; ') : `${chainTargets.length} chain set(s) fetched across up to 4 expirations each.`, checkedAt: iso(now) });

  const candidates: Candidate[] = withDir.map((a) => {
    const sel = selections.get(a.symbol);
    const k = sel?.best ?? null;
    const ew = entryWindow(a.symbol, now);
    const qt = q(a.symbol);
    const qAge = qt?.quoteTime ? (now.getTime() - Date.parse(qt.quoteTime)) / 1000 : Infinity;
    const liquidity = k?.liquidityScore ?? 0, greeks = k?.greeksScore ?? 0;
    const score = Math.round(a.preContractScore + liquidity + greeks);
    const b = band(score);
    const drv = drivers[REGISTRY[a.symbol].driver];
    const gates = [
      { name: 'Hours', pass: ew.allowed, detail: ew.reason },
      { name: 'Underlying freshness', pass: optionsLive && qAge <= 120, detail: Number.isFinite(qAge) ? `Quote ${Math.round(qAge)}s old (limit 120s)` : 'No underlying quote time' },
      { name: 'Contract (affordability, liquidity, quote freshness)', pass: !!k, detail: k ? `${k.contract} passes every gate` : !optionsLive ? 'Option quotes are only evaluated 9:30 AM until the options cutoff.' : sel?.error ?? NO_CONTRACT_MESSAGE },
      { name: 'Driver alignment', pass: a.driverAlignment !== 'OPPOSED', detail: drv ? `${drv.name} ${drv.changePct ?? 'n/a'}% — ${a.driverAlignment}` : 'Driver unavailable' },
      // Only STRONG (80+) is actionable; WATCH (65–79) is shown for watching only. The score is provisional and
      // the underlying-only simulation (scripts/overnight-swing/simulate.ts) has not shown an edge yet.
      { name: 'Score band', pass: b === 'STRONG', detail: `${score}/100 (${b}${b === 'WATCH' ? ' — watch only, 80+ needed to act' : ''})` },
    ];
    const status: CandidateStatus = gates.every((g) => g.pass) ? 'ACTIONABLE' : b !== 'NO TRADE' && a.driverAlignment !== 'OPPOSED' ? 'WATCH' : 'NO TRADE';
    const cutoffMin = ew.cutoffMinute;
    const noContractReason = k
      ? null
      : !optionsLive
        ? 'Options market closed — contracts are selected from live quotes 3:45 PM until the cutoff.'
        : sel?.error ?? `${NO_CONTRACT_MESSAGE} ${Object.entries(sel?.rejectionCounts ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([r, n]) => `${n}× ${r}`).join(', ')}`;
    const c: Candidate = {
      rank: 0,
      symbol: a.symbol,
      direction: a.direction === 'call' ? 'CALL' : 'PUT',
      status,
      score,
      band: b,
      scoreBreakdown: { structure: a.scores.structure, momentum: a.scores.momentum, liquidity, drivers: a.scores.drivers, greeks, rewardRisk: a.scores.rewardRisk },
      gates,
      underlying: { price: qt?.price ?? a.price, quoteTime: qt?.quoteTime ?? null, source: 'Tradier', entryTrigger: a.entryTrigger, entryLevel: a.entryLevel, invalidation: a.invalidation, target: a.target, targetBasis: a.targetBasis },
      contract: k ? { ...k, quoteSource: 'Tradier option chain (bid/ask timestamps from Tradier)' } : null,
      noContractReason,
      alternatives: sel?.alternatives ?? [],
      cutoff: cutoffMin !== null ? fmtEt(cutoffMin) : 'closed',
      lastEntry: cutoffMin !== null ? fmtEt(cutoffMin - ENTRY_BUFFER_MIN) : 'closed',
      exitWindow: `${clock.exitWindow.start}–${clock.exitWindow.end} on ${clock.exitDate}`,
      catalysts: [...events, ...(SINGLE_STOCKS.has(a.symbol) ? [earningsNote] : [])],
      driver: { name: drv?.name ?? REGISTRY[a.symbol].driver, changePct: drv?.changePct ?? null, source: drv?.source ?? 'unavailable', alignment: a.driverAlignment },
      observed: a.observed,
      inferred: a.inferred,
      reasons: a.reasons,
      maxLoss: k?.maxLoss ?? null,
      scenarios: k ? scenarios(k, qt?.price ?? a.price, now, clock.exitDate) : null,
      scenarioNote: 'THEORETICAL: Black-Scholes at the contract IV, ±1 implied standard deviation over the hold, exit at theoretical value minus half the spread, fees included. IV can drop overnight; actual fills differ.',
      callout: null,
    };
    c.callout = status === 'ACTIONABLE' ? calloutText(c) : null;
    return c;
  });
  const order: Record<CandidateStatus, number> = { ACTIONABLE: 0, WATCH: 1, 'NO TRADE': 2 };
  candidates.sort((x, y) => order[x.status] - order[y.status] || y.score - x.score);
  candidates.forEach((c, i) => (c.rank = i + 1));
  for (const c of candidates.slice(3)) rejections.push({ symbol: c.symbol, direction: c.direction, reason: `Ranked below the top 3 (score ${c.score}, ${c.status}).` });
  for (const c of candidates.slice(0, 3)) if (c.status === 'NO TRADE') rejections.push({ symbol: c.symbol, direction: c.direction, reason: c.gates.filter((g) => !g.pass).map((g) => `${g.name}: ${g.detail}`).join(' · ') });

  const top = candidates.slice(0, 3);
  const actionable = top.filter((c) => c.status === 'ACTIONABLE').length;
  const inWindow = symbols.some((s) => entryWindow(s, now).allowed);
  const status: SwingReport['status'] = actionable ? 'TRADE' : inWindow ? 'NO_TRADE' : 'RESEARCH';
  const message = actionable
    ? `${actionable} actionable overnight setup(s). Verify the quote at Robinhood before entering.`
    : inWindow
      ? `${NO_CONTRACT_MESSAGE} No setup passed every gate right now.`
      : `Research only — ${clock.phaseLabel}. New overnight entries are allowed from ${fmtEt((clock.closeMinute ?? 960) - 15)} until ${ENTRY_BUFFER_MIN} min before each symbol's options cutoff on trading days.`;
  return { ...base, status, message, bias: market, providers: health, candidates: top, rejections, events };
}
