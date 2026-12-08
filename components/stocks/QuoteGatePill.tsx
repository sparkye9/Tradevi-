'use client';
import type { FinvizQuote } from '@/lib/finviz';
import { GATE_LABEL } from '@/lib/stockQuality';

const STYLE: Record<NonNullable<FinvizQuote['gate']>['state'], string> = {
  live: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  delayed: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  closed: 'bg-gray-500/15 text-gray-300 border-gray-500/30',
  stale: 'bg-red-500/15 text-red-300 border-red-500/30',
  unavailable: 'bg-red-500/15 text-red-300 border-red-500/30',
  unverified: 'bg-red-500/15 text-red-300 border-red-500/30',
  inactive: 'bg-red-500/15 text-red-300 border-red-500/30',
};

function ago(sec: number): string {
  if (sec < 90) return `${sec}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h`;
  return `${Math.round(sec / 86400)}d`;
}

/** Freshness of the price on a scanner row: provider trade time, never fetch time. */
export default function QuoteGatePill({ q }: { q: FinvizQuote }) {
  const g = q.gate;
  if (!g) return null;
  const at = q.quoteTime ? new Date(q.quoteTime).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) : null;
  return (
    <span
      title={`${g.detail}${at ? ` Last trade ${at} ET.` : ''}`}
      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border whitespace-nowrap ${STYLE[g.state]}`}
    >
      {GATE_LABEL[g.state]}
      {g.ageSec != null && (g.state === 'live' || g.state === 'delayed' || g.state === 'stale') ? ` · ${ago(g.ageSec)}` : ''}
    </span>
  );
}
