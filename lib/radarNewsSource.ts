import {radarNews,type RadarNews} from './marketRadar';
import {tiingoKey,tiingoGetJson} from './marketData/tiingo';
let newsCache:{at:number;rows:RadarNews[];error:string|null}|null=null;
let newsTask:Promise<{at:number;rows:RadarNews[];error:string|null}>|null=null;
export async function readRadarNews(now:Date,kind:string){
 const t=now.getTime();
 if(newsCache&&t-newsCache.at<900000)return newsCache;
 const key=tiingoKey();
 if(!key||kind==='OVERNIGHT'||kind==='CLOSED')return {at:newsCache?.at??0,rows:newsCache?.rows.filter(n=>t-Date.parse(n.publishedAt)<=86400000)??[],error:!key?'Tiingo news not connected':'News refresh paused outside supported stock sessions; cached headlines only'};
 if(!newsTask)newsTask=tiingoGetJson('/tiingo/news?limit=100',key,t).then(r=>newsCache={at:t,rows:radarNews(r.json,t),error:r.error??(!Array.isArray(r.json)?'Unrecognized news response':null)}).finally(()=>newsTask=null);
 return newsTask;
}
