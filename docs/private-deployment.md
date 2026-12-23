# Password-free TradeVi scanners with Vercel Authentication

Do not enable the private-feed mode on a publicly accessible deployment.

1. In the TradeVi project's Vercel **Settings → Deployment Protection**, enable **Vercel Authentication → All Deployments**. Ensure no public deployment exceptions or untrusted protection-bypass links exist. Restrict team access to the market-data subscriber.
2. Verify from a signed-out browser that the production domain and API URLs (including /api/moonshot, /api/market-radar and /api/robinhood-overnight) reject unauthenticated requests or redirect to Vercel login. Also check deployment and preview aliases.
3. Add `TRADEVI_PRIVATE_DEPLOYMENT=vercel-authenticated` in the **Production** environment only, with Vercel's automatically exposed system environment variables enabled. Redeploy. Existing provider keys remain server-only; no scanner-specific password is necessary.
4. In your signed-in browser, verify the three private-feed pages: Finnhub shows connected, BOATS shows current session quote status, no Unlock or Lock buttons appear, and visible Robinhood Overnight refreshes approximately every 30 seconds. Keep timestamps, freshness and quote-only logic intact. Verify the signed-out API checks again.
5. Existing TradingView external webhook senders may need reconfiguration because deployment protection applies before application routes; do not publish a bypass token. Check scheduled recordings and other integrations after enabling protection.

The opt-in is recognized only in Vercel Production; previews, local development and deployments without the exact flag keep the original private access-key checks and public fallbacks. No client header can enable deployment mode. The flag is an operational assertion, not proof of protection; Vercel Authentication must remain enabled. Before removing Vercel Authentication, remove the flag, redeploy, and verify private feeds remain locked without a valid access key. Old deployments built with the flag must remain protected or be removed. The app does not grant public access to licensed Finnhub/BOATS data.

Reference: https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication
