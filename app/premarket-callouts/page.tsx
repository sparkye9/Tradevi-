'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CalloutCard, { EVENT_TONE, SESSION_LABEL, STATUS_LABEL, etTime, minsLabel, money } from '@/components/premarket/CalloutCard';
import { ALL_SESSIONS, DEFAULT_CONFIG, PREMARKET_OPTIONS_SOURCES, SESSION_WINDOWS, sanitizeConfig, type CalloutConfig } from '@/lib/premarket/config';
import type { Callout } from '@/lib/premarket/engine';
import { paperResult, paperStats, type PaperResult } from '@/lib/premarket/paper';
import type { MorningResult, OpeningLean, SymbolReadout } from '@/lib/premarket/run';
import type { IntlMarket } from '@/lib/premarket/context';
import type { ScreenedOption } from '@/lib/premarket/smallAccount';
import type { TapeSummary } from '@/lib/premarket/tape';

// TradeV Trade Callouts, two-engine version: quick scalps around the clock + hold into open.
// Paper / hypothetical only: nothing here is connected to a brokerage or places orders.

type Resp = MorningResult & {
  error?: string;
  dates: string[];
  history: { day: string; callouts: Callout[]; symbols: { symbol: string; lean: OpeningLean }[] }[];
  intl: IntlMarket[];
  sources: Record<string, string>;
  errors: string[];
  session: { label: string; session: string; todayEt: string; minutesEt: number };
  calloutSession: 'OVERNIGHT' | 'PREMARKET' | 'REGULAR' | 'AFTER_HOURS' | 'CLOSED';
  config: CalloutConfig;
};

const TABS = [
  ['overview', 'Market overview'],
  ['scalps', 'Quick scalp callouts'],
  ['hold', 'Hold into open'],
  ['institutional', 'Institutional activity'],
  ['bell', 'Opening bell predictions'],
  ['small', 'Small-account opportunities'],
  ['performance', 'Completed callouts & performance'],
  ['settings', 'Risk & scanner settings'],
] as const;
type Tab = (typeof TABS)[number][0];

const CFG_KEY = 'tradevi.premarket.cfg.v1';
const LOG_KEY = 'tradevi.premarket.log.v1';
const ALERT_KEY = 'tradevi.premarket.alerts.v1';

