import type {BoatsSnapshot} from './marketData/tiingo';
import {ROBINHOOD_SNAPSHOT_MS} from './robinhoodOvernight';
export type AtsResult={at:number;attemptedAt:number;snapshots:BoatsSnapshot[];error:string|null};
/** Cache only provider snapshots, coalesce concurrent callers; keep the last actual
 * observed timestamps when an upstream refresh fails. Do not bypass on refresh. */
export function makeBoatsSnapshotReader(load:(now:number,key:string)=>Promise<{snapshots:BoatsSnapshot[];error:string|null}>,clock=Date.now){
 let cached:AtsResult|null=null;
 let pending:Promise<AtsResult>|null=null;
 return async function read(now:number,key:string):Promise<AtsResult>{
  const ttl=cached?.error?60000:ROBINHOOD_SNAPSHOT_MS;
  if(cached&&now-cached.attemptedAt<ttl)return cached;
  if(!pending)pending=load(now,key).then(r=>{
   const completed=clock(),error=r.error??(!r.snapshots.length?'No BOATS snapshots returned in this request.':null);
   return cached=error
    ?{at:cached?.at??0,attemptedAt:completed,snapshots:cached?.snapshots??[],error}
    :{at:completed,attemptedAt:completed,...r};
  }).finally(()=>pending=null);
  return pending;
 };
}
