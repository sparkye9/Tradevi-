'use client';
import { useState } from 'react';
import type { Callout, CalloutEvent } from '@/lib/premarket/engine';

export const etTime = (sec: number) => new Date(sec * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export const minsLabel = (m0: number) => { const m = ((m0 % 1440) + 1440) % 1440; return `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`; };
export const SESSION_LABEL = { overnight: 'Overnight', premarket: 'Pre-market', regular: 'Regular-hours', afterhours: 'After-hours' } as const;
export const money = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? '—' : `$${x.toFixed(d)}`);

export const STATUS_LABEL: Record<Callout['status'], { text: string; tone: string }> = {
  SETUP: { text: 'Watching', tone: 'text-tv-blue border-tv-blue/40' },
  PREPARE: { text: 'Entry ready', tone: 'text-tv-amber border-tv-amber/50' },
  ACTIVE: { text: 'In trade', tone: 'text-tv-green border-tv-green/50' },
  CLOSED: { text: 'Closed', tone: 'text-gray-300 border-tv-border' },
  MISSED: { text: 'Missed — not chased', tone: 'text-gray-400 border-tv-border' },
  INVALIDATED: { text: 'Invalidated', tone: 'text-tv-red border-tv-red/40' },
  EXPIRED: { text: 'Expired', tone: 'text-gray-500 border-tv-border' },
};

export const EVENT_TONE: Partial<Record<CalloutEvent['kind'], string>> = {
  'SETUP DETECTED': 'text-tv-blue',
  'PREPARE ENTRY': 'text-tv-amber',
  'ENTRY TRIGGERED': 'text-tv-green',
  'TAKE PARTIAL PROFIT': 'text-tv-green',
  'TARGET HIT': 'text-tv-green',
  'STOPPED OUT': 'text-tv-red',
  INVALIDATED: 'text-tv-red',
  REDUCE: 'text-tv-amber',
  'EXIT REMAINING POSITION': 'text-tv-amber',
  'TIME EXIT': 'text-gray-300',
  'MISSED (NOT CHASED)': 'text-gray-400',
};

export function rr(c: Callout): string {
  if (c.entry == null || c.initialStop == null || !c.targets.length) return '—';
  const risk = Math.abs(c.entry - c.initialStop);
  const reward = Math.abs(c.targets[c.targets.length - 1] - c.entry);
  return risk > 0 ? `1:${(reward / risk).toFixed(1)}` : '—';
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return <div><dt className="text-[11px] text-tv-muted">{k}</dt><dd className={`text-sm font-semibold ${tone ?? ''}`}>{v}</dd></div>;
}

export default function CalloutCard({ c, stale }: { c: Callout; stale?: boolean }) {
  const [open, setOpen] = useState(c.status === 'PREPARE' || c.status === 'ACTIVE');
  const st = STATUS_LABEL[c.status];
  const scalp = c.engine === 'scalp';
  const last = c.events[c.events.length - 1];
  const live = c.status === 'SETUP' || c.status === 'PREPARE' || c.status === 'ACTIVE';
  return (
    <article className="rounded-xl border border-tv-border bg-tv-panel p-4 space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-bold">{c.symbol} — <span className={c.side === 'long' ? 'text-tv-green' : 'text-tv-red'}>{c.side.toUpperCase()}</span></h3>
          <p className="text-[11px] uppercase tracking-wide text-tv-muted">{scalp ? `${SESSION_LABEL[c.session ?? 'premarket']} scalp` : 'Hold into open'} · Hypothetical (paper)</p>
        </div>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${st.tone}`}>{st.text}</span>
      </header>
      {live && stale && <p className="text-xs text-tv-red">Data is stale — do not act on this callout until prices refresh.</p>}
      {c.extendedAtPrepare && live && <p className="text-xs text-tv-amber">Extended — don&apos;t chase. Only a pullback to the limit fills.</p>}
      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {scalp ? <>
          <Stat k="Limit entry" v={money(c.entry)} />
          <Stat k="Stop loss" v={money(c.initialStop)} tone="text-tv-red" />
          <Stat k="Targets" v={c.targets.length ? c.targets.map((t) => money(t)).join(' / ') : '—'} tone="text-tv-green" />
          <Stat k="Risk/reward" v={rr(c)} />
          <Stat k="Expected hold" v="2–20 min" />
          <Stat k="Exit deadline" v={minsLabel(c.exitDeadlineMins)} />
        </> : <>
          <Stat k="Starter entry" v={c.entryZone ? `${money(c.entryZone[0])}–${money(c.entryZone[1])}` : '—'} />
          <Stat k="Position allocation" v={`${Math.round(c.allocation * 100)}% of planned size`} />
          <Stat k="Invalidation" v={money(c.initialStop)} tone="text-tv-red" />
          <Stat k="Potential exit" v={money(c.targets[0])} tone="text-tv-green" />
          <Stat k="Risk/reward" v={rr(c)} />
          <Stat k="Final exit" v={minsLabel(c.exitDeadlineMins)} />
        </>}
        {c.stop != null && c.initialStop != null && c.stop !== c.initialStop && <Stat k="Current stop" v={money(c.stop)} tone="text-tv-amber" />}
        {c.expiresMins != null && c.status === 'PREPARE' && <Stat k="Alert expires" v={minsLabel(c.expiresMins)} />}
      </dl>
      <p className="text-sm text-gray-300"><b>Setup:</b> {c.reason}</p>
      {c.detectors.length > 0 && <ul className="flex flex-wrap gap-1.5">{c.detectors.map((d) => <li key={d} className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-gray-300">{d}</li>)}</ul>}
      {last && <p className="text-xs text-tv-muted">Latest: <span className={EVENT_TONE[last.kind] ?? ''}>{last.kind}</span> at {etTime(last.time)} — {last.note}</p>}
      <button type="button" onClick={() => setOpen(!open)} className="text-xs underline text-tv-muted" aria-expanded={open}>{open ? 'Hide' : 'Show'} timeline ({c.events.length})</button>
      {open && <ol className="space-y-1.5 border-l border-tv-border pl-3">
        {c.events.map((e, i) => <li key={i} className="text-xs">
          <span className="font-mono text-tv-muted">{etTime(e.time)}</span> <span className={`font-semibold ${EVENT_TONE[e.kind] ?? ''}`}>{e.kind}</span>
          {e.price != null && <span className="text-tv-muted"> @ {money(e.price)}</span>}
          <div className="text-gray-400">{e.note}</div>
        </li>)}
      </ol>}
    </article>
  );
}
