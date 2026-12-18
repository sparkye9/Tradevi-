/**
 * Put Hunter scan: one underlying, one DTE window, every put evaluated,
 * then the passing ones scored for setup and ranked. Server-side because it
 * needs the Tradier token; the scoring itself is pure.
 */
import { qualityGate,putTerminalOdds } from './liveGuards';
import { yearsToExpiry } from './pricing';
import { equitySession,etWallClock } from '../marketData/session';
import { DIVIDEND_YIELD_ESTIMATE, FALLBACK_RISK_FREE, IV_SHOCKS, PRICE_SHOCKS, TAIL_HEADLINE, TAIL_HOLD_DAYS, TAIL_SHOCKS, type ScreenFilters } from './config';
import { catalystsBefore, type Catalyst } from './catalysts';
import { atmIvByExpiration, evaluateContract, type EvaluatedContract } from './contracts';
import type { MarketView } from './market';
import { fetchPutChains } from './providers/chains';
import { etfBars } from './providers/fetchers';
import { runScenarios, smileFromChain, type ScenarioResult, type SmilePoint } from './scenarios';
import { addDays, realizedVol, type AnySeries, type MarketDataset } from './series';
import { ACTIONABLE_LABELS, LABEL_ORDER, evaluateSetup, type SetupResult } from './setup';

export interface TailCell {
  priceShock: number;
  ivPts: number;
  /** Model value per share after TAIL_HOLD_DAYS. */
  value: number;
  /** value / entry (ask). */
  multiple: number;
}

export interface TailPayoff {
  holdDays: number;
  cells: TailCell[];
  /** The headline cell (5% drop, +10 vol points). */
  headline: TailCell;
  /** Risk-neutral lognormal model estimate at expiration, not real-world odds. */
  chanceWorthless: number | null;
  chanceProfit?: number | null;
}

export interface HuntRow {
  ev: EvaluatedContract;
  setup: SetupResult;
  scenario: ScenarioResult | null;
  smile: SmilePoint[];
  /** Present on the Cheap tail puts scan only. */
  tail?: TailPayoff | null;
  quoteWarning?: string | null;
}

export type HuntMode = 'standard' | 'tail';

export interface HuntResult {
  symbol: string;
  underlyingPrice: number | null;
  underlyingQuoteTime: string | null;
  realizedVol20: number | null;
  riskFree: number;
  dividendYield: number;
  filters: ScreenFilters;
  scanned: number;
  passing: number;
  rows: HuntRow[];
  rejectedSample: { symbol: string; strike: number; expiration: string; reasons: string[] }[];
  rejectionCounts: Record<string, number>;
  noTrade: boolean;
  noTradeReason?: string;
  mode?: HuntMode;
  source: string;
  fetchedAt: string;
  error?: string;
  partialErrors: string[];
  expirationsScanned: string[];
  expirationsAvailable?: number;
  expirationsSkipped?: number;
}

/** How many passing contracts get a full scenario grid for ranking. */
const SCENARIO_TOP = 15;

function reasonKey(r: string): string {
  return r.replace(/[\d.$%]+/g, '#').replace(/\s+/g, ' ').trim();
}

