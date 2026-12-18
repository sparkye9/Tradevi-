'use client';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import LearnBox from '@/components/ui/LearnBox';
import DataUnavailable from '@/components/ui/DataUnavailable';
import CrashSubnav from '@/components/crash/CrashSubnav';
import ContractDetail from '@/components/crash/ContractDetail';
import TodayBox from '@/components/crash/TodayBox';
import HistoryPanel, { HistoryCell, type AnalogResponse, type SetupsResponse } from '@/components/crash/HistoryPanel';
import { bucketOf, type HistoricalPayoff } from '@/lib/crash/analogs';
import { LABEL_ORDER } from '@/lib/crash/setup';
import { ViewToggle, useViewMode } from '@/components/crash/ViewMode';
import Term from '@/components/ui/Term';
import { huntSummary } from '@/lib/crash/plainEnglish';
import { LabelBadge, Pill, RegimeBadge, TONE_TEXT, fmtDate, fmtEt, pctFmt, qualityTone, scoreTone, usd } from '@/components/crash/ui';
import { LEAPS_FILTERS, LONG_TERM_FILTERS, IMMEDIATE_FILTERS, SELLOFF_FILTERS, EARLY_CRASH_FILTERS, CRASH_DISCOVERY_SYMBOLS, PUT_HUNTER_UNDERLYINGS, SHORT_TERM_FILTERS, TAIL_FILTERS, TAIL_HOLD_DAYS, type NumericFilterKey, type ScreenFilters } from '@/lib/crash/config';
import type { HuntResult, HuntRow } from '@/lib/crash/hunter';
import type { Regime } from '@/lib/crash/regime';
import { DEFAULT_BUDGET, exposureByGroup, type Position, type RiskBudget } from '@/lib/crash/sizing';

type Horizon = 'short' | 'long' | 'leaps' | 'tail' | 'immediate' | 'selloff' | 'early';
type HuntResponse = HuntResult & { error?: string; market?: { score: number | null; band: string | null; coverage: number; regime: Regime; insufficient: boolean; why: string[]; asOf: string } };

const HORIZONS: { id: Horizon; label: string; filters: ScreenFilters }[] = [
  {id:'immediate',label:'Immediate · 0–2 DTE',filters:IMMEDIATE_FILTERS},
  {id:'selloff',label:'Sell-off · 3–14 DTE',filters:SELLOFF_FILTERS},
  {id:'early',label:'Early crash · 15–60 DTE',filters:EARLY_CRASH_FILTERS},
  { id: 'short', label: 'Short term · 3–60 DTE', filters: SHORT_TERM_FILTERS },
  { id: 'long', label: 'Long term · 60–120 DTE', filters: LONG_TERM_FILTERS },
  { id: 'leaps', label: 'LEAPS · 120+ DTE', filters: LEAPS_FILTERS },
  { id: 'tail', label: 'Cheap tail puts · 3–60 DTE', filters: TAIL_FILTERS },
];

const FILTER_FIELDS: { key: NumericFilterKey; label: string; step: number; pct?: boolean }[] = [
  { key: 'minPremium', label: 'Min premium $/sh', step: 0.01 },
  { key: 'maxPremium', label: 'Max premium $/sh', step: 0.01 },
  { key: 'minDte', label: 'Min DTE', step: 1 },
  { key: 'maxDte', label: 'Max DTE', step: 1 },
  { key: 'minAbsDelta', label: 'Min |delta|', step: 0.01 },
  { key: 'maxAbsDelta', label: 'Max |delta|', step: 0.01 },
  { key: 'minOpenInterest', label: 'Min open interest', step: 10 },
  { key: 'minVolume', label: 'Min volume', step: 1 },
  { key: 'maxSpreadPct', label: 'Max spread %', step: 1, pct: true },
  { key: 'maxSpreadAbs', label: 'Or max spread $', step: 0.01 },
];

const BUDGET_KEY = 'tradevi.crash.budget.v1';
const POS_KEY = 'tradevi.crash.positions.v1';

function load<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked */
  }
}