const pct = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}%`);
const tone = (b: string) => (b === 'bullish' || b === 'falling' || b === 'up' ? 'text-tv-green' : b === 'bearish' || b === 'rising' || b === 'down' ? 'text-tv-red' : 'text-gray-300');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const isLive = (c: Callout) => c.status === 'SETUP' || c.status === 'PREPARE' || c.status === 'ACTIVE';
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function Panel({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return <section className="rounded-xl border border-tv-border p-4 space-y-3"><h2 className="font-semibold">{title}</h2>{note && <p className="text-xs text-tv-muted">{note}</p>}{children}</section>;
}

export default function PremarketCalloutsEnginePage() {
  const [tab, setTab] = useState<Tab>('overview');
  const [cfg, setCfg] = useState<CalloutConfig>(DEFAULT_CONFIG);
  const [date, setDate] = useState<string>('');
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showEnded, setShowEnded] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const seen = useRef<Set<string>>(new Set());

  // Restore settings, tab and alert preference.
  useEffect(() => {
    try { const raw = localStorage.getItem(CFG_KEY); if (raw) setCfg(sanitizeConfig(JSON.parse(raw))); } catch { /* ignore */ }
    try { setAlerts(localStorage.getItem(ALERT_KEY) === '1'); } catch { /* ignore */ }
    const h = window.location.hash.slice(1) as Tab;
    if (TABS.some(([k]) => k === h)) setTab(h);
  }, []);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ history: '1', cfg: JSON.stringify(cfg) });
      if (date) q.set('date', date);
      const r = await fetch(`/api/premarket/engine?${q}`, { cache: 'no-store' });
      const j = await r.json() as Resp;
      if (!r.ok || j.error) throw new Error(j.error ?? `HTTP ${r.status}`);
      setData(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load callouts');
    } finally {
      setLoading(false);
    }
  }, [cfg, date]);
  useEffect(() => { void load(); }, [load]);
  // Live mode refreshes every minute while the page is open.
  useEffect(() => {
    if (data?.mode !== 'live') return;
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [data?.mode, load]);

  // Browser alerts for new PREPARE / ENTRY / EXIT events (page must stay open).
  useEffect(() => {
    if (!data || data.mode !== 'live') return;
    const fresh: string[] = [];
    for (const c of data.callouts) for (const e of c.events) {
      const key = `${c.id}#${e.time}#${e.kind}`;
      if (seen.current.has(key)) continue;
      seen.current.add(key);
      if (Date.now() / 1000 - e.time < 180 && ['PREPARE ENTRY', 'ENTRY TRIGGERED', 'TAKE PARTIAL PROFIT', 'EXIT REMAINING POSITION', 'STOPPED OUT', 'TARGET HIT', 'REDUCE'].includes(e.kind)) fresh.push(`${c.symbol} ${c.side.toUpperCase()} (${c.engine === 'scalp' ? 'scalp' : 'hold'}): ${e.kind} — ${e.note}`);
    }
    if (alerts && fresh.length && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      for (const f of fresh.slice(0, 3)) new Notification('Tradevi paper callout', { body: f });
    }
  }, [data, alerts]);

  // Keep a local log of finished callouts so performance builds up over time.
  const [log, setLog] = useState<Record<string, Callout>>({});
  useEffect(() => { try { setLog(JSON.parse(localStorage.getItem(LOG_KEY) ?? '{}')); } catch { /* ignore */ } }, []);
  useEffect(() => {
    if (!data) return;
    const all = [...data.callouts, ...data.history.flatMap((h) => h.callouts)].filter((c) => !isLive(c));
    if (!all.length) return;
    setLog((prev) => {
      const next = { ...prev };
      for (const c of all) next[c.id] = c;
      const keys = Object.keys(next).sort().slice(-1500);
      const trimmed = Object.fromEntries(keys.map((k) => [k, next[k]]));
      try { localStorage.setItem(LOG_KEY, JSON.stringify(trimmed)); } catch { /* storage full */ }
      return trimmed;
    });
  }, [data]);

  const staleBy = useMemo(() => Object.fromEntries((data?.symbols ?? []).map((s) => [s.symbol, s.stale])), [data]);
  const scalps = (data?.callouts ?? []).filter((c) => c.engine === 'scalp');
  const holds = (data?.callouts ?? []).filter((c) => c.engine === 'hold');
  const visible = (cs: Callout[]) => cs.filter((c) => showEnded || isLive(c) || c.filledAt != null || c.status === 'MISSED')
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.createdAt - a.createdAt);

  return <section className="space-y-5 max-w-6xl">
    <header className="space-y-2">
      <p className="text-xs font-bold tracking-[0.3em] text-tv-muted">TRADEV</p>
      <h1 className="text-2xl font-bold">Trade Callouts — around the clock</h1>
      <p className="text-gray-400">Quick scalps in every session — overnight (9 PM–4 AM), pre-market, regular hours and after-hours (to 8 PM ET) — plus small starter positions for the opening bell. Found before the move, not after it. Closed on weekends, exchange holidays and the 8–9 PM pause.</p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`rounded-full border px-3 py-1 font-semibold ${data?.mode === 'live' ? 'border-tv-green/50 text-tv-green' : 'border-tv-amber/50 text-tv-amber'}`}>
          {data ? (data.mode === 'live' ? `Live paper mode · ${data.liveSession ? SESSION_LABEL[data.liveSession] : ''} session` : `Replay of ${dayLabel(data.day)}`) : 'Loading…'}
        </span>
        <span className="rounded-full border border-tv-border px-3 py-1 text-tv-muted">Paper / hypothetical — no orders are placed</span>
        {data && <label className="flex items-center gap-1 text-tv-muted">Morning
          <select value={date || data.day} onChange={(e) => setDate(e.target.value === data.session.todayEt ? '' : e.target.value)} className="bg-transparent border border-tv-border rounded px-2 py-1">
            {[...data.dates].reverse().map((d) => <option key={d} value={d} className="bg-tv-bg">{dayLabel(d)}{d === data.session.todayEt ? ' (today)' : ''}</option>)}
          </select>
        </label>}
        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg border border-tv-border px-3 py-1 disabled:opacity-40">{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {data && <div className="flex flex-wrap gap-4 text-sm">
        <span>ES bias <b className={tone(data.overview.es.bias)}>{cap(data.overview.es.bias)}</b></span>
        <span>NQ bias <b className={tone(data.overview.nq.bias)}>{cap(data.overview.nq.bias)}</b></span>
        <span>VIX trend <b className={tone(data.overview.vix.trend)}>{cap(data.overview.vix.trend)}</b></span>
        <span className="text-tv-muted">{data.calloutSession === 'OVERNIGHT' ? 'Overnight session (9 PM–4 AM ET; venue and broker coverage varies)' : data.session.label}</span>
      </div>}
    </header>

    <nav className="flex flex-wrap gap-1.5" aria-label="Callout sections">
      {TABS.map(([k, label]) => <button key={k} type="button" onClick={() => pick(k)} aria-pressed={tab === k}
        className={`rounded-lg border px-3 py-1.5 text-sm ${tab === k ? 'border-tv-amber bg-white/5 text-white' : 'border-tv-border text-gray-400'}`}>{label}</button>)}
    </nav>

    {error && <p role="alert" className="text-tv-red">{error}</p>}
    {data && data.errors.length > 0 && <p className="text-xs text-tv-amber">Some data could not load: {data.errors.join(' · ')}</p>}
    {data?.mode === 'replay' && <p className="text-xs text-tv-amber">This is a replay of a past morning run minute by minute with only the bars available at each minute. Callouts below are what the bot would have said then — not live signals.</p>}

    {data && tab === 'overview' && <Overview d={data} />}
    {data && tab === 'scalps' && <CalloutList title="Quick scalp callouts" cs={visible(scalps)} total={scalps.length} staleBy={staleBy} showEnded={showEnded} setShowEnded={setShowEnded}
      note={`Liquidity sweep → displacement → limit order on the retrace, in every enabled session (${data.config.sessions.map((k) => SESSION_LABEL[k]).join(', ')}). Each scalp closes 5 minutes before its session ends; pre-market entries ${minsLabel(data.config.scalp.entryStart)}–${minsLabel(data.config.scalp.entryEnd)}. Sessions with data this day: ${data.sessionsWithData.map((k) => SESSION_LABEL[k]).join(', ') || 'none'}. Overnight bars come from Tradier only where it has them.`} />}
    {data && tab === 'hold' && <>
      <CalloutList title="Hold into open" cs={visible(holds)} total={holds.length} staleBy={staleBy} showEnded={showEnded} setShowEnded={setShowEnded}
        note={`15-minute trend + ES/NQ bias + pre-market VWAP → ${Math.round(data.config.hold.starterShare * 100)}% starter on a pullback. Separate engine: a losing scalp never becomes a hold.`} />
      <Panel title="Opening bell position management" note="Each held position is reassessed at these times (ET).">
        <table className="w-full text-sm"><tbody>{[
          ['9:00 AM', 'Reassess directional bias (ES/NQ). Bias against the trade → reduce.'],
          ['9:15 AM', 'Check momentum and liquidity (VWAP side, relative volume).'],
          ['9:25 AM', 'Issue hold, reduce or exit decision.'],
          ['9:30 AM', 'Monitor opening volatility; stop unchanged.'],
          ['9:35 AM', 'Evaluate the 9:30–9:35 opening range; break against the trade → exit.'],
          ['9:45 AM', 'Reassess targets; trail the stop once +1R has been seen.'],
          ['10:00 AM', 'Evaluate the remaining position; lost VWAP → exit, else trail.'],
          [minsLabel(data.config.hold.finalExit), 'Final time exit.'],
        ].map(([t, a]) => <tr key={t} className="border-t border-tv-border"><td className="py-1.5 pr-4 font-mono whitespace-nowrap">{t}</td><td className="py-1.5">{a}</td></tr>)}</tbody></table>
      </Panel>
    </>}
    {data && tab === 'institutional' && <Institutional d={data} />}
    {data && tab === 'bell' && <Bell d={data} />}
    {data && tab === 'small' && <Small d={data} cfg={cfg} setCfg={setCfg} />}
    {data && tab === 'performance' && <Performance d={data} cfg={cfg} log={log} clearLog={() => { localStorage.removeItem(LOG_KEY); setLog({}); }} />}
    {tab === 'settings' && <Settings cfg={cfg} setCfg={(c) => { setCfg(c); localStorage.setItem(CFG_KEY, JSON.stringify(c)); }} alerts={alerts} setAlerts={async (on) => {
      if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') await Notification.requestPermission();
      setAlerts(on); localStorage.setItem(ALERT_KEY, on ? '1' : '0');
    }} />}

    <div className="rounded-xl border border-red-500/40 p-4 text-sm space-y-1">
      <h2 className="font-semibold">Safeguards</h2>
      <p>Everything on this page is paper trading with illustrative fills. Data is free and can be delayed (futures ~10 min); a callout on stale data is flagged and should not be acted on. Paper-test with realistic spreads, slippage and execution limits before ever enabling live orders.</p>
      <p>A sell limit order does not guarantee an exit. Any future live system must verify actual fills and never assume it is flat because it sent a sell order.</p>
      <p className="text-xs text-tv-muted">Not financial advice. Volume, sweeps, large prints and order-flow estimates are indicators of possible institutional activity, not proof of institutional buying or selling.</p>
    </div>
  </section>;
}

