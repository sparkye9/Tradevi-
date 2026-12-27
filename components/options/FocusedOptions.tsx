'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import DailyBattlePlan from '@/components/options/DailyBattlePlan';
import GRMarketContext from '@/components/options/GRMarketContext';
import OptionExitTargets from '@/components/options/OptionExitTargets';
import GexCallout from '@/components/options/GexCallout';
import GRStrategyPanel from '@/components/options/GRStrategyPanel';
import MarketWatch from '@/components/options/MarketWatch';
import OptionDiscovery from '@/components/options/OptionDiscovery';
import SmartFlowV4Panel from '@/components/options/SmartFlowV4Panel';
import ChainViewer from '@/components/options/ChainViewer';
import { ActivityMetrics, TapeMetrics } from '@/components/options/ActivityMetrics';
import { optionResearch } from '@/lib/intradayOptionResearch';
import type { TradierContract } from '@/lib/tradier';
import { etWallClock, regularCloseMinutes } from '@/lib/marketData/session';
import type { PlannedTrade, TradeStatus } from '@/lib/tradePlan';
import type { ScanReport, ScanRow } from '@/app/api/options/callouts/route';
import { cheapestCost, contractForBudget, canOpenPlan, expiryCandidates, expiryLabel, type ExpiryMode } from '@/lib/optionPicks';

type Side = 'call' | 'put';

const money = (n: number) => '$' + n.toFixed(2);
const et = (s: string) =>
  new Date(s).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const etMinuteNow = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return Number(p.hour) * 60 + Number(p.minute);
};

// ─── Shared fetch: the Calls and Puts panels on one page make one request ────
let shared: { ts: number; promise: Promise<ScanReport> } | null = null;
function fetchReport(force: boolean): Promise<ScanReport> {
  if (!force && shared && Date.now() - shared.ts < 10_000) return shared.promise;
  const promise = fetch('/api/options/callouts' + (force ? '?refresh=1' : ''), { cache: 'no-store' }).then(async (r) => {
    if (!r.ok) throw new Error(r.status === 429 ? 'Too many refreshes — wait a few seconds.' : 'Scan unavailable (' + r.status + ').');
    const data = (await r.json()) as ScanReport;
    if (!Array.isArray(data.rows)) throw new Error('Invalid scan response.');
    return data;
  });
  shared = { ts: Date.now(), promise };
  promise.catch(() => {
    if (shared?.promise === promise) shared = null;
  });
  return promise;
}

const STATUS_STYLE: Record<TradeStatus, string> = {
  SETUP: 'text-amber-300 border-amber-500/40 bg-amber-500/10',
  ENTERED: 'text-sky-300 border-sky-500/40 bg-sky-500/10',
  'T1 HIT': 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
  'TARGET HIT': 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
  STOPPED: 'text-rose-300 border-rose-500/40 bg-rose-500/10',
  BREAKEVEN: 'text-gray-300 border-gray-500/40 bg-white/5',
  'TIME EXIT': 'text-gray-300 border-gray-500/40 bg-white/5',
  EXPIRED: 'text-gray-400 border-gray-600 bg-white/5',
  INVALIDATED: 'text-gray-400 border-gray-600 bg-white/5',
  MISSED: 'text-gray-400 border-gray-600 bg-white/5',
};
const STATUS_TEXT: Record<TradeStatus, string> = {
  SETUP: 'WAITING FOR ENTRY',
  ENTERED: 'IN TRADE',
  'T1 HIT': 'T1 HIT · RUNNER',
  'TARGET HIT': 'TARGET 2 · EXITED',
  STOPPED: 'STOPPED OUT',
  BREAKEVEN: 'EXITED BREAKEVEN',
  'TIME EXIT': 'TIME EXIT',
  EXPIRED: 'EXPIRED · NO ENTRY',
  INVALIDATED: 'INVALIDATED',
  MISSED: 'MISSED · NOT CHASED',
};
const KIND_LABEL: Record<PlannedTrade['kind'], string> = {
  before: 'Before institutions',
  with: 'With institutions',
  structure: 'Structure',
  reversion: 'Mean reversion · 15m',
};

