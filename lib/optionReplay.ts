/** Historical NBBO-like snapshot replay; no midpoint fills, no synthetic prices. */
export type ReplayQuote={contract:string;at:string;bid:number;ask:number;bidSize?:number;askSize?:number};
export type ReplayIntent={contract:string;signalAt:string;exitAt:string;limit:number;expiresAt:string};
export type ReplayResult={contract:string;status:'FILLED'|'NO_ENTRY'|'NO_EXIT'|'INVALID';entryAt?:string;exitAt?:string;entry?:number;exit?:number;pnlUsd?:number};
export function replayOptions(quotes:ReplayQuote[],intents:ReplayIntent[],latencyMs=1000,maxWaitMs=30000,fee=.05):ReplayResult[]{
  if(!Number.isFinite(latencyMs)||latencyMs<0||!Number.isFinite(maxWaitMs)||maxWaitMs<0||!Number.isFinite(fee)||fee<0)throw Error('Invalid replay assumptions');
  const byContract=new Map<string,ReplayQuote[]>();
  for(const q of quotes){if(!q.contract||!Number.isFinite(Date.parse(q.at))||!Number.isFinite(q.bid)||!Number.isFinite(q.ask)||q.bid<0||q.ask<=0||q.ask<q.bid)continue;const xs=byContract.get(q.contract)??[];xs.push(q);byContract.set(q.contract,xs);}
  for(const xs of Array.from(byContract.values()))xs.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  return intents.map(i=>{
    const signal=Date.parse(i.signalAt),exit=Date.parse(i.exitAt),expiry=Date.parse(i.expiresAt),base={contract:i.contract};
    if(!i.contract||![signal,exit,expiry,i.limit].every(Number.isFinite)||i.limit<=0||!(signal<exit&&exit<expiry))return {...base,status:'INVALID'};
    const xs=byContract.get(i.contract)??[];
    const entry=xs.find(q=>{const t=Date.parse(q.at);return t>=signal+latencyMs&&t<=signal+latencyMs+maxWaitMs&&t<exit&&q.ask<=i.limit&&q.askSize!=null&&q.askSize>=1;});
    if(!entry)return {...base,status:'NO_ENTRY'};
    const sell=xs.find(q=>{const t=Date.parse(q.at);return t>=exit+latencyMs&&t<=exit+latencyMs+maxWaitMs&&t<expiry&&q.bid>0&&q.bidSize!=null&&q.bidSize>=1;});
    if(!sell)return {...base,status:'NO_EXIT',entryAt:entry.at,entry:entry.ask};
    return {...base,status:'FILLED',entryAt:entry.at,exitAt:sell.at,entry:entry.ask,exit:sell.bid,pnlUsd:Math.round(((sell.bid-entry.ask)*100-2*fee)*100)/100};
  });
}


/** Metrics on observed quote replays, not a statistical estimate of future returns.
 * Drawdown is closed-trade realized equity only; unresolved exposure reported separately. */
export function summarizeReplay(results:ReplayResult[],intents:(ReplayIntent&{detectedAt?:string})[],fee=.05){
  const filled=results.filter(r=>r.status==='FILLED').sort((a,b)=>Date.parse(a.exitAt!)-Date.parse(b.exitAt!));
  const unresolved=results.filter(r=>r.status==='NO_EXIT');
  const valid=results.filter(r=>r.status!=='INVALID').length;
  const leads=intents.flatMap(i=>{const found=i.detectedAt?Date.parse(i.detectedAt):NaN,signal=Date.parse(i.signalAt);return Number.isFinite(found)&&found<=signal?[(signal-found)/1000]:[];}).sort((a,b)=>a-b);
  let realized=0,peak=0,drawdown=0;
  for(const r of filled){realized+=r.pnlUsd!;peak=Math.max(peak,realized);drawdown=Math.max(drawdown,peak-realized);}
  const cost=unresolved.reduce((a,r)=>a+r.entry!*100+fee,0),round=(n:number)=>Math.round(n*100)/100;
  return {intents:results.length,filled:filled.length,noEntry:results.filter(r=>r.status==='NO_ENTRY').length,unresolved:unresolved.length,invalid:results.filter(r=>r.status==='INVALID').length,entryFillRate:valid?(filled.length+unresolved.length)/valid:null,closedWinRate:filled.length?filled.filter(r=>r.pnlUsd!>0).length/filled.length:null,closedPnlUsd:round(realized),closedTradeMaxDrawdownUsd:round(drawdown),unresolvedCostUsd:round(cost),worstCaseUnresolvedPnlUsd:round(realized-cost),leadSamples:leads.length,medianLeadSeconds:leads.length?(leads[Math.floor((leads.length-1)/2)]+leads[Math.ceil((leads.length-1)/2)])/2:null};
}