type HistCtx = { payoffs: Record<string, HistoricalPayoff>; pick: string | null } | null;
const isPick = (r: HuntRow, h: HistCtx) => {
  if (!h?.pick) return false;
  const b = bucketOf(Math.abs(r.ev.contract.delta ?? 0), r.ev.contract.dte);
  return b?.id === h.pick;
};
const isThin = (r: HuntRow) => r.ev.flags.some((f) => f.startsWith('Thin:'));
const ThinTag = ({ r }: { r: HuntRow }) => (isThin(r) ? <span title={r.ev.flags.filter((f) => f.startsWith('Thin:')).join('; ')} className="ml-1 inline-flex rounded-full border border-tv-amber/40 bg-tv-amber/10 px-1.5 text-[10px] font-semibold text-tv-amber">Thin</span> : null);
const PickTag = () => <span className="ml-1 inline-flex rounded-full border border-tv-green/40 bg-tv-green/10 px-1.5 text-[10px] font-semibold text-tv-green">History&apos;s pick</span>;

function SimpleRow({ r, onOpen, hist }: { r: HuntRow; onOpen: () => void; hist: HistCtx }) {
  const { ev, setup } = r;
  const c = ev.contract;
  return (
    <tr className="border-t border-white/[0.04] hover:bg-white/[0.03] cursor-pointer" onClick={onOpen}>
      <td className="py-2 pr-2"><LabelBadge label={setup.label} /></td>
      <td className="py-2 pr-2 text-white whitespace-nowrap">
        ${c.strike} put{isPick(r, hist) && <PickTag />}<ThinTag r={r} />{r.quoteWarning&&<div className="text-[10px] text-tv-amber whitespace-normal max-w-[220px]">{r.quoteWarning}</div>}
        <div className="text-[11px] text-tv-muted">expires {fmtDate(c.expiration)} · {c.dte} days left</div>
      </td>
      <td className="py-2 pr-2 font-mono text-right">{usd(ev.costAtAsk, 0)}</td>
      {hist && <td className="py-2 pr-2 font-mono text-right"><HistoryCell p={hist.payoffs[c.symbol]} /></td>}
      <td className="py-2 pr-2 font-mono text-right whitespace-nowrap">{usd(ev.breakevenAtAsk)}<div className="text-[11px] text-tv-muted font-sans">{ev.declineToBreakeven != null ? `${pctFmt(ev.declineToBreakeven)} drop` : ''}</div></td>
      <td className="py-2 pr-2 font-mono text-right hidden sm:table-cell">{usd(ev.thetaDollarsPerDay, 0)}</td>
      <td className={`py-2 font-mono text-right font-bold ${TONE_TEXT[qualityTone(ev.quality)]}`}>{ev.quality ?? '—'}</td>
    </tr>
  );
}

function Row({ r, onOpen, hist }: { r: HuntRow; onOpen: () => void; hist: HistCtx }) {
  const { ev, setup } = r;
  const c = ev.contract;
  return (
    <tr className="border-t border-white/[0.04] hover:bg-white/[0.03] cursor-pointer" onClick={onOpen}>
      <td className="py-2 pr-2"><LabelBadge label={setup.label} /></td>
      <td className="py-2 pr-2 font-mono text-white whitespace-nowrap">
        {c.strike}P <span className="text-tv-muted">{fmtDate(c.expiration)}</span>{isPick(r, hist) && <PickTag />}<ThinTag r={r} />{r.quoteWarning&&<div className="text-[10px] text-tv-amber whitespace-normal max-w-[220px]">{r.quoteWarning}</div>}
        <div className="text-[10px] text-tv-muted font-sans">{c.dte} DTE · {ev.moneyness}</div>
      </td>
      <td className="py-2 pr-2 font-mono text-right whitespace-nowrap">{usd(c.bid)} / {usd(c.ask)}<div className="text-[10px] text-tv-muted">mid {usd(ev.mid)}</div></td>
      <td className="py-2 pr-2 font-mono text-right">{usd(ev.costAtAsk)}</td>
      <td className="py-2 pr-2 font-mono text-right">{c.delta?.toFixed(2)}</td>
      <td className="py-2 pr-2 font-mono text-right hidden md:table-cell">{c.gamma?.toFixed(4)}</td>
      <td className="py-2 pr-2 font-mono text-right">{usd(ev.thetaDollarsPerDay)}<div className="text-[10px] text-tv-muted">{pctFmt(ev.thetaPctPerDay)}/d</div></td>
      <td className="py-2 pr-2 font-mono text-right hidden md:table-cell">+{usd(ev.vegaGain5, 0)}</td>
      <td className="py-2 pr-2 font-mono text-right">{pctFmt(c.iv)}</td>
      <td className="py-2 pr-2 font-mono text-right hidden lg:table-cell">{c.openInterest?.toLocaleString()}<div className="text-[10px] text-tv-muted">vol {c.volume?.toLocaleString()}</div></td>
      <td className="py-2 pr-2 font-mono text-right hidden lg:table-cell">{pctFmt(ev.spreadPct, 0)}</td>
      <td className="py-2 pr-2 font-mono text-right whitespace-nowrap">{usd(ev.breakevenAtAsk)}<div className="text-[10px] text-tv-muted">−{pctFmt(ev.declineToBreakeven)}</div></td>
      <td className={`py-2 pr-2 font-mono text-right font-bold ${TONE_TEXT[qualityTone(ev.quality)]}`}>{ev.quality ?? '—'}</td>
      <td className={`py-2 ${hist ? 'pr-2' : ''} font-mono text-right font-bold ${TONE_TEXT[qualityTone(setup.setup)]}`}>{setup.setup ?? '—'}</td>
      {hist && <td className="py-2 font-mono text-right"><HistoryCell p={hist.payoffs[c.symbol]} /></td>}
    </tr>
  );
}