// ─── Market overview ────────────────────────────────────────────────────────

function Overview({ d }: { d: Resp }) {
  const [news, setNews] = useState<{ headlines: { symbol: string; title: string; publisher: string; url: string; time: number }[]; events: { title: string; impact: string; at: string; forecast: string; previous: string; actual: string }[]; calendarError: string | null; caveat: string } | null>(null);
  useEffect(() => {
    fetch(`/api/premarket/news?symbols=${encodeURIComponent(d.symbols.map((s) => s.symbol).join(','))}`).then((r) => r.json()).then(setNews).catch(() => setNews(null));
  }, [d.symbols]);
  const feed = d.callouts.flatMap((c) => c.events.map((e) => ({ ...e, c }))).sort((a, b) => b.time - a.time).slice(0, 40);
  const active = d.callouts.filter(isLive);
  return <div className="grid gap-4 lg:grid-cols-2">
    <Panel title="Live callout feed" note={d.mode === 'live' ? 'Updates every minute while this page is open.' : 'Replay — every event as it would have appeared that morning.'}>
      {feed.length ? <ol className="space-y-2">{feed.map((e, i) => <li key={i} className="text-sm border-t border-tv-border pt-2">
        <div className="flex gap-2 items-baseline"><span className="font-mono text-xs text-tv-muted">{etTime(e.time)}</span><span className={`font-semibold text-xs ${EVENT_TONE[e.kind] ?? ''}`}>{e.kind}</span><span className="text-xs">{e.c.symbol} {e.c.side} · {e.c.engine === 'scalp' ? 'scalp' : 'hold'}</span></div>
        <p className="text-xs text-gray-400">{e.note}</p>
      </li>)}</ol> : <p className="text-sm text-tv-muted">No callouts yet. Scalps scan overnight from 9 PM, pre-market from 4 AM, regular hours and after-hours to 8 PM ET on trading days.</p>}
    </Panel>
    <div className="space-y-4">
      <Panel title="Right now">
        <p className="text-sm">{active.length} open callout{active.length === 1 ? '' : 's'} · {d.callouts.filter((c) => c.filledAt).length} filled today · {d.callouts.filter((c) => c.status === 'MISSED').length} missed (not chased)</p>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-tv-muted text-xs"><th className="font-normal">Futures / VIX</th><th className="font-normal">Last</th><th className="font-normal">vs 4 PM</th><th className="font-normal">Read</th></tr></thead>
          <tbody>
            {[d.overview.es, d.overview.nq].map((f) => <tr key={f.symbol} className="border-t border-tv-border"><td className="py-1">{f.symbol}</td><td>{f.last?.toFixed(2) ?? '—'}</td><td>{pct(f.changePct)}</td><td className={tone(f.bias)}>{cap(f.bias)}</td></tr>)}
            <tr className="border-t border-tv-border"><td className="py-1">VIX</td><td>{d.overview.vix.last?.toFixed(2) ?? '—'}</td><td>{d.overview.vix.vsClose != null ? `${d.overview.vix.vsClose >= 0 ? '+' : ''}${d.overview.vix.vsClose.toFixed(2)}` : '—'}</td><td className={tone(d.overview.vix.trend)}>{cap(d.overview.vix.trend)}</td></tr>
          </tbody>
        </table>
        <p className="text-[11px] text-tv-muted">Futures and VIX from Yahoo (CME data delayed ~10 min). Bias = change since the 4 PM close and position vs the 5-minute EMA(20).</p>
      </Panel>
      <Panel title="Overnight international markets" note="Latest daily close vs the session before.">
        <table className="w-full text-sm"><tbody>{d.intl.map((m) => <tr key={m.symbol} className="border-t border-tv-border"><td className="py-1">{m.name}</td><td className={m.changePct == null ? '' : m.changePct >= 0 ? 'text-tv-green' : 'text-tv-red'}>{pct(m.changePct)}</td><td className="text-xs text-tv-muted">{m.date ?? 'unavailable'}</td></tr>)}</tbody></table>
      </Panel>
      <Panel title="News & economic events" note={news?.caveat}>
        {news?.events?.length ? <ul className="text-sm space-y-1">{news.events.map((e, i) => <li key={i}><span className="font-mono text-xs">{new Date(e.at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })}</span> <b className={e.impact === 'High' ? 'text-tv-red' : ''}>{e.title}</b> <span className="text-xs text-tv-muted">({e.impact}{e.forecast ? `, forecast ${e.forecast}` : ''}{e.actual ? `, actual ${e.actual}` : ''})</span></li>)}</ul> : <p className="text-sm text-tv-muted">{news?.calendarError ?? 'No US economic events today.'}</p>}
        {news?.headlines?.length ? <ul className="text-sm space-y-1.5">{news.headlines.slice(0, 12).map((h) => <li key={h.url}><span className="text-xs font-semibold">{h.symbol}</span> <a href={h.url} target="_blank" rel="noreferrer" className="underline">{h.title}</a> <span className="text-xs text-tv-muted">{h.publisher} · {h.time ? new Date(h.time * 1000).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</span></li>)}</ul> : null}
      </Panel>
      <Panel title="Data freshness">
        <table className="w-full text-xs"><tbody>{d.symbols.map((s) => <tr key={s.symbol} className="border-t border-tv-border"><td className="py-1 font-semibold">{s.symbol}</td><td>{s.source}</td><td>{s.lastTime ? etTime(s.lastTime) : '—'}</td><td className={s.stale ? 'text-tv-red' : 'text-tv-muted'}>{s.stale ? `stale (${s.ageMin?.toFixed(0)} min)` : d.mode === 'live' ? 'fresh' : 'replay'}</td></tr>)}</tbody></table>
      </Panel>
    </div>
  </div>;
}

