'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Candidate, SwingReport } from '@/lib/overnightSwing/scan';
import type { ExitPlan, MonitorResult, RecordedPosition } from '@/lib/overnightSwing/monitor';

const BUDGETS = [10, 20, 30, 35, 40, 50, 75, 100];
const LS_BUDGET = 'tv.overnightSwing.budget';
const LS_POSITION = 'tv.overnightSwing.position';
const money = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `$${n.toFixed(2)}`);
const et = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' ET' : '—';
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage unavailable — keep in memory only */
  }
};

type StoredPosition = RecordedPosition & { contract: string; recordedAt: string; exitWindow: string };
type MonitorResponse = {
  generatedAt: string;
  session: { phase: string; phaseLabel: string; exitDate: string; exitWindow: string };
  providers: { provider: string; state: string; detail: string }[];
  position: { monitor: MonitorResult; exitPlan: ExitPlan } | null;
  disclosure: string;
  error?: string;
};

const stateColor = (s: string) =>
  s === 'Connected' ? 'text-emerald-300 border-emerald-500/30' : s === 'Delayed' || s === 'Stale' ? 'text-amber-300 border-amber-500/30' : 'text-rose-300 border-rose-500/30';

function Countdown({ seconds, startedAt }: { seconds: number; startedAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.round(seconds - (now - startedAt) / 1000);
  if (left <= 0) return <span className="text-rose-300">entry window closed</span>;
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  return <span className="font-mono">{h ? `${h}h ` : ''}{String(m).padStart(2, '0')}m {String(s).padStart(2, '0')}s</span>;
}

function Field({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="label">{k}</p>
      <p className={(mono ? 'font-mono ' : '') + 'text-sm break-words'}>{v}</p>
    </div>
  );
}

function CandidateCard({ c, onRecord }: { c: Candidate; onRecord: (c: Candidate) => void }) {
  const [copied, setCopied] = useState(false);
  const k = c.contract;
  const actionable = c.status === 'ACTIONABLE' && !!c.callout;
  const tone = c.status === 'ACTIONABLE' ? 'border-emerald-500/40' : c.status === 'WATCH' ? 'border-amber-500/30' : 'border-tv-border';
  const copy = async () => {
    if (!c.callout) return;
    try {
      await navigator.clipboard.writeText(c.callout);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <article className={'card space-y-3 min-w-0 border ' + tone}>
      <header className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-400">#{c.rank}</span>
        <h3 className="text-xl font-black">{c.symbol}</h3>
        <span className={'rounded-full px-2 py-0.5 text-xs font-bold ' + (c.direction === 'CALL' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300')}>{c.direction}</span>
        <span className={'rounded-full px-2 py-0.5 text-xs font-bold border ' + (c.status === 'ACTIONABLE' ? 'text-emerald-300 border-emerald-500/40' : c.status === 'WATCH' ? 'text-amber-300 border-amber-500/40' : 'text-gray-400 border-tv-border')}>{c.status}</span>
        <span className="ml-auto text-sm">
          Setup score <b className="font-mono">{c.score}</b>/100 · {c.band}
        </span>
      </header>
      <p className="text-[11px] text-gray-500">Score ranks setup quality against fixed rules — it is not a probability of profit.</p>

      {k ? (
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 space-y-3">
          <p className="font-bold">
            {c.symbol} {k.expiration} ${k.strike} {k.type.toUpperCase()} <span className="font-mono text-xs text-gray-400 break-all">{k.contract}</span>
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field k="Bid / Ask" v={`${money(k.bid)} / ${money(k.ask)}`} />
            <Field k="Midpoint" v={money(k.mid)} />
            {actionable&&<Field k="Recommended limit" v={<b className="text-emerald-300">{money(k.limit)}</b>} />}
            <Field k="Total cost (1)" v={`${money(k.costAtLimit)} (≤ ${money(k.costAtAsk)} at ask)`} />
            <Field k="Delta" v={k.delta.toFixed(2)} />
            <Field k="Theta / day" v={k.theta != null ? k.theta.toFixed(3) : 'n/a'} />
            <Field k="IV" v={k.iv ? `${(k.iv * 100).toFixed(1)}%` : 'n/a'} />
            <Field k="Volume / OI" v={`${k.volume} / ${k.openInterest}`} />
            <Field k="Quote time" v={et(k.askTime)} />
            <Field k="Quote age" v={`${k.quoteAgeSec}s`} />
            <Field k="DTE" v={k.dte} />
            <Field k="Max possible loss" v={<b className="text-rose-300">{money(c.maxLoss)}</b>} />
          </div>
          <p className="text-[11px] text-gray-400">Data source: {k.quoteSource}. Fees estimated at $0.05 per contract per side.</p>
          {k.notes.length > 0 && <p className="text-xs text-amber-300">{k.notes.join(' · ')}</p>}
        </div>
      ) : (
        <div className="rounded-xl border border-tv-border p-3 text-sm">
          <p className="font-bold text-amber-300">No contract</p>
          <p className="text-gray-300">{c.noContractReason}</p>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Field k="Underlying" v={`${money(c.underlying.price)} · ${et(c.underlying.quoteTime)}`} />
        {actionable&&<>
        <Field k="Entry level" v={money(c.underlying.entryLevel)} />
        <Field k="Invalidation" v={<span className="text-rose-300">{money(c.underlying.invalidation)}</span>} />
        <Field k="Target" v={c.underlying.target ? `${money(c.underlying.target)}` : '—'} />
        <Field k="Options cutoff" v={c.cutoff} />
        <Field k="Last entry" v={c.lastEntry} />
        <Field k="Exit window" v={c.exitWindow} mono={false} />
        </>}
        <Field k="Driver" v={`${c.driver.name} ${c.driver.changePct != null ? (c.driver.changePct >= 0 ? '+' : '') + c.driver.changePct + '%' : 'n/a'} · ${c.driver.alignment}`} mono={false} />
      </div>
      {actionable&&c.underlying.entryTrigger && <p className="text-sm"><b>When to enter:</b> {c.underlying.entryTrigger} Before {c.lastEntry}.</p>}
      {actionable?<p className="text-sm">
        <b>When and how to exit:</b> limit order near the bid during {c.exitWindow}. Exit at once if {c.symbol} trades {c.direction === 'CALL' ? 'below' : 'above'} {money(c.underlying.invalidation)}.
      </p>:<p className="text-sm text-amber-300">Research observation only. No entry or exit instruction; overnight strategy profitability has not been established.</p>}
      {actionable&&c.underlying.targetBasis && <p className="text-xs text-gray-400">Target basis: {c.underlying.targetBasis}</p>}

      <details className="rounded-xl border border-tv-border p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Why this setup · gates · scenarios</summary>
        <div className="mt-2 space-y-3">
          <div>
            <p className="label mb-1">Observed (measured)</p>
            <ul className="list-disc pl-5 space-y-0.5">{c.observed.map((o) => <li key={o}>{o}</li>)}</ul>
          </div>
          {c.inferred.length > 0 && (
            <div>
              <p className="label mb-1">Inferred (interpretation)</p>
              <ul className="list-disc pl-5 space-y-0.5 text-gray-300">{c.inferred.map((o) => <li key={o}>{o}</li>)}</ul>
            </div>
          )}
          {c.reasons.length > 0 && (
            <div>
              <p className="label mb-1">Context</p>
              <ul className="list-disc pl-5 space-y-0.5 text-gray-300">{c.reasons.map((o) => <li key={o}>{o}</li>)}</ul>
            </div>
          )}
          <div>
            <p className="label mb-1">Catalysts before the exit</p>
            {c.catalysts.length ? <ul className="list-disc pl-5 space-y-0.5 text-gray-300">{c.catalysts.map((o) => <li key={o}>{o}</li>)}</ul> : <p className="text-gray-400">No high-impact US event found before the exit window.</p>}
          </div>
          <div>
            <p className="label mb-1">Gates (override any score)</p>
            <ul className="space-y-0.5">
              {c.gates.map((g) => (
                <li key={g.name} className={g.pass ? 'text-emerald-300' : 'text-rose-300'}>
                  {g.pass ? '✓' : '✗'} {g.name}: <span className="text-gray-300">{g.detail}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-gray-400 font-mono">
            Structure {c.scoreBreakdown.structure}/25 · Momentum {c.scoreBreakdown.momentum}/20 · Liquidity {c.scoreBreakdown.liquidity}/20 · Drivers {c.scoreBreakdown.drivers}/15 · Greeks {c.scoreBreakdown.greeks}/10 · R:R {c.scoreBreakdown.rewardRisk}/10
          </p>
          {c.scenarios && (
            <div>
              <p className="label mb-1">Theoretical scenarios at the exit</p>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                {c.scenarios.map((s) => (
                  <div key={s.name} className="rounded-lg border border-tv-border p-2">
                    <p className="uppercase text-gray-400">{s.name === 'bull' ? 'Underlying up' : s.name === 'bear' ? 'Underlying down' : 'Unchanged'}</p>
                    <p>{s.underlyingMovePct >= 0 ? '+' : ''}{s.underlyingMovePct}% → {money(s.underlyingAt)}</p>
                    <p className={s.pnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{s.pnl >= 0 ? '+' : ''}{money(s.pnl)} ({s.pnlPct}%)</p>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-gray-500 mt-1">{c.scenarioNote}</p>
            </div>
          )}
        </div>
      </details>

      <div className="flex flex-wrap gap-2">
        {actionable&&<button className="btn btn-primary" onClick={() => void copy()}>
          {copied ? 'Copied ✓' : 'Copy Trade Callout'}
        </button>}
        {k && (
          <button className="btn" onClick={() => onRecord(c)}>
            Monitor an existing position
          </button>
        )}
      </div>
    </article>
  );
}

function PositionMonitor({ pos, onClear }: { pos: StoredPosition; onClear: () => void }) {
  const [data, setData] = useState<MonitorResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const q = new URLSearchParams({
      mode: 'monitor',
      symbols: pos.symbol,
      symbol: pos.symbol,
      side: pos.side,
      strike: String(pos.strike),
      expiration: pos.expiration,
      entryPrice: String(pos.entryPrice),
      entryUnderlying: String(pos.entryUnderlying),
      invalidation: String(pos.invalidation),
      ...(pos.target != null ? { target: String(pos.target) } : {}),
      ...(pos.iv != null ? { iv: String(pos.iv) } : {}),
      enteredAt: pos.recordedAt,
    });
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 30_000);
      const r = await fetch('/api/options/overnight-swing?' + q, { signal: ctl.signal, cache: 'no-store' });
      clearTimeout(t);
      const j = (await r.json()) as MonitorResponse;
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setData(j);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? (e.name === 'AbortError' ? 'Monitor timed out.' : e.message) : 'Monitor failed.');
    }
  }, [pos]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5 * 60_000);
    return () => clearInterval(t);
  }, [load]);
  const m = data?.position?.monitor;
  const x = data?.position?.exitPlan;
  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-bold">Your position · overnight monitor</h2>
        <button className="btn ml-auto" onClick={() => void load()}>Refresh</button>
        <button className="btn" onClick={onClear}>Remove</button>
      </div>
      <p className="text-sm font-mono break-all">
        {pos.symbol} {pos.expiration} ${pos.strike} {pos.side.toUpperCase()} · paid {money(pos.entryPrice)} · underlying at entry {money(pos.entryUnderlying)} · invalidation {money(pos.invalidation)}
      </p>
      {err && <p className="text-rose-300 text-sm">{err}</p>}
      {!data && !err && <p className="text-sm text-gray-400">Loading overnight prices…</p>}
      {m && x && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field k="Thesis" v={<b className={m.status === 'INTACT' ? 'text-emerald-300' : m.status === 'TARGET REACHED' ? 'text-sky-300' : 'text-rose-300'}>{m.status}</b>} />
            <Field k="Underlying now" v={`${money(m.underlying)} · ${et(m.underlyingTime)}`} />
            <Field k="Change since entry" v={m.changeFromEntryPct != null ? `${m.changeFromEntryPct}%` : '—'} />
            <Field k="Room to invalidation" v={m.distanceToInvalidationPct != null ? `${m.distanceToInvalidationPct}%` : '—'} />
          </div>
          {m.theoretical && (
            <p className="text-sm">
              Theoretical option value {money(m.theoretical.value)} ({m.theoretical.pnl >= 0 ? '+' : ''}{money(m.theoretical.pnl)}) — <span className="text-amber-300 text-xs">{m.theoretical.label}</span>
            </p>
          )}
          {m.notes.map((n) => <p key={n} className="text-xs text-amber-300">{n}</p>)}
          <div className="rounded-xl border border-tv-border p-3 text-sm space-y-2">
            <p className="font-bold">Next-day plan · {x.action}</p>
            <p>Exit window: {x.window}</p>
            <div>
              <p className="label">Exit now if</p>
              <ul className="list-disc pl-5">{x.exitNowIf.map((s) => <li key={s}>{s}</li>)}</ul>
            </div>
            <div>
              <p className="label">Hold only while</p>
              <ul className="list-disc pl-5">{x.holdOnlyIf.map((s) => <li key={s}>{s}</li>)}</ul>
            </div>
            <p className="text-xs text-gray-400">{x.risk}</p>
          </div>
          <p className="text-[11px] text-gray-500">
            {data.providers.map((p) => `${p.provider}: ${p.state} — ${p.detail}`).join(' · ')} · Updated {et(data.generatedAt)}. {data.disclosure}
          </p>
        </>
      )}
    </section>
  );
}

export default function OvernightSwing() {
  const [budget, setBudget] = useState(50);
  const [custom, setCustom] = useState('');
  const [report, setReport] = useState<(SwingReport & { cache?: { cached: boolean; ageSec: number } }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<StoredPosition | null>(null);

  useEffect(() => {
    const b = Number(read(LS_BUDGET));
    if (Number.isFinite(b) && b > 0) setBudget(b);
    const p = read(LS_POSITION);
    if (p) {
      try {
        setPosition(JSON.parse(p) as StoredPosition);
      } catch {
        write(LS_POSITION, null);
      }
    }
  }, []);

  const scan = useCallback(
    async (refresh: boolean, b = budget) => {
      setLoading(true);
      setError(null);
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 58_000);
      try {
        const r = await fetch(`/api/options/overnight-swing?budget=${b}${refresh ? '&refresh=1' : ''}`, { signal: ctl.signal, cache: 'no-store' });
        const j = await r.json();
        if (r.status === 429) throw new Error(j.error ?? 'Too many scans — wait a minute.');
        if (!j.schema || !j.status) throw new Error(j.error ?? `Scan failed (HTTP ${r.status}).`);
        setReport(j);
      } catch (e) {
        setError(e instanceof Error ? (e.name === 'AbortError' ? 'Scan timed out — no result shown rather than a partial one. Try again.' : e.message) : 'Scan failed.');
      } finally {
        clearTimeout(t);
        setLoading(false);
      }
    },
    [budget],
  );
  useEffect(() => {
    void scan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickBudget = (n: number) => {
    setBudget(n);
    write(LS_BUDGET, String(n));
  };

  const record = (c: Candidate) => {
    const k = c.contract!;
    const paid = Number(window.prompt(`Fill price per share you paid for ${c.symbol} ${k.expiration} $${k.strike} ${k.type}?`, k.limit.toFixed(2)));
    if (!Number.isFinite(paid) || paid <= 0) return;
    const pos: StoredPosition = {
      symbol: c.symbol,
      side: k.type,
      strike: k.strike,
      expiration: k.expiration,
      entryPrice: paid,
      entryUnderlying: c.underlying.price,
      invalidation: c.underlying.invalidation ?? c.underlying.price,
      target: c.underlying.target,
      iv: k.iv,
      contract: k.contract,
      recordedAt: new Date().toISOString(),
      exitWindow: c.exitWindow,
    };
    write(LS_POSITION, JSON.stringify(pos));
    setPosition(pos);
  };

  const s = report?.session;
  const stale = report ? Date.now() - Date.parse(report.generatedAt) > 3 * 60_000 : false;
  const bannerTone = useMemo(
    () =>
      report?.status === 'TRADE' ? 'border-emerald-500/40 bg-emerald-500/5' : report?.status === 'NO_TRADE' ? 'border-amber-500/40 bg-amber-500/5' : report?.status === 'UNAVAILABLE' ? 'border-rose-500/40 bg-rose-500/5' : 'border-tv-border',
    [report?.status],
  );

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-24 px-0">
      <header className="space-y-1">
        <p className="label">Overnight options swing</p>
        <h1 className="text-2xl font-black">Overnight Swing</h1>
        <p className="text-sm text-gray-400">
          Research and existing-position monitoring. New entry callouts are paused because the historical replay has not established an edge.
        </p>
      </header>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="label mr-1">Budget</span>
          {BUDGETS.map((b) => (
            <button key={b} onClick={() => pickBudget(b)} className={'rounded-full border px-3 py-1 text-sm ' + (budget === b ? 'border-tv-purple bg-tv-purple/15 text-tv-purple' : 'border-tv-border text-gray-300')}>
              ${b}
            </button>
          ))}
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number(custom);
              if (Number.isFinite(n) && n >= 1 && n <= 1000) pickBudget(Math.round(n * 100) / 100);
            }}
          >
            <input value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="decimal" placeholder="Custom $" aria-label="Custom budget" className="w-24 rounded-lg border border-tv-border bg-transparent px-2 py-1 text-sm" />
            <button className="btn text-xs" type="submit">Set</button>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary text-base px-5" disabled={loading} onClick={() => void scan(true)}>
            {loading ? 'Scanning live quotes…' : 'Scan Research'}
          </button>
          <span className="text-xs text-gray-400">Budget {money(budget)} · cost is checked at the ask plus fees.</span>
        </div>
      </section>

      {error && <p role="alert" className="card text-rose-300">{error}</p>}
      {!report && !error && <p className="card text-sm text-gray-400">{loading ? 'Loading the last scan…' : 'Press Find Overnight Trade to scan.'}</p>}

      {report && s && (
        <>
          <section className="grid gap-3 md:grid-cols-3">
            <div className="card space-y-1">
              <p className="label">Session (ET)</p>
              <p className="font-bold">{s.phaseLabel}</p>
              <p className="text-xs text-gray-400">
                Entry day {s.entryDate}{s.earlyClose ? ' · EARLY CLOSE' : ''} · options cutoffs {Math.floor(s.cutoffs.standard / 60) - 12}:{String(s.cutoffs.standard % 60).padStart(2, '0')} / {Math.floor(s.cutoffs.lateClose / 60) - 12}:{String(s.cutoffs.lateClose % 60).padStart(2, '0')} PM
              </p>
              <p className="text-sm">
                Entry recommendations: <span className="text-amber-300">paused — research only</span>
              </p>
              <p className="text-xs text-gray-400">Exit: {s.exitWindow.start}–{s.exitWindow.end} on {s.exitDate}</p>
              {s.recap && <p className="text-xs text-amber-300">Market not open — levels are from the {s.barsSession} session.</p>}
            </div>
            <div className="card space-y-1">
              <p className="label">Market read</p>
              <p className="font-bold">{report.bias.bias} · {report.bias.regime.replace('_', ' ')}</p>
              <div className="text-xs font-mono space-y-0.5">
                {report.bias.indices.map((i) => (
                  <p key={i.symbol}>
                    {i.symbol} {i.dayChangePct >= 0 ? '+' : ''}{i.dayChangePct}% · last hr {i.lastHourPct >= 0 ? '+' : ''}{i.lastHourPct}% · {i.regime.replace('_', ' ')}
                  </p>
                ))}
              </div>
              {report.bias.notes.map((n) => <p key={n} className="text-xs text-gray-400">{n}</p>)}
            </div>
            <div className="card space-y-1">
              <p className="label">Providers</p>
              {report.providers.map((p) => (
                <div key={p.provider + p.role} className="text-xs">
                  <span className={'inline-block rounded border px-1.5 mr-1 ' + stateColor(p.state)}>{p.state}</span>
                  <b>{p.provider}</b> <span className="text-gray-400">— {p.detail}</span>
                </div>
              ))}
              <p className="text-[11px] text-gray-500">Scan {et(report.generatedAt)}{report.cache?.cached ? ` (cached ${report.cache.ageSec}s)` : ''}</p>
            </div>
          </section>

          <section className={'card border ' + bannerTone}>
            <h2 className="text-xl font-black">{report.status === 'TRADE' ? 'OVERNIGHT TRADE FOUND' : report.status === 'NO_TRADE' ? 'NO TRADE' : report.status === 'RESEARCH' ? 'RESEARCH ONLY' : 'DATA UNAVAILABLE'}</h2>
            <p className="text-sm mt-1">{report.message}</p>
            {stale && <p className="text-sm text-amber-300 mt-1">This scan is more than 3 minutes old — press Find Overnight Trade before acting.</p>}
          </section>

          {report.candidates.length > 0 ? (
            <section className="space-y-3">
              <h2 className="font-bold text-lg">Top {report.candidates.length} candidate{report.candidates.length === 1 ? '' : 's'}</h2>
              <div className="grid gap-4 lg:grid-cols-1">
                {report.candidates.map((c) => <CandidateCard key={c.symbol + c.direction} c={c} onRecord={record} />)}
              </div>
            </section>
          ) : (
            report.status !== 'UNAVAILABLE' && (
              <p className="card text-sm text-gray-300">No symbol shows a clear directional setup into the close. Preserving capital is the plan.</p>
            )
          )}

          {report.rejections.length > 0 && (
            <details className="card text-sm">
              <summary className="cursor-pointer font-semibold">Why other symbols were rejected · {report.rejections.length}</summary>
              <div className="mt-2 divide-y divide-tv-border">
                {report.rejections.map((r) => (
                  <div key={r.symbol + (r.direction ?? '')} className="py-2 flex gap-3 min-w-0">
                    <b className="w-14 shrink-0">{r.symbol}</b>
                    <span className="text-gray-400 min-w-0 break-words">{r.direction ? `${r.direction}: ` : ''}{r.reason}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          <details className="card text-sm">
            <summary className="cursor-pointer font-semibold">Options hours eligibility (Robinhood, verified {report.eligibility.verified})</summary>
            <p className="text-xs text-gray-400 mt-2">{report.eligibility.source}</p>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6">
              {report.eligibility.symbols.map((e) => (
                <p key={e.symbol} className="py-1 border-b border-tv-border text-xs">
                  <b className="inline-block w-12">{e.symbol}</b> cutoff {e.cutoff}
                  {e.lateClose ? ' · late close' : ''}
                  {e.extendedHours ? ' · ext. hours' : ''} · <span className="text-gray-400">{e.entry.allowed ? 'eligible hours (research only)' : 'outside eligible hours'}</span>
                </p>
              ))}
            </div>
          </details>
        </>
      )}

      {position && (
        <PositionMonitor
          pos={position}
          onClear={() => {
            write(LS_POSITION, null);
            setPosition(null);
          }}
        />
      )}

      <details className="card text-sm">
        <summary className="cursor-pointer font-semibold">How it works and limits</summary>
        <div className="mt-2 space-y-2 text-gray-300">
          <p><b>3:00–3:30 PM:</b> market read (SPY/QQQ/IWM/DIA, breadth, VIX, futures, BTC). <b>3:30–3:45:</b> structure and momentum on every watchlist symbol. <b>3:45 PM until 3 min before each cutoff:</b> contracts chosen from live, timestamped quotes across 1–14 DTE (never expiring on or before the exit day).</p>
          <p><b>After 4:00 PM</b> only underlyings Robinhood flags for late-close options (until 4:15) can be entered. Early-close days shift every time by three hours.</p>
          <p><b>Overnight:</b> listed options do not trade. The monitor shows the underlying (Blue Ocean ATS via Tiingo) and a theoretical option value. <b>Replay only:</b> the historical model uses a 9:30–10:00 AM next-session exit window; this is not an instruction.</p>
          {report?.disclosures.map((d) => <p key={d} className="text-xs text-gray-400">{d}</p>)}
        </div>
      </details>
    </div>
  );
}
