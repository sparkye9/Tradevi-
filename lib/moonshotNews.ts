import type {RadarNews} from './marketRadar';
const decode=(s:string)=>s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]+>/g,'').replace(/&(?:amp|lt|gt|quot|apos|#39);/g,x=>(({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#39;':"'"} as Record<string,string>)[x]??x)).trim();
export function parseTickerRss(xml:string,symbol:string,now:number):RadarNews[]{
 if(!/<rss(?:\s|>)/i.test(xml))return [];
 const tag=(item:string,name:string)=>decode(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i').exec(item)?.[1]??'');
 return (xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi)??[]).flatMap(item=>{
  const title=tag(item,'title'),url=tag(item,'link'),publishedAt=Date.parse(tag(item,'pubDate'));
  if(!title||!/^https?:\/\//i.test(url)||!Number.isFinite(publishedAt)||now-publishedAt<0||now-publishedAt>86400000)return [];
  return [{symbol,title:title.slice(0,220),url,source:'Yahoo Finance ticker feed',publishedAt:new Date(publishedAt).toISOString()}];
 }).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
}
export function relevantTickerHeadline(title:string,symbol:string,name?:string|null){
 // Explicit ticker match or distinctive issuer name phrase. Never grant points
 // merely because the RSS endpoint associates a broad headline with a ticker.
 const words:string[]=title.match(/[A-Za-z0-9]+/g)??[];
 if(symbol.length>=2&&words.includes(symbol))return true;
 const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
 const ignored=new Set(['inc','incorporated','corp','corporation','company','co','limited','ltd','plc','class','common','stock','holdings','holding','group','adr','ordinary','shares','the','sa','ag','lp']);
 const tokens=normalize(name??'').split(' ').filter(x=>x.length>1&&!ignored.has(x));
 if(!tokens.length||tokens[0].length<4)return false;
 const phrase=tokens.slice(0,2).join(' ');
 const hay=' '+normalize(title)+' ';
 return hay.includes(' '+phrase+' ');
}
let cache=new Map<string,{at:number;news:RadarNews|null;error:string|null}>();
export async function tickerNewsFallback(symbol:string,name:string|null|undefined,now:number,signal:AbortSignal){
 const cacheKey=JSON.stringify([symbol,name??'']);
 const hit=cache.get(cacheKey);if(hit&&now-hit.at<900000)return hit;
 let v:{at:number;news:RadarNews|null;error:string|null};
 try{
  const r=await fetch('https://feeds.finance.yahoo.com/rss/2.0/headline?s='+encodeURIComponent(symbol)+'&region=US&lang=en-US',{signal,cache:'no-store'});
  if(!r.ok)throw Error('HTTP '+r.status);
  const xml=await r.text();if(!/<rss(?:\s|>)/i.test(xml))throw Error('Unrecognized RSS response');
  v={at:now,news:parseTickerRss(xml,symbol,now).find(n=>relevantTickerHeadline(n.title,symbol,name))??null,error:null};
 }catch(e){v={at:now,news:null,error:'Yahoo ticker RSS unavailable: '+(e instanceof Error?e.message:'request failed')};}
 if(cache.size>500)cache.clear();cache.set(cacheKey,v);return v;
}
