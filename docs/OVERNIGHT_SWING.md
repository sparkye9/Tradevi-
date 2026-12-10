# Overnight Options Swing

Page: `/overnight-swing` · API: `GET /api/options/overnight-swing` · Code: `lib/overnightSwing/*`

The workflow buys an option into the close (3:45 PM until 3 minutes before the symbol's options cutoff) and exits it the next trading morning (9:30–10:00 AM ET). Every number comes from a provider response. When nothing passes every gate, the answer is **NO QUALIFYING CONTRACT — PRESERVE CAPITAL.**

## Audit findings

| # | Finding | Status | Change |
|---|---|---|---|
| 1 | Contracts attached only in regular hours | Confirmed. Correct for intraday scalps; the overnight swing needed its own flow | The new flow selects contracts 3:45 PM–cutoff. Callouts also attach contracts in the 7:30–9:25 AM extended options session for Robinhood-eligible underlyings |
| 2 | Power Hour exits by 3:20 | Confirmed, by design: Power Hour is an intraday futures tool | Left unchanged (it is not an overnight strategy). Overnight swing is a separate workflow |
| 3 | Tradier fetcher only nearest expiration | Confirmed | New `fetchChainsInRange` fetches every expiration in a DTE range in parallel and reports failed ones |
| 4 | Penny mode only 2 expirations | Confirmed | Now the nearest 3 within 14 DTE |
| 5 | Filters use mid instead of ask | Confirmed (`minMid`/`maxMid`) | Replaced with `minAsk`/`maxAsk`. Missing volume/OI is now a rejection, not a pass |
| 6 | Min delta 0.08 admits far-OTM | Confirmed (callouts + `pickContracts`) | Raised to `MIN_PICK_DELTA = 0.20` |
| 7 | BOATS limited to 4 tickers | Confirmed (free plan: 50 req/h, one request per ticker) | Found that `/boats/?tickers=a,b,c` returns snapshots for many tickers in one request. Overnight monitoring of the whole watchlist costs 1 request per refresh |
| 8 | BOATS gives underlying, not options | Confirmed (provider limitation) | Overnight option values are Black-Scholes estimates, always labeled THEORETICAL |
| 9 | No per-quote bid/ask freshness | Confirmed | Tradier `bid_date`/`ask_date` are now carried on every contract and gated (callouts: 120 s regular / 300 s extended; swing: 180 s) |
| 10 | Extended options hours underused | Confirmed | Per-symbol eligibility registry; 4:00–4:15 late close for eligible ETFs; 7:30–9:25 for extended-hours-eligible symbols in callouts |

## Options-hours eligibility (Robinhood chain flags, read 2026-12-10)

- **Late close to 4:15 PM ET** (1:15 PM on early-close days): SPY, QQQ, IWM, DIA, IBIT, XLF, KRE, SMH, SOXL, XLK, VIXY, UVXY.
- **4:00 PM cutoff**: BITO, MARA, RIOT, CLSK, COIN, SOXS, NVDA, AMD.
- **Extended-hours flag** (7:30–9:25 AM session): SPY, QQQ, IWM, XLF, NVDA, AMD.

The registry lives in `lib/overnightSwing/hours.ts`. It must be re-verified, because broker flags change. Unknown symbols never get late-close treatment.

## Contract gates (none are relaxed silently)

- **Expiration:** 1–14 DTE; same-day expirations and any expiring on or before the exit day are rejected.
- **Quote:** bid > 0, a two-sided market, and bid and ask timestamps each ≤ 180 s old.
- **Delta:** |delta| between 0.20 and 0.80 (0.25–0.60 preferred).
- **Liquidity:** volume ≥ 50, OI ≥ 100.
- **Spread:** ≤ $0.05 and ≤ 20% of the ask ($0.03 preferred).
- **Cost:** ask × 100 + $0.05 estimated fee ≤ budget.
- **Limit price:** mid + ¼ spread, rounded to the symbol's tick and kept within bid–ask.

## Score (provisional — not a probability)

- **Weights:** structure 25, momentum/volume 20, liquidity 20, drivers/catalysts 15, greeks/expiration 10, reward:risk 10.
- **Gates** (hours, underlying freshness, contract, driver not opposed, band) override the score.
- **ACTIONABLE** requires every gate passing and the **STRONG (80+)** band. WATCH (65–79) is for watching only.

## Simulation (underlying-only + theoretical) — see `overnight-swing-simulation-2026-12-10.md`

- **Data:** Tiingo IEX 1-minute bars (regular session only), Oct 29 – Dec 10 2026. Symbols: SPY, QQQ, IWM, NVDA, AMD, IBIT, XLF, KRE, MARA, RIOT, SOXS. Run with `DATA=<dir> npx tsx scripts/overnight-swing/simulate.ts`.
- **Not testable here:**
  - There are **no historical option quotes**, so option results are THEORETICAL (IV assumed = realized vol × 1.1).
  - 4:05 / 4:12 PM entries are skipped because IEX has no post-close bars.
  - Driver alignment and the calendar are not in the simulation.
- **Result:** no positive out-of-sample edge.
  - 3:55 PM → 9:45 AM underlying expectancy is −0.2% per signal out-of-sample.
  - Higher structure/momentum scores did *worse* (calibration table in the results).
  - With a $30 or $50 budget, the model found no affordable |delta| ≥ 0.20 contract in 79% / 58% of signals. SPY/QQQ/IWM/NVDA/AMD essentially never fit; only cheap underlyings do.
- **Consequence:** the strict STRONG-only gate. The sample is six weeks, so the score must not be tuned to it. Recalibrate once forward results (real fills) accumulate.

## API

See the header of `app/api/options/overnight-swing/route.ts`.

- **Scan:** `?budget=&symbol=&minDte=&maxDte=&minDelta=&refresh=1`
  - Validated: minDelta can only be raised; unknown symbols return 400.
  - Rate-limited per IP and cached 60 s.
- **Monitor:** `?mode=monitor&symbols=...` plus optional position fields.
  - Uses one Tiingo BOATS request per 10 minutes (8 PM–4 AM), otherwise Tradier.
- **Provider health states:** Connected, Disconnected, Delayed, Rate limited, Unauthorized, Stale, Unsupported.
- No credentials appear in any response.
