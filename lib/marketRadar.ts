/** Research ranking only; candle pressure is not signed trades or auction imbalance. */
export const RADAR_EXCLUDED=new Set('SPY QQQ IWM XSP XLF NVDA TSLA AMD AAPL META MSFT AMZN PLTR IBIT MARA RIOT CLSK GOOGL GOOG COIN BITO SOXL SOXS DIA GLD SLV SMH TQQQ SQQQ'.split(' '));
export const radarSymbol=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z][A-Z0-9.-]{0,7}$/.test(v)&&!RADAR_EXCLUDED.has(v);
export type RadarNews={symbol:string;title:string;url:string;source:string;publishedAt:string};
export type RadarBar={time:number;open:number;high:number;low:number;close:number;volume:number};
export function radarNews(raw:unknown,now:number):RadarNews[]{
 if(!Array.isArray(raw))return [];
 const out:RadarNews[]=[];
 for(const r of raw){
  if(!r||typeof r!=='object'||typeof r.title!=='string'||!r.title.trim()||typeof r.url!=='string'||!/^https?:\/\//i.test(r.url)||!Array.isArray(r.tickers)||typeof r.publishedDate!=='string')continue;
  const age=now-Date.parse(r.publishedDate);
  if(!Number.isFinite(age)||age<0||age>24*3600000)continue;
  for(const s of r.tickers){
   const symbol=typeof s==='string'?s.toUpperCase():'';
   if(radarSymbol(symbol)&&!out.some(x=>x.symbol===symbol&&x.url===r.url))out.push({symbol,title:r.title.slice(0,220),url:r.url,source:typeof r.source==='string'?r.source.slice(0,70):'Tiingo news',publishedAt:r.publishedDate});
  }
 }
 return out.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
}
export function radarPressure(input:RadarBar[],now:number){
 const bars=input.filter(b=>Object.values(b).every(Number.isFinite)&&b.time+60<=now/1000&&b.volume>=0&&b.low>0&&b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close)).sort((a,b)=>a.time-b.time).slice(-25);
 if(bars.length<15||now/1000-bars[bars.length-1].time-60>90||bars.some((b,i)=>i>0&&b.time-bars[i-1].time!==60))return null;
 const recent=bars.slice(-5),prior=bars.slice(0,-5),sum=(a:RadarBar[])=>a.reduce((n,b)=>n+b.volume,0);
 const vol=sum(recent),base=sum(prior)/prior.length;
 if(!(vol>0&&base>0))return null;
 const pressure=recent.reduce((n,b)=>n+b.volume*(b.high===b.low?0:(2*b.close-b.high-b.low)/(b.high-b.low)),0)/vol;
 const dollars=recent.reduce((n,b)=>n+b.close*b.volume,0);
 const move=(recent[4].close/recent[0].open-1)*100;
 return {pressure,volumeX:vol/5/base,dollars,move,observedAt:new Date((recent[4].time+60)*1000).toISOString()};
}
export function radarRank(rvol:number|null,change:number|null,news:boolean,pressure:ReturnType<typeof radarPressure>){
 const v=typeof rvol==='number'&&Number.isFinite(rvol)?Math.max(0,rvol):0;
 const m=typeof change==='number'&&Number.isFinite(change)?Math.abs(change):null;
 // Research ordering, not a probability. Prefer developing activity over already extended gaps.
 return Math.min(35,v*8)+(news?20:0)+(m===null?0:m<=3?15:m<=8?5:-15)+(pressure?Math.min(20,pressure.volumeX*5)+Math.abs(pressure.pressure)*10:0);
}
