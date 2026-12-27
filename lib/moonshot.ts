/** Moonshot research. Scores describe observed evidence; they are not probabilities. */
import {radarSymbol,radarPressure,type RadarBar,type RadarNews} from './marketRadar';
import {scanSmartFlowV4,type V4Read} from './smartFlowV4';
import type {TradierContract} from './tradier';
import {expiryCandidates,contractForBudget,type ExpiryMode} from './optionPicks';
import {equitySession,etWallClock} from './marketData/session';
export const SAMPLE_SIZE=180;
export const ROTATION_MS=180000;
export const MOON_FALLBACK='ACHR JOBY RKLB LUNR ASTS SOUN BBAI IONQ RGTI QBTS QUBT SERV APLD NBIS CRDO ALAB AMBA SMCI ARM SWKS ON MCHP AEHR AMKR MP UUUU LEU OKLO SMR DNN UEC NNE CCJ CLS VRT HIMS RXRX CRSP NTLA BEAM EDIT VKTX IBRX SMMT RIVN LCID QS ENVX MVST CHPT EVGO BLNK PLUG FCEL FSLR ENPH SEDG RUN TOST UPST AFRM SOFI HOOD NU OPEN RKT BROS CAVA SBUX ELF BIRK CELH DUOL RBLX U SNAP PINS RDDT PATH AI GTLB DOCN DDOG NET FROG BILL MSTR IREN CORZ HUT WULF CIFR BTDR BTBT WBD FUBO AMC GME DKNG PENN RUM TMC ALB LAC BTU CDE HL AG PAAS SBSW NE PBR OXY APA RIG BKR OUST INVZ AUR'.split(' ');
const good=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const stamp=(s:string|null,now:number,age=60000)=>!!s&&Number.isFinite(Date.parse(s))&&now-Date.parse(s)>=-5000&&now-Date.parse(s)<=age;
export function parseDirectory(body:string):string[]{
 const lines=body.replace(/^\uFEFF/,'').split(/\r?\n/);
 const split=(s:string)=>{const a:string[]=[];let q=false,cell='';for(let i=0;i<s.length;i++){let c=s[i];if(c==='"'){if(q&&s[i+1]==='"'){cell+='"';i++}else q=!q;}else if(c===','&&!q){a.push(cell.trim());cell='';}else cell+=c;}a.push(cell.trim());return a;};
 const h=split(lines[0]??'').map(x=>x.toLowerCase());const index=h.indexOf('symbol');if(index<0)return [];
 return Array.from(new Set(lines.slice(1).map(line=>split(line)[index]?.toUpperCase()).filter((s):s is string=>typeof s==='string'&&/^[A-Z]{1,5}$/.test(s)&&radarSymbol(s)))).sort();
}
export function rotateMoonSymbols(all:string[],now:number,max=SAMPLE_SIZE){
 const symbols=Array.from(new Set(all.filter(s=>/^[A-Z]{1,5}$/.test(s)&&radarSymbol(s)))).sort();
 if(symbols.length<=max)return symbols;
 const chunks=Math.ceil(symbols.length/max),page=Math.floor(now/ROTATION_MS)%chunks;
 // Interleave alphabetically sorted symbols, so each rotation samples all regions of the directory.
 return symbols.filter((_,i)=>i%chunks===page);
}
export type MoonQuote={symbol:string;name?:string|null;price:number;change:number|null;volume:number;avgVolume:number;quoteTime:string|null;type:string|null;exchange:string|null};
export function volumePace(q:MoonQuote,minutes:number,close:number):number|null{
 if(!good(q.volume)||!good(q.avgVolume)||q.avgVolume<=0||q.volume<0||minutes<585||minutes>=close)return null;
 return q.volume/q.avgVolume/Math.max(.15,Math.min(1,(minutes-570)/(close-570)));
}
export function quoteEligible(q:MoonQuote):boolean {
 return radarSymbol(q.symbol)&&q.type==='stock'&&!!q.exchange&&['N','Q','A','P','Z','V'].includes(q.exchange)&&good(q.price)&&q.price>=3&&good(q.avgVolume)&&q.avgVolume>=150000&&good(q.volume)&&q.volume>=0;
}
/** Separate reference-only research from live triggers. Reject old sessions and future quotes. */
export function moonReference(q:MoonQuote,now:Date){
 if(!quoteEligible(q)||!q.quoteTime)return null;
 const time=Date.parse(q.quoteTime),ms=now.getTime();
 if(!Number.isFinite(time)||time>ms+5000)return null;
 const {ymd}=etWallClock(new Date(time)),s=equitySession(now);
 if(ymd!==s.lastCompletedSession&&!(s.tradingDay&&ymd===s.todayEt))return null;
 const volumeRatio=q.volume/q.avgVolume;
 const change=good(q.change)?Math.abs(q.change):null;
 // Reported cumulative volume versus average daily volume; not a time-adjusted RVOL.
 const rank=Math.min(60,volumeRatio*24)+(change==null?0:change<=2?10:change<=8?20:change<=12?5:-20)+Math.min(10,Math.max(0,Math.log10(Math.max(1,q.volume*q.price))-5)*3)+(ymd===s.todayEt?15:0);
 return {date:ymd,volumeRatio,rank};
}
export function catalystClass(n:RadarNews|null,now:number){
 if(!n||!stamp(n.publishedAt,now,86400000))return null;
 const title=n.title.toLowerCase();
 const category=/\b(fda|clinical trial|phase [123]|regulatory approval)\b/.test(title)?'Biotech / regulatory':/\b(contract|award|agreement|order|partnership)\b/.test(title)?'Contract / partnership':/\b(earnings|guidance|revenue|results|forecast)\b/.test(title)?'Earnings / guidance':/\b(acquisition|merger|acquire|takeover)\b/.test(title)?'M&A':/\b(insider purchase|form 4|sec filing)\b/.test(title)?'Filing / insider':/\b(ai|artificial intelligence|semiconductor|data center|energy|infrastructure)\b/.test(title)?'Sector development':'Other headline';
 return {category,points:(now-Date.parse(n.publishedAt)<=6*3600000?10:5)+(category==='Other headline'||(n.source==='Yahoo Finance ticker feed'||n.source.startsWith('Finnhub · '))?0:10)};
}
export type MoonState='ACCUMULATING'|'PRE-BREAKOUT'|'TRIGGERED'|'EXTENDED'|'INVALIDATED'|'WAIT';
export type MoonPlan={entry:number;stop:number;target1:number;target2:number;observedAt:number};
export type MoonRead={state:MoonState;side:'call'|'put'|null;reason:string;plan:MoonPlan|null;flow:V4Read|null;pressure:ReturnType<typeof radarPressure>;points:{catalyst:number;volume:number;structure:number;options:number;timing:number;market:number};score:number};
const round=(v:number)=>Math.round(v*100)/100;
export function moonRead(q:MoonQuote,bars:RadarBar[],news:RadarNews|null,now:number,benchmark:number|null):MoonRead {
 const points={catalyst:catalystClass(news,now)?.points??0,volume:0,structure:0,options:0,timing:0,market:0};
 const base:MoonRead={state:'WAIT',side:null,reason:'No current setup',plan:null,flow:null,pressure:null,points,score:0};
 const result=(change:Partial<MoonRead>)=>({...base,...change,score:Object.values(points).reduce((a,b)=>a+b,0)});
 if(!stamp(q.quoteTime,now)||!quoteEligible(q))return result({reason:'Underlying quote stale or unverified.'});
 const pressure=radarPressure(bars,now),flow=scanSmartFlowV4(bars,new Date(now),90);
 if(!pressure||flow.status==='UNAVAILABLE')return result({flow,reason:'Need fresh contiguous minute bars.'});
 const context={pressure,flow};
 points.volume=Math.round(Math.min(20,Math.max(0,pressure.volumeX-1)*12+Math.abs(pressure.pressure)*10));
 if(flow.status==='EXIT')return result({...context,state:flow.reason==='Stop touched'?'INVALIDATED':'EXTENDED',reason:flow.reason+' — no new entry.'});
 if(Math.abs(q.change??0)>12)return result({...context,state:'EXTENDED',reason:'Session move exceeds 12%; no chase.'});
 const f=flow.plan;
 if(f&&['PREPARE','TRIGGERED','MANAGE'].includes(flow.status)){
  const side=f.side==='LONG'?'call':'put',d=side==='call'?1:-1;
  const entry=f.trigger,stop=f.stop,risk=d*(entry-stop);
  if(!(risk>=.02)||d*(q.price-stop)<=0)return result({...context,state:'INVALIDATED',reason:'Invalidation level crossed.'});
  if(d*(q.price-entry)>.35*risk||flow.status==='MANAGE'&&(f.triggeredAt==null||now-f.triggeredAt>120000))return result({...context,state:'EXTENDED',reason:'Price or time has moved beyond the entry zone.'});
  const opposite=d*pressure.pressure<-.15||flow.bias*d<0;
  if(opposite)return result({...context,reason:'Candle pressure or higher-timeframe structure conflicts.'});
  points.structure=flow.bias*d>0?20:12;
  points.timing=10;
  if(good(benchmark)&&good(q.change)&&d*benchmark>=0&&d*(q.change-benchmark)>0)points.market=5;
  const target1=round(entry+d*risk),target2=round(entry+d*2*risk);
  if(target1<=0||target2<=0||d*(target1-q.price)<=0)return result({...context,state:'EXTENDED',reason:'No room to first target.'});
  const plan={entry,stop,target1,target2,observedAt:flow.observedAt!};
  const confirmed=flow.status!=='PREPARE'&&pressure.volumeX>=1.2&&d*pressure.pressure>=.15&&flow.bias*d>0;
  return result({...context,state:confirmed?'TRIGGERED':'PRE-BREAKOUT',side,plan,reason:confirmed?'Closed-bar trigger, pressure, volume and higher timeframe align.':'Early structure detected; closed-bar confirmation required.'});
 }
 if(pressure.volumeX>=1.2&&Math.abs(pressure.pressure)>=.25&&Math.abs(pressure.move)<=.6){
  points.structure=5;points.timing=5;
  return result({...context,state:'ACCUMULATING',side:pressure.pressure>0?'call':'put',reason:'Volume elevated with limited price expansion; candle pressure only.'});
 }
 return result({...context,reason:'No compression, sweep or qualifying early pressure.'});
}
export function qualifiedMoonContracts(all:TradierContract[],side:'call'|'put',spot:number,now:Date){
 const s=equitySession(now);if(s.session!=='REGULAR')return [];
 return expiryCandidates(all.filter(c=>c.type===side&&good(c.bid)&&good(c.ask)&&c.bid>0&&c.ask>=.05&&c.ask>=c.bid&&c.ask-c.bid<=Math.min(.05,.25*c.ask)+1e-9&&good(c.delta)&&(side==='call'?c.delta>0:c.delta<0)&&Math.abs(c.delta)>=.20&&Math.abs(c.delta)<=.70&&good(c.volume)&&c.volume>=50&&good(c.openInterest)&&c.openInterest>=100&&good(c.strike)&&c.strike>0&&Math.abs(c.strike/spot-1)<=.20),'all',{now,maxAgeSec:60})
 .sort((a,b)=>Math.abs(b.delta!)-Math.abs(a.delta!)||(a.ask!-a.bid!)-(b.ask!-b.bid!));
}
export function moonContract(all:TradierContract[],side:'call'|'put',spot:number,now:Date,budget:number,mode:ExpiryMode|'weekly'|'monthly'){
 const s=equitySession(now),liquid=qualifiedMoonContracts(all,side,spot,now);
 const filtered=mode==='weekly'||mode==='monthly'?liquid.filter(c=>{const d=(Date.parse(c.expiration)-Date.parse(s.todayEt))/86400000;return mode==='weekly'?d>=2&&d<=14:d>=15&&d<=45;}):expiryCandidates(liquid,mode,{now,maxAgeSec:60});
 return contractForBudget(filtered,budget,s.todayEt);
}
export function chooseExpirations(exp:string[],today:string){
 const range=(a:number,b:number)=>exp.find(e=>{const d=(Date.parse(e)-Date.parse(today))/86400000;return d>=a&&d<=b});
 return Array.from(new Set([range(0,0),range(1,1),range(2,14),range(15,45)].filter((x):x is string=>!!x)));
}
export function moonFresh(read:MoonRead,q:MoonQuote,now:number){return stamp(q.quoteTime,now)&&!!read.plan&&now-read.plan.observedAt>=0&&now-read.plan.observedAt<=90000;}

/** Exclude adjusted and unexpected roots, even if a broker returns them in a chain. */
export function standardMoonRoot(optionSymbol:string,underlying:string,reported?:string){
 return (!reported||reported===underlying)&&optionSymbol.startsWith(underlying)&&/^\d{6}[CP]\d{8}$/.test(optionSymbol.slice(underlying.length));
}

