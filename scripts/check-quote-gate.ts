/**
 * Checks for the stock-scanner quote gate: delisted tickers out of the scan
 * list, trade time vs fetch time, freshness gating of LOOK / LONG / SHORT,
 * the "at day high" signal, exchange-qualified chart links, and expired
 * option dates.
 * Run: npx tsx scripts/check-quote-gate.ts
 */
import { MARKET_TICKERS } from '../store/tradeviStore';
import { atSessionHigh, gateQuote } from '../lib/marketData/quoteGate';
import { resolveFreshnessLimits } from '../lib/marketData/freshness';
import { liveExpirations } from '../lib/marketData/session';
import { stockQuality } from '../lib/stockQuality';
import { futuresTradingViewSymbol } from '../lib/securities/exchanges';
import { resolveTradingView } from '../components/ui/TradingViewButton';
import type { FinvizQuote } from '../lib/finviz';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`, extra ?? '');
  }
}

const LIMITS = resolveFreshnessLimits({}, {});
// Thursday 2026-10-15, 10:30 ET — regular session.
const NOW = new Date('2026-10-15T14:30:00Z');
const SEC = (s: number) => new Date(NOW.getTime() - s * 1000).toISOString();

function row(p: Partial<FinvizQuote>): FinvizQuote {
  const base: FinvizQuote = {
    symbol: 'AAPL',
    rvol: 3,
    unusualVolume: true,
    newHighDay: false,
    changePercent: 2,
    gap: null,
    sma20rel: 'above',
    sma50rel: 'above',
    sma200rel: 'above',
    avgVolume: 1e7,
    float: null,
    sector: null,
    industry: null,
    groupStrength: 'strong',
    price: 200,
    lastUpdated: NOW.toISOString(),
    quoteTime: SEC(20),
    priceSource: 'tradier',
    exchangeCode: 'Q',
    declaredDelaySec: null,
    ...p,
  };
  return { ...base, gate: gateQuote(base, NOW, LIMITS) };
}

// ── Universe ────────────────────────────────────────────────────────────
for (const s of ['EA', 'TWTR', 'PARA', 'SQ', 'EXAS']) check(`universe: ${s} removed`, !MARKET_TICKERS.includes(s));
check('universe: no duplicates (AMZN once)', new Set(MARKET_TICKERS).size === MARKET_TICKERS.length && MARKET_TICKERS.filter((s) => s === 'AMZN').length === 1);
check('universe: XYZ (Block rename) present', MARKET_TICKERS.includes('XYZ'));

// ── Gate ────────────────────────────────────────────────────────────────
{
  const q = row({});
  check('gate: fresh Tradier quote is tradeable', q.gate!.tradeable && q.gate!.state === 'delayed', q.gate);
  check('gate: venue from Tradier code', q.gate!.exchange === 'NASDAQ' && q.gate!.tvSymbol === 'NASDAQ:AAPL', q.gate);
}
{
  const q = row({ quoteTime: null, priceSource: 'finviz', exchangeCode: null });
  check('gate: no provider trade time → DATA UNAVAILABLE, not tradeable', q.gate!.state === 'unavailable' && !q.gate!.tradeable, q.gate);
}
{
  const q = row({ quoteTime: SEC(40 * 60) });
  check('gate: 40-min-old trade in regular session → STALE', q.gate!.state === 'stale' && !q.gate!.tradeable, q.gate);
}
{
  const q = row({ symbol: 'EA', exchangeCode: 'Q' });
  check('gate: EA → DELISTED, no chart link', q.gate!.state === 'inactive' && q.gate!.tvSymbol === null, q.gate);
}
{
  const q = row({ exchangeCode: 'N' });
  check('gate: provider venue contradicts registry → blocked', !q.gate!.tradeable && q.gate!.tvSymbol === null, q.gate);
}
{
  const q = row({ quoteTime: new Date('2026-10-14T20:00:00Z').toISOString() });
  const closedNow = new Date('2026-10-15T02:00:00Z'); // 22:00 ET the same day — closed
  const g = gateQuote(q, closedNow, LIMITS);
  check('gate: market closed → MARKET CLOSED, shown but not tradeable', g.state === 'closed' && !g.tradeable, g);
}

// ── stockQuality ────────────────────────────────────────────────────────
check('quality: fresh, strong tape → LOOK LONG', stockQuality(row({}), 1.5).side === 'long');
check('quality: stale → NO TRADE', stockQuality(row({ quoteTime: SEC(3600) }), 1.5).label === 'NO_TRADE');
check('quality: no timestamp → NO TRADE', stockQuality(row({ quoteTime: null }), 1.5).label === 'NO_TRADE');
check('quality: no gate at all → NO TRADE', stockQuality({ ...row({}), gate: undefined }, 1.5).label === 'NO_TRADE');
check('quality: flat day (0.00%) never picks a side', stockQuality(row({ changePercent: 0 }), 1.5).side === 'none');
check('quality: change % missing → no side', stockQuality(row({ changePercent: null }), 1.5).side === 'none');
check(
  'quality: +1.5% under both SMAs is not LONG',
  stockQuality(row({ changePercent: 1.5, sma50rel: 'below', sma200rel: 'below' }), 1.5).side !== 'long',
);
check(
  'quality: down day under both SMAs → SHORT',
  stockQuality(row({ changePercent: -2, sma50rel: 'below', sma200rel: 'below', groupStrength: 'weak' }), 1.5).side === 'short',
);

// ── At day high ─────────────────────────────────────────────────────────
{
  const g = row({}).gate!;
  check('high: last at high, high > open → true', atSessionHigh(200, 200.05, 198, g));
  check('high: 1% below the high → false', !atSessionHigh(198, 200, 197, g));
  check('high: high equals open (no move) → false', !atSessionHigh(200, 200, 200, g));
  check('high: stale quote → false', !atSessionHigh(200, 200, 198, row({ quoteTime: SEC(3600) }).gate!));
  check('high: 5-min-old print → false', !atSessionHigh(200, 200, 198, row({ quoteTime: SEC(300) }).gate!));
}

// ── TradingView ─────────────────────────────────────────────────────────
check('tv: AAPL → NASDAQ:AAPL', resolveTradingView('AAPL').tv === 'NASDAQ:AAPL');
check('tv: SPY → AMEX:SPY', resolveTradingView('SPY').tv === 'AMEX:SPY');
check('tv: EA (delisted) → no link', resolveTradingView('EA').tv === null);
check('tv: unknown ticker → no link (never bare)', resolveTradingView('ZZZQ').tv === null);
check('tv: provider venue used for an uncurated ticker', resolveTradingView('PSKY', 'NMS').tv === 'NASDAQ:PSKY');
check('tv: MNQ1! → CME_MINI:MNQ1!', futuresTradingViewSymbol('MNQ1!') === 'CME_MINI:MNQ1!');
check('tv: 6E1! → CME:6E1!', futuresTradingViewSymbol('6E1!') === 'CME:6E1!');
check('tv: GC1! → COMEX:GC1!', resolveTradingView('GC1!').tv === 'COMEX:GC1!');
check('tv: already qualified passes through', resolveTradingView('NYSE:JPM').tv === 'NYSE:JPM');

// ── Option expirations ──────────────────────────────────────────────────
{
  const exps = ['2026-10-14', '2026-10-15', '2026-10-16', 'bad'];
  const open = liveExpirations(exps, new Date('2026-10-15T18:00:00Z')); // 14:00 ET
  check('expiry: past dropped, today kept before close', open.join() === '2026-10-15,2026-10-16', open);
  const after = liveExpirations(exps, new Date('2026-10-15T20:30:00Z')); // 16:30 ET
  check('expiry: today dropped after the close', after.join() === '2026-10-16', after);
  const early = liveExpirations(['2026-11-27', '2026-12-04'], new Date('2026-11-27T18:30:00Z')); // 13:30 ET, half day (close 13:00)
  check('expiry: early-close day — today dropped after 1 PM', early.join() === '2026-12-04', early);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll quote gate checks passed.');
