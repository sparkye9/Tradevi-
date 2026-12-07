/** Scheduled windows, not exchange status, broker eligibility or data entitlement.
 * Nasdaq/NYSE Arca 23/5 effective 2026-12-06 21:00 ET.
 * Sources: https://www.nasdaq.com/newsroom/nasdaq-explains-what-is-23-5-trading
 * https://www.nyse.com/trade/hours-calendars
 * https://robinhood.com/us/en/support/articles/24hour-market/
 * https://robinhood.com/us/en/support/articles/options-trading-hours/
 */
import { etWallClock, isEquityTradingDay, regularCloseMinutes } from './marketData/session';
import { earlyCloseOn } from './marketHolidays';

export type HoursState = 'OVERNIGHT' | 'PRE' | 'REGULAR' | 'POST' | 'PAUSE' | 'CLOSED' | 'CHECK_CALENDAR';
export interface HoursRow {
  id: 'exchange' | 'rh-equity' | 'rh-index' | 'rh-option';
  name: string;
  state: HoursState;
  hours: string;
  tradingDate: string | null;
  note: string;
}
const LAUNCH = '2026-12-06';
function tomorrow(ymd: string) {
  const [y,m,d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y,m-1,d+1)).toISOString().slice(0,10);
}
const M = (h:number,m=0) => h*60+m;
export const HOURS_LABEL: Record<HoursState,string> = {
  OVERNIGHT:'Overnight scheduled', PRE:'Premarket scheduled', REGULAR:'Regular session',
  POST:'After-hours scheduled', PAUSE:'Daily pause', CLOSED:'Closed by schedule', CHECK_CALENDAR:'Check calendar',
};

export function extendedHours(now = new Date()): HoursRow[] {
  const {ymd, minutes:t} = etWallClock(now);
  const next = tomorrow(ymd);
  const day = isEquityTradingDay(ymd), nextDay = isEquityTradingDay(next);
  const early = !!earlyCloseOn(ymd), close = regularCloseMinutes(ymd);
  const supported = ymd >= '2025-01-01' && next <= '2028-12-31';
  const exchangeNight = ymd >= LAUNCH && ((t >= M(21) && nextDay) || (t < M(4) && day));
  const rhNight = (t >= M(20) && nextDay && !early) || (t < M(4) && day);
  const indexNight = (t >= M(20,15) && nextDay && !early) || (t < M(9,25) && day);
  // On half-days and holidays, consult broker/exchange exceptions rather than
  // inferring that an index option session or overnight ATS session is open.
  const eveException = !!earlyCloseOn(next) || early || !day && nextDay && new Date(ymd+'T12:00:00Z').getUTCDay() !== 0;
  const base: HoursState = !day ? 'CLOSED' : t>=M(4)&&t<M(9,30)?'PRE':
    t>=M(9,30)&&t<close?'REGULAR':t>=close&&t<(early?M(17):M(20))?'POST':'CLOSED';
  const ex: HoursState = exchangeNight ? 'OVERNIGHT' :
    ymd>=LAUNCH && t>=M(20)&&t<M(21)&&day&&nextDay&&!early?'PAUSE':base;
  const rh: HoursState = rhNight ? 'OVERNIGHT' : base;
  const index: HoursState = indexNight ? 'OVERNIGHT' :
    day&&t>=M(9,30)&&t<(early?M(13,15):M(17))?'REGULAR':'CLOSED';
  const opt: HoursState = !day?'CLOSED':t>=M(7,30)&&t<M(9,25)?'PRE':
    t>=M(9,30)&&t<close?'REGULAR':!early&&t>=M(16)&&t<M(16,15)?'POST':'CLOSED';
  const make = (id:HoursRow['id'],name:string,state:HoursState,hours:string,note:string):HoursRow => {
    if(!supported) state='CHECK_CALENDAR';
    if ((id==='rh-index'||id==='rh-equity') && (eveException && t>=M(20) || early && t<M(9,30))) state='CHECK_CALENDAR';
    return {id,name,state,hours,tradingDate:state==='CHECK_CALENDAR'||state==='CLOSED'||state==='PAUSE'?null:
      state==='OVERNIGHT'&&t>=M(20)?next:ymd,note};
  };
  return [
    make('exchange','Nasdaq / NYSE Arca equities',ex,'9 PM–4 AM overnight · 4 AM–9:30 AM pre · 9:30 AM–4 PM regular · 4–8 PM post',
      '23/5 begins Dec 6, 2026. 8–9 PM pause on normal Mon–Thu; holidays and half-days vary. Not all exchanges or brokers participate.'),
    make('rh-equity','Robinhood eligible stocks / ETFs',rh,'8 PM–4 AM overnight · 4 AM–9:30 AM pre · 9:30 AM–4 PM regular · 4–8 PM post',
      'Select securities only; overnight ATS access and order restrictions apply.'),
    make('rh-index','Robinhood SPX / XSP / VIX / RUT options',index,'8:15 PM–9:25 AM overnight · 9:30 AM–5 PM daytime',
      'Contract eligibility, expiration cutoffs, holiday exceptions and account permissions apply.'),
    make('rh-option','Robinhood eligible equity / ETF options',opt,'7:30–9:25 AM pre · 9:30 AM–4 PM regular · 4–4:15 PM eligible post',
      'Select contracts only in extended hours; limit orders. No general 9 PM stock-option session.'),
  ];
}

export function exchangeOvernight(now:Date):boolean {
  return extendedHours(now)[0].state === 'OVERNIGHT';
}