function nextStep(t: PlannedTrade): string {
  const up = t.side === 'call';
  switch (t.status) {
    case 'SETUP':
      return t.entryType === 'breakout'
        ? `Enter only if price trades ${up ? 'above' : 'below'} ${money(t.entry)}. Cancel if it hits ${money(t.stop)} first.`
        : `Enter on a retest of ${money(t.entry)}. Cancel if it hits ${money(t.stop)} first or runs to ${money(t.target1)} without you.`;
    case 'ENTERED':
      return `In trade. Stop ${money(t.stop)}. Take half at ${money(t.target1)}, rest at ${money(t.target2)}. Close anything left by ${t.exitBy}.`;
    case 'T1 HIT':
      return `Half taken at ${money(t.target1)}. Stop is now breakeven ${money(t.entry)}. Exit the rest at ${money(t.target2)} or by ${t.exitBy}.`;
    default:
      return 'Closed — no action.';
  }
}

const BUDGET_KEY = 'tradevi.optionBudget';
const EXPIRY_MODES: { value: ExpiryMode; label: string }[] = [
  { value: 'all', label: 'All expirations' },
  { value: '0dte', label: '0DTE · today' },
  { value: '1dte', label: '1DTE · tomorrow' },
  { value: 'next-session', label: 'Next trading day' },
];
const BUDGET_CHIPS = [10, 20, 25, 35, 50, 100, 250];

function readBudget(): string {
  try {
    const v = window.localStorage.getItem(BUDGET_KEY);
    if (v && Number(v) > 0) return v;
  } catch {
    /* storage blocked — use the default */
  }
  return '25';
}

function ResearchPanel({c,spot,target}:{c:TradierContract;spot:number|null;target?:number}){
  const [open,setOpen]=useState(false);
  if(spot==null)return null;
  const data=open?optionResearch(c,spot,new Date(),target):null;
  return <div className="mt-2 text-xs"><button className="underline text-sky-300" onClick={()=>setOpen(v=>!v)}>{open?'Hide':'Show'} 5/15/30-minute premium scenarios</button>{open&&(data?<div className="mt-2 space-y-2"><p className="text-gray-400">Theoretical only · fitted IV {(data.modelIv*100).toFixed(1)}% · 30-min implied move {money(data.expectedMove30)} · 25% relative IV crush stress · assumed fees $0.10 round trip. Not a fill or forecast.</p><div className="overflow-x-auto"><table className="w-full text-left"><thead><tr><th>Time</th><th>Scenario</th><th>Underlying</th><th>Est. exit</th><th>P/L</th></tr></thead><tbody>{data.scenarios.map(x=><tr key={x.minutes+x.label}><td>{x.minutes}m</td><td>{x.label}</td><td>{money(x.spot)}</td><td>{money(x.exitBid)}</td><td className={x.pnlUsd>=0?'text-emerald-300':'text-rose-300'}>{money(x.pnlUsd)}</td></tr>)}</tbody></table></div></div>:<p className="text-amber-300 mt-2">Model unavailable: quote not fresh, invalid implied volatility, or expiration too near. Refresh.</p>)}</div>;
}

