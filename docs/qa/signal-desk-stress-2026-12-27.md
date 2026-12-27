# Signal desk seeded stress run — 2026-12-27

Baseline: `70bafd0995ea69cda65994df6d9eb7b6375ba048` (production at test time). Candidate: this branch.

Seed: 20261227; 10,000 scenarios per suite; 160,000 per version (320,000 across both). Deliberately balanced fault injections and random OHLCV paths, not representative frequency estimates. No historical options quotes, order execution, live provider load, browser automation or P&L validation.

| Suite | Before | Candidate |
|---|---:|---:|
| Signal Desk | 8,500/10,000 | 10,000/10,000 |
| Smart Flow v4 | 10,000/10,000 | 10,000/10,000 |
| Calls/Puts trade plans | 10,000/10,000 | 10,000/10,000 |
| Option contract screen | 8,572/10,000 | 10,000/10,000 |
| Premium exit targets | 10,000/10,000 | 10,000/10,000 |
| Power Hour | 10,000/10,000 | 10,000/10,000 |
| GEX and opening range | 10,000/10,000 | 10,000/10,000 |
| Moonshot discovery | 7,500/10,000 | 10,000/10,000 |
| Market Radar and news | 10,000/10,000 | 10,000/10,000 |
| 11:30 forecasting and models | 10,000/10,000 | 10,000/10,000 |
| Session clocks, holidays and 0DTE | 10,000/10,000 | 10,000/10,000 |
| Robinhood BOATS | 8,750/10,000 | 10,000/10,000 |
| Overnight swing contracts and monitoring | 4,000/10,000 | 10,000/10,000 |
| Crash pricing and risk | 10,000/10,000 | 10,000/10,000 |
| Pre-Market Sniper | 4,445/10,000 | 10,000/10,000 |
| Provider payload normalization | 8,572/10,000 | 10,000/10,000 |

## Reproduced baseline failures

- Signal Desk: entered plan price retreated below trigger (500 injected cases)
- Signal Desk: entry event precedes setup creation (500 injected cases)
- Signal Desk: future internal flow timestamps (500 injected cases)
- Option contract screen: invalid contract passes case 9 (714 injected cases)
- Option contract screen: invalid contract passes case 11 (714 injected cases)
- Moonshot discovery: invalid moonshot option gate 6 (1,250 injected cases)
- Moonshot discovery: invalid moonshot option gate 7 (1,250 injected cases)
- Robinhood BOATS: BOATS verification 7 (1,250 injected cases)
- Overnight swing contracts and monitoring: swing contract rejection 1 (1,000 injected cases)
- Overnight swing contracts and monitoring: swing contract rejection 2 (1,000 injected cases)
- Overnight swing contracts and monitoring: swing contract rejection 3 (1,000 injected cases)
- Overnight swing contracts and monitoring: swing contract rejection 4 (1,000 injected cases)
- Overnight swing contracts and monitoring: swing contract rejection 6 (1,000 injected cases)
- Overnight swing contracts and monitoring: future overnight print considered current (1,000 injected cases)
- Pre-Market Sniper: premarket contract rejection 2 (1,111 injected cases)
- Pre-Market Sniper: premarket contract rejection 4 (1,111 injected cases)
- Pre-Market Sniper: premarket contract rejection 5 (1,111 injected cases)
- Pre-Market Sniper: premarket contract rejection 6 (1,111 injected cases)
- Pre-Market Sniper: premarket contract rejection 7 (1,111 injected cases)
- Provider payload normalization: missing ticker retained (1,428 injected cases)

## Reproduction

`npm run test:stress` (default 10,000 per suite). To persist JSON: `OUT=/tmp/tradevi-stress.json npm run test:stress`. Set `SEED` for a new deterministic seed; `CASES` for smoke testing; `ONLY` for comma-separated suite names.

The retreat rule is a deliberately stricter Command policy, not a statistical discovery. Synthetic regressions do not establish trade profitability. Keep the 11:30 research restrictions and overnight swing research-only policy. The six midpoint models and 18 research variants are rotated within the 10,000 forecast scenarios, not 10,000 per variant.

Independent seed 927539: 1,000 cases per suite (16,000 total), all passed; same fault classes, new randomized values and paths.

### Additional model-matrix and prior-session stress

- Seed 112301: 180,000 11:30 scenarios passed (10,000 per each of 18 fixed research variants; 30,000 per each of six baseline model types). This matrix tests causality and safety, not real price prediction. Matched-volume observations in this matrix deliberately lacked prior-history data.
- A separate 10,000-case matched-volume baseline test with genuinely distinct synthetic historical days detected 5,000 duplicate-day false qualifications (the high-volume cases when the same historical day was repeated). The deployed frozen opening-range model is not affected.
- After requiring distinct full prior trading dates, all 10,000 matched-volume scenarios passed, with zero duplicate-history qualifications; the 10,000-case 11:30 suite and existing midpoint regression script also passed after that final change.
- Reproduce the specialized check with `npx tsx scripts/stress-matched-volume.ts`.
