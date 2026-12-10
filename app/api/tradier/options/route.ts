import { NextRequest, NextResponse } from 'next/server';
import { fetchTradierOptions } from '@/lib/tradier';
import { fetchYahooOptions } from '@/lib/yahoo-fallback';
import type { TradierOptionsFilter } from '@/lib/tradier';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const symbol = req.nextUrl.searchParams.get('symbol')?.toUpperCase().trim() ?? '';
  if (!symbol) {
    return NextResponse.json({ contracts: [], sourceError: 'symbol required', lastUpdated: new Date().toISOString() });
  }

  const cheap = req.nextUrl.searchParams.get('cheap') === 'true';
  const penny = req.nextUrl.searchParams.get('penny') === 'true';

  // penny: OTM contracts with an ASK of $0.05–$0.50/share, delta 0.20–0.35
  // cheap: small account calls/puts, ASK $0.10–$0.50/share, delta 0.29–0.85
  const filter: TradierOptionsFilter = penny
    ? { minDelta: 0.20, maxDelta: 0.36, minAsk: 0.05, maxAsk: 0.50, pennyMode: true }
    : cheap
    ? { minDelta: 0.29, maxDelta: 0.85, minAsk: 0.10, maxAsk: 0.50 }
    : {};

  const tradierResult = await fetchTradierOptions(symbol, filter);
  if (!tradierResult.sourceError) {
    return NextResponse.json(tradierResult);
  }

  const yahooResult = await fetchYahooOptions(symbol);
  return NextResponse.json({ ...yahooResult, tradierError: tradierResult.sourceError });
}
