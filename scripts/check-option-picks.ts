/**
 * Checks for the contract picker behind the Calls / Puts / Power Hour cards:
 * small budgets ($10–$25) must find liquid low-premium contracts, and the
 * card must show the best contract that fits.
 * Run: npx tsx scripts/check-option-picks.ts
 */
import { cheapestCost, contractForBudget, pickContracts } from '../lib/optionPicks';
import type { TradierContract } from '../lib/tradier';

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}`, extra ?? '');
  }
}

const TODAY = '2026-12-08';
function c(p: Partial<TradierContract>): TradierContract {
  return {
    symbol: 'X', expiration: '2026-12-11', strike: 100, type: 'call', delta: 0.5, gamma: null, theta: null, vega: null, iv: null,
    volume: 500, openInterest: 1000, bid: 1.0, ask: 1.05, greeksUpdated: '', ...p,
  };
}

const chain = [
  c({ strike: 100, delta: 0.52, bid: 2.4, ask: 2.45 }), // $245
  c({ strike: 103, delta: 0.3, bid: 0.9, ask: 0.95 }), // $95
  c({ strike: 106, delta: 0.24, bid: 0.22, ask: 0.24 }), // $24
  c({ strike: 108, delta: 0.21, bid: 0.09, ask: 0.1 }), // $10
  c({ strike: 110, delta: 0.12, bid: 0.04, ask: 0.05 }), // far OTM — below MIN_PICK_DELTA, out
  c({ strike: 112, delta: 0.04, bid: 0.01, ask: 0.02 }), // lottery — out
  c({ strike: 107, delta: 0.14, bid: 0.05, ask: 0.15 }), // spread 67% — out
  c({ strike: 109, delta: 0.1, bid: 0.1, ask: 0.11, volume: 5 }), // illiquid — out
  c({ strike: 105, delta: 0.22, bid: 0.15, ask: 0.16, expiration: TODAY }), // 0DTE $16
  c({ strike: 95, type: 'put', delta: -0.3, bid: 0.5, ask: 0.52 }),
];

{
  const picks = pickContracts(chain, 'call', TODAY, 240);
  const strikes = picks.map((x) => x.strike);
  check('picks: keeps $10 and $24 contracts (delta 0.21, 0.24)', strikes.includes(108) && strikes.includes(106), strikes);
  check('picks: drops delta < 0.20 (far OTM)', !strikes.includes(112) && !strikes.includes(110));
  check('picks: drops wide spread and illiquid', !strikes.includes(107) && !strikes.includes(109));
  check('picks: highest delta first', picks[0].strike === 100);
  check('picks: only the requested side', picks.every((x) => x.type === 'call'));
  check('picks: 0DTE kept with 4 h left', strikes.includes(105));
  check('picks: 0DTE dropped with 30 min left', !pickContracts(chain, 'call', TODAY, 30).some((x) => x.strike === 105));

  check('budget $10 → the $10 contract', contractForBudget(picks, 10, TODAY)?.strike === 108, contractForBudget(picks, 10, TODAY));
  check('budget $25 → best delta that fits ($24, delta 0.24)', contractForBudget(picks, 25, TODAY)?.strike === 106, contractForBudget(picks, 25, TODAY));
  check('budget $100 → $95 contract', contractForBudget(picks, 100, TODAY)?.strike === 103);
  check('budget $250 → near-the-money', contractForBudget(picks, 250, TODAY)?.strike === 100);
  check('budget $16 → prefers the $10 3-day over the $16 same-day', contractForBudget(picks, 16, TODAY)?.strike === 108);
  const no10 = picks.filter((x) => x.strike !== 108);
  check('budget $16 → same-day only when nothing longer fits', contractForBudget(no10, 16, TODAY)?.strike === 105, contractForBudget(no10, 16, TODAY));
  check('budget $5 → nothing, cheapest is $10', contractForBudget(picks, 5, TODAY) === null && cheapestCost(picks) === 10);

  // Per-quote freshness: with a freshness gate, quotes need recent bid AND ask timestamps.
  const now = new Date('2026-12-10T15:00:00Z');
  const at = (sec: number) => new Date(now.getTime() - sec * 1000).toISOString();
  const timed = [
    c({ strike: 100, delta: 0.5, bid: 1, ask: 1.02, bidTime: at(10), askTime: at(20) }),
    c({ strike: 101, delta: 0.45, bid: 1, ask: 1.02, bidTime: at(10), askTime: at(900) }), // stale ask
    c({ strike: 102, delta: 0.4, bid: 1, ask: 1.02 }), // no timestamps
  ];
  const ok = pickContracts(timed, 'call', TODAY, 240, { now, maxAgeSec: 300 }).map((x) => x.strike);
  check('fresh: keeps recent two-sided quote', ok.includes(100), ok);
  check('fresh: drops stale ask', !ok.includes(101));
  check('fresh: drops missing quote timestamps', !ok.includes(102));
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll option pick checks passed.');
