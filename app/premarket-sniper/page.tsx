'use client';
import { useState } from 'react';
import Link from 'next/link';

// TradeV Premarket Sniper — strategy specification and shadow-mode settings.
// Not connected to any brokerage. The bot runs this strategy in shadow mode only.

const SCHEDULE: [string, string][] = [
  ['8:00 PM (prior evening)', 'Robinhood overnight equity research (eligible symbols)'],
  ['8:15 PM (prior evening)', 'Index options session: research only; not part of morning Sniper'],
  ['9:00 PM (prior evening)', 'Nasdaq / NYSE Arca overnight equities: research context'],
  ['3:00 AM', 'Analyze London and overnight market activity'],
  ['4:00 AM', 'Begin equity premarket monitoring'],
  ['6:00 AM', 'Identify unusual volume and developing structure'],
  ['7:00 AM', 'Prepare research candidates and proposed limit prices'],
  ['7:30 AM', 'Eligible equity options trading session begins'],
  ['7:30–8:45 AM', 'Proposed entry window, subject to approval and validation'],
  ['9:00 AM', 'Target exit time'],
  ['9:15 AM', 'Escalate any unresolved positions'],
  ['9:25 AM', 'Premarket equity options session ends'],
  ['9:30 AM', 'Regular market opens'],
];

const EVALUATES = [
  'Institutional activity proxies and unusual volume',
  'Premarket liquidity sweeps',
  'Break of structure and change of character',
  'Fair value gaps and displacement',
  'Relative strength and weakness',
  'VWAP reclaims and rejections',
  'Option liquidity, spreads and executable prices',
];

type Direction = 'both' | 'calls' | 'puts';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1"><dt className="text-xs text-gray-400">{label}</dt><dd className="text-sm">{children}</dd></div>;
}

