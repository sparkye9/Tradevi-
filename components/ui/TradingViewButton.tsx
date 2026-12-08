'use client';

import {
  futuresTradingViewSymbol,
  tradingViewSymbol,
  tradingViewUrl,
  type CanonicalExchange,
} from '@/lib/securities/exchanges';
import { curatedSecurity, lifecycleFor } from '@/lib/securities/registry';

interface Props {
  symbol: string;
  label?: string;
  /**
   * Verified listing venue (canonical, Yahoo or TradingView code). When
   * omitted, the reviewed registry's venue is used. A link is never built on
   * a bare ticker: TradingView would open whichever listing it ranks first,
   * which can be a different company (EA → SET:EA, Energy Absolute).
   */
  exchange?: CanonicalExchange | string | null;
}

/** Resolve the exchange-qualified TradingView symbol, or null with a reason. */
export function resolveTradingView(symbol: string, exchange?: string | null): { tv: string | null; reason: string } {
  const s = symbol.trim().toUpperCase();
  if (s.includes(':')) return { tv: s, reason: '' };
  if (s.endsWith('!')) {
    const tv = futuresTradingViewSymbol(s);
    return { tv, reason: tv ? '' : 'Futures venue not verified' };
  }
  const life = lifecycleFor(s);
  if (life) return { tv: null, reason: `${s} ${life.status} ${life.effective}` };
  const tv = tradingViewSymbol(s, exchange ?? curatedSecurity(s)?.expectedExchange ?? null);
  return { tv, reason: tv ? '' : 'Exchange unverified' };
}

export default function TradingViewButton({ symbol, label, exchange }: Props) {
  const { tv, reason } = resolveTradingView(symbol, exchange);
  if (!tv) {
    return (
      <span
        title="No chart link: the listing venue is not verified, so the link could open a different company."
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#141414] border border-[#2a2a2a] text-gray-500 cursor-not-allowed"
      >
        Chart unavailable · {reason}
      </span>
    );
  }
  return (
    <a
      href={tradingViewUrl(tv)}
      target="_blank"
      rel="noopener noreferrer"
      title={tv}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#141414] border border-[#2a2a2a] text-gray-200 hover:text-white hover:border-emerald-500/40 hover:bg-emerald-500/10 transition-colors"
    >
      <span className="text-emerald-400" aria-hidden>
        ↗
      </span>
      {label ?? `Confirm ${symbol} on TradingView`}
    </a>
  );
}