function CalloutList({ title, cs, total, staleBy, showEnded, setShowEnded, note }: { title: string; cs: Callout[]; total: number; staleBy: Record<string, boolean>; showEnded: boolean; setShowEnded: (b: boolean) => void; note: string }) {
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="font-semibold">{title}</h2><p className="text-xs text-tv-muted">{note}</p></div>
      <label className="text-xs text-tv-muted flex items-center gap-1"><input type="checkbox" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} /> Show expired and invalidated setups ({total} total)</label>
    </div>
    {cs.length ? <div className="grid gap-3 md:grid-cols-2">{cs.map((c) => <CalloutCard key={c.id} c={c} stale={staleBy[c.symbol]} />)}</div>
      : <p className="text-sm text-tv-muted">No callouts to show{showEnded ? '' : ' (tick the box to include expired setups)'}.</p>}
  </div>;
}

// ─── Institutional activity ─────────────────────────────────────────────────

function Institutional({ d }: { d: Resp }) {
  const [tape, setTape] = useState<Record<string, (TapeSummary & { available: boolean; error?: string; caveat?: string }) | 'loading'>>({});
  const loadTape = async (symbol: string) => {
    setTape((t) => ({ ...t, [symbol]: 'loading' }));
    try { const j = await (await fetch(`/api/premarket/tape?symbol=${symbol}&date=${d.day}`)).json(); setTape((t) => ({ ...t, [symbol]: { available: false, ...j } })); }
    catch { setTape((t) => ({ ...t, [symbol]: { available: false, error: 'Request failed' } as never })); }
  };
  return <div className="space-y-3">
    <p className="text-xs text-tv-muted">Indicators of possible institutional activity, not proof of it. Bars from 4:00 AM ET. Relative volume compares cumulative volume with the same minute on prior sessions. Order flow from your options bot can still be imported on <a href="/premarket" className="underline">Premarket Intelligence</a>.</p>
    <div className="grid gap-3 md:grid-cols-2">{d.symbols.map((s) => <SymbolActivity key={s.symbol} s={s} tape={tape[s.symbol]} onTape={() => void loadTape(s.symbol)} />)}</div>
  </div>;
}

