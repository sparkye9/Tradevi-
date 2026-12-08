'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Check, X } from 'lucide-react';
import TradingViewButton from '@/components/ui/TradingViewButton';
import VerdictBadge from '@/components/stocks/VerdictBadge';
import SmaLabel from '@/components/stocks/SmaLabel';
import QuoteGatePill from '@/components/stocks/QuoteGatePill';
import { plainReasons, stockQuality } from '@/lib/stockQuality';
import type { FinvizQuote } from '@/lib/finviz';

export default function LookCard({
  q,
  threshold,
  extras,
}: {
  q: FinvizQuote;
  threshold: number;
  extras?: ReactNode;
}) {
  const quality = stockQuality(q, threshold);
  const chgColor = (q.changePercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400';
  return (
    <div className="bg-[#111111] border border-emerald-500/20 rounded-2xl p-4 flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <span className="text-white font-bold font-mono text-xl">{q.symbol}</span>
        <VerdictBadge quality={quality} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-white font-mono font-semibold">
          {q.price !== null ? `$${q.price.toFixed(2)}` : '--'}
        </span>
        <span className={`font-mono font-semibold ${chgColor}`}>
          {q.changePercent !== null
            ? `${q.changePercent >= 0 ? '+' : ''}${q.changePercent.toFixed(2)}%`
            : '--'}
        </span>
        {q.rvol !== null && <span className="text-xs text-gray-500 font-mono">RVOL {q.rvol.toFixed(2)}</span>}
        <QuoteGatePill q={q} />
        {q.newHighDay && (
          <span title="Last trade is at today's session high (fresh intraday quote)." className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
            AT DAY HIGH
          </span>
        )}
        {q.near52wHigh && (
          <span title="Within 0.5% of the 52-week high (daily data, not an intraday signal)." className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-[#1a1a1a] text-gray-300 border border-[#2a2a2a]">
            NEAR 52W HIGH
          </span>
        )}
      </div>
      <SmaLabel q={q} />
      <ul className="space-y-1">
        {plainReasons(q, threshold).map((r) => (
          <li key={r.text} className="flex items-start gap-1.5 text-[11px] leading-snug">
            {r.ok ? (
              <Check size={12} className="text-tv-green shrink-0 mt-px" />
            ) : (
              <X size={12} className="text-gray-600 shrink-0 mt-px" />
            )}
            <span className={r.ok ? 'text-gray-300' : 'text-gray-500'}>{r.text}</span>
          </li>
        ))}
      </ul>
      {extras}
      <div className="flex items-center justify-between gap-2 pt-2 mt-auto border-t border-[#1e1e1e]">
        <Link href={`/options?symbol=${encodeURIComponent(q.symbol)}`} className="text-xs font-semibold text-tv-purple hover:text-white">
          Options chain →
        </Link>
        <TradingViewButton symbol={q.symbol} exchange={q.gate?.exchange} label="Verify on chart" />
      </div>
    </div>
  );
}
