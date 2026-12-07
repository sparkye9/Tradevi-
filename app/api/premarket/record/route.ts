import { NextResponse } from 'next/server';
import { DEFAULT_CONFIG } from '@/lib/premarket/config';
import { loadMorning } from '@/lib/premarket/service';
import { paperResult } from '@/lib/premarket/paper';

export const runtime = 'nodejs';
export const maxDuration = 120;

const configured = () => Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

/**
 * POST-style cron (GET with Authorization: Bearer CRON_SECRET):
 * replays every morning still in the free data with the DEFAULT settings and
 * stores the callouts in Supabase (premarket_callouts), so there is a record
 * of each morning even when nobody had the page open.
 *
 * GET ?list=1 (no secret): read the stored record (hypothetical callouts only,
 * no account data) for the performance tab.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get('list') === '1') {
    if (!configured()) return NextResponse.json({ rows: [], error: 'Supabase not configured' });
    const { createAdminClient } = await import('@/lib/supabase/admin');
    const { data, error } = await createAdminClient().from('premarket_callouts').select('day,callout_id,symbol,engine,side,status,result,callout').order('day', { ascending: false }).limit(2000);
    return NextResponse.json({ rows: data ?? [], error: error?.message ?? null });
  }
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET not set — recording disabled' }, { status: 503 });
  if (request.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!configured()) return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });

  const m = await loadMorning(DEFAULT_CONFIG, undefined, true);
  const mornings = [m.result, ...m.history].filter((r) => r.mode === 'replay' || r.untilMins >= 11 * 60);
  const rows = mornings.flatMap((r) => r.callouts
    .filter((c) => c.status !== 'SETUP' && c.status !== 'PREPARE' && c.status !== 'ACTIVE')
    .map((c) => ({
      day: r.day, callout_id: c.id, symbol: c.symbol, engine: c.engine, side: c.side, status: c.status,
      result: paperResult(c, DEFAULT_CONFIG.risk), callout: c, recorded_at: new Date().toISOString(),
    })));
  if (!rows.length) return NextResponse.json({ stored: 0, errors: m.errors });
  const { createAdminClient } = await import('@/lib/supabase/admin');
  const { error } = await createAdminClient().from('premarket_callouts').upsert(rows, { onConflict: 'callout_id' });
  if (error) return NextResponse.json({ stored: 0, error: error.message }, { status: 502 });
  return NextResponse.json({ stored: rows.length, days: Array.from(new Set(rows.map((r) => r.day))), errors: m.errors });
}