function TradeCard({
  row,
  t,
  budget,
  live,
  expiryMode,
  optionsOpen,
  sessionLabel,
}: {
  row: ScanRow;
  t: PlannedTrade;
  budget: number;
  live: boolean;
  expiryMode: ExpiryMode;
  optionsOpen: boolean;
  sessionLabel: string;
}) {
  const up = t.side === 'call';
  const current = new Date();
  const today = etWallClock(current).ymd;
  const quoteGate = { now: current, maxAgeSec: sessionLabel === 'Regular session' ? 60 : 180 };
  const entryAllowed = live && row.fresh && canOpenPlan(t, row.price, current);
  const eligible = entryAllowed ? expiryCandidates(row.contracts[t.side], expiryMode, quoteGate) : [];
  const c = contractForBudget(eligible, budget, today);
  const cheapest = cheapestCost(eligible);
  const stale = live && t.active && !row.fresh;
  // Per-row options window (e.g. the 7:30–9:25 ET extended options session for eligible ETFs).
  optionsOpen = row.optionsOpen ?? optionsOpen;
  return (
    <article className="card space-y-4 min-w-0">
      <div className="flex justify-between items-start gap-2">
        <div>
          <p className={'text-xs font-semibold uppercase ' + (up ? 'text-emerald-400' : 'text-rose-400')}>
            {up ? 'Long · call' : 'Short · put'} · {t.strategy}
          </p>
          <h2 className="text-2xl font-bold mt-1">
            {row.symbol}{' '}
            {row.price != null && <span className="text-gray-400 text-base font-mono">{money(row.price)}</span>}
          </h2>
          <p className="text-xs text-gray-400">
            {KIND_LABEL[t.kind]} · setup {et(t.createdAt)} ET
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className={'pill ' + STATUS_STYLE[t.status]}>{STATUS_TEXT[t.status]}</span>
          {stale && <span className="pill text-rose-300 border-rose-500/40">DATA STALE</span>}
          {t.resultR != null && (
            <span className={'text-xs font-mono ' + (t.resultR > 0 ? 'text-emerald-400' : t.resultR < 0 ? 'text-rose-400' : 'text-gray-400')}>
              {t.resultR > 0 ? '+' : ''}
              {t.resultR}R
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 bg-black/20 rounded-xl p-3">
        <div>
          <p className="label">{t.entryType === 'breakout' ? (up ? 'Entry · buy stop' : 'Entry · sell stop') : 'Entry · retest'}</p>
          <b className="text-lg font-mono">{money(t.entry)}</b>
        </div>
        <div>
          <p className="label">Stop</p>
          <b className="text-lg text-rose-400 font-mono">{money(t.stop)}</b>
        </div>
        <div>
          <p className="label">Target 1 · half</p>
          <b className="text-lg text-emerald-400 font-mono">{money(t.target1)}</b>
        </div>
        <div>
          <p className="label">Target 2 · exit</p>
          <b className="text-lg text-emerald-400 font-mono">{money(t.target2)}</b>
        </div>
        <div>
          <p className="label">Time exit</p>
          <b className="text-lg font-mono">{t.exitBy.replace(' ET', '')}</b>
        </div>
      </div>

      <div className="rounded-xl border border-tv-border p-3 text-sm">
        <b>{t.active ? 'Next step: ' : 'Outcome: '}</b>
        {t.active ? nextStep(t) : t.events[t.events.length - 1]?.note}
        {stale && <p className="text-rose-300 text-xs mt-1">Quotes are not fresh — do not act on this until the scan is current.</p>}
      </div>

      {t.active && !optionsOpen && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 text-sm">
          <p>
            <b>{sessionLabel} · stock setup.</b> Listed options don&apos;t trade until 9:30 AM ET, so this plan is on the{' '}
            {t.side === 'call' ? 'shares (buy)' : 'shares (sell / short)'} at a broker with extended or 24-hour stock trading. Use limit orders —
            spreads are wider outside regular hours.
          </p>
          <p className="text-xs text-gray-400 mt-1">If the levels still hold at the 9:30 open, the Calls / Puts scan will attach a contract that fits your budget.</p>
        </div>
      )}

      {t.active && optionsOpen && (
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-sm">
          {!entryAllowed ? (
            <p className="text-xs text-amber-300">No new entry — setup is stale, already advanced, or outside the entry zone. Existing position management only; do not chase.</p>
          ) : c ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="col-span-2 sm:col-span-1">
                <p className="label">Candidate · only at entry trigger</p>
                <b>
                  {money(c.strike)} {c.type} · {c.expiration}
                </b>
                <p className={'text-[11px] ' + (c.expiration === today ? 'text-amber-300' : 'text-gray-400')}>{expiryLabel(today, c.expiration)}{c.expiration === today ? ' · fast decay' : ''}</p>
              </div>
              <div>
                <p className="label">Cost for 1</p>
                <b className="text-lg text-emerald-300 font-mono">{money(c.ask! * 100)}</b>
              </div>
              <div>
                <p className="label">Bid / ask</p>
                <b className="font-mono">
                  {money(c.bid!)} / {money(c.ask!)}
                </b>
              </div>
              <div>
                <p className="label">Delta</p>
                <b className="font-mono">{c.delta?.toFixed(2)}</b>
              </div>
            </div>
          ) : cheapest != null ? (
            <p className="text-xs text-gray-300">
              No qualified {t.side} under {money(budget)} for this expiration filter. Lowest eligible cost is {money(cheapest)} (before fees).
            </p>
          ) : (
            <p className="text-xs text-gray-400">No qualified contract for this expiration filter and session. Stay with the underlying research; do not force a trade.</p>
          )}
        </div>
      )}

      {c && <OptionExitTargets key={c.symbol+t.id} c={c} spot={row.price} levels={{entry:t.entry,stop:t.stop,target1:t.target1,target2:t.target2,exitBy:t.exitBy}} confirmed={t.status==='ENTERED'}/>}
      {c && <ResearchPanel c={c} spot={row.price} target={t.target1}/>}
      <div>
        <p className="label mb-1">Timeline (ET)</p>
        <ol className="space-y-1 text-xs font-mono">
          {t.events.map((e) => (
            <li key={e.type + e.at} className="flex gap-3 min-w-0">
              <span className="text-gray-500 w-16 shrink-0">{et(e.at)}</span>
              <span className={e.type === 'STOP' || e.type === 'INVALIDATED' ? 'text-rose-400' : e.type === 'T1' || e.type === 'T2' ? 'text-emerald-400' : 'text-gray-200'}>
                {e.type}
              </span>
              <span className="text-gray-300">{money(e.price)}</span>
              <span className="text-gray-500 font-sans truncate min-w-0">{e.note}</span>
            </li>
          ))}
        </ol>
      </div>

      <details className="rounded-xl border border-tv-border p-3">
        <summary className="cursor-pointer font-semibold text-sm">
          Institutional footprint · volume {t.footprint.volumeX != null ? t.footprint.volumeX + '×' : '—'} · {t.footprint.priceVsVwapPct >= 0 ? '+' : ''}
          {t.footprint.priceVsVwapPct}% vs VWAP
        </summary>
        <div className="mt-3 space-y-3 text-xs text-gray-300">
          <ul className="list-disc pl-4 space-y-1">
            {t.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p className="text-gray-500">VWAP at setup {money(t.footprint.vwap)}. Volume is compared with earlier minutes of the same session — no block-trade or dark-pool data.</p>
          <TapeMetrics tape={row.tape} />
          {row.activity && <ActivityMetrics activity={row.activity} />}
        </div>
      </details>
      <p className="text-[11px] text-gray-500">
        *100-share standard contract, excluding fees. Levels are on the stock, not the option premium. Fills assume the level traded; real fills, gaps and spreads differ.
      </p>
    </article>
  );
}

export default function FocusedOptions({ side, power = false }: { side: Side; power?: boolean }) {
  const [budget, setBudgetRaw] = useState('25');
  const [expiryMode, setExpiryMode] = useState<ExpiryMode>('all');
  useEffect(() => setBudgetRaw(readBudget()), []);
  const setBudget = useCallback((v: string) => {
    setBudgetRaw(v);
    try {
      if (Number(v) > 0) window.localStorage.setItem(BUDGET_KEY, v);
    } catch {
      /* storage blocked */
    }
  }, []);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);
  const [now, setNow] = useState(0);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError('');
    try {
      setReport(await fetchReport(force));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan unavailable.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load, auto]);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const live = report?.status === 'LIVE';
  // RECAP inside a running session = the midnight–6 AM scanner pause, not a closed market.
  const paused = report?.status === 'RECAP' && report.session !== 'CLOSED';
  const refreshSec = report?.refreshSec ?? 30;
  const expired = live && !!report && now - Date.parse(report.asOf) > (refreshSec + 60) * 1000;
  // Freshness is re-checked as you look: a cached scan never shows a plan on a price older than the limit.
  const rowFresh = (r: ScanRow) =>
    r.fresh && (!report?.maxDataAgeSec || (!!r.quoteTime && now - Date.parse(r.quoteTime) <= report.maxDataAgeSec * 1000));
  const budgetN = Math.max(1, Number(budget) || 0);
  const quoteGate = { now: new Date(now || Date.now()), maxAgeSec: report?.session === 'REGULAR' ? 60 : 180 };
  const today = etWallClock(quoteGate.now).ymd;
  const filtered = (r: ScanRow, watch = false) => expiryCandidates((watch ? r.watchContracts?.[side] : r.contracts[side]) ?? [], expiryMode, quoteGate);
  const onBudget = (n: number) => setBudget(String(n));
  // Power Hour panel: power-window trades once 14:38 ET arrives; before that, the regular session's.
  const powerOpen = power && (!live || etMinuteNow() >= 878);
  const pick = (r: ScanRow) => (powerOpen && r.powerTrades.length ? r.powerTrades : r.trades);
  const all = (report?.rows ?? []).flatMap((r) => pick(r).filter((t) => t.side === side).map((t) => ({ row: r, t })));
  // Only live opportunities: waiting for entry first (you can still get in at
  // the planned price), then ones that fit the budget, then newest.
  const rank = (st: TradeStatus) => (st === 'SETUP' ? 0 : st === 'ENTERED' ? 1 : 2);
  const active = (expired || !live ? [] : all.filter(({ t }) => t.active)).sort(
    (a, b) =>
      rank(a.t.status) - rank(b.t.status) ||
      Number(!contractForBudget(filtered(a.row), budgetN, today)) - Number(!contractForBudget(filtered(b.row), budgetN, today)) ||
      Date.parse(b.t.createdAt) - Date.parse(a.t.createdAt),
  );
  const watch = (live && !expired ? report?.rows ?? [] : []).flatMap(r => {
    if (!rowFresh(r) || !r.optionsOpen || !r.watchContracts) return [];
    const c = contractForBudget(filtered(r, true), budgetN, today);
    return c ? [{ symbol: r.symbol, c, spot:r.price }] : [];
  });
  const flowExitMinute=power?920:report?.session==='REGULAR'?regularCloseMinutes(today)-10:565;
  const flowExitBy=String(Math.floor(flowExitMinute/60)).padStart(2,'0')+':'+String(flowExitMinute%60).padStart(2,'0')+' ET';
  const flowRows = (live && !expired ? report?.rows ?? [] : []).flatMap(r => {
    const f=r.smartFlow?.signal;
    if (!f || f.side!==side || !rowFresh(r) || r.price==null || now-Date.parse(f.observedAt)>90000 || now<Date.parse(f.observedAt)) return [];
    if (power && (report?.session!=='REGULAR' || etMinuteNow()<878 || etMinuteNow()>=920)) return [];
    const d=side==='call'?1:-1, risk=Math.abs(f.entry-f.stop);
    if (d*(r.price-f.stop)<=0 || d*(r.price-f.entry)>risk*.75) return [];
    const conflict=r.gex?.status==='CONFIRMED' && r.gex.side!==side;
    const aligned=r.gex?.status==='CONFIRMED' && r.gex.side===side;
    const structure=r.gr?.signals.some(g=>g.side===side && (g.stage==='READY'||g.stage==='CONFIRMED'));
    const c=!conflict && r.optionsOpen?contractForBudget(filtered(r,true),budgetN,today):null;
    return [{r,f,c,conflict,aligned,structure}];
  });
  const waiting = (report?.rows ?? []).filter((r) => !pick(r).some((t) => t.side === side && t.active));

  return (
    <section className="max-w-6xl min-w-0 w-full space-y-4">
      <header>
        <p className="label">
          {power ? 'Power Hour · entries 14:38, exit by 15:20 ET' : 'Signal desk · 23/5 — regular, pre-market, after-hours and overnight'}
          {report && report.status === 'LIVE' ? ` · now: ${report.sessionLabel} · data: ${report.source}` : ''}
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold mt-1">{power ? 'Power Hour · ' : ''}{side === 'call' ? 'Calls' : 'Puts'}</h1>
        <p className="text-sm text-gray-400 mt-1">
          Detailed source scanner. The Signal Desk applies additional structure, volume, contract and conditional premium gates.
        </p>
        <Link className="btn min-h-[44px] mt-3" href="/command-center">Signal Desk · stricter shortlist →</Link>
      </header>

      <div className="card flex flex-wrap items-end justify-between gap-3 min-w-0">
        <div>
          <p className="label">Max I&apos;ll pay for 1 contract</p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {BUDGET_CHIPS.map((n) => (
              <button
                key={n}
                onClick={() => onBudget(n)}
                className={
                  'px-3 min-h-[44px] rounded-full text-xs font-semibold border ' +
                  (budgetN === n ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'border-tv-border text-gray-300 hover:text-white')
                }
              >
                ${n}
              </button>
            ))}
            <span className="text-gray-500 text-sm ml-1">$</span>
            <input
              aria-label="Max premium for one contract"
              type="text"
              inputMode="decimal"
              className="input !w-20 min-h-[44px]"
              value={budget}
              onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ''))}
            />
          </div>
        </div>
        <div>
          <p className="label">Scan</p>
          <p className="font-semibold">{loading && !report ? 'Scanning…' : error ? 'Unavailable' : expired ? 'STALE' : live ? `LIVE · ${report!.sessionLabel}` : paused ? 'PAUSED' : report ? 'MARKET CLOSED' : 'Waiting'}</p>
          <p className="text-xs text-gray-400">
            {report ? `${et(report.asOf)} ET · ${active.length} active underlying setup${active.length === 1 ? '' : 's'} · ${report.rows.length} symbols` : '—'}
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto refresh
        </label>
        <button className="btn btn-primary min-h-[44px] grow sm:grow-0" disabled={loading} onClick={() => void load(true)}>
          {loading ? 'Scanning…' : 'Refresh scan'}
        </button>
      </div>

      <div className="card space-y-2">
        <p className="label">Expiration filter</p>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="Expiration filter">
          {EXPIRY_MODES.map(m => <button key={m.value} aria-pressed={expiryMode === m.value} onClick={() => setExpiryMode(m.value)} className={'px-2 py-2 min-h-[44px] rounded-lg border text-xs font-semibold ' + (expiryMode === m.value ? 'border-sky-500 text-sky-300 bg-sky-500/10' : 'border-tv-border text-gray-300')}>{m.label}</button>)}
        </div>
        <p className="text-xs text-gray-400">{expiryMode === '0dte' ? 'Confirmed 0DTE entries: 9:40 AM ET to 60 min before close; |delta| ≥ 0.25, volume ≥ 100, spread ≤ 15% and 3¢. Discovery is research only.' : expiryMode === '1dte' ? 'Exactly one calendar day until expiration. If tomorrow has no listed expiry, no candidate appears.' : expiryMode === 'next-session' ? 'Expiry on the next exchange trading date (Friday to Monday is normally 3 calendar DTE). No substitution if it is not listed.' : 'All fetched expirations; preference for later expirations and stricter gates for same-day contracts.'}</p>
        <p className="text-xs text-gray-400">Budget is the quoted ask × 100, before fees. For a one-contract trade, use a single exit; an option can lose its entire premium. Broker cutoffs can be earlier than exchange close.</p>
      </div>
      {error && <p role="alert" className="card text-rose-300">{error}</p>}
      {report?.status === 'RECAP' && (
        <div className="card">
          <h2 className="text-xl font-bold">{paused ? 'SCANNING PAUSED' : 'MARKET CLOSED'}</h2>
          <p className="text-sm text-gray-400 mt-1">{report.message}</p>
        </div>
      )}
      {report?.status === 'UNAVAILABLE' && <p className="card text-sm text-rose-300">{report.message}</p>}
      {report?.quarterlyExpiration && <div className="card text-sm text-amber-300">Quarterly expiration session: opening settlement and closing auction flows may distort volume. Volume alone is not direction; require a price trigger and fresh quotes.</div>}
      {power && live && report?.session === 'REGULAR' && !powerOpen && (
        <p className="text-xs text-gray-400">Power Hour entries start at 2:38 PM ET. Until then this panel shows the regular session&apos;s plans.</p>
      )}

      <section className="card space-y-2">
        <h2 className="font-bold">Smart Flow · early watch</h2>
        <p className="text-xs text-gray-400">Experimental closed-bar volume and price-response proxy; not verified large orders or confirmed entries. Wait for a retest; no automatic orders.</p>
        {!flowRows.length && <p className="text-sm text-gray-400">WAIT · no fresh qualifying flow setup.</p>}
        {flowRows.map(({r,f,c,conflict,aligned,structure})=><article key={r.symbol} className="border-t border-tv-border pt-3 space-y-2">
          <div className="flex flex-wrap justify-between gap-2"><b>{r.symbol} · {side.toUpperCase()} · {f.kind==='AGG'?'Continuation':'Possible reversal'}</b><span className="text-xs text-amber-300">{conflict?'WAIT · GEX conflict':'WATCH · retest required'}</span></div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">{[['Entry',f.entry],['Stop',f.stop],['T1',f.target1],['T2',f.target2]].map(([k,v])=><div key={String(k)}><p className="text-xs text-gray-400">{k}</p><b>{money(Number(v))}</b></div>)}</div>
          <p className="text-xs text-gray-400">{f.volumeX.toFixed(1)}× local median volume · {f.riskReward.toFixed(1)}R to T1 · {et(f.observedAt)} ET · {aligned?'GEX aligned':conflict?'GEX opposite':'GEX unconfirmed/unavailable'} · {structure?'Structure aligned':'Structure not confirmed'}</p>
          {aligned && r.gex?.target!=null && <p className="text-xs text-gray-300">GEX research level: {money(r.gex.target)} (not a guaranteed target).</p>}
          {c ? <p className="text-xs">Budget watch: {money(c.strike)} {c.type} · {c.expiration} · ask {money(c.ask!)} · not an entry recommendation</p>:<p className="text-xs text-gray-400">No qualified contract displayed; check session, budget, spread and GEX conflict.</p>}
          {c && <details><summary className="text-xs cursor-pointer text-sky-300 min-h-[44px] flex items-center">Estimated option premium targets</summary><OptionExitTargets key={c.symbol+f.observedAt} c={c} spot={r.price} levels={{entry:f.entry,stop:f.stop,target1:f.target1,target2:f.target2,exitBy:flowExitBy}} nowMs={now} confirmed={false}/></details>}
        </article>)}
      </section>
      <SmartFlowV4Panel rows={(report?.rows??[]).map(r=>({...r,fresh:rowFresh(r)}))} now={now} enabled={!!live&&!expired&&(!power||(report?.session==='REGULAR'&&etMinuteNow()>=878&&etMinuteNow()<920))} side={side}/>
      <h2 className="text-lg font-bold">Trade callouts · entry, stop &amp; exits</h2>
      {live && !expired && active.length === 0 && (
        <div className="card">
          <h2 className="text-xl font-bold">No confirmed {side} trade yet</h2>
          <p className="text-sm text-gray-400 mt-1">Signal engine checked {report?.rows.length ?? 0} symbols in this session; this does not mean there are no opportunities in the wider market. Provider refresh: {refreshSec >= 120 ? `${Math.round(refreshSec / 60)} minutes` : `${refreshSec} seconds`}. Open research tools below to view unconfirmed contracts.</p>
        </div>
      )}
      {expired && <div className="card text-sm text-amber-300">Scan is more than {refreshSec + 60} seconds old — refresh before acting.</div>}

      <div className="grid gap-4 lg:grid-cols-2">
        {active.map(({ row, t }) => (
          <TradeCard
            key={row.symbol + t.id}
            row={rowFresh(row) === row.fresh ? row : { ...row, fresh: false }}
            t={t}
            budget={budgetN}
            live={live}
            expiryMode={expiryMode}
            optionsOpen={report?.optionsOpen ?? true}
            sessionLabel={report?.sessionLabel ?? ''}
          />
        ))}
      </div>

      <section className="card space-y-3"><h2 className="font-bold">GEX · Where price could go</h2><p className="text-xs text-gray-400">Watch the trigger, nearest target and strongest untouched strike. These are underlying price levels, not option exit prices.</p>{live&&!expired&&report?.session==='REGULAR' ? <div className="grid gap-3 lg:grid-cols-2">{(report?.rows??[]).filter(r=>rowFresh(r)&&r.gex).sort((a,b)=>Number(b.gex?.status==='CONFIRMED')-Number(a.gex?.status==='CONFIRMED')).map(r=><GexCallout key={r.symbol} symbol={r.symbol} g={r.gex!}/>)}{!report?.rows.some(r=>rowFresh(r)&&r.gex)&&<p className="text-xs text-amber-300">No fresh GEX snapshot for the core ETF universe.</p>}</div>:<p className="text-xs text-gray-400">Waiting for fresh regular-session data; no overnight 0DTE signal.</p>}</section>
      <details className="card space-y-3"><summary className="cursor-pointer font-semibold min-h-[44px] flex items-center">More research &amp; contract discovery</summary><div className="space-y-4">      <DailyBattlePlan report={report} side={side} budget={budgetN} mode={expiryMode} nowMs={now} auto={auto}/>
      <GRMarketContext auto={auto}/>
      <GRStrategyPanel report={report} side={side} budget={budgetN} mode={expiryMode} nowMs={now} expired={expired} power={power}/>
      <OptionDiscovery side={side} budget={budgetN} mode={expiryMode} nowMs={now} auto={auto}/>
      {live && !expired && report?.rows.some(r=>r.optionsOpen) && <div className="card space-y-2"><h2 className="font-semibold">Before the move · affordable {side} watchlist</h2><p className="text-xs text-gray-400">Watch only, not an entry signal. Quotes must remain fresh; wait for a confirmed underlying setup.</p>{watch.length === 0 && <p className="text-xs text-amber-300">No fresh qualified entry contract in the sampled signal symbols.</p>}{watch.map(({symbol,c,spot}) => <div key={c.symbol} className="border-t border-tv-border pt-2"><div className="flex flex-wrap justify-between gap-2 text-xs font-mono"><span>{symbol} {money(c.strike)} {c.type} · {c.expiration} · {expiryLabel(today, c.expiration)}</span><span>{money(c.bid!)} / {money(c.ask!)} · {money(c.ask! * 100)} cost · Δ {c.delta?.toFixed(2)} · Vol {c.volume} · Spread {((c.ask! - c.bid!) / c.ask! * 100).toFixed(1)}%</span></div><ResearchPanel c={c} spot={spot}/></div>)}</div>}
      {live && !expired && report?.session === 'REGULAR' && <div className="card space-y-3"><h2 className="font-semibold">Expiration &amp; time-matched volume research</h2><p className="text-xs text-gray-400">Gross strike gamma uses reported open interest and provider Greeks; dealer positioning and direction are unknown. Coverage is of fetched chains, not the whole market. Historical volume requires at least three prior sessions from the same feed.</p>{(report?.rows??[]).filter(r=>rowFresh(r)&&['SPY','QQQ','IWM','XLF'].includes(r.symbol)).map(r=><div key={r.symbol} className="border-t border-tv-border pt-2 text-xs"><b>{r.symbol}</b> · {r.timeMatchedVolume?`${r.timeMatchedVolume.ratio.toFixed(2)}× time-matched volume (${r.timeMatchedVolume.priorSessions} sessions)`:'Time-matched volume unavailable'}{r.gammaResearch?.map(g=><div key={g.expiration} className="mt-1 text-gray-400">{g.expiration} · {Math.round(g.coverage*100)}% gamma coverage · {g.levels.length?g.levels.map(l=>`${money(l.strike)} (${(l.gross/1e6).toFixed(1)}M gross/1%)`).join(' · '):'No valid strike concentration'}</div>)}</div>)}</div>}
      {!power && (
        <>
          <MarketWatch side={side} />
          <section className="space-y-2">
            <h2 className="font-bold text-lg">Available options · {side === 'call' ? 'Calls' : 'Puts'}</h2>
            <p className="text-xs text-gray-400">Original chain viewer using Tradier and Yahoo fallback. These are research contracts, not approved entries.</p>
            <ChainViewer picks={['SPY', 'QQQ', 'NVDA', 'TSLA', 'AMD', 'AAPL', 'IWM', 'META']} initialSide={side} />
          </section>
        </>
      )}

