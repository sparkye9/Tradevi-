import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { sanitizeConfig, type CalloutConfig } from '@/lib/premarket/config';
import { intlMarkets, loadMorning } from '@/lib/premarket/service';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * GET /api/premarket/engine?date=YYYY-MM-DD&history=1&cfg=<json>
 * Pre-Market Trade Callouts for one morning (live today, or a replay), plus
 * optional replays of the other recent mornings for the performance tab.
 * Paper / hypothetical only — no order is ever placed.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request, 'premarket-callouts', { capacity: 20, perMinute: 10 });
  if (limited) return limited;
  const sp = new URL(request.url).searchParams;
  let raw: Partial<CalloutConfig> | undefined;
  try { raw = sp.get('cfg') ? JSON.parse(sp.get('cfg')!) : undefined; } catch { return NextResponse.json({ error: 'cfg is not valid JSON' }, { status: 400 }); }
  const cfg = sanitizeConfig(raw);
  const date = sp.get('date') ?? undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  try {
    const [m, intl] = await Promise.all([loadMorning(cfg, date, sp.get('history') === '1'), intlMarkets()]);
    return NextResponse.json({
      ...m.result,
      dates: m.dates,
      history: m.history.map((h) => ({ day: h.day, callouts: h.callouts, symbols: h.symbols.map((s) => ({ symbol: s.symbol, lean: s.lean })) })),
      intl,
      sources: m.sources,
      errors: m.errors,
      calloutSession: m.calloutSession,
      session: { label: m.session.label, session: m.session.session, todayEt: m.session.todayEt, minutesEt: m.session.minutesEt },
      config: cfg,
      disclaimer: 'Paper / hypothetical callouts from free, possibly delayed data. Not live trade signals and not financial advice.',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to build callouts' }, { status: 502 });
  }
}
