import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { headlines } from '@/lib/premarket/data';
import { fetchEconomicCalendar } from '@/lib/economicCalendar';
import { etYmd } from '@/lib/powerHour';

export const runtime = 'nodejs';

/** GET /api/premarket/news?symbols=SPY,NVDA — latest headlines + today's US economic events. */
export async function GET(request: Request) {
  const limited = rateLimit(request, 'premarket-news', { capacity: 10, perMinute: 6 });
  if (limited) return limited;
  const symbols = (new URL(request.url).searchParams.get('symbols') ?? '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z.]{1,6}$/.test(s)).slice(0, 12);
  const [news, cal] = await Promise.all([Promise.all(symbols.map((s) => headlines(s, 5))), fetchEconomicCalendar()]);
  const today = etYmd(new Date());
  return NextResponse.json({
    headlines: news.flatMap((n) => n.items).sort((a, b) => b.time - a.time),
    newsErrors: news.map((n, i) => (n.error ? `${symbols[i]}: ${n.error}` : null)).filter(Boolean),
    events: cal.events.filter((e) => e.country === 'USD' && etYmd(new Date(e.at)) === today),
    calendarSource: cal.source,
    calendarError: cal.sourceError ?? null,
    caveat: 'Headlines from Yahoo Finance search (free, unofficial). A headline is context, not a signal.',
  });
}
