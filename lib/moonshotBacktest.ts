/** Replay exported point-in-time Moonshot API snapshots, not today's symbols or today's chains on old bars.
 * Conservative next-observation ask + slippage entry, executable bid - slippage exit.
 * Missing snapshots/quotes are unresolved, never assumed filled. No trading or forecast.
 */
import type {MoonReport} from '../app/api/moonshot/route';
import {moonFresh,moonContract} from './moonshot';
import {hasFreshContractQuote} from './optionPicks';
import type {TradierContract} from './tradier';
export function replayMoonshotReports(reports:MoonReport[],budget=50,slip=.01,fee=.10){
 if(!Number.isFinite(budget)||budget<=0||!Number.isFinite(slip)||slip<0||!Number.isFinite(fee)||fee<0)throw Error('Invalid replay costs');
 const sorted=[...reports].sort((a,b)=>Date.parse(a.asOf)-Date.parse(b.asOf));
 if(sorted.some((r,i)=>!Number.isFinite(Date.parse(r.asOf))||i>0&&Date.parse(r.asOf)<=Date.parse(sorted[i-1].asOf)))throw Error('Snapshot times must be unique and valid');
 type Idea={symbol:string;contract:string;side:'call'|'put';trigger:number;stop:number;target:number;at:number};
 let pending:Idea|null=null,open:(Idea&{cost:number;opened:number})|null=null,missed=0;
 const trades:{symbol:string;contract:string;entryAt:string;exitAt:string;entry:number;exit:number;pnl:number;reason:string}[]=[];
 function quote(r:MoonReport,idea:Idea,now:Date):{underlying:number;c:TradierContract}|null{
  if(r.session!=='REGULAR')return null;
  const row=r.rows.find(x=>x.quote.symbol===idea.symbol),c=row?.contracts.find(x=>x.symbol===idea.contract);
  const q=row?.quote,age=q?.quoteTime?now.getTime()-Date.parse(q.quoteTime):Infinity;
  if(!q||!c||!Number.isFinite(q.price)||age<0||age>60000||!hasFreshContractQuote(c,{now,maxAgeSec:60})||c.bid==null||c.ask==null||!Number.isFinite(c.bid)||!Number.isFinite(c.ask)||c.bid<0||c.ask<c.bid)return null;
  return {underlying:q.price,c};
 }
 for(const r of sorted){
  const now=new Date(r.asOf),ms=now.getTime();
  if(open){
   const live=quote(r,open,now),d=open.side==='call'?1:-1;
   // A time/gap breach without a usable bid is unresolved, not a fictitious stop fill.
   if(!live){if(ms-open.opened>=30*60000){missed++;open=null;}continue;}
   const stop=d*(live.underlying-open.stop)<=0,target=d*(live.underlying-open.target)>=0,time=ms-open.opened>=30*60000;
   if(stop||target||time){const exit=Math.max(0,live.c.bid!-slip);trades.push({symbol:open.symbol,contract:open.contract,entryAt:new Date(open.opened).toISOString(),exitAt:r.asOf,entry:open.cost,exit,pnl:Math.round(((exit-open.cost)*100-fee)*100)/100,reason:stop?'stop at observed bid':target?'target at observed bid':'time at observed bid'});open=null;}
   continue;
  }
  if(pending){
   const live=quote(r,pending,now),d=pending.side==='call'?1:-1,risk=d*(pending.trigger-pending.stop);
   if(live&&ms-pending.at<=120000&&d*(live.underlying-pending.trigger)>=0&&d*(live.underlying-pending.trigger)<=.35*risk){
    const cost=live.c.ask!+slip;if(cost*100+fee<=budget){open={...pending,cost,opened:ms};pending=null;continue;}
   }
   missed++;pending=null;
  }
  for(const row of r.rows){
   const d=row.read,p=d.plan;if(d.state!=='TRIGGERED'||d.score<60||!d.side||!p||!moonFresh(d,row.quote,ms))continue;
   const c=moonContract(row.contracts,d.side,row.quote.price,now,budget,'all');if(!c)continue;
   pending={symbol:row.quote.symbol,contract:c.symbol,side:d.side,trigger:p.entry,stop:p.stop,target:p.target1,at:ms};break;
  }
 }
 const wins=trades.filter(t=>t.pnl>0).length,net=trades.reduce((s,t)=>s+t.pnl,0);let peak=0,equity=0,drawdown=0;
 for(const t of trades){equity+=t.pnl;peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak-equity);}
 return {observations:sorted.length,closed:trades.length,missedOrUnresolved:missed+Number(!!open)+Number(!!pending),net,wins,winRate:trades.length?wins/trades.length:null,expectancy:trades.length?net/trades.length:null,maximumClosedTradeDrawdown:drawdown,trades,limitations:'Only observed executable quote snapshots, next observation fills; unknown intrabar gaps, omitted symbols, fees/slippage assumptions and unresolved positions. Not an exhaustive market historical replay.'};
}
