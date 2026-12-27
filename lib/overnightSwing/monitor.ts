/**
 * Overnight monitoring and next-day exit plan for a position the user
 * recorded manually. Overnight data is the UNDERLYING only (Tiingo BOATS);
 * listed options do not trade overnight, so every option value here is a
 * THEORETICAL Black-Scholes estimate at the entry IV — never a quote.
 */
import { bsPrice, yearsToExpiry } from './blackScholes';
import { EXIT_END, EXIT_START, fmtEt } from './hours';

export interface RecordedPosition {
  symbol: string;
  side: 'call' | 'put';
  strike: number;
  expiration: string;
  /** Premium paid per share. */
  entryPrice: number;
  entryUnderlying: number;
  invalidation: number;
  target: number | null;
  /** IV at entry (decimal), used for the theoretical estimate. */
  iv: number | null;
  /** When the position was opened (ISO). Lets the estimate include time decay since entry. */
  enteredAt?: string | null;
}

export interface UnderlyingPrint {
  price: number;
  /** ISO time of the last sale. */
  time: string;
  source: string;
}

export type ThesisStatus = 'INTACT' | 'INVALIDATED' | 'TARGET REACHED' | 'NO DATA' | 'STALE';

export interface MonitorResult {
  status: ThesisStatus;
  underlying: number | null;
  underlyingTime: string | null;
  ageSec: number | null;
  changeFromEntryPct: number | null;
  distanceToInvalidationPct: number | null;
  theoretical: { value: number; pnl: number; pnlPct: number; label: string } | null;
  notes: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** An overnight print older than this is shown as stale. */
export const OVERNIGHT_MAX_AGE_SEC = 15 * 60;

export function monitorPosition(pos: RecordedPosition, print: UnderlyingPrint | null, now: Date): MonitorResult {
  const notes: string[] = [];
  if (!print || !Number.isFinite(print.price) || !(print.price > 0)) return { status: 'NO DATA', underlying: null, underlyingTime: null, ageSec: null, changeFromEntryPct: null, distanceToInvalidationPct: null, theoretical: null, notes: ['No overnight print for this underlying.'] };
  const ageSec = Math.round((now.getTime() - Date.parse(print.time)) / 1000);
  const up = pos.side === 'call' ? 1 : -1;
  const p = print.price;
  const invalid = up === 1 ? p <= pos.invalidation : p >= pos.invalidation;
  const hit = pos.target !== null && (up === 1 ? p >= pos.target : p <= pos.target);
  let status: ThesisStatus = invalid ? 'INVALIDATED' : hit ? 'TARGET REACHED' : 'INTACT';
  if (!Number.isFinite(ageSec) || ageSec < 0 || ageSec > OVERNIGHT_MAX_AGE_SEC) {
    notes.push(ageSec < 0 || !Number.isFinite(ageSec) ? 'Overnight print timestamp is unverified — treat as stale.' : `Last overnight print is ${Math.round(ageSec / 60)} min old — treat as stale.`);
    status = 'STALE';
  }
  let theoretical: MonitorResult['theoretical'] = null;
  if (status !== 'STALE' && pos.iv && pos.iv > 0) {
    // Anchored to the actual fill: entry price + the model's CHANGE in value since entry
    // (underlying move and time decay), so a model-vs-market pricing gap is never shown as profit.
    const entered = pos.enteredAt && Number.isFinite(Date.parse(pos.enteredAt)) ? new Date(pos.enteredAt) : now;
    const theoNow = bsPrice(pos.side, p, pos.strike, yearsToExpiry(now, pos.expiration), pos.iv);
    const theoEntry = bsPrice(pos.side, pos.entryUnderlying, pos.strike, yearsToExpiry(entered, pos.expiration), pos.iv);
    const v = Math.max(0, pos.entryPrice + theoNow - theoEntry);
    if (!pos.enteredAt) notes.push('No entry time recorded — the estimate ignores time decay since entry.');
    if (Number.isFinite(v)) {
      const pnl = r2((v - pos.entryPrice) * 100);
      theoretical = { value: r2(v), pnl, pnlPct: r2(((v - pos.entryPrice) / pos.entryPrice) * 100), label: 'THEORETICAL (your fill + Black-Scholes change at entry IV; options do not trade overnight — not a quote)' };
    }
  } else if(status !== 'STALE') notes.push('No entry IV recorded — no theoretical option estimate.');
  return {
    status,
    underlying: r2(p),
    underlyingTime: print.time,
    ageSec,
    changeFromEntryPct: r2(((p - pos.entryUnderlying) / pos.entryUnderlying) * 100),
    distanceToInvalidationPct: r2(((p - pos.invalidation) / p) * 100 * up),
    theoretical,
    notes,
  };
}

export interface ExitPlan {
  exitDate: string;
  window: string;
  action: 'EXIT AT THE OPEN' | 'TAKE PROFITS IN THE WINDOW' | 'MANAGE IN THE WINDOW' | 'NO DATA — CHECK QUOTES AT THE OPEN';
  thesis: ThesisStatus;
  gapFromEntryPct: number | null;
  exitNowIf: string[];
  holdOnlyIf: string[];
  risk: string;
}

/** Next-day exit plan for the next actual trading day (`exitDate`). Never promises an outcome. */
export function exitPlan(pos: RecordedPosition, m: MonitorResult, exitDate: string): ExitPlan {
  const window = `${fmtEt(EXIT_START)}–${fmtEt(EXIT_END)} on ${exitDate}`;
  const inv = pos.invalidation.toFixed(2);
  const exitNowIf = [
    `${pos.symbol} trades ${pos.side === 'call' ? 'below' : 'above'} ${inv} (invalidation).`,
    'The option bid is at or below your planned stop, or the spread is wider than 20% of the ask.',
    `It is ${fmtEt(EXIT_END)} — the default plan exits by then regardless.`,
  ];
  const holdOnlyIf = [
    `${pos.symbol} holds ${pos.side === 'call' ? 'above' : 'below'} ${inv} after the first 5 minutes.`,
    pos.target !== null ? `Price has not yet reached ${pos.target.toFixed(2)} (target).` : 'Price keeps moving in your direction.',
    'Bid/ask on your contract are two-sided and timestamped within the last minute.',
  ];
  const action: ExitPlan['action'] =
    m.status === 'INVALIDATED' ? 'EXIT AT THE OPEN' : m.status === 'TARGET REACHED' ? 'TAKE PROFITS IN THE WINDOW' : m.status === 'INTACT' ? 'MANAGE IN THE WINDOW' : 'NO DATA — CHECK QUOTES AT THE OPEN';
  return {
    exitDate,
    window,
    action,
    thesis: m.status,
    gapFromEntryPct: m.changeFromEntryPct,
    exitNowIf,
    holdOnlyIf,
    risk: `Maximum loss is the premium paid ($${(pos.entryPrice * 100).toFixed(2)}) plus fees. Opening prints can gap through levels; use limit orders near the bid and never add to a losing position.`,
  };
}

