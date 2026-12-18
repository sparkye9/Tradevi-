# Option research and replay
Calls / Puts and Power Hour show premium scenarios on fresh affordable candidates, using European Black-Scholes fitted to the quoted mid, cash-close time, constant 4% rate, no dividends, current spread and estimated $0.10 round-trip fees. Five-, 15- and 30-minute scenarios use a one-sigma underlying move, flat and 25% relative IV reduction. These are sensitivities, not forecasts or executable bids; American exercise and discrete dividends are not modeled. The quote must be at most 60 seconds old. No automated execution is changed.

Gross strike gamma uses reported chain gamma and OI, multiplied by 100 × spot² × 1%. It is not signed dealer gamma, a call/put wall prediction, or a real-time inventory measure. Provider Greeks/OI may lag; coverage is shown for the fetched expirations only.

Regular-session SPY/QQQ/IWM/XLF relative volume compares the most recent complete five-minute bucket with matching prior regular-session buckets (minimum 3, up to 5). Missing history returns unavailable. It is separate from the existing within-session tape indicator.

## Historical replay
Run `npx tsx scripts/backtest/options-replay.ts quotes.json intents.json`. Quotes: array of {contract, at (ISO timestamp), bid, ask, bidSize, askSize}. Intents: array of {contract, signalAt, exitAt, limit, expiresAt}. Use point-in-time signals and real archived quote snapshots. A one-contract entry requires displayed ask size, limit crossing, and a snapshot after one-second latency; sale uses displayed bid size after exit plus latency. Both must occur within 30 seconds of eligibility. Missing exits are unresolved, not assumed winners or losses. Closed P/L excludes unresolved trades; report their premium separately. Queue position, quote flicker, partial fills, assignment and market impact are not modeled. No historical options dataset is bundled; deterministic synthetic fixtures only validate mechanics. Never promote a strategy from synthetic results.


## Expiration modes
- All expirations, exact 0 calendar DTE, exact 1 calendar DTE, or expiry on the next exchange trading day. A Friday-to-Monday expiry is shown as 3DTE, never mislabeled 1DTE. No replacement expiration is silently selected in a restricted mode.
- Same-day candidates have an additional display-time gate in every mode: regular session 9:40 ET through at least 60 minutes before cash close (including early close), absolute delta at least 0.25, volume at least 100, spread no more than 15% of ask and $0.03. These are conservative, uncalibrated research rules, not a claim of a profitable edge.
- A quote must still pass both bid and ask timestamp checks and fit the selected budget. Watchlist rows are not entry signals; the existing underlying no-chase entry condition is unchanged. The budget excludes fees. No order placement is added.
