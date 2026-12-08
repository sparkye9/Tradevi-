import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { fetchChain, getToken, tradierGet } from '@/lib/tradier';
import { sanitizeConfig, type CalloutConfig } from '@/lib/premarket/config';
import { screenOption, shareSizing, type OptionQuote } from '@/lib/premarket/smallAccount';
import { equitySession, liveExpirations } from '@/lib/marketData/session';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * GET /api/premarket/options?symbol=NVDA&side=long&price=150.2&stop=149.95&cfg=<json>
 * Small-account view of a callout: share sizing plus every nearby call (long)
 * or put (short) screened for affordability, spread, liquidity and far-OTM.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request, 'premarket-options', { capacity: 12, perMinute: 6 });
  if (limited) return limited;
  const sp = new URL(request.url).searchParams;
  const symbol = (sp.get('symbol') ?? '').toUpperCase();
  const side = sp.get('side') === 'short' ? 'short' : 'long';
  const price = Number(sp.get('price'));
  const stop = Number(sp.get('stop'));
  if (!/^[A-Z.]{1,6}$/.test(symbol) || !(price > 0)) return NextResponse.json({ error: 'symbol and price required' }, { status: 400 });
  let raw: Partial<CalloutConfig> | undefined;
  try { raw = sp.get('cfg') ? JSON.parse(sp.get('cfg')!) : undefined; } catch { return NextResponse.json({ error: 'cfg is not valid JSON' }, { status: 400 }); }
  const cfg = sanitizeConfig(raw).small;
  const sess = equitySession();
  const etMins = sess.tradingDay ? sess.minutesEt : null;
  const shares = stop > 0 ? shareSizing(price, stop, cfg) : null;
  const token = getToken();
  if (!token) return NextResponse.json({ symbol, side, shares, options: [], error: 'TRADIER_TOKEN not set — option chains unavailable.' });
  try {
    const ex = await tradierGet<{ expirations?: { date?: string | string[] } | null }>(`/markets/options/expirations?symbol=${encodeURIComponent(symbol)}`, token);
    const all = liveExpirations(ex.expirations?.date ? (Array.isArray(ex.expirations.date) ? ex.expirations.date : [ex.expirations.date]) : []).sort();
    const today = sess.todayEt;
    const dte = (d: string) => Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
    const picks = all.filter((d) => dte(d) >= 0 && dte(d) <= cfg.maxDte).slice(0, 2);
    if (!picks.length && all.length) picks.push(all[0]);
    const type = side === 'long' ? 'call' : 'put';
    const chains = await Promise.all(picks.map((d) => fetchChain(symbol, d, token)));
    const quotes: OptionQuote[] = chains.flat()
      .filter((o) => o.option_type === type && Math.abs(o.strike / price - 1) <= 0.06)
      .map((o) => ({
        symbol: o.symbol, underlying: symbol, type, strike: o.strike, expiration: o.expiration_date, dte: dte(o.expiration_date),
        bid: o.bid ?? 0, ask: o.ask ?? 0, volume: o.volume ?? 0, openInterest: o.open_interest ?? 0, delta: o.greeks?.delta ?? null,
      }));
    const screened = quotes.map((q) => screenOption(q, cfg, etMins))
      .sort((a, b) => Number(b.ok) - Number(a.ok) || Math.abs(Math.abs(a.delta ?? 0) - 0.4) - Math.abs(Math.abs(b.delta ?? 0) - 0.4));
    return NextResponse.json({
      symbol, side, price, shares, expirations: picks, options: screened.slice(0, 40),
      passed: screened.filter((s) => s.ok).length, rejected: screened.filter((s) => !s.ok).length,
      quoteNote: 'Option quotes from Tradier. Before 9:30 AM most option quotes are the prior close unless the class trades in the 7:30–9:25 AM session.',
    });
  } catch (e) {
    return NextResponse.json({ symbol, side, shares, options: [], error: e instanceof Error ? e.message : 'Tradier error' }, { status: 502 });
  }
}
