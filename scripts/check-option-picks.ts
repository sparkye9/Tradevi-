/**
 * Checks for the contract picker behind the Calls / Puts / Power Hour cards:
 * small budgets ($10–$25) must find liquid low-premium contracts, and the
 * card must show the best contract that fits.
 * Run: npx tsx scripts/check-option-picks.ts
 */
import { cheapestCost, contractForBudget, pickContracts, canOpenPlan, expiryCandidates, expiryLabel } from '../lib/optionPicks';
import { nextTradingDay } from '../lib/marketData/session';
import type { TradierContract } from '../lib/tradier';
import type { PlannedTrade } from '../lib/tradePlan';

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

{
  const crowded = Array.from({length: 60}, (_, i) => c({symbol: 'expensive' + i, delta: 0.6, bid: 2, ask: 2.02}));
  crowded.push(c({symbol: 'affordable', delta: 0.21, bid: 0.09, ask: 0.10}));
  check('budget search does not truncate affordable contracts', contractForBudget(pickContracts(crowded, 'call', TODAY, 240), 10, TODAY)?.symbol === 'affordable');
  check('cheap 50% spread rejected', pickContracts([c({bid: 0.05, ask: 0.10})], 'call', TODAY, 240).length === 0);
  const now = new Date('2026-12-08T15:00:00Z');
  const plan = {active: true, status: 'SETUP', side: 'call', entry: 100, stop: 99, events: []} as unknown as PlannedTrade;
  check('near-entry setup eligible', canOpenPlan(plan, 100.1, now));
  check('chased price blocked', !canOpenPlan(plan, 100.5, now));
  check('runner blocked for new entry', !canOpenPlan({...plan,status:'T1 HIT'},100,now));
  const entered = {...plan, createdAt:'2026-12-08T14:58:00Z', status:'ENTERED' as const, events: [{type:'ENTRY' as const, at:'2026-12-08T14:59:00Z', price:100, note:''}]};
  check('recent entry near trigger eligible', canOpenPlan(entered,100.1,now));
  check('old entry blocked', !canOpenPlan(entered,100.1,new Date('2026-12-08T15:05:00Z')));
}
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}



// Explicit expiration modes. Friday's following session is Monday, not 1DTE.
{
  const now = new Date('2026-12-18T15:00:00Z');
  const gate = {now, maxAgeSec:60};
  const friday = c({symbol:'fri', expiration:'2026-12-18', delta:.28, bid:.19, ask:.20, bidTime:now.toISOString(), askTime:now.toISOString()});
  const monday = {...friday,symbol:'mon',expiration:'2026-12-21'};
  const tuesday = {...friday,symbol:'tue',expiration:'2026-12-22'};
  const options = [friday,monday,tuesday];
  check('0DTE exact same-day expiry', expiryCandidates(options,'0dte',gate).map(x=>x.symbol).join() === 'fri');
  check('no Friday 1DTE substitution', expiryCandidates(options,'1dte',gate).length === 0);
  check('Friday next trading session is Monday (3 calendar DTE)', expiryCandidates(options,'next-session',gate).map(x=>x.symbol).join() === 'mon' && expiryLabel('2026-12-18',monday.expiration)==='3DTE');
  check('0DTE stricter delta gate', expiryCandidates([{...friday,delta:.21}],'0dte',gate).length===0);
  check('0DTE spread gate even in all mode', expiryCandidates([{...friday,bid:.16}],'all',gate).length===0);
  check('0DTE volume gate', expiryCandidates([{...friday,volume:99}],'0dte',gate).length===0);
  check('same-day quote staleness', expiryCandidates(options,'0dte',{now:new Date(now.getTime()+61_000),maxAgeSec:60}).length===0);
  for (const iso of ['2026-12-18T14:35:00Z','2026-12-18T20:01:00Z','2026-12-18T13:00:00Z','2026-12-18T21:01:00Z']) {
    const at=new Date(iso);
    check('0DTE unavailable outside conservative entry window - '+iso, expiryCandidates([{...friday,bidTime:iso,askTime:iso}],'0dte',{now:at,maxAgeSec:60}).length===0);
  }
  const thursday = '2026-12-17T15:00:00Z';
  const gateThu={now:new Date(thursday),maxAgeSec:60};
  check('Thursday 1DTE finds Friday', expiryCandidates([{...friday,bidTime:thursday,askTime:thursday}],'1dte',gateThu).length===1);
  check('holiday/weekend next session handled', nextTradingDay('2026-12-24')==='2026-12-28');
}
if (failed) process.exit(1);

console.log('All option pick and expiration checks passed.');