</div></details>
      <details className="card text-sm">
        <summary className="cursor-pointer font-semibold">Strategy playbook</summary>
        <div className="space-y-2 mt-3 text-gray-300">
          <p>
            <b>Opening-range breakout</b> (regular session): a close {side === 'call' ? 'above' : 'below'} the first 15 minutes&apos; {side === 'call' ? 'high' : 'low'}. Entry on the retest of that level.
          </p>
          {side === 'put' ? (
            <p>
              <b>Institutional volume breakdown</b> (any session, overnight included): a minute with ≥ 2.5× median volume closing through the 15-minute low near its low. Entry on the retest.
            </p>
          ) : (
            <p>Volume breakouts on the call side are off: in testing they lost money in every period, so they are not shown.</p>
          )}
          <p>
            <b>Filters:</b> only with the 30-minute trend, and the stop is at least 2× the recent average 1-minute range so normal noise doesn&apos;t knock it out.
          </p>
          <p>
            <b>Exits:</b> half at 1R with the stop moved to breakeven; the rest at 2R; anything open is closed at the time exit. A setup that runs to 1R without an entry is marked missed — never chased.
          </p>
          <p className="text-xs text-gray-400">
            Why only these: on Oct 1–Dec 9 history (654 sessions) every other setup type lost money. These two averaged +0.05R to +0.08R per trade, assuming perfect fills — a small edge, not a promise. Option spreads and your fills will differ.
          </p>
        </div>
      </details>

      {waiting.length > 0 && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-semibold">Scan diagnostics · {waiting.length} without an active {side}</summary>
          <div className="mt-2 divide-y divide-tv-border">
            {waiting.map((r) => (
              <div className="py-2 flex gap-3" key={r.symbol}>
                <b>{r.symbol}</b>
                <span className="text-gray-400">{r.reason}</span>
              </div>
            ))}
          </div>
        </details>
      )}
      <Link className="btn" href="/options">
        Inspect full option chain
      </Link>
    </section>
  );
}

