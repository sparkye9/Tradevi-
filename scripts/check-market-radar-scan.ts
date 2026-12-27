/** End-to-end provider-shape test of Market Radar. No live provider calls. */
import assert from 'node:assert/strict';
import {GET} from '../app/api/market-radar/route';
const realDate=Date,realFetch=globalThis.fetch;
const at=Date.parse('2026-12-23T11:30:00-05:00');
const originals={...process.env};
const seen:string[]=[];
const names=Array.from({length:26*12},(_,i)=>'J'+String.fromCharCode(65+Math.floor(i/26),65+i%26));
const newsName='NEWS';
const token='fixture-tradier-key',newsKey='fixture-finnhub-key';
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
async function run(){
 globalThis.Date=new Proxy(realDate,{construct(target,args){return Reflect.construct(target,args.length?args:[at]);},get(target,property,receiver){return property==='now'?()=>at:Reflect.get(target,property,receiver);}});
 Object.assign(process.env,{TRADIER_TOKEN:token,TRADIER_ENV:'production',FINNHUB_API_KEY:newsKey,VERCEL:'1',VERCEL_ENV:'production',TRADEVI_PRIVATE_DEPLOYMENT:'vercel-authenticated'});
 globalThis.fetch=(async (input:RequestInfo|URL,init?:RequestInit)=>{
  const u=new URL(String(input));seen.push(u.hostname+u.pathname);
  if(u.hostname==='cdn.cboe.com')return new Response('Symbol\n'+names.join('\n'));
  if(u.hostname==='finnhub.io'){
   assert.equal(new Headers(init?.headers).get('X-Finnhub-Token'),newsKey);
   return json([{headline:'NEWS reports a contract',url:'https://example.com/news',related:'NEWS',datetime:at/1000-60,source:'Fixture'}]);
  }
  if(u.hostname==='api.tradier.com'){
   assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer '+token);
   if(u.pathname.endsWith('/markets/quotes')){
    const syms=u.searchParams.get('symbols')!.split(',');
    return json({quotes:{quote:syms.map(symbol=>({symbol,last:15,change_percentage:symbol===newsName?0:3,volume:300000,average_volume:400000,trade_date:at-10000,type:'stock',exch:'Q',description:symbol}))}});
   }
   if(u.pathname.endsWith('/markets/timesales')){
    const bars=Array.from({length:25},(_,i)=>({timestamp:at/1000-(25-i)*60,open:15,high:15.1,low:14.9,close:15.05,volume:i<20?1000:3000}));
    return json({series:{data:bars}});
   }
  }
  if(u.hostname==='feeds.finance.yahoo.com')return new Response('<rss></rss>');
  throw Error('Unexpected external source in fixture: '+u.hostname);
 }) as typeof fetch;
 try{
  const res=await GET(new Request('https://example.test/api/market-radar'));
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.sources.directory.universe,names.length);
  assert.ok(body.sources.directory.requested>=100&&body.sources.directory.requested<=260);
  assert.equal(body.sources.directory.requested,body.sources.directory.received);
  assert.ok(body.rows.length>0&&body.rows.length<=10);
  assert.ok(body.rows.some((r:{symbol:string;news:unknown;fresh:boolean})=>r.symbol===newsName&&r.news&&r.fresh));
  assert.ok(body.rows.some((r:{pressure:unknown})=>r.pressure));
  assert.ok(!seen.some(x=>x.includes('finviz')));
  assert.ok(!JSON.stringify(body).includes(token)&&!JSON.stringify(body).includes(newsKey));
  assert.equal(res.headers.get('cache-control'),'private, no-store');
  console.log('Market Radar API: real response shapes, Cboe rotation, Tradier quotes/minute bars, private Finnhub headline, no Finviz, credential redaction and bounded requests passed.');
 }finally{globalThis.fetch=realFetch;globalThis.Date=realDate;for(const k of Object.keys(process.env))if(!(k in originals))delete process.env[k];Object.assign(process.env,originals);}
}
run().catch(e=>{console.error(e);process.exit(1);});
