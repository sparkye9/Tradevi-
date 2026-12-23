/**
 * GET /api/options/overnight-swing
 *
 * Scan (default):
 *   ?budget=50&symbol=SPY&minDte=1&maxDte=14&minDelta=0.2&refresh=1
 * Monitor (overnight / next-day exit), underlying prices only:
 *   ?mode=monitor&symbols=SPY,IBIT
 *   &symbol=SPY&side=call&strike=700&expiration=2026-12-18&entryPrice=0.45
 *   &entryUnderlying=701.2&invalidation=699.8&target=704&iv=0.18&enteredAt=2026-12-10T20:55:00Z
 *
 * JSON for the page and for external tools. Validated, rate-limited, cached;
 * never returns credentials. See lib/overnightSwing/*.
 */
import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { runScan, SCHEMA, type ScanParams, type SwingReport } from '@/lib/overnightSwing/scan';
import { REGISTRY, WATCHLIST, swingClock } from '@/lib/overnightSwing/hours';
import { DEFAULT_BUDGET, DEFAULT_RULES } from '@/lib/overnightSwing/contracts';
import { exitPlan, monitorPosition, type RecordedPosition } from '@/lib/overnightSwing/monitor';
import { fetchBoatsSnapshots, tiingoKey, type BoatsSnapshot } from '@/lib/marketData/tiingo';
import { fetchTradierQuotes } from '@/lib/tradier';
import { etWallClock } from '@/lib/marketData/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SCAN_TTL_MS = 60_000;
/** Overnight swing monitor retains its conservative 10-minute snapshot cadence; BOATS snapshots have a separate local allowance from minute bars. */
const MONITOR_TTL_MS = 10 * 60_000;

const scanCache = new Map<string, { at: number; report: SwingReport }>();
const inflight = new Map<string, Promise<SwingReport>>();

