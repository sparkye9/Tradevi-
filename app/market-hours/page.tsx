import MarketStatusBanner from '@/components/ui/MarketStatusBanner';
import Link from 'next/link';

export default function MarketHoursPage() {
  return <section className="space-y-5 max-w-5xl">
    <header><h1 className="text-2xl font-bold">Overnight & Market Hours</h1><p className="text-sm text-gray-400 mt-2">Separate US equity exchange, Robinhood and futures schedules. All times Eastern. Schedule, not a live exchange status feed.</p></header>
    <MarketStatusBanner full />
    <div className="card space-y-3">
      <h2 className="font-semibold">Evening-to-morning research timeline</h2>
      <div className="space-y-2 text-sm">{[
        ['6:00 PM','CME equity-index futures normal session resumes (Sunday–Thursday).'],
        ['8:00 PM','Robinhood 24 Hour Market for eligible stocks and ETFs; exchange pause on normal weekdays.'],
        ['8:15 PM','Eligible Robinhood index option overnight session.'],
        ['9:00 PM','Nasdaq and NYSE Arca overnight equity session.'],
        ['4:00 AM','Equity premarket; keep overnight observations separate from premarket volume.'],
        ['7:30 AM','Eligible equity and ETF options premarket.'],
        ['8:00 AM','Premarket research review.'],
        ['9:00 AM','Premarket Sniper target exit review (shadow only).'],
        ['9:15 AM','Review unresolved positions; no guaranteed exit.'],
        ['9:25 AM','Extended options morning window ends.'],
        ['9:30 AM','Regular equity session begins.'],
      ].map(([t,d])=><div key={t} className="grid grid-cols-[90px_1fr] gap-3 border-t border-tv-border pt-2"><span className="font-mono text-tv-purple">{t}</span><span>{d}</span></div>)}</div>
    </div>
    <div className="card space-y-2 text-sm"><h2 className="font-semibold">Research tools</h2>
      <Link className="block text-tv-purple" href="/premarket">Premarket Intelligence</Link>
      <Link className="block text-tv-purple" href="/premarket-sniper">Premarket Sniper</Link>
      <Link className="block text-tv-purple" href="/futures">Futures Analysis</Link>
      <p className="text-gray-400">New trading hours do not supply new market data automatically. Verify overnight coverage, quote timestamp, actual spreads and broker permission. No orders or risk limits are changed.</p>
    </div>
    <div className="card text-xs space-y-2"><h2 className="font-semibold text-sm">Official schedules</h2>
      <a className="block underline" href="https://www.nasdaq.com/23-5-trading" target="_blank" rel="noreferrer">Nasdaq 23/5</a>
      <a className="block underline" href="https://www.nyse.com/trade/hours-calendars" target="_blank" rel="noreferrer">NYSE hours and holidays</a>
      <a className="block underline" href="https://robinhood.com/us/en/support/articles/24hour-market/" target="_blank" rel="noreferrer">Robinhood 24 Hour Market</a>
      <a className="block underline" href="https://robinhood.com/us/en/support/articles/options-trading-hours/" target="_blank" rel="noreferrer">Robinhood option hours</a>
    </div>
  </section>
}