export async function huntPuts(args: {
  symbol: string;
  filters: ScreenFilters;
  market: MarketView;
  data: MarketDataset;
  catalysts: Catalyst[];
  now?: Date;
  mode?: HuntMode;
}): Promise<HuntResult> {
  const mode: HuntMode = args.mode ?? 'standard';
  const now = args.now ?? new Date();
  const symbol = args.symbol.toUpperCase();
  const f = args.filters;
  const chain = await fetchPutChains(symbol, f.minDte, f.maxDte, now);
  const rLatest = args.data.series.DGS3MO;
  const rf = rLatest && rLatest.kind === 'level' && rLatest.points.length ? rLatest.points[rLatest.points.length - 1].value / 100 : FALLBACK_RISK_FREE;
  const q = DIVIDEND_YIELD_ESTIMATE[symbol] ?? 0;

  let bars: AnySeries | undefined = args.data.series[symbol];
  if (!bars) {
    try {
      bars = await etfBars(symbol, addDays(now.toISOString().slice(0, 10), -120));
    } catch {
      bars = undefined;
    }
  }
  const closes = bars && bars.kind === 'bars' ? bars.bars.map((b) => b.close) : [];
  const rv = realizedVol(closes, 20);

  const base: HuntResult = {
    symbol,
    underlyingPrice: chain.underlyingPrice,
    underlyingQuoteTime: chain.underlyingQuoteTime,
    realizedVol20: rv,
    riskFree: rf,
    dividendYield: q,
    filters: f,
    mode,
    scanned: 0,
    passing: 0,
    rows: [],
    rejectedSample: [],
    rejectionCounts: {},
    noTrade: true,
    source: chain.source,
    fetchedAt: chain.fetchedAt,
    error: chain.error,
    partialErrors: chain.partialErrors,
    expirationsScanned: chain.expirationsScanned,
    expirationsAvailable:chain.expirationsAvailable,
    expirationsSkipped:chain.expirationsSkipped,
  };
  if (chain.error && !chain.contracts.length) return { ...base, noTradeReason: chain.error };
  const S = chain.underlyingPrice;
  if (S == null || !(S > 0)) return { ...base, error: base.error ?? `No live ${symbol} price from Tradier.`, noTradeReason: 'No underlying price' };

  const puts = chain.contracts.filter((c) => c.type === 'put');
  const atm = atmIvByExpiration(puts, S);
  const checked=new Date();
  const sessionOpen=equitySession(checked).session==='REGULAR';
  const warning=(ev:EvaluatedContract)=>qualityGate(ev.contract,chain.underlyingQuoteTime,checked.getTime(),sessionOpen)??(ev.flags.some(x=>x.startsWith('Thin:'))?'Thin liquidity; research only':null)??(args.market.regime.insufficient||args.market.score.coverage<.55?'Insufficient market coverage; research only':null);
  const guard=(ev:EvaluatedContract,s:SetupResult):SetupResult=>{const reason=warning(ev);return reason&&ACTIONABLE_LABELS.includes(s.label)?{...s,label:'WAIT',risks:[reason,...s.risks]}:s;};
  const smiles = new Map<string, SmilePoint[]>();
  for (const exp of Array.from(new Set(puts.map((p) => p.expiration)))) {
    smiles.set(exp, smileFromChain(puts.filter((p) => p.expiration === exp).map((p) => ({ strike: p.strike, iv: p.iv, type: 'put' as const })), S));
  }

  const evs = puts.map((c) => evaluateContract(c, { underlyingPrice: S, realizedVol20: rv, atmIv: atm.get(c.expiration) ?? null, sessionOpen, now }, f));
  const counts: Record<string, number> = {};
  for (const e of evs) for (const r of e.rejections) counts[reasonKey(r)] = (counts[reasonKey(r)] ?? 0) + 1;
  const passing = evs.filter((e) => e.passes);
  const today=etWallClock(now).ymd;

  const prelim = passing
    .map((ev) => ({ ev, s: evaluateSetup({ marketScore: args.market.score.score, regime: args.market.regime.regime, facts: args.market.regime.facts, ev, catalystsBeforeExpiry: catalystsBefore(args.catalysts, ev.contract.expiration, today) }) }))
    .sort((a, b) => (b.s.setup ?? 0) - (a.s.setup ?? 0) || (b.ev.quality ?? 0) - (a.ev.quality ?? 0));

  const rows: HuntRow[] = prelim.map(({ ev, s }, i) => {
    const smile = smiles.get(ev.contract.expiration) ?? [];
    let scenario: ScenarioResult | null = null;
    let setup = s;
    if (mode !== 'tail' && i < SCENARIO_TOP && ev.contract.ask != null && ev.contract.iv != null) {
      scenario = runScenarios(
        { type: 'put', S, K: ev.contract.strike, dte: ev.contract.dte, remainingDays:yearsToExpiry(ev.contract.expiration,checked)*365, entry: ev.contract.ask, mid: ev.mid, iv: ev.contract.iv, r: rf, q, smile, holdDays: Math.min(21, Math.round(ev.contract.dte / 2)), steps: 120 },
        PRICE_SHOCKS,
        IV_SHOCKS,
      );
      setup = evaluateSetup({ marketScore: args.market.score.score, regime: args.market.regime.regime, facts: args.market.regime.facts, ev, scenario, catalystsBeforeExpiry: catalystsBefore(args.catalysts, ev.contract.expiration, today) });
    }
    return { ev, setup:guard(ev,setup), scenario, smile,quoteWarning:warning(ev) };
  });
  rows.sort((a, b) => LABEL_ORDER.indexOf(a.setup.label) - LABEL_ORDER.indexOf(b.setup.label) || (b.setup.setup ?? 0) - (a.setup.setup ?? 0));

  if (mode === 'tail') {
    const holdDays = TAIL_HOLD_DAYS;
    const tailRows: HuntRow[] = prelim.slice().sort((a,b)=>Number(!!warning(a.ev))-Number(!!warning(b.ev))||(b.ev.quality??0)-(a.ev.quality??0)||(a.ev.sigmasToBreakeven??99)-(b.ev.sigmasToBreakeven??99)).slice(0,60).map(({ ev, s }) => {
      const smile = smiles.get(ev.contract.expiration) ?? [];
      const c = ev.contract;
      let tail: TailPayoff | null = null;
      if (c.ask != null && c.ask > 0 && c.iv != null && yearsToExpiry(c.expiration,checked)*365 > holdDays) {
        const ask = c.ask;
        const res = runScenarios(
          { type: 'put', S, K: c.strike, dte: c.dte, remainingDays:yearsToExpiry(c.expiration,checked)*365, entry: ask, mid: ev.mid, iv: c.iv, r: rf, q, smile, holdDays, steps: 120 },
          TAIL_SHOCKS.map((t) => t.price),
          Array.from(new Set(TAIL_SHOCKS.map((t) => t.ivPts))),
        );
        const cells: TailCell[] = [];
        for (const t of TAIL_SHOCKS) {
          const cell = res.hold.find((h) => h.priceShock === t.price && h.ivShock === t.ivPts);
          if (cell) cells.push({ priceShock: t.price, ivPts: t.ivPts, value: cell.value, multiple: cell.value / ask });
        }
        if (cells.length === TAIL_SHOCKS.length) {
          const odds=!warning(ev)?putTerminalOdds(S,c.strike,ask,yearsToExpiry(c.expiration,checked),res.baseIv,rf,q):null;
          tail={holdDays:res.holdDays,cells,headline:cells[TAIL_HEADLINE],chanceWorthless:odds?.worthless??null,chanceProfit:odds?.profit??null};
        }
      }
      return { ev, setup:guard(ev,s), scenario:null,smile,tail,quoteWarning:warning(ev) };
    });
    tailRows.sort((a,b)=>Number(!!a.quoteWarning)-Number(!!b.quoteWarning)||(b.ev.quality??0)-(a.ev.quality??0)||(a.ev.sigmasToBreakeven??99)-(b.ev.sigmasToBreakeven??99));
    return {
      ...base,
      scanned: puts.length,
      passing: passing.length,
      rows: tailRows.slice(0, 60),
      rejectedSample: evs.filter((e) => !e.passes).slice(0, 40).map((e) => ({ symbol: e.contract.symbol, strike: e.contract.strike, expiration: e.contract.expiration, reasons: e.rejections })),
      rejectionCounts: counts,
      noTrade:true,
      noTradeReason:'Tail stress scenarios are research only; no entry signal established.',
    };
  }

  if (args.market.regime.insufficient) {
    return { ...base, scanned: puts.length, passing: passing.length, rows: rows.slice(0, 60), rejectionCounts: counts, noTrade: true, noTradeReason: 'Market data is unavailable, so the environment cannot be judged. Contracts are listed for reference only.' };
  }
  const actionable = rows.filter((r) => ACTIONABLE_LABELS.includes(r.setup.label));
  return {
    ...base,
    scanned: puts.length,
    passing: passing.length,
    rows: rows.slice(0, 60),
    rejectedSample: evs.filter((e) => !e.passes).slice(0, 40).map((e) => ({ symbol: e.contract.symbol, strike: e.contract.strike, expiration: e.contract.expiration, reasons: e.rejections })),
    rejectionCounts: counts,
    noTrade: actionable.length === 0,
    noTradeReason: actionable.length
      ? undefined
      : passing.length === 0
        ? 'No contract passed the screening filters.'
        : `No contract reached WATCH: regime is ${args.market.regime.regime}${args.market.score.score != null ? `, risk score ${Math.round(args.market.score.score)}` : ''}.`,
  };
}
