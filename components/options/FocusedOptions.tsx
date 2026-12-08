'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import MarketWatch from '@/components/options/MarketWatch';
import ChainViewer from '@/components/options/ChainViewer';
import { ActivityMetrics, TapeMetrics } from '@/components/options/ActivityMetrics';
import type { PlannedTrade, TradeStatus } from '@/lib/tradePlan';
import type { ScanReport, ScanRow } from '@/app/api/options/callouts/route';
import type { TradierContract } from '@/lib/tradier';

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

function contractFor(row: ScanRow, side: Side, budget: number): TradierContract | null {
  return row.contracts[side].find((c) => c.ask != null && c.ask * 100 <= budget) ?? null;
}

function TradeCard({ row, t, budget, live }: { row: ScanRow; t: PlannedTrade; budget: number; live: boolean }) {
  const up = t.side === 'call';
  const c = t.active ? contractFor(row, t.side, budget) : null;
  const stale = live && t.active && !row.fresh;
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

      {t.active && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
          {c ? (
            <>
              <div>
                <p className="label">Contract</p>
                <b>
                  {money(c.strike)} {c.type} · {c.expiration}
                </b>
              </div>
              <div>
                <p className="label">Bid / ask</p>
                <b>
                  {money(c.bid!)} / {money(c.ask!)}
                </b>
              </div>
              <div>
                <p className="label">Max premium risk*</p>
                <b>{money(c.ask! * 100)}</b>
              </div>
              <div>
                <p className="label">Delta</p>
                <b>{c.delta?.toFixed(2)}</b>
              </div>
            </>
          ) : (
            <p className="col-span-full text-xs text-gray-400">
              {row.contracts[t.side].length
                ? `No liquid contract within your ${money(budget)} budget — cheapest ask is ${money(Math.min(...row.contracts[t.side].map((x) => x.ask!)) * 100)}. The stock levels above still apply.`
                : 'No liquid contract (delta 0.30–0.70, tight spread, volume and open interest) found. The stock levels above still apply.'}
            </p>
          )}
        </div>
      )}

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
  const [budget, setBudget] = useState('250');
  const [report, setReport] = useState<ScanReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);
  const [now, setNow] = useState(0);
  const [showClosed, setShowClosed] = useState(true);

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
  const expired = live && !!report && now - Date.parse(report.asOf) > 90_000;
  const budgetN = Math.max(1, Number(budget) || 0);
  // Power Hour panel: power-window trades once 14:38 ET arrives; before that, the regular session's.
  const powerOpen = power && (!live || etMinuteNow() >= 878);
  const pick = (r: ScanRow) => (powerOpen && r.powerTrades.length ? r.powerTrades : r.trades);
  const all = (report?.rows ?? []).flatMap((r) => pick(r).filter((t) => t.side === side).map((t) => ({ row: r, t })));
  const active = expired ? [] : all.filter(({ t }) => t.active);
  const closed = all.filter(({ t }) => !t.active).sort((a, b) => Date.parse(b.t.createdAt) - Date.parse(a.t.createdAt));
  const results = closed.filter(({ t }) => t.resultR != null);
  const wins = results.filter(({ t }) => (t.resultR ?? 0) > 0).length;
  const netR = results.reduce((s, { t }) => s + (t.resultR ?? 0), 0);
  const waiting = (report?.rows ?? []).filter((r) => !pick(r).some((t) => t.side === side && t.active));

  return (
    <section className="max-w-6xl space-y-4">
      <header>
        <p className="label">{power ? 'Power Hour · entries 14:38, exit by 15:20 ET' : 'Options signal desk · regular market session'}</p>
        <h1 className="text-3xl font-bold mt-1">{side === 'call' ? 'Calls' : 'Puts'}</h1>
        <p className="text-sm text-gray-400 mt-1">
          Finds setups as volume builds — before and with the big buyers and sellers — with entry, stop, two targets and a time exit.
        </p>
      </header>

      <div className="card flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label">One-contract premium budget ($)</p>
          <input aria-label="One-contract premium budget" type="number" className="input w-32 mt-1" min="1" max="100000" value={budget} onChange={(e) => setBudget(e.target.value)} />
        </div>
        <div>
          <p className="label">Scan</p>
          <p className="font-semibold">{loading && !report ? 'Scanning…' : error ? 'Unavailable' : expired ? 'STALE' : report?.status ?? 'Waiting'}</p>
          <p className="text-xs text-gray-400">
            {report ? `${et(report.asOf)} ET · ${active.length} active · ${closed.length} closed today` : '—'}
          </p>
        </div>
        <div>
          <p className="label">Today ({side}s)</p>
          <p className="font-semibold font-mono">
            {results.length ? `${wins}/${results.length} green · ${netR >= 0 ? '+' : ''}${netR.toFixed(1)}R` : '—'}
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto refresh 30s
        </label>
        <button className="btn btn-primary" disabled={loading} onClick={() => void load(true)}>
          {loading ? 'Scanning…' : 'Refresh scan'}
        </button>
      </div>

      {error && <p role="alert" className="card text-rose-300">{error}</p>}
      {report?.status === 'RECAP' && <p className="card text-sm text-amber-200 border-amber-500/30">{report.message}</p>}
      {report?.status === 'UNAVAILABLE' && <p className="card text-sm text-rose-300">{report.message}</p>}
      {power && live && !powerOpen && (
        <p className="text-xs text-gray-400">Power Hour entries start at 2:38 PM ET. Until then this panel shows the regular session&apos;s plans.</p>
      )}

      {live && !expired && active.length === 0 && (
        <div className="card">
          <h2 className="text-xl font-bold">NO ACTIVE {side === 'call' ? 'CALL' : 'PUT'} SETUP</h2>
          <p className="text-sm text-gray-400 mt-1">Nothing is waiting for entry or open right now. New setups appear as soon as a completed minute qualifies. Today&apos;s closed trades are below.</p>
        </div>
      )}
      {expired && <div className="card text-sm text-amber-300">Scan is more than 90 seconds old — refresh before acting.</div>}

      <div className="grid gap-4 lg:grid-cols-2">
        {active.map(({ row, t }) => (
          <TradeCard key={row.symbol + t.id} row={row} t={t} budget={budgetN} live={live} />
        ))}
      </div>

      {closed.length > 0 && (
        <section className="space-y-3">
          <button className="text-sm font-semibold text-gray-300" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? '▼' : '▶'} {report?.status === 'RECAP' ? `${report.sessionDate} session` : 'Earlier today'} · {closed.length} {side} plan{closed.length === 1 ? '' : 's'} with entries and exits
          </button>
          {showClosed && (
            <div className="grid gap-4 lg:grid-cols-2">
              {closed.map(({ row, t }) => (
                <TradeCard key={row.symbol + t.id} row={row} t={t} budget={budgetN} live={live} />
              ))}
            </div>
          )}
        </section>
      )}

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

      <details className="card text-sm">
        <summary className="cursor-pointer font-semibold">Strategy playbook</summary>
        <div className="space-y-2 mt-3 text-gray-300">
          <p>
            <b>Before institutions — quiet {side === 'call' ? 'accumulation' : 'distribution'}:</b> 10 minutes holding the {side === 'call' ? 'buy' : 'sell'} side of VWAP in a tight range while volume runs ≥ 1.3× the session median. Entry is a stop order just beyond the range, so you are in as the move starts.
          </p>
          <p>
            <b>With institutions — volume {side === 'call' ? 'breakout' : 'breakdown'}:</b> a minute with ≥ 2.5× median volume closing through the 15-minute {side === 'call' ? 'high' : 'low'} near its {side === 'call' ? 'high' : 'low'}. Entry on the retest.
          </p>
          <p>
            <b>Structure:</b> opening-range breakout, VWAP {side === 'call' ? 'reclaim' : 'rejection'}, liquidity sweep and reclaim — entry on the retest.
          </p>
          <p>
            <b>Exits:</b> stop at the setup&apos;s invalidation; half at 1R with the stop moved to breakeven; the rest at 2R; anything open is closed at the time exit. A setup that runs to 1R without an entry is marked missed — never chased.
          </p>
          <p className="text-xs text-gray-400">Rules are research, not win-rate estimates. Results above are rule-based paper outcomes from completed 1-minute bars, not broker fills.</p>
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