const mult = (x: number) => (x >= 10 ? `${Math.round(x)}×` : `${x.toFixed(1)}×`);

function TailRow({ r, onOpen, detailed, hist }: { r: HuntRow; onOpen: () => void; detailed: boolean; hist: HistCtx }) {
  const { ev, tail } = r;
  const c = ev.contract;
  const h = tail?.headline;
  return (
    <tr className="border-t border-white/[0.04] hover:bg-white/[0.03] cursor-pointer" onClick={onOpen}>
      <td className="py-2 pr-2 text-white whitespace-nowrap">
        {c.underlying} ${c.strike} put{isPick(r, hist) && <PickTag />}<ThinTag r={r} />{r.quoteWarning&&<div className="text-[10px] text-tv-amber whitespace-normal max-w-[220px]">{r.quoteWarning}</div>}
        <div className="text-[11px] text-tv-muted">expires {fmtDate(c.expiration)} · {c.dte} days left</div>
      </td>
      <td className="py-2 pr-2 font-mono text-right">{usd(ev.costAtAsk, 0)}<div className="text-[10px] text-tv-muted">ask {usd(c.ask)}</div></td>
      <td className="py-2 pr-2 font-mono text-right whitespace-nowrap">
        {h ? (
          <>
            <span className="font-bold text-tv-green">{mult(h.multiple)}</span>
            <div className="text-[10px] text-tv-muted">{usd(c.ask)} → {usd(h.value)}</div>
          </>
        ) : '—'}
      </td>
      {hist && <td className="py-2 pr-2 font-mono text-right"><HistoryCell p={hist.payoffs[c.symbol]} /></td>}
      {detailed && (
        <td className="py-2 pr-2 font-mono text-right whitespace-nowrap text-[11px] text-gray-300">
          {tail ? tail.cells.map((x) => mult(x.multiple)).join(' · ') : '—'}
        </td>
      )}
      <td className="py-2 pr-2 font-mono text-right whitespace-nowrap">{usd(ev.breakevenAtAsk)}<div className="text-[11px] text-tv-muted font-sans">{ev.declineToBreakeven != null ? `${pctFmt(ev.declineToBreakeven)} drop` : ''}</div></td>
      <td className="py-2 pr-2 font-mono text-right text-tv-amber">{tail?.chanceWorthless != null ? pctFmt(tail.chanceWorthless, 0) : '—'}</td>
      <td className="py-2 pr-2 font-mono text-right hidden sm:table-cell">{usd(ev.thetaDollarsPerDay, 2)}</td>
      {detailed && (
        <>
          <td className="py-2 pr-2 font-mono text-right">{c.delta?.toFixed(3)}</td>
          <td className="py-2 pr-2 font-mono text-right">{pctFmt(c.iv)}</td>
          <td className="py-2 pr-2 font-mono text-right">{c.openInterest?.toLocaleString()}<div className="text-[10px] text-tv-muted">vol {c.volume?.toLocaleString()}</div></td>
          <td className="py-2 pr-2 font-mono text-right">{usd(c.bid)} / {usd(c.ask)}</td>
        </>
      )}
    </tr>
  );
}

