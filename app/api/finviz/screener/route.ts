import { NextRequest, NextResponse } from 'next/server';
import { fetchFinvizPublicScreener } from '@/lib/finviz-public';
import { fetchYahooScreener } from '@/lib/yahoo-screener';
import { fetchTradierQuotes } from '@/lib/tradier';
import type { FinvizQuote, FinvizResult, RemovedSymbol } from '@/lib/finviz';
import { partitionUniverse } from '@/lib/securities/registry';
import { atSessionHigh, gateQuote } from '@/lib/marketData/quoteGate';

export const runtime = 'nodejs';

export type ScreenerResponse = FinvizResult<FinvizQuote> & {
  /** Requested symbols dropped because a reviewed record says they no longer trade. */
  removed: RemovedSymbol[];
  finvizError?: string;
};

/**
 * Tradier's brokerage feed carries a last-trade time and venue, so when it
 * answers for a symbol it supplies the whole price block — price, change %,
 * time, venue and the new-high check — together. Fields from two providers
 * with different timestamps are never mixed inside that block: if Tradier
 * has no change %, it is derived from Tradier's own prior close or left
 * empty, never borrowed from the screener's older snapshot.
 *
 * Screener-only fields (RVOL, SMA side, sector, group) stay from the
 * screener; they are daily-scale and labelled as such in the UI.
 */
async function overlayTradier(result: FinvizResult<FinvizQuote>): Promise<FinvizResult<FinvizQuote> & { tradierError?: string }> {
  if (result.data.length === 0) return result;
  const tradier = await fetchTradierQuotes(result.data.map((q) => q.symbol));
  if (tradier.sourceError || tradier.quotes.length === 0) return { ...result, tradierError: tradier.sourceError };

  const bySymbol = new Map(tradier.quotes.map((q) => [q.symbol.toUpperCase(), q]));
  const now = new Date();
  const data = result.data.map((q): FinvizQuote => {
    const live = bySymbol.get(q.symbol);
    if (!live || live.price === null || !live.quoteTime) return q;
    const changePercent =
      live.changePercent ??
      (live.prevClose && live.prevClose > 0 ? ((live.price - live.prevClose) / live.prevClose) * 100 : null);
    const row: FinvizQuote = {
      ...q,
      price: live.price,
      changePercent,
      priceSource: 'tradier',
      quoteTime: live.quoteTime,
      lastUpdated: live.quoteTime,
      exchangeCode: live.exchange ?? null,
      // Tradier's market-data feed for account holders is real-time; it does not state a delay.
      declaredDelaySec: null,
    };
    const gate = gateQuote(row, now);
    return { ...row, gate, newHighDay: atSessionHigh(live.price, live.high, live.open, gate) };
  });
  return { ...result, data, source: `${result.source ?? 'Screener'} + Tradier last trade` };
}

function gateAll(result: FinvizResult<FinvizQuote>): FinvizResult<FinvizQuote> {
  const now = new Date();
  return {
    ...result,
    data: result.data.map((q) => (q.gate ? q : { ...q, newHighDay: false, gate: gateQuote(q, now) })),
  };
}

export async function GET(req: NextRequest) {
  const tickersParam = req.nextUrl.searchParams.get('tickers') ?? '';
  const { active, inactive } = partitionUniverse(tickersParam.split(','));
  const removed: RemovedSymbol[] = inactive.map((r) => ({
    symbol: r.symbol,
    status: r.status,
    effective: r.effective,
    detail: r.detail,
    successor: r.successor?.symbol ?? null,
  }));

  if (active.length === 0) {
    const body: ScreenerResponse = { data: [], removed, lastUpdated: new Date().toISOString() };
    return NextResponse.json(body);
  }

  const finvizResult = await fetchFinvizPublicScreener(active);
  if (!finvizResult.blocked && !finvizResult.sourceError && finvizResult.data.length > 0) {
    const body: ScreenerResponse = { ...gateAll(await overlayTradier(finvizResult)), removed };
    return NextResponse.json(body);
  }

  const yahooResult = await fetchYahooScreener(active);
  const body: ScreenerResponse = {
    ...gateAll(await overlayTradier(yahooResult)),
    removed,
    finvizError: finvizResult.sourceError,
  };
  return NextResponse.json(body);
}
