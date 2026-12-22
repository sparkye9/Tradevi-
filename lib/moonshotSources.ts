import {parseDirectory,MOON_FALLBACK,rotateMoonSymbols,type MoonQuote} from './moonshot';
import {tradierGet,tradierEpochIso} from './tradier';
import {radarSymbol} from './marketRadar';
const CBOE='https://cdn.cboe.com/data/us/options/market_statistics/symbol_reference/cone-underlying.csv';
type Directory={symbols:string[];source:string;error:string|null;at:number};
let directory:Directory|null=null;
let task:Promise<Directory>|null=null;
async function fetchDirectory(token:string,now:number):Promise<Directory>{
 let error='';
 try{
  const r=await fetch(CBOE,{cache:'no-store',signal:AbortSignal.timeout(4500)});
  if(!r.ok)throw Error('HTTP '+r.status);
  const symbols=parseDirectory(await r.text());
  if(symbols.length<100)throw Error('Unexpected or incomplete symbol directory');
  return {symbols,source:'Cboe listed option underlyings',error:null,at:now};
 }catch(e){error='Cboe directory unavailable: '+(e instanceof Error?e.message:'fetch failed');}
 try{
  const data=await tradierGet<{securities:{security:{symbol:string}[]|{symbol:string}}|null}>('/markets/etb',token,AbortSignal.timeout(4500));
  const x=data.securities?.security,rows=Array.isArray(x)?x:x?[x]:[];
  const symbols=Array.from(new Set(rows.map(x=>x.symbol).filter(s=>typeof s==='string'&&/^[A-Z]{1,5}$/.test(s)&&radarSymbol(s)))).sort();
  if(symbols.length<100)throw Error('Unexpected or incomplete ETB universe');
  return {symbols,source:'Tradier easy-to-borrow universe (option listing needs verification)',error,at:now};
 }catch(e){return {symbols:MOON_FALLBACK.filter(radarSymbol),source:'Curated fallback (not market-wide; listing needs verification)',error:error+' · Tradier ETB unavailable: '+(e instanceof Error?e.message:'fetch failed'),at:now};}
}
export async function moonDirectory(token:string,now:number){
 if(directory&&now-directory.at<(directory.error?900000:21600000))return directory;
 task??=fetchDirectory(token,now).then(d=>directory=d).finally(()=>task=null);
 return task;
}
type RawQuote={symbol:string;last:number;change_percentage:number|null;volume:number;average_volume:number;trade_date:number|null;type?:string;exch?:string;description?:string};
export async function moonQuotes(symbols:string[],token:string,signal:AbortSignal){
 const groups:string[][]=[];for(let i=0;i<symbols.length;i+=50)groups.push(symbols.slice(i,i+50));
 const results=await Promise.allSettled(groups.map(async g=>{
  const j=await tradierGet<{quotes:{quote:RawQuote|RawQuote[]}|null}>('/markets/quotes?symbols='+encodeURIComponent(g.join(','))+'&greeks=false',token,signal);
  const raw=j.quotes?.quote,rows=Array.isArray(raw)?raw:raw?[raw]:[];
  return rows.filter(x=>g.includes(x.symbol)).map((x):MoonQuote=>({symbol:x.symbol,name:x.description??null,price:x.last,change:x.change_percentage??null,volume:x.volume,avgVolume:x.average_volume,quoteTime:tradierEpochIso(x.trade_date),type:x.type??null,exchange:x.exch??null}));
 }));
 const rows=results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
 return {rows,errors:results.filter(x=>x.status==='rejected').length};
}