function TailTable({ rows, detailed, onOpen, hist }: { rows: HuntRow[]; detailed: boolean; onOpen: (r: HuntRow) => void; hist: HistCtx }) {
  const shown = detailed ? rows : rows.slice(0, 15);
  return (
    <table className="w-full text-xs">
      <thead className="text-tv-muted text-[10px] uppercase tracking-wider">
        <tr className="text-right">
          <th className="text-left py-2 pl-4 pr-2"><Term k="put">Contract</Term></th>
          <th className="py-2 pr-2"><Term k="cost">Cost (max loss)</Term></th>
          <th className="py-2 pr-2">If underlying −5% and IV +10 pts</th>
          {hist && <th className="py-2 pr-2">History (1 week)</th>}
          {detailed && <th className="py-2 pr-2">−3%/+5 · −5%/+10 · −8%/+15</th>}
          <th className="py-2 pr-2"><Term k="breakeven">Pays off below</Term></th>
          <th className="py-2 pr-2">Model P(OTM)</th>
          <th className="py-2 pr-2 hidden sm:table-cell"><Term k="theta">Time cost / day</Term></th>
          {detailed && (
            <>
              <th className="py-2 pr-2"><Term k="delta">Δ</Term></th>
              <th className="py-2 pr-2"><Term k="iv">IV</Term></th>
              <th className="py-2 pr-2"><Term k="oi">OI</Term></th>
              <th className="py-2 pr-4"><Term k="bidask">Bid / Ask</Term></th>
            </>
          )}
        </tr>
      </thead>
      <tbody className="[&>tr>td:first-child]:pl-4 [&>tr>td:last-child]:pr-4">
        {shown.map((r) => (
          <TailRow key={r.ev.contract.symbol} r={r} detailed={detailed} hist={hist} onOpen={() => onOpen(r)} />
        ))}
        {!rows.length && (
          <tr>
            <td colSpan={(detailed ? 11 : 6) + (hist ? 1 : 0)} className="py-6 text-center text-tv-muted">No cheap tail put passed the liquidity and price checks.</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

function TailBetBanner() {
  return (
    <div className="rounded-2xl border border-tv-amber/40 bg-tv-amber/[0.08] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone="amber">TAIL BET</Pill>
        <span className="text-sm font-bold text-white">Cheap puts that can multiply in a fear spike. Most expire worthless.</span>
      </div>
      <p className="text-xs text-gray-300 mt-1.5">
        Ranked by quote/liquidity quality and breakeven distance. Stress scenario: in {TAIL_HOLD_DAYS} days the underlying falls 5% and option IV rises 10 points. That is a model estimate, not a forecast. Model P(OTM) is a risk-neutral lognormal approximation at expiry, not real-world odds or probability of loss. Only use money you can lose completely.
      </p>
    </div>
  );
}

export default function PutHunterPage() {
  const [mode] = useViewMode();
  const [symbol, setSymbol] = useState('SPY');
  const [input, setInput] = useState('');
  const [horizon, setHorizon] = useState<Horizon>('short');
  const [filters, setFilters] = useState<ScreenFilters>(SHORT_TERM_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [data, setData] = useState<HuntResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<HuntRow | null>(null);
  const [budget, setBudget] = useState<RiskBudget>(DEFAULT_BUDGET);
  const [positions, setPositions] = useState<Position[]>([]);
  const [hist, setHist] = useState<AnalogResponse | null>(null);
  const [histLoading, setHistLoading] = useState(false);
  const [setups, setSetups] = useState<SetupsResponse | null>(null);

  useEffect(() => {
    setBudget(load(BUDGET_KEY, DEFAULT_BUDGET));
    setPositions(load(POS_KEY, [] as Position[]));
  }, []);

  const scan = useCallback(async (sym:string,f:ScreenFilters,h:Horizon,risk:RiskBudget=DEFAULT_BUDGET)=>{
    setLoading(true);
    setOpen(null);
    try {
      const qs=new URLSearchParams({symbol:sym,horizon:h,budget:String(risk.maxRiskPerTrade),entryFee:String(risk.feePerContract)});
      for (const k of Object.keys(f) as (keyof ScreenFilters)[]) qs.set(k, String(f[k]));
      setHist(null);
      setHistLoading(true);
      // History runs in parallel: the first load replays ~20 years and can take a minute.
      fetch(`/api/crash/analogs?${qs}`)
        .then(async (r) => {
          const j = (await r.json().catch(() => ({ error: r.status === 504 ? 'history took too long to load; reload in a minute' : `HTTP ${r.status}` }))) as AnalogResponse;
          if (!r.ok && !j.error) j.error = `HTTP ${r.status}`;
          setHist(j);
        })
        .catch((e) => setHist({ error: e instanceof Error ? e.message : String(e) } as AnalogResponse))
        .finally(() => setHistLoading(false));
      const res = await fetch(`/api/crash/puts?${qs}`);
      const j = (await res.json()) as HuntResponse;
      if (!res.ok && !j.error) j.error = `HTTP ${res.status}`;
      setData(j);
    } catch (e) {
      setData({ error: e instanceof Error ? e.message : String(e) } as HuntResponse);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!PUT_HUNTER_UNDERLYINGS.includes(symbol as (typeof PUT_HUNTER_UNDERLYINGS)[number])) {
      setSetups({ error: 'rules cover SPY, QQQ, IWM and DIA' });
      return;
    }
    setSetups(null);
    fetch(`/api/crash/setups?symbol=${symbol}`)
      .then(async (r) => setSetups((await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as SetupsResponse))
      .catch(() => setSetups({ error: 'unavailable' }));
  }, [symbol]);

  useEffect(() => {
    scan(symbol, filters, horizon,budget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, horizon,budget.maxRiskPerTrade,budget.feePerContract]);

  function chooseHorizon(h: Horizon) {
    const f = HORIZONS.find((x) => x.id === h)!.filters;
    setFilters(f);
    setHorizon(h);
  }

  function onSearch(e: FormEvent) {
    e.preventDefault();
    const s = input.trim().toUpperCase();
    if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)) setSymbol(s);
  }

  function updateBudget(k: keyof RiskBudget, v: number) {
    const b = { ...budget, [k]: v };
    setBudget(b);
    save(BUDGET_KEY, b);
  }

  function track(row: HuntRow, contracts: number, premium: number) {
    const p: Position = { id: `${row.ev.contract.symbol}-${Date.now()}`, underlying: row.ev.contract.underlying, description: `${row.ev.contract.underlying} ${row.ev.contract.strike}P ${row.ev.contract.expiration}`, contracts, premiumPerShare: premium };
    const next = [...positions, p];
    setPositions(next);
    save(POS_KEY, next);
  }

  const histCtx: HistCtx = hist && !hist.error && data && hist.symbol === data.symbol ? { payoffs: hist.payoffs ?? {}, pick: hist.learned?.best?.id ?? null } : null;
  const rows = useMemo(() => {
    const base = data?.rows ?? [];
    if (!histCtx) return base;
    const m = (r: HuntRow) => histCtx.payoffs[r.ev.contract.symbol]?.meanMultiple ?? -1;
    if (data?.mode === 'tail') return base;
    return [...base].sort((a, b) => Number(!!a.quoteWarning)-Number(!!b.quoteWarning)||LABEL_ORDER.indexOf(a.setup.label)-LABEL_ORDER.indexOf(b.setup.label)||m(b)-m(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, hist]);
  const exposure = exposureByGroup(positions, budget);
  const rejections = Object.entries(data?.rejectionCounts ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6);

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">Put Hunter</h1>
            <p className="text-sm text-gray-500 mt-1">
              Is there a put worth buying today, what does it cost, and where does it start paying off? Research only. Tradevi never places orders.
            </p>
          </div>
          <ViewToggle />
        </div>
        <CrashSubnav />
      </div>

      <LearnBox
        summary="cheap is not the same as good value — every put is scored on what the premium actually buys."
        items={[
          { term: 'Cost', text: 'Premium × 100. A $0.20 put costs $20 per contract before fees, and $20 is the most you can lose.' },
          { term: 'Breakeven', text: 'Strike minus the premium. The underlying must be below it at expiration for the put to make money if held to the end.' },
          { term: 'Theta', text: 'What waiting costs per day. Shown in dollars and as a share of the premium.' },
          { term: 'Vega', text: 'How much the put gains if implied volatility rises. Puts bought before fear arrives benefit twice: price and volatility.' },
          { term: 'Three scores', text: 'Market risk (environment), contract quality (the contract itself) and trade setup (fit between the two). None is a probability of winning.' },
          { term: 'NO TRADE', text: 'When nothing earns WATCH or better, the scanner says so instead of forcing a pick.' },
          { term: 'IN A FALL', text: 'The market is already falling (Breakdown, Volatility Expansion or Panic). These puts can still pay if the fall continues, but they cost more and a bounce can wipe them out.' },
          { term: 'Thin', text: 'Few contracts trade or the bid–ask gap is wide. You may pay more to get in and out.' },
        ]}
      />

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {CRASH_DISCOVERY_SYMBOLS.map((s) => (
            <button key={s} className={`btn text-xs ${symbol === s ? 'btn-primary' : ''}`} onClick={() => setSymbol(s)}>
              {s}
            </button>
          ))}
          <form onSubmit={onSearch} className="flex items-center gap-1">
            <input className="input text-xs w-28" placeholder="Other ticker" value={input} onChange={(e) => setInput(e.target.value)} aria-label="Search ticker" />
            <button className="btn text-xs" aria-label="Scan ticker"><Search size={14} /></button>
          </form>
          <div className="ml-auto flex flex-wrap gap-1">
            {HORIZONS.map((h) => (
              <button key={h.id} className={`btn text-xs ${horizon === h.id ? 'btn-primary' : ''}`} onClick={() => chooseHorizon(h.id)}>
                {h.label}
              </button>
            ))}
          </div>
        </div>
        <button className="text-xs text-tv-muted hover:text-white inline-flex items-center gap-1" onClick={() => setShowFilters((v) => !v)}>
          <SlidersHorizontal size={14} /> {showFilters ? 'Hide' : 'Adjust'} filters and risk budget
        </button>
        {showFilters && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
              {FILTER_FIELDS.map((fd) => (
                <label key={fd.key} className="space-y-1">
                  <span className="label block">{fd.label}</span>
                  <input
                    className="input text-xs w-full"
                    type="number"
                    step={fd.step}
                    value={fd.pct ? Math.round((filters[fd.key] ?? 0) * 100) : (filters[fd.key] ?? '')}
                    onChange={(e) => setFilters({ ...filters, [fd.key]: fd.pct ? Number(e.target.value) / 100 : Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2 max-w-lg">
              <label className="space-y-1"><span className="label block">Account equity $</span><input className="input text-xs w-full" type="number" value={budget.accountEquity} onChange={(e) => updateBudget('accountEquity', Number(e.target.value))} /></label>
              <label className="space-y-1"><span className="label block">Max risk per idea $</span><input className="input text-xs w-full" type="number" value={budget.maxRiskPerTrade} onChange={(e) => updateBudget('maxRiskPerTrade', Number(e.target.value))} /></label>
              <label className="space-y-1"><span className="label block">Fee per contract $</span><input className="input text-xs w-full" type="number" step={0.05} value={budget.feePerContract} onChange={(e) => updateBudget('feePerContract', Number(e.target.value))} /></label>
            </div>
            <div className="flex gap-2">
              <button className="btn btn-primary text-xs" onClick={() => scan(symbol, filters, horizon,budget)}>Apply filters</button>
              <button className="btn text-xs" onClick={() => chooseHorizon(horizon)}>Reset to defaults</button>
            </div>
          </div>
        )}
      </div>

      {data?.market && (
        <div className="card flex flex-wrap items-center gap-x-6 gap-y-2">
          <div>
            <div className="label">Market risk</div>
            <div className={`font-mono font-bold text-xl ${TONE_TEXT[scoreTone(data.market.score)]}`}>{data.market.score == null ? '—' : Math.round(data.market.score)}<span className="text-xs text-tv-muted"> / 100</span></div>
          </div>
          <div>
            <div className="label">Regime</div>
            <RegimeBadge regime={data.market.regime} insufficient={data.market.insufficient} />
          </div>
          <div className="text-[11px] text-tv-muted flex-1 min-w-[200px]">{data.market.why.join(' · ')}</div>
          <div className="text-[11px] text-tv-muted">
            {data.symbol} {usd(data.underlyingPrice)} {data.underlyingQuoteTime ? `· last trade ${fmtEt(data.underlyingQuoteTime)}` : ''} · 20d realized vol {pctFmt(data.realizedVol20)}
          </div>
        </div>
      )}

      {!loading && data && <TodayBox sentences={huntSummary(data, data.market?.regime ?? null)} />}
      {!loading && data && !data.error && <HistoryPanel hist={hist} loading={histLoading} setups={setups} symbol={data.symbol} />}

      {loading && <div className="skeleton h-40" />}
      {!loading && data?.error && !data.rows?.length && <DataUnavailable reason={data.error} />}

      {!loading && data && !data.error && data.rows && (
        <>
          {data.mode === 'tail' && <TailBetBanner />}
          {data.noTrade && (
            <div className="rounded-2xl border border-tv-border bg-white/[0.03] p-4">
              <div className="text-lg font-black text-white tracking-wide">NO TRADE</div>
              <p className="text-sm text-tv-muted mt-1">{data.noTradeReason} The market does not owe us a crash; the scanner waits until the evidence supports a trade.</p>
            </div>
          )}
          <div className="card !p-0 overflow-hidden">
            <div className="px-4 pt-4 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-tv-muted">
                {data.scanned} puts scanned across {data.expirationsScanned.length}/{data.expirationsAvailable??data.expirationsScanned.length} eligible expirations · {data.passing} passed the filters · showing up to 60
              </div>
              <div className="text-[11px] text-tv-muted">Source {data.source} · fetched {fmtEt(data.fetchedAt)}</div>
            </div>
            {data.partialErrors.length > 0 && <p className="px-4 text-[11px] text-tv-amber">Some data missing: {data.partialErrors.slice(0, 3).join('; ')}</p>}
            <div className="overflow-x-auto mt-2">
              {data.mode === 'tail' ? (
                <TailTable rows={rows} detailed={mode === 'detailed'} onOpen={setOpen} hist={histCtx} />
              ) : mode === 'simple' ? (
                <table className="w-full text-xs">
                  <thead className="text-tv-muted text-[10px] uppercase tracking-wider">
                    <tr className="text-right">
                      <th className="text-left py-2 pl-4 pr-2"><Term k="watch">Verdict</Term></th>
                      <th className="text-left py-2 pr-2"><Term k="put">Contract</Term></th>
                      <th className="py-2 pr-2"><Term k="cost">Cost (max loss)</Term></th>
                      {histCtx && <th className="py-2 pr-2">History</th>}
                      <th className="py-2 pr-2"><Term k="breakeven">Pays off below</Term></th>
                      <th className="py-2 pr-2 hidden sm:table-cell"><Term k="theta">Time cost / day</Term></th>
                      <th className="py-2 pr-4"><Term k="quality">Quality</Term></th>
                    </tr>
                  </thead>
                  <tbody className="[&>tr>td:first-child]:pl-4 [&>tr>td:last-child]:pr-4">
                    {rows.slice(0, 15).map((r) => (
                      <SimpleRow key={r.ev.contract.symbol} r={r} hist={histCtx} onOpen={() => setOpen(r)} />
                    ))}
                    {!data.rows.length && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-tv-muted">No contracts passed the safety checks.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
              <table className="w-full text-xs">
                <thead className="text-tv-muted text-[10px] uppercase tracking-wider">
                  <tr className="text-right">
                    <th className="text-left py-2 pl-4 pr-2">Label</th>
                    <th className="text-left py-2 pr-2">Contract</th>
                    <th className="py-2 pr-2">Bid / Ask</th>
                    <th className="py-2 pr-2"><Term k="cost">Cost</Term></th>
                    <th className="py-2 pr-2"><Term k="delta">Δ</Term></th>
                    <th className="py-2 pr-2 hidden md:table-cell"><Term k="gamma">Γ</Term></th>
                    <th className="py-2 pr-2"><Term k="theta">Θ/day</Term></th>
                    <th className="py-2 pr-2 hidden md:table-cell"><Term k="vega">IV +5</Term></th>
                    <th className="py-2 pr-2"><Term k="iv">IV</Term></th>
                    <th className="py-2 pr-2 hidden lg:table-cell"><Term k="oi">OI</Term></th>
                    <th className="py-2 pr-2 hidden lg:table-cell"><Term k="spread">Spread</Term></th>
                    <th className="py-2 pr-2"><Term k="breakeven">Breakeven</Term></th>
                    <th className="py-2 pr-2"><Term k="quality">Quality</Term></th>
                    <th className={`py-2 ${histCtx ? 'pr-2' : 'pr-4'}`}><Term k="setup">Setup</Term></th>
                    {histCtx && <th className="py-2 pr-4">History</th>}
                  </tr>
                </thead>
                <tbody className="[&>tr>td:first-child]:pl-4 [&>tr>td:last-child]:pr-4">
                  {rows.map((r) => (
                    <Row key={r.ev.contract.symbol} r={r} hist={histCtx} onOpen={() => setOpen(r)} />
                  ))}
                  {!data.rows.length && (
                    <tr>
                      <td colSpan={14} className="py-6 text-center text-tv-muted">No contracts passed the filters. Try widening premium, DTE or delta.</td>
                    </tr>
                  )}
                </tbody>
              </table>
              )}
            </div>
            <p className="px-4 py-3 text-[10px] text-tv-muted">{mode === 'simple' && data.rows.length > 15 ? `Showing the best 15 of ${data.rows.length}; Detailed view lists up to 60. ` : ''}Tap a row for Greeks, scenarios and sizing. Mid is not a guaranteed fill; cost and breakeven use the ask.</p>
          </div>

          {rejections.length > 0 && mode === 'detailed' && (
            <div className="card">
              <h3 className="text-sm font-bold text-white mb-2">Why contracts were rejected</h3>
              <div className="flex flex-wrap gap-1.5">
                {rejections.map(([k, n]) => (
                  <Pill key={k} tone="gray">{k.replace(/#/g, '…')} · {n}</Pill>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {positions.length > 0 && (
        <div className="card space-y-2">
          <h3 className="text-sm font-bold text-white">Exposure tracker</h3>
          <p className="text-[11px] text-tv-muted">Bearish positions on correlated underlyings are one bet, not several. Kept in this browser only.</p>
          {exposure.map((g) => (
            <div key={g.group} className="text-xs">
              <span className="text-white font-semibold">{g.group}</span>: {usd(g.premium)} at risk ({pctFmt(g.pctOfEquity)} of account)
              {g.warning && <div className="text-tv-amber">{g.warning}</div>}
            </div>
          ))}
          <ul className="space-y-1">
            {positions.map((p) => (
              <li key={p.id} className="flex items-center justify-between text-xs bg-white/[0.03] rounded-lg px-2 py-1">
                <span className="font-mono text-gray-200">{p.contracts} × {p.description} @ {usd(p.premiumPerShare)}</span>
                <button
                  className="text-tv-muted hover:text-tv-red"
                  aria-label="Remove position"
                  onClick={() => {
                    const next = positions.filter((x) => x.id !== p.id);
                    setPositions(next);
                    save(POS_KEY, next);
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {open && data?.underlyingPrice != null && (
        <ContractDetail
          row={open}
          S={data.underlyingPrice}
          riskFree={data.riskFree}
          dividendYield={data.dividendYield}
          budget={budget}
          market={{ score: data.market?.score ?? null, regime: data.market?.regime ?? 'NORMAL', coverage: data.market?.coverage ?? 0 }}
          onClose={() => setOpen(null)}
          onTrack={(n, prem) => track(open, n, prem)}
        />
      )}
    </div>
  );
}
