# TradeV V2 — implementation and audit tracker

Status: draft, not deployed. This is a source audit and research scaffold, not evidence of profitability.

| Phase | Findings / deliverable | Remaining acceptance criteria |
|---|---|---|
| 1 Audit | README, crash config, contracts, chains, snapshots, and separate bot CLI/runbook reviewed. Midpoint-based budget, soft liquidity, missing per-side timestamps, incomplete expiration sampling identified. | Full repository inventory, runtime traces, private fill reconciliation. |
| 2 Data/latency | Design: persistent entitled stream, provider event time plus receipt time, stale/delayed fail closed, per-stage latency p50/p95/p99. | Live feed credentials, entitlement verification, instrument IDs, streaming worker, reconnect and rate-limit tests. |
| 3 Sniper | Existing confirmed five-minute signals preserved; faster features are research hypotheses only. | Event-time bar builder, strategy-specific walk-forward evaluation. |
| 4 Radar | Separate bot repo includes pure research state transition scaffold. | Streaming integration, TTL and deduplication. |
| 5 Small accounts | Explicit ask-based all-in budget and configurable fee fields in crash contract evaluator. | UI fee entry, multiplier metadata, full execution eligibility separate from research. |
| 6 Crash | Preserve existing categories, pricing, point-in-time safeguards. | Rate-of-change calibration and no-crash scenarios; historical data coverage review. |
| 7 Hidden/premarket | Separate bot repo includes premarket gap, range, relative volume, VWAP proxy, large-print share and approximate quote-side imbalance. | Licensed feeds, timestamp alignment, baseline storage, live dashboard. |
| 8 Risk | Draft bot changes preserve independent budgets, reject poor contracts, avoid auto-adoption of manual positions, disable live CLI on draft branch. | Broker approval, ownership reconciliation, pending exposure, session checks, cancel/fill handling. |
| 9 Replay | Offline ask-in/bid-out primitive and synthetic tests in bot. | Actual historical NBBO/size, chronological folds, cost and latency sensitivity, full comparisons. |
| 10 Reporting | This tracker and proposed research fields. | Authenticated UI, event log and latency report, no private account data on public site. |
| 11 Security | Public/private separation identified; avoid logging account IDs and secrets. | Full history secret scan, private state migration, credential rotation where required, licensing review. |

## Premarket design
Monitor SPY, QQQ, IWM and optionally liquid sector/stock underlyings from 04:00 ET when feed coverage permits. Build session high/low, prior-day high/low, gap, premarket volume relative to same elapsed minute on prior sessions, VWAP proxy, relative strength and observable trade/quote activity. Large trades and put volume do not identify institutions or their intent. Mark unknown or delayed data. Prepare eligible instruments before signals; never authorize an order from a provisional state.

Exchange/broker hours must both be checked: https://robinhood.com/us/en/support/articles/options-trading-hours/ and https://www.cboe.com/notices/content/?id=62044 . Tradier streaming: https://docs.tradier.com/brokerage-api/streaming . Extended-hours execution is not assumed; broker eligibility, executable quotes, liquidity and approval are necessary. Do not use an assumed fixed session calendar for execution.

## Required before merge
Run npm test, npx tsc --noEmit, npm run build. Verify all new budget cases, existing historical score fixtures and UI behavior. Do not publish private fills, logs, account identifiers or broker credentials. No live order infrastructure belongs in the public dashboard. No claim of validated trading edge.
