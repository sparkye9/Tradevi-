import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { tickPrints } from '@/lib/premarket/data';
import { summarizeTape } from '@/lib/premarket/tape';
import { equitySession } from '@/lib/marketData/session';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Seconds since epoch for an ET wall-clock time on a date (DST-safe by probing). */
function etToSec(ymd: string, mins: number): number {
  const guess = Date.parse(`${ymd}T00:00:00Z`) / 1000 + mins * 60 + 5 * 3600;
  for (const off of [4, 5]) {
    const t = Date.parse(`${ymd}T00:00:00Z`) / 1000 + mins * 60 + off * 3600;
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(t * 1000));
    const h = Number(p.find((x) => x.type === 'hour')?.value), m = Number(p.find((x) => x.type === 'minute')?.value);
    if (h * 60 + m === mins) return t;
  }
  return guess;
}

/**
 * GET /api/premarket/tape?symbol=SPY&date=YYYY-MM-DD
 * Trade prints from 4:00 AM to 9:30 AM ET (or now) via Tradier time & sales:
 * large prints and a tick-rule buy/sell imbalance. Approximate.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request, 'premarket-tape', { capacity: 10, perMinute: 6 });
  if (limited) return limited;
  const sp = new URL(request.url).searchParams;
  const symbol = (sp.get('symbol') ?? '').toUpperCase();
  if (!/^[A-Z.]{1,6}$/.test(symbol)) return NextResponse.json({ error: 'symbol required' }, { status: 400 });
  const sess = equitySession();
  const date = sp.get('date') ?? sess.todayEt;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  const start = etToSec(date, 240);
  const end = Math.min(etToSec(date, 570), Math.floor(Date.now() / 1000));
  const { prints, error } = await tickPrints(symbol, start, end);
  if (!prints.length) return NextResponse.json({ symbol, date, available: false, error: error ?? 'No prints returned (Tradier tick data covers about the last 5 sessions and needs a token entitled to it).' });
  return NextResponse.json({ symbol, date, available: true, ...summarizeTape(prints), source: 'Tradier time & sales (tick)', caveat: 'Sides are guessed with the tick rule. Large prints are not proof of institutional buying or selling.' });
}