export default function PremarketSniperPage() {
  const [direction, setDirection] = useState<Direction>('both');
  const [entry, setEntry] = useState('07:30');
  const [exit, setExit] = useState('09:00');
  const [budget, setBudget] = useState(20);
  const [copied, setCopied] = useState('');

  const validBudget = Number.isFinite(budget) && budget >= 1 && budget <= 20;
  const validTimes = entry >= '07:30' && entry < '08:45' && exit > entry && exit <= '09:15';
  const yaml = `premarket_sniper:\n  mode: shadow\n  direction: ${direction}\n  entry_start: "${entry}"\n  entry_end: "08:45"\n  exit_time: "${exit}"\n  escalate_time: "09:15"\n  session_end: "09:25"\n  max_trade_usd: ${validBudget ? budget : 20}\n  order_type: limit\n  overnight_holding: false`;

  async function copy() {
    try { await navigator.clipboard.writeText(yaml); setCopied('Copied'); }
    catch { setCopied('Copy failed — select the text below instead'); }
  }

  const btn = (d: Direction, label: string) => (
    <button key={d} type="button" onClick={() => setDirection(d)} aria-pressed={direction === d}
      className={`px-3 py-1.5 rounded-lg text-sm border ${direction === d ? 'border-tv-amber text-white bg-white/5' : 'border-tv-border text-gray-400'}`}>{label}</button>
  );

  return <section className="space-y-6 max-w-5xl">
    <header>
      <h1 className="text-2xl font-bold">Premarket Sniper</h1>
      <p className="text-gray-400 mt-2">A dedicated premarket scalping strategy: capture early moves and close before the regular open. Runs independently of the crash Put Hunter and the afternoon Power Hour.</p>
      <p className="text-sm text-tv-amber mt-2">Execution mode: shadow testing. Hypothetical trades only — nothing here is connected to a brokerage.</p>
    </header>

    <div className="rounded-xl border border-tv-border p-4 text-sm text-gray-300 space-y-1">
      <p>Robinhood supports premarket stock and ETF options trading from <b>7:30 AM to 9:25 AM ET</b> using extended-hours limit orders. SPX, XSP, VIX and RUT have a separate 8:15 PM–9:25 AM overnight session. Stock/ETF options do not generally trade at 9 PM.</p>
      <p><Link href="/market-hours" className="text-tv-purple underline">View overnight and broker session clocks</Link>. This configuration remains morning-only.</p>
      <p className="text-gray-500">Check current hours: <a className="underline" href="https://robinhood.com/us/en/support/articles/options-trading-hours/" target="_blank" rel="noreferrer">Robinhood options trading hours</a>.</p>
    </div>

    <div className="rounded-xl border border-tv-border p-4 space-y-3">
      <h2 className="font-semibold">Hypothetical options trade — illustrative prices</h2>
      <div className="grid grid-cols-3 gap-3 text-center">
        <div><p className="text-xs text-gray-400">Entry cost</p><p className="text-2xl font-bold">$10</p></div>
        <div><p className="text-xs text-gray-400">Exit proceeds</p><p className="text-2xl font-bold">$27</p></div>
        <div><p className="text-xs text-gray-400">Hypothetical profit</p><p className="text-2xl font-bold text-emerald-400">+$17</p></div>
      </div>
      <p className="text-xs text-gray-500">One standard contract, assuming both orders fill at the illustrated prices, before fees. A loss is also possible.</p>
    </div>

    <div className="rounded-xl border border-tv-border p-4">
      <h2 className="font-semibold mb-3">Proposed bot schedule</h2>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-gray-400"><th className="py-1 pr-4 font-normal">Time (ET)</th><th className="py-1 font-normal">Bot activity</th></tr></thead>
        <tbody>{SCHEDULE.map(([t, a]) => <tr key={t} className="border-t border-tv-border"><td className="py-1.5 pr-4 whitespace-nowrap font-mono">{t}</td><td className="py-1.5">{a}</td></tr>)}</tbody>
      </table>
    </div>

    <div className="rounded-xl border border-tv-border p-4 space-y-4">
      <h2 className="font-semibold">Premarket Sniper configuration</h2>
      <p className="text-xs text-gray-400">Proposed research settings — not connected to your brokerage.</p>
      <dl className="grid gap-4 sm:grid-cols-2">
        <Field label="Strategy direction"><div className="flex gap-2 flex-wrap">{btn('both', 'Calls & puts')}{btn('calls', 'Calls')}{btn('puts', 'Puts')}</div></Field>
        <Field label="Earliest entry"><input type="time" value={entry} min="07:30" max="08:44" onChange={e => setEntry(e.target.value)} className="bg-transparent border border-tv-border rounded px-2 py-1" /></Field>
        <Field label="Target exit time"><input type="time" value={exit} min="07:31" max="09:15" onChange={e => setExit(e.target.value)} className="bg-transparent border border-tv-border rounded px-2 py-1" /></Field>
        <Field label="Maximum research trade budget ($)"><input type="number" min={1} max={20} step={1} value={budget} onChange={e => setBudget(Number(e.target.value))} className="bg-transparent border border-tv-border rounded px-2 py-1 w-24" /></Field>
        <Field label="Order type"><b>Limit only</b></Field>
        <Field label="Overnight holding"><b>Not intended</b></Field>
        <Field label="Execution mode"><b>Shadow testing</b></Field>
      </dl>
      {!validBudget && <p role="alert" className="text-sm text-red-400">Budget must be between $1 and $20 (the bot's per-trade maximum).</p>}
      {!validTimes && <p role="alert" className="text-sm text-red-400">Entry must be 7:30–8:44 AM and the exit after entry, no later than 9:15 AM.</p>}
      <div className="flex items-center gap-3"><button type="button" onClick={copy} disabled={!validBudget || !validTimes} className="px-3 py-1.5 rounded-lg border border-tv-border text-sm disabled:opacity-40">Copy proposed configuration</button><span className="text-xs text-gray-400" aria-live="polite">{copied}</span></div>
      <pre className="text-xs bg-black/30 rounded p-3 overflow-x-auto">{yaml}</pre>
    </div>

    <div className="rounded-xl border border-tv-border p-4">
      <h2 className="font-semibold mb-2">What the bot evaluates</h2>
      <ul className="list-disc pl-5 text-sm space-y-1">{EVALUATES.map(x => <li key={x}>{x}</li>)}</ul>
      <p className="text-sm text-gray-400 mt-3">The shadow test also records what each position would have shown at 9:45 and 10:00 AM, to compare exiting before the opening bell with holding through the open.</p>
    </div>

    <div className="rounded-xl border border-red-500/40 p-4 text-sm">
      <h2 className="font-semibold mb-1">Critical safeguard</h2>
      <p>A sell limit order does not guarantee an exit. The system must verify actual fills, flag unresolved positions, and never assume it is flat simply because it submitted a sell order.</p>
    </div>

    <p className="text-xs text-gray-500">Not financial advice. Large prints and volume proxies do not identify institutions or predict direction.</p>
  </section>;
}