function bad(error: string) {
  return NextResponse.json({ schema: SCHEMA, status: 'INVALID_REQUEST', error }, { status: 400 });
}
function numParam(sp: URLSearchParams, k: string, def: number, min: number, max: number): number | string {
  const raw = sp.get(k);
  if (raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return `${k} must be a number between ${min} and ${max}.`;
  return n;
}

export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  if (sp.get('mode') === 'monitor') return monitor(request, sp);
  const limited = rateLimit(request, 'overnight-swing', { capacity: 6, perMinute: 3 });
  if (limited) return limited;

  const budget = numParam(sp, 'budget', DEFAULT_BUDGET, 1, 1000);
  const minDte = numParam(sp, 'minDte', DEFAULT_RULES.minDte, 1, 30);
  const maxDte = numParam(sp, 'maxDte', DEFAULT_RULES.maxDte, 1, 45);
  const minDelta = numParam(sp, 'minDelta', DEFAULT_RULES.minDelta, DEFAULT_RULES.minDelta, 0.8);
  for (const v of [budget, minDte, maxDte, minDelta]) if (typeof v === 'string') return bad(v.includes('minDelta') ? `${v} Filters are never relaxed below |delta| ${DEFAULT_RULES.minDelta}.` : v);
  if ((minDte as number) > (maxDte as number)) return bad('minDte must be ≤ maxDte.');
  const symbol = sp.get('symbol')?.trim().toUpperCase() || null;
  if (symbol && !REGISTRY[symbol]) return bad(`symbol must be one of: ${WATCHLIST.join(', ')}.`);
  const params: ScanParams = { budget: budget as number, symbol, minDte: minDte as number, maxDte: maxDte as number, minDelta: minDelta as number };
  const key = JSON.stringify(params);
  const refresh = sp.get('refresh') === '1' || sp.get('refresh') === 'true';

  const hit = scanCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < SCAN_TTL_MS) return respond(hit.report, true);
  let p = inflight.get(key);
  if (!p) {
    p = runScan(params).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  try {
    const report = await p;
    if (report.status !== 'UNAVAILABLE') {
      if (scanCache.size > 50) scanCache.clear();
      scanCache.set(key, { at: Date.now(), report });
    }
    return respond(report, false);
  } catch (e) {
    return NextResponse.json(
      { schema: SCHEMA, status: 'UNAVAILABLE', message: 'Scan failed — no trade without verified data.', error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, '') : 'error', generatedAt: new Date().toISOString() },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

function respond(report: SwingReport, cached: boolean) {
  const ageSec = Math.round((Date.now() - Date.parse(report.generatedAt)) / 1000);
  return NextResponse.json(
    { ...report, cache: { cached, ageSec, ttlSec: SCAN_TTL_MS / 1000 } },
    { headers: { 'Cache-Control': 'no-store', 'Vercel-CDN-Cache-Control': 'no-store' } },
  );
}

let snapCache: { at: number; key: string; snaps: BoatsSnapshot[]; error: string | null } | null = null;

async function monitor(request: Request, sp: URLSearchParams) {
  const limited = rateLimit(request, 'overnight-swing-monitor', { capacity: 10, perMinute: 6 });
  if (limited) return limited;
  const now = new Date();
  const clock = swingClock(now);
  const syms = (sp.get('symbols') ?? sp.get('symbol') ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (!syms.length) return bad('symbols is required (comma-separated, from the watchlist).');
  if (syms.length > 20) return bad('At most 20 symbols.');
  const unknown = syms.filter((s) => !REGISTRY[s]);
  if (unknown.length) return bad(`Unknown symbol(s): ${unknown.join(', ')}.`);

  // Underlying prints: Blue Ocean ATS (Tiingo BOATS) 8 PM–4 AM ET; Tradier (pre/after-hours, regular) otherwise.
  const { minutes } = etWallClock(now);
  const overnight = minutes >= 1200 || minutes < 240;
  const prints: Record<string, { price: number; time: string; source: string; bid: number | null; ask: number | null } | null> = {};
  const providers: { provider: string; state: string; detail: string }[] = [];
  const key = tiingoKey();
  if (overnight && key) {
    const ck = [...syms].sort().join(',');
    if (!snapCache || snapCache.key !== ck || Date.now() - snapCache.at > MONITOR_TTL_MS) {
      const r = await fetchBoatsSnapshots(syms, key, now.getTime());
      snapCache = { at: Date.now(), key: ck, snaps: r.snapshots, error: r.error };
    }
    providers.push({ provider: 'Tiingo BOATS', state: snapCache.error ? (/limit|budget/i.test(snapCache.error) ? 'Rate limited' : /key/i.test(snapCache.error) ? 'Unauthorized' : 'Disconnected') : 'Connected', detail: snapCache.error ?? `One snapshot request for ${syms.length} symbol(s); refreshed at most every ${MONITOR_TTL_MS / 60000} min (monitor request cap).` });
    for (const s of syms) {
      const x = snapCache.snaps.find((v) => v.ticker === s);
      prints[s] = x?.last && x.lastSaleTimestamp ? { price: x.last, time: new Date(x.lastSaleTimestamp).toISOString(), source: 'Tiingo BOATS (Blue Ocean ATS last sale)', bid: x.bid, ask: x.ask } : null;
    }
  } else {
    const r = await fetchTradierQuotes(syms);
    providers.push({ provider: 'Tradier', state: r.sourceError ? 'Disconnected' : 'Connected', detail: r.sourceError ? 'Quotes unavailable.' : 'Last trade incl. extended hours.' });
    if (overnight && !key) providers.push({ provider: 'Tiingo BOATS', state: 'Unsupported', detail: 'TIINGO_API_KEY not configured — no overnight prints.' });
    for (const s of syms) {
      const x = r.quotes.find((v) => v.symbol === s);
      prints[s] = x?.price && x.quoteTime ? { price: x.price, time: x.quoteTime, source: 'Tradier last trade', bid: null, ask: null } : null;
    }
  }

  let position: unknown = null;
  const ps = sp.get('symbol')?.toUpperCase();
  if (ps && sp.get('side')) {
    const n = (k: string) => (sp.get(k) === null || sp.get(k) === '' ? null : Number(sp.get(k)));
    const side = sp.get('side');
    const exp = sp.get('expiration') ?? '';
    const pos: RecordedPosition = {
      symbol: ps,
      side: side === 'put' ? 'put' : 'call',
      strike: n('strike') ?? NaN,
      expiration: exp,
      entryPrice: n('entryPrice') ?? NaN,
      entryUnderlying: n('entryUnderlying') ?? NaN,
      invalidation: n('invalidation') ?? NaN,
      target: n('target'),
      iv: n('iv'),
      enteredAt: sp.get('enteredAt'),
    };
    if (!(side === 'call' || side === 'put') || !/^\d{4}-\d{2}-\d{2}$/.test(exp) || ![pos.strike, pos.entryPrice, pos.entryUnderlying, pos.invalidation].every((v) => Number.isFinite(v) && v > 0))
      return bad('Position needs side (call|put), strike, expiration (YYYY-MM-DD), entryPrice, entryUnderlying and invalidation (all positive).');
    if (!prints[ps] && !syms.includes(ps)) return bad('Include the position symbol in symbols.');
    const m = monitorPosition(pos, prints[ps] ?? null, now);
    position = { input: pos, monitor: m, exitPlan: exitPlan(pos, m, clock.heldExitDate) };
  }

  return NextResponse.json(
    {
      schema: SCHEMA,
      mode: 'monitor',
      generatedAt: now.toISOString(),
      session: { phase: clock.phase, phaseLabel: clock.phaseLabel, exitDate: clock.heldExitDate, exitWindow: `${clock.exitWindow.start}–${clock.exitWindow.end}` },
      providers,
      prints,
      position,
      disclosure: 'Underlying prices only. Listed options do not trade overnight; option values are THEORETICAL estimates, never quotes.',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
