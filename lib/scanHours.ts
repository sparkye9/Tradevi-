import type { CalloutSessionKind } from './overnightSession';

/**
 * Calls / Puts scanner hours inside the 23/5 sessions:
 *  - overnight scans 8 PM–midnight ET; plans must be closed by 11:55 PM;
 *  - nothing from midnight to 6 AM (no callouts, no provider requests);
 *  - pre-market scanning resumes at 6 AM (bars from 4 AM still feed VWAP).
 * Regular and after-hours sessions are unchanged.
 */
export const OVERNIGHT_EXIT_MINUTE = 23 * 60 + 55;
export const PREMARKET_SCAN_START = 6 * 60;

export const SCAN_PAUSE_MESSAGE = 'Scanning is paused from midnight to 6:00 AM ET. It resumes at 6:00 AM with pre-market setups.';

/** Pause message when the scanner is off at this ET minute of the session, else null. */
export function scanPaused(kind: CalloutSessionKind, etMinute: number): string | null {
  if (kind === 'OVERNIGHT' && etMinute < 12 * 60) return SCAN_PAUSE_MESSAGE;
  if (kind === 'PREMARKET' && etMinute < PREMARKET_SCAN_START) return SCAN_PAUSE_MESSAGE;
  return null;
}