function SymbolActivity({ s, tape, onTape }: { s: SymbolReadout; tape: (TapeSummary & { available: boolean; error?: string; caveat?: string }) | 'loading' | undefined; onTape: () => void }) {
  const kv: [string, string][] = [
    ['Last', money(s.last)], ['Gap vs prior close', pct(s.gapPct)],
    ['Relative volume', s.rvol != null ? `${s.rvol.toFixed(2)}× (${s.baselineDays} days)` : '—'], ['Pre-market VWAP', money(s.levels.vwap)],
    ['Pre-market high / low', `${money(s.levels.pmHigh)} / ${money(s.levels.pmLow)}`], ['After-hours high / low', `${money(s.levels.postHigh)} / ${money(s.levels.postLow)}`],
    ['Prior-day high / low', `${money(s.levels.priorHigh)} / ${money(s.levels.priorLow)}`], ['15-min structure', cap(s.trend15)],
    ['Stretch from VWAP', s.extensionAtr != null ? `${s.extensionAtr.toFixed(1)} ATR` : '—'], ['Volume pattern (30 bars)', s.pattern === 'unknown' ? '—' : `${cap(s.pattern)}${s.upVolumeShare != null ? ` (${Math.round(s.upVolumeShare * 100)}% up-volume)` : ''}`],
    ['Correlation with ES (5m)', s.corrEs != null ? s.corrEs.toFixed(2) : '—'],
  ];
  return <article className="rounded-xl border border-tv-border p-4 space-y-2">
    <h3 className="font-bold text-lg">{s.symbol} {s.stale && <span className="text-xs text-tv-red">stale</span>}</h3>
    <dl className="grid grid-cols-2 gap-2 text-sm">{kv.map(([k, v]) => <div key={k}><dt className="text-[11px] text-tv-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
    <details><summary className="text-xs cursor-pointer text-tv-muted">Sweeps, BOS/CHOCH, FVGs, VWAP and volume events ({s.activity.length})</summary>
      <ol className="mt-2 space-y-1 max-h-64 overflow-y-auto">{[...s.activity].reverse().map((a, i) => <li key={i} className="text-xs"><span className="font-mono text-tv-muted">{etTime(a.time)}</span> <span className={a.dir === 'bull' ? 'text-tv-green' : a.dir === 'bear' ? 'text-tv-red' : 'text-tv-amber'}>{a.kind}</span> {a.text}</li>)}</ol>
    </details>
    <div className="text-xs space-y-1">
      {tape === undefined && <button type="button" onClick={onTape} className="rounded border border-tv-border px-2 py-1">Load tape: large prints &amp; buy/sell imbalance</button>}
      {tape === 'loading' && <p className="text-tv-muted">Loading trade prints…</p>}
      {tape && tape !== 'loading' && (tape.available ? <>
        <p>Approx. imbalance <b className={(tape.imbalance ?? 0) >= 0 ? 'text-tv-green' : 'text-tv-red'}>{tape.imbalance != null ? `${Math.round(tape.imbalance * 100)}%` : '—'}</b> (last 15 min {tape.recentImbalance != null ? `${Math.round(tape.recentImbalance * 100)}%` : '—'}) · {tape.prints.toLocaleString()} prints · large prints {tape.largeShare != null ? `${(tape.largeShare * 100).toFixed(1)}%` : '—'} of volume</p>
        {tape.largePrints.length > 0 && <ul>{tape.largePrints.slice(0, 5).map((p, i) => <li key={i} className="font-mono">{etTime(p.time)} {p.size.toLocaleString()} @ {money(p.price)} (${(p.notional / 1000).toFixed(0)}k, {p.side}, {p.multiple.toFixed(0)}× median)</li>)}</ul>}
        <p className="text-tv-muted">{tape.method} {tape.caveat}</p>
      </> : <p className="text-tv-muted">Tape unavailable: {tape.error}</p>)}
    </div>
  </article>;
}

// ─── Opening bell predictions ───────────────────────────────────────────────

function Bell({ d }: { d: Resp }) {
  const all = [{ day: d.day, symbols: d.symbols.map((s) => ({ symbol: s.symbol, lean: s.lean })) }, ...d.history];
  const scored = all.flatMap((h) => h.symbols.map((s) => s.lean)).filter((l) => l.lean !== 'no edge' && l.actualPct != null);
  const right = scored.filter((l) => (l.lean === 'up') === ((l.actualPct ?? 0) > 0)).length;
  return <div className="space-y-3">
    <p className="text-xs text-tv-muted">A lean for 9:30–10:00 AM scored from what is known at 9:25 (or now): ES/NQ bias, VWAP side, 15-minute structure, prior-day levels and exhaustion. A lean is not a forecast. {scored.length > 0 && <b className="text-gray-300">Across the {all.length} mornings shown, leans pointed the right way {right} of {scored.length} times.</b>}</p>
    <div className="grid gap-3 md:grid-cols-2">{d.symbols.map((s) => <article key={s.symbol} className="rounded-xl border border-tv-border p-4 space-y-2">
      <div className="flex justify-between"><h3 className="font-bold">{s.symbol}</h3><span className={`font-semibold ${tone(s.lean.lean)}`}>Lean: {s.lean.lean === 'no edge' ? 'No edge' : cap(s.lean.lean)} ({s.lean.score >= 0 ? '+' : ''}{s.lean.score})</span></div>
      <ul className="text-sm list-disc pl-5">{s.lean.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <p className="text-xs text-tv-muted">Based on bars to {s.lean.asOfMins != null ? minsLabel(s.lean.asOfMins) : '—'}.{s.lean.actualPct != null && <> What happened 9:30→10:00: <b className={s.lean.actualPct >= 0 ? 'text-tv-green' : 'text-tv-red'}>{pct(s.lean.actualPct)}</b>.</>}</p>
    </article>)}</div>
  </div>;
}

// ─── Small account ──────────────────────────────────────────────────────────

interface OptResp { error?: string; shares: { shares: number; costUsd: number; riskUsd: number; note: string } | null; options: ScreenedOption[]; passed?: number; rejected?: number; quoteNote?: string }

function Small({ d, cfg, setCfg }: { d: Resp; cfg: CalloutConfig; setCfg: (c: CalloutConfig) => void }) {
  const s = cfg.small;
  const set = (k: keyof typeof s, v: number) => { const c = sanitizeConfig({ ...cfg, small: { ...s, [k]: v } }); setCfg(c); localStorage.setItem(CFG_KEY, JSON.stringify(c)); };
  const candidates = d.callouts.filter((c) => c.entry != null && (isLive(c) || c.filledAt != null)).sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.createdAt - a.createdAt).slice(0, 8);
  const [opts, setOpts] = useState<Record<string, OptResp | 'loading'>>({});
  const [showRejected, setShowRejected] = useState(false);
  const loadOpts = async (c: Callout) => {
    setOpts((o) => ({ ...o, [c.id]: 'loading' }));
    const q = new URLSearchParams({ symbol: c.symbol, side: c.side, price: String(c.entry), stop: String(c.initialStop ?? ''), cfg: JSON.stringify(cfg) });
    try { const j = await (await fetch(`/api/premarket/options?${q}`)).json() as OptResp; setOpts((o) => ({ ...o, [c.id]: j })); }
    catch { setOpts((o) => ({ ...o, [c.id]: { error: 'Request failed', shares: null, options: [] } })); }
  };
  const num = (label: string, k: keyof typeof s, step = 1) => <label className="text-xs text-tv-muted flex flex-col gap-1">{label}<input type="number" step={step} value={s[k]} onChange={(e) => set(k, Number(e.target.value))} className="bg-transparent border border-tv-border rounded px-2 py-1 w-28 text-sm text-white" /></label>;
  return <div className="space-y-4">
    <Panel title="Small-account filter" note="Rejects unaffordable contracts, wide spreads, illiquid contracts and far-OTM options picked only because they are cheap.">
      <div className="flex flex-wrap gap-3">
        {num('Account balance ($)', 'balance')}{num('Max risk per trade ($)', 'maxRiskUsd')}{num('Fee per contract ($)', 'feePerContract', 0.01)}
        {num('Max spread (% of mid)', 'maxSpreadPct', 0.01)}{num('Min open interest', 'minOpenInterest')}{num('Min volume', 'minVolume')}{num('Min |delta|', 'minAbsDelta', 0.01)}{num('Max days to expiry', 'maxDte')}
      </div>
      <p className="text-xs text-tv-muted">Pre-market options: Cboe and NYSE American run a 7:30–9:25 AM ET session for a short list of stocks and ETFs (e.g. SPY, QQQ, IWM, AAPL, NVDA, TSLA). Contracts tagged &quot;pre-market&quot; are on that list; your broker&apos;s own extended-hours list decides. Everything else can only be prepared for the 9:30 open. Shares trade pre-market with extended-hours limit orders. Sources: {PREMARKET_OPTIONS_SOURCES.map((x, i) => <span key={x.url}>{i ? ', ' : ''}<a href={x.url} target="_blank" rel="noreferrer" className="underline">{x.label}</a></span>)}.</p>
      <label className="text-xs text-tv-muted flex items-center gap-1"><input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected(e.target.checked)} /> Show rejected contracts with reasons</label>
    </Panel>
    {!candidates.length && <p className="text-sm text-tv-muted">No open or filled callouts on this morning to size.</p>}
    {candidates.map((c) => {
      const o = opts[c.id];
      return <article key={c.id} className="rounded-xl border border-tv-border p-4 space-y-2">
        <div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold">{c.symbol} {c.side.toUpperCase()} · {c.engine === 'scalp' ? 'scalp' : 'hold into open'} <span className="text-xs text-tv-muted">{STATUS_LABEL[c.status].text}</span></h3>
          {o === undefined && <button type="button" onClick={() => void loadOpts(c)} className="rounded border border-tv-border px-2 py-1 text-xs">Check {c.side === 'long' ? 'calls' : 'puts'} &amp; shares</button>}</div>
        <p className="text-xs text-tv-muted">Entry {money(c.entry)} · stop {money(c.initialStop)} · target {money(c.targets[c.targets.length - 1])}</p>
        {o === 'loading' && <p className="text-xs text-tv-muted">Loading chain…</p>}
        {o && o !== 'loading' && <>
          {o.shares && <p className="text-sm">Shares: <b>{o.shares.shares}</b>{o.shares.shares > 0 && <> (cost {money(o.shares.costUsd)}, risk {money(o.shares.riskUsd)}) — can trade pre-market with an extended-hours limit order</>}. <span className="text-xs text-tv-muted">{o.shares.note}</span></p>}
          {o.error && <p className="text-xs text-tv-amber">{o.error}</p>}
          {o.options.length > 0 && <>
            <p className="text-xs text-tv-muted">{o.passed} pass · {o.rejected} rejected. {o.quoteNote}</p>
            <table className="w-full text-xs"><thead><tr className="text-left text-tv-muted"><th className="font-normal">Contract</th><th className="font-normal">Bid/Ask</th><th className="font-normal">Cost</th><th className="font-normal">Δ</th><th className="font-normal">OI / Vol</th><th className="font-normal">When</th><th className="font-normal">Verdict</th></tr></thead>
              <tbody>{o.options.filter((x) => showRejected || x.ok).slice(0, 15).map((x) => <tr key={x.symbol} className="border-t border-tv-border align-top">
                <td className="py-1">${x.strike} {x.type} {x.expiration.slice(5)}</td><td>{x.bid.toFixed(2)}/{x.ask.toFixed(2)}</td><td>{money(x.costUsd)}</td><td>{x.delta?.toFixed(2) ?? '—'}</td><td>{x.openInterest}/{x.volume}</td>
                <td className={x.tradable.startsWith('pre') ? 'text-tv-green' : 'text-tv-muted'}>{x.tradable}</td>
                <td className={x.ok ? 'text-tv-green' : 'text-tv-red'}>{x.ok ? 'OK' : x.reasons.join('; ')}</td></tr>)}</tbody></table>
            {!showRejected && o.passed === 0 && <p className="text-xs text-tv-amber">Nothing passes your filters — that is the filter doing its job. Tick &quot;show rejected&quot; to see why.</p>}
          </>}
        </>}
      </article>;
    })}
  </div>;
}

// ─── Performance ────────────────────────────────────────────────────────────

function Performance({ d, cfg, log, clearLog }: { d: Resp; cfg: CalloutConfig; log: Record<string, Callout>; clearLog: () => void }) {
  const [server, setServer] = useState<{ rows: { callout: Callout }[]; error: string | null } | null>(null);
  useEffect(() => { fetch('/api/premarket/record?list=1').then((r) => r.json()).then(setServer).catch(() => setServer(null)); }, []);
  const merged = useMemo(() => {
    const m = new Map<string, Callout>();
    for (const r of server?.rows ?? []) m.set(r.callout.id, r.callout);
    for (const c of Object.values(log)) m.set(c.id, c);
    for (const c of [...d.callouts, ...d.history.flatMap((h) => h.callouts)]) if (!isLive(c)) m.set(c.id, c);
    return Array.from(m.values()).filter((c) => c.preparedAt != null);
  }, [server, log, d]);
  const rows: PaperResult[] = merged.map((c) => paperResult(c, cfg.risk)).sort((a, b) => (a.day < b.day ? 1 : -1));
  const st = paperStats(rows);
  const days = new Set(rows.map((r) => r.day)).size;
  const tile = (k: string, v: string, t?: string) => <div className="rounded-lg border border-tv-border p-3"><p className="text-[11px] text-tv-muted">{k}</p><p className={`text-lg font-bold ${t ?? ''}`}>{v}</p></div>;
  return <div className="space-y-4">
    <p className="text-xs text-tv-muted">Paper results for every callout that reached &quot;prepare entry&quot; over {days} morning{days === 1 ? '' : 's'}: replays of the mornings still in the free data, callouts saved in this browser{server?.rows?.length ? `, and ${server.rows.length} from the daily server record` : ''}. Fills: limit entries only when price trades through, plus half the assumed spread; stops and time exits also pay {money(cfg.risk.slippagePerShare)}/share slippage. Size from {money(cfg.risk.accountBalance, 0)} × {cfg.risk.riskPct}% risk.</p>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {tile('Win rate', st.winRate != null ? `${Math.round(st.winRate * 100)}% (${st.wins}/${st.closed})` : '—')}
      {tile('Net result', `${st.netR >= 0 ? '+' : ''}${st.netR.toFixed(1)}R`, st.netR >= 0 ? 'text-tv-green' : 'text-tv-red')}
      {tile('Net P/L (sized)', money(st.netUsd), st.netUsd >= 0 ? 'text-tv-green' : 'text-tv-red')}
      {tile('Actual vs expected entry', st.avgEntrySlip != null ? `${money(st.avgEntrySlip, 3)} worse` : '—')}
      {tile('Avg max favorable excursion', st.avgMfeR != null ? `${st.avgMfeR.toFixed(2)}R` : '—')}
      {tile('Missed (not chased)', String(st.missed))}
      {tile('False signals', String(st.falseSignals), 'text-tv-red')}
      {tile('Called early enough', st.earlyRate != null ? `${Math.round(st.earlyRate * 100)}%` : '—')}
    </div>
    <p className="text-xs text-tv-muted">Scalps: {st.byEngine.scalp.wins}/{st.byEngine.scalp.closed} wins, {st.byEngine.scalp.netR.toFixed(1)}R · Hold into open: {st.byEngine.hold.wins}/{st.byEngine.hold.closed} wins, {st.byEngine.hold.netR.toFixed(1)}R. &quot;Early enough&quot; = the prepare alert came at least a minute before the fill and price was not already extended. False signal = prepared then invalidated, or stopped before target 1.</p>
    <div className="overflow-x-auto"><table className="w-full text-xs">
      <thead><tr className="text-left text-tv-muted"><th className="font-normal py-1">Day</th><th className="font-normal">Callout</th><th className="font-normal">Status</th><th className="font-normal">Expected / actual entry</th><th className="font-normal">Net R</th><th className="font-normal">Net $</th><th className="font-normal">MFE</th><th className="font-normal">Early?</th></tr></thead>
      <tbody>{rows.slice(0, 200).map((r) => <tr key={r.id} className="border-t border-tv-border">
        <td className="py-1">{dayLabel(r.day)}</td><td>{r.symbol} {r.side} · {r.engine}</td><td>{STATUS_LABEL[r.status].text}{r.falseSignal ? ' · false signal' : ''}</td>
        <td>{money(r.expectedEntry)} / {money(r.actualEntry, 3)}</td>
        <td className={(r.netR ?? 0) >= 0 ? 'text-tv-green' : 'text-tv-red'}>{r.netR != null ? r.netR.toFixed(2) : '—'}</td>
        <td>{r.netUsd != null ? `${money(r.netUsd)} (${r.shares} sh)` : '—'}</td><td>{r.mfeR != null ? `${r.mfeR.toFixed(1)}R` : '—'}</td>
        <td>{r.early == null ? '—' : r.early ? `yes (${r.leadMinutes?.toFixed(0)} min)` : 'late'}</td></tr>)}</tbody>
    </table></div>
    <button type="button" onClick={clearLog} className="text-xs underline text-tv-muted">Clear callouts saved in this browser</button>
    {server?.error && <p className="text-xs text-tv-muted">Server record: {server.error}</p>}
  </div>;
}

// ─── Settings ───────────────────────────────────────────────────────────────

function Settings({ cfg, setCfg, alerts, setAlerts }: { cfg: CalloutConfig; setCfg: (c: CalloutConfig) => void; alerts: boolean; setAlerts: (b: boolean) => void }) {
  const [draft, setDraft] = useState(cfg);
  useEffect(() => setDraft(cfg), [cfg]);
  const toT = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const fromT = (v: string) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
  const time = <S extends 'scalp' | 'hold'>(sec: S, k: keyof CalloutConfig[S], label: string) => <label className="text-xs text-tv-muted flex flex-col gap-1">{label}
    <input type="time" value={toT(draft[sec][k] as number)} onChange={(e) => setDraft({ ...draft, [sec]: { ...draft[sec], [k]: fromT(e.target.value) } })} className="bg-transparent border border-tv-border rounded px-2 py-1 text-sm text-white" /></label>;
  const num = <S extends 'scalp' | 'hold' | 'risk'>(sec: S, k: keyof CalloutConfig[S], label: string, step = 1) => <label className="text-xs text-tv-muted flex flex-col gap-1">{label}
    <input type="number" step={step} value={draft[sec][k] as number} onChange={(e) => setDraft({ ...draft, [sec]: { ...draft[sec], [k]: Number(e.target.value) } })} className="bg-transparent border border-tv-border rounded px-2 py-1 w-28 text-sm text-white" /></label>;
  return <div className="space-y-4">
    <Panel title="Two independent engines" note="Proposed configurable defaults, not fixed trading rules.">
      <table className="w-full text-sm"><thead><tr className="text-left text-tv-muted text-xs"><th className="font-normal">Feature</th><th className="font-normal">Quick scalp</th><th className="font-normal">Hold into open</th></tr></thead><tbody>{[
        ['Sessions', cfg.sessions.map((k) => SESSION_LABEL[k]).join(', ') || 'none', 'Pre-market only'],
        ['Entry windows', `Overnight 9:15 PM–3:40 AM · pre-market ${minsLabel(cfg.scalp.entryStart)}–${minsLabel(cfg.scalp.entryEnd)} · regular 9:35 AM–3:40 PM · after-hours 4:05–7:40 PM`, `${minsLabel(cfg.hold.entryStart)}–${minsLabel(cfg.hold.entryEnd)}`],
        ['Timeframes', '1m, 3m, 5m', '5m, 15m, 1H'],
        ['Expected duration', `2–${cfg.scalp.maxHoldMin} minutes`, '15–180 minutes'],
        ['Position size', 'Risk-based', `Starter ${Math.round(cfg.hold.starterShare * 100)}% of planned size`],
        ['Exit window', '5 minutes before its session ends (3:55 AM, 9:25 AM, 3:55 PM, 7:55 PM)', `Before or after open (final ${minsLabel(cfg.hold.finalExit)})`],
        ['Objective', 'Capture quick momentum', 'Capture opening expansion'],
      ].map(([a, b, c]) => <tr key={a} className="border-t border-tv-border"><td className="py-1">{a}</td><td>{b}</td><td>{c}</td></tr>)}</tbody></table>
    </Panel>
    <Panel title="Scanner settings">
      <label className="text-xs text-tv-muted flex flex-col gap-1">Symbols (comma separated, up to 12)
        <input value={draft.symbols.join(', ')} onChange={(e) => setDraft({ ...draft, symbols: e.target.value.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) })} className="bg-transparent border border-tv-border rounded px-2 py-1 text-sm text-white" /></label>
      <h3 className="text-sm font-semibold pt-2">Sessions for quick scalps</h3>
      <div className="flex flex-wrap gap-3">{ALL_SESSIONS.map((k) => <label key={k} className="text-sm flex items-center gap-1"><input type="checkbox" checked={draft.sessions.includes(k)} onChange={(e) => setDraft({ ...draft, sessions: e.target.checked ? ALL_SESSIONS.filter((x) => x === k || draft.sessions.includes(x)) : draft.sessions.filter((x) => x !== k) })} /> {SESSION_LABEL[k]}</label>)}</div>
      <h3 className="text-sm font-semibold pt-2">Quick scalp (pre-market window; other sessions use fixed windows)</h3>
      <div className="flex flex-wrap gap-3">{time('scalp', 'entryStart', 'Entries from')}{time('scalp', 'entryEnd', 'Entries until')}{time('scalp', 'exitDeadline', 'Exit deadline')}{num('scalp', 'maxHoldMin', 'Max hold (min)')}{num('scalp', 'prepareValidMin', 'Prepare alert valid (min)')}{num('scalp', 'displacementAtr', 'Displacement (× ATR)', 0.1)}{num('scalp', 'minRR', 'Min reward:risk', 0.1)}{num('scalp', 'partialShare', 'Partial at T1 (0–1)', 0.05)}</div>
      <h3 className="text-sm font-semibold pt-2">Hold into open</h3>
      <div className="flex flex-wrap gap-3">{time('hold', 'entryStart', 'Entries from')}{time('hold', 'entryEnd', 'Entries until')}{time('hold', 'finalExit', 'Final exit')}{num('hold', 'starterShare', 'Starter share (0–1)', 0.05)}{num('hold', 'zoneAtr', 'Zone width (× ATR 5m)', 0.05)}{num('hold', 'minRR', 'Min reward:risk', 0.1)}</div>
      <h3 className="text-sm font-semibold pt-2">Risk &amp; paper fills</h3>
      <div className="flex flex-wrap gap-3">{num('risk', 'accountBalance', 'Account balance ($)')}{num('risk', 'riskPct', 'Risk per trade (%)', 0.5)}{num('risk', 'slippagePerShare', 'Slippage ($/share)', 0.01)}{num('risk', 'halfSpreadPct', 'Half spread (fraction)', 0.0001)}{num('risk', 'tradeThrough', 'Limit trade-through ($)', 0.01)}</div>
      <div className="flex gap-2 pt-2">
        <button type="button" onClick={() => setCfg(sanitizeConfig(draft))} className="rounded-lg border border-tv-amber px-3 py-1.5 text-sm">Save settings</button>
        <button type="button" onClick={() => setCfg(DEFAULT_CONFIG)} className="rounded-lg border border-tv-border px-3 py-1.5 text-sm">Reset to defaults</button>
      </div>
      <p className="text-xs text-tv-muted">Settings are saved in this browser. The daily server record always uses the defaults so mornings stay comparable.</p>
    </Panel>
    <Panel title="Alerts" note="Browser notifications for prepare-entry, entry, partial, reduce and exit events. The page must stay open (a phone may pause it when locked).">
      <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} /> Notify me while this page is open</label>
    </Panel>
    <Panel title="Bot schedule (ET, trading days)">
      <table className="w-full text-sm"><tbody>{[
        ['9:00 PM (prior evening)', `Overnight session scalps (entries ${minsLabel(SESSION_WINDOWS.overnight.entryStart)}–${minsLabel(SESSION_WINDOWS.overnight.entryEnd)}, all closed by ${minsLabel(SESSION_WINDOWS.overnight.exitDeadline)})`],
        ['4:00 AM', 'Pre-market scanning begins (both engines)'],
        [minsLabel(cfg.scalp.entryStart), 'Pre-market scalp entries open'],
        ['7:00 AM', 'Hold-into-open starter entries open'],
        ['7:30 AM', 'Pre-market options session begins for eligible names'],
        [minsLabel(cfg.scalp.entryEnd), 'Last new scalp entry'],
        [minsLabel(cfg.scalp.exitDeadline), 'Pre-market scalps closed; pre-market options session ends'],
        ['9:30 AM', 'Regular market opens — hold-into-open management'],
        ['9:35 AM', 'Regular-hours scalps (entries to 3:40 PM, closed by 3:55 PM)'],
        [minsLabel(cfg.hold.finalExit), 'Final exit for held positions'],
        ['4:05 PM', 'After-hours scalps (entries to 7:40 PM, closed by 7:55 PM)'],
        ['8:00–9:00 PM', 'Daily pause — no callouts'],
      ].map(([t, a]) => <tr key={t} className="border-t border-tv-border"><td className="py-1.5 pr-4 font-mono whitespace-nowrap">{t}</td><td>{a}</td></tr>)}</tbody></table>
    </Panel>
  </div>;
}
