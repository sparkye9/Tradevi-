import { etWallClock, isEquityTradingDay, regularCloseMinutes } from './marketData/session';
import { earlyCloseOn } from './marketHolidays';

const LAUNCH='2026-12-06';
function shift(day:string,n:number) { const [y,m,d]=day.split('-').map(Number);return new Date(Date.UTC(y,m-1,d+n)).toISOString().slice(0,10); }
export type ResearchSession={kind:'OVERNIGHT'|'PREMARKET'|'CLOSED';tradingDate:string;startDate:string;startMinute:number;endMinute:number};
export function researchSession(now=new Date()):ResearchSession {
 const {ymd,minutes:m}=etWallClock(now);
 const next=shift(ymd,1);
 const known=ymd>='2025-01-01'&&next<='2028-12-31';
 const tradingDate=m>=1260?next:ymd;
 const overnight=known&&ymd>=LAUNCH&&(m>=1260||m<240)&&isEquityTradingDay(tradingDate);
 if(overnight) return {kind:'OVERNIGHT',tradingDate,startDate:m>=1260?ymd:shift(ymd,-1),startMinute:1260,endMinute:240};
 if(known&&isEquityTradingDay(ymd)&&m>=240&&m<565) return {kind:'PREMARKET',tradingDate:ymd,startDate:ymd,startMinute:240,endMinute:565};
 return {kind:'CLOSED',tradingDate,startDate:ymd,startMinute:0,endMinute:0};
}
export function inResearchSession(seconds:number,s:ResearchSession) {
 const {ymd,minutes:m}=etWallClock(new Date(seconds*1000));
 return s.kind==='OVERNIGHT'?(ymd===s.startDate&&m>=1260||ymd===s.tradingDate&&m<240):
 s.kind==='PREMARKET'&&ymd===s.startDate&&m>=240&&m<565;
}
export function marketSchedule(now=new Date()) {
 const {ymd,minutes:m}=etWallClock(now), next=shift(ymd,1);
 const day=isEquityTradingDay(ymd), nextDay=isEquityTradingDay(next), early=!!earlyCloseOn(ymd);
 const known=ymd>='2025-01-01'&&next<='2028-12-31';
 const s=researchSession(now);
 const stock=s.kind==='OVERNIGHT'?'OVERNIGHT':day&&m>=240&&m<570?'PREMARKET':
 day&&m>=570&&m<regularCloseMinutes(ymd)?'REGULAR':
 day&&m>=regularCloseMinutes(ymd)&&m<(early?1020:1200)?'AFTER HOURS':
 ymd>=LAUNCH&&day&&nextDay&&m>=1200&&m<1260?'DAILY PAUSE':'CLOSED';
 const ats=(m>=1200&&nextDay)||(m<240&&day);
 const idx=(m>=1215&&nextDay)||(m<565&&day);
 const idxDay=day&&m>=570&&m<(early?795:1020);
 const option=day&&m>=450&&m<565?'PREMARKET':day&&m>=570&&m<regularCloseMinutes(ymd)?'REGULAR':day&&!early&&m>=960&&m<975?'SELECT AFTER HOURS':'CLOSED';
 return {equity:known?stock:'CHECK CALENDAR',robinhoodStock:known?(ats?'OVERNIGHT':stock==='OVERNIGHT'?'CHECK BROKER':stock):'CHECK CALENDAR',
 indexOptions:known?(idx?(early||earlyCloseOn(next)&&m>=1215?'CHECK CALENDAR':'OVERNIGHT'):idxDay?'REGULAR':'CLOSED'):'CHECK CALENDAR',
 equityOptions:known?option:'CHECK CALENDAR'};
}

/**
 * Around-the-clock callout session: overnight (9 PM–4 AM, Dec 6 2026 onward),
 * pre-market (4:00–9:30), regular (9:30–close) and after-hours (close–8 PM,
 * 5 PM on early-close days). CLOSED on weekends, exchange holidays and the
 * 8–9 PM pause. deadlineMinute = last minute a scalp may stay open.
 */
export type CalloutSessionKind='OVERNIGHT'|'PREMARKET'|'REGULAR'|'AFTER_HOURS'|'CLOSED';
export type CalloutSession={kind:CalloutSessionKind;tradingDate:string;startDate:string;startMinute:number;endMinute:number;deadlineMinute:number};
export function calloutSession(now=new Date()):CalloutSession {
 const r=researchSession(now);
 if(r.kind==='OVERNIGHT') return {...r,kind:'OVERNIGHT',deadlineMinute:235};
 const {ymd,minutes:m}=etWallClock(now);
 const closed:CalloutSession={kind:'CLOSED',tradingDate:ymd,startDate:ymd,startMinute:0,endMinute:0,deadlineMinute:0};
 if(!(ymd>='2025-01-01'&&ymd<='2028-12-31')||!isEquityTradingDay(ymd)) return closed;
 const close=regularCloseMinutes(ymd), postEnd=earlyCloseOn(ymd)?1020:1200;
 const s=(kind:CalloutSessionKind,a:number,b:number,dl:number):CalloutSession=>({kind,tradingDate:ymd,startDate:ymd,startMinute:a,endMinute:b,deadlineMinute:dl});
 if(m>=240&&m<570) return s('PREMARKET',240,570,565);
 if(m>=570&&m<close) return s('REGULAR',570,close,close-5);
 if(m>=close&&m<postEnd) return s('AFTER_HOURS',close,postEnd,postEnd-5);
 return closed;
}
/**
 * Blue Ocean ATS (BOATS) prints from 8 PM ET. With a BOATS feed (Tiingo), the
 * overnight session starts at 8 PM instead of 9 PM; otherwise identical to
 * calloutSession. Only the Calls / Puts scanner uses this.
 */
export function boatsCalloutSession(now=new Date()):CalloutSession {
 const s=calloutSession(now);
 if(s.kind==='OVERNIGHT') return {...s,startMinute:1200};
 const {ymd,minutes:m}=etWallClock(now), next=shift(ymd,1);
 const known=ymd>='2025-01-01'&&next<='2028-12-31';
 if(s.kind==='CLOSED'&&known&&ymd>=LAUNCH&&m>=1200&&m<1260&&isEquityTradingDay(next))
  return {kind:'OVERNIGHT',tradingDate:next,startDate:ymd,startMinute:1200,endMinute:240,deadlineMinute:235};
 return s;
}
export function inCalloutSession(seconds:number,s:CalloutSession) {
 if(s.kind==='CLOSED') return false;
 const {ymd,minutes:m}=etWallClock(new Date(seconds*1000));
 if(s.kind==='OVERNIGHT') return (ymd===s.startDate&&m>=s.startMinute)||(ymd===s.tradingDate&&m<240);
 return ymd===s.startDate&&m>=s.startMinute&&m<s.endMinute;
}
