/** GR research engine. Completed candles only; no orders and no assumed fills. */
import { analyzeStructure, type Trend } from './structure';
import { atr } from './indicators';
import { etWallClock } from './marketData/session';
import type { PlanBar, PlanSide } from './tradePlan';

export type GRStage = 'DEVELOPING'|'READY'|'CONFIRMED'|'MISSED'|'INVALIDATED';
export type GRPattern = 'Liquidity sweep'|'Structure + FVG'|'Volume compression'|'8 AM ORB'|'Regular ORB';
export type GRSignal = {
  id:string; side:PlanSide; pattern:GRPattern; stage:GRStage; detectedAt:string;
  stageAt:string; entry:number; stop:number; target:number; zone:[number,number]|null;
  reasons:string[]; volumeRatio:number|null; trend5:Trend; trend15:Trend;
  powerHour:boolean;
};
export type GRReport = {
  signals:GRSignal[]; recent5m:PlanBar[]; bars:number; latestAt:string|null; trend5:Trend; trend15:Trend;
  priorSession:{high:number;low:number;date:string}|null; sessionHigh:number|null; sessionLow:number|null; equalHighs:number[]; equalLows:number[];
};
const round=(n:number)=>Math.round(n*100)/100;
const stamp=(b:PlanBar)=>new Date((b.time+60)*1000).toISOString();
const dir=(s:PlanSide)=>s==='call'?1:-1;
const valid=(b:PlanBar)=>Object.values(b).every(Number.isFinite)&&b.low>0&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close)&&b.volume>=0&&b.time%60===0;
const median=(xs:number[])=>{const a=xs.slice().sort((x,y)=>x-y);return a.length?a[Math.floor(a.length/2)]:0;};
const volRatio=(bs:PlanBar[],i:number)=>{const m=median(bs.slice(Math.max(0,i-20),i).map(b=>b.volume));return m>0&&i>=10?bs[i].volume/m:null;};
/** Epoch buckets are ET minute-aligned across DST. Require all sub-bars, never manufacture missing volume. */
export function aggregateGR(bars:PlanBar[], minutes:number, now:Date):PlanBar[] {
  const size=minutes*60, groups=new Map<number,Map<number,PlanBar>>();
  for(const b of bars){if(!valid(b)||b.time+60>now.getTime()/1000)continue;
    const t=Math.floor(b.time/size)*size;const g=groups.get(t)??new Map();g.set(b.time,b);groups.set(t,g);}
  return Array.from(groups).sort((a,b)=>a[0]-b[0]).flatMap(([t,group])=>{
    if(group.size!==minutes||t+size>now.getTime()/1000)return [];
    const xs=Array.from(group.values()).sort((a,b)=>a.time-b.time);
    return [{time:t,open:xs[0].open,close:xs[xs.length-1].close,high:Math.max(...xs.map(b=>b.high)),low:Math.min(...xs.map(b=>b.low)),volume:xs.reduce((n,b)=>n+b.volume,0)}];
  });
}
type Seed={side:PlanSide;pattern:GRPattern;at:number;readyAt:number|null;entry:number;stop:number;zone:[number,number]|null;reasons:string[];breakout?:boolean};
function stageSeed(seed:Seed,bs:PlanBar[],trend5:Trend,trend15:Trend,now:Date):GRSignal|null{
  const s=dir(seed.side),risk=s*(seed.entry-seed.stop);
  if(!Number.isFinite(risk)||risk<.02||seed.at>=bs.length)return null;
  const target=seed.entry+2*s*risk;
  let stage:GRStage=seed.readyAt==null?'DEVELOPING':'READY';let stageIndex=seed.readyAt??seed.at;
  let confirmation:number|null=null;
  for(let j=seed.at+1;j<bs.length;j++){
    const b=bs[j];if(s*((s>0?b.low:b.high)-seed.stop)<=0){stage='INVALIDATED';stageIndex=j;break;}
    if(seed.readyAt==null||j<=seed.readyAt)continue;
    if(confirmation==null){
      const touched=seed.breakout?s*(b.close-seed.entry)>0:s*((s>0?b.low:b.high)-seed.entry)<=0&&s*(b.close-seed.entry)>0;
      const volume=volRatio(bs,j);
      const direction=s*(b.close-b.open)>0;
      // Same candle crossing the target is ambiguous; no retroactive confirmation.
      if(s*((s>0?b.high:b.low)-target)>=0){stage='MISSED';stageIndex=j;break;}
      if(touched&&direction&&volume!=null&&volume>=1.2&&s*(b.close-seed.entry)<=risk*.35){confirmation=j;stage='CONFIRMED';stageIndex=j;}
      else if(s*(b.close-seed.entry)>risk*.75){stage='MISSED';stageIndex=j;break;}
    }else if(s*((s>0?b.high:b.low)-target)>=0||s*(b.close-seed.entry)>risk*.35||bs[j].time-bs[confirmation].time>120){stage='MISSED';stageIndex=j;break;}
  }
  const last=bs[bs.length-1], age=now.getTime()/1000-last.time-60;
  if((stage==='CONFIRMED'&&(confirmation==null||now.getTime()/1000-bs[confirmation].time-60>120||age>90))||
     ((stage==='READY'||stage==='DEVELOPING')&&last.time-bs[seed.at].time>30*60)){stage='MISSED';stageIndex=bs.length-1;}
  const desired=s>0?'bullish':'bearish';
  const reasons=[...seed.reasons, '5m '+trend5+' · 15m '+trend15];
  const confirmedTrend = (frame:number) => {
    if(confirmation==null)return 'range';
    const t=new Date((bs[confirmation].time+60)*1000);
    return analyzeStructure(aggregateGR(bs.slice(0,confirmation+1),frame,t),{dropForming:false,internalStrength:2,externalStrength:5,confirmation:'close',fvgMinAtr:.1,equalTolAtr:.1,rangeLookback:30}).trend;
  };
  if(stage==='CONFIRMED'&&(confirmedTrend(5)!==desired||confirmedTrend(15)!==desired)){
    // A historical trigger cannot become ready again when higher frames align later.
    stage='MISSED';stageIndex=bs.length-1;reasons.push('Trigger observed, but both completed higher timeframes did not align.');
  }
  if(stage==='CONFIRMED')reasons.push('Directional retest/breakout close with ≥1.2× recent minute volume; no execution assumed.');
  if(stage==='MISSED')reasons.push('No fresh qualified entry at the original level; do not label as new.');
  const m=etWallClock(new Date(bs[stageIndex].time*1000)).minutes;
  return {id:seed.pattern+':'+seed.side+':'+bs[seed.at].time,side:seed.side,pattern:seed.pattern,stage,detectedAt:stamp(bs[seed.at]),stageAt:stamp(bs[stageIndex]),entry:round(seed.entry),stop:round(seed.stop),target:round(target),zone:seed.zone ? [round(seed.zone[0]),round(seed.zone[1])] : null,reasons,volumeRatio:volRatio(bs,stageIndex),trend5,trend15,powerHour:m>=878&&m<920};
}
export function scanGR(input:PlanBar[], now:Date, priorSession:GRReport["priorSession"]=null):GRReport{
  const bs=Array.from(new Map(input.filter(b=>valid(b)&&b.time+60<=now.getTime()/1000).map(b=>[b.time,b])).values()).sort((a,b)=>a.time-b.time);
  const cfg={dropForming:false,internalStrength:2,externalStrength:5,confirmation:'close' as const,fvgMinAtr:.1,equalTolAtr:.1,rangeLookback:30};
  const short=analyzeStructure(aggregateGR(bs,5,now),cfg),long=analyzeStructure(aggregateGR(bs,15,now),cfg);
  const one=analyzeStructure(bs,cfg);
  const result:GRReport={priorSession,signals:[],recent5m:aggregateGR(bs,5,now).slice(-3),bars:bs.length,latestAt:bs.length?stamp(bs[bs.length-1]):null,trend5:short.trend,trend15:long.trend,sessionHigh:bs.length?Math.max(...bs.map(b=>b.high)):null,sessionLow:bs.length?Math.min(...bs.map(b=>b.low)):null,equalHighs:one.equalHighs.slice(-4).map(x=>round(x.price)),equalLows:one.equalLows.slice(-4).map(x=>round(x.price))};
  if(bs.length<16)return result;
  const seeds:Seed[]=[];
  const from=Math.max(15,bs.length-31);
  for(const side of ['call','put'] as const){
    const up=side==='call',s=dir(side),direction=up?'bullish':'bearish';
    for(let i=from;i<bs.length;i++){
      const b=bs[i], before=bs.slice(i-15,i);
      const prev=before[before.length-1]; if(b.time-prev.time!==60)continue;
      const levels=[{price:up?Math.min(...before.map(x=>x.low)):Math.max(...before.map(x=>x.high)),label:'prior 15-minute level'}];
      const earlier=bs.slice(0,i);
      if(earlier.length)levels.push({price:up?Math.min(...earlier.map(x=>x.low)):Math.max(...earlier.map(x=>x.high)),label:'session extreme'});
      if(priorSession)levels.push({price:up?priorSession.low:priorSession.high,label:'previous regular session extreme'});
      const pivots=one.swings.filter(x=>x.confirmedAt<i&&x.kind===(up?'low':'high')).slice(-5);
      for(let k=1;k<pivots.length;k++)if(Math.abs(pivots[k].price-pivots[k-1].price)<Math.max(.01,(atr(before)??0)*.1))levels.push({price:up?Math.min(pivots[k].price,pivots[k-1].price):Math.max(pivots[k].price,pivots[k-1].price),label:'equal swing liquidity'});
      const swept=levels.filter(l=>s*((up?b.low:b.high)-l.price)<0&&s*(b.close-l.price)>0).at(-1);
      const base=swept?.price??levels[0].price;
      // Liquidity sweep, then close beyond an already-known swing (BOS/CHOCH).
      if(swept){
        const visible=one.swings.filter(x=>x.confirmedAt<i&&x.kind===(up?'high':'low')).at(-1);
        const breakLevel=visible?.price??(up?Math.max(...before.map(x=>x.high)):Math.min(...before.map(x=>x.low)));
        const br=bs.findIndex((x,j)=>j>=i&&j<=i+12&&s*(x.close-breakLevel)>0);
        seeds.push({side,pattern:'Liquidity sweep',at:i,readyAt:br>=0?br:null,entry:breakLevel,stop:up?b.low:b.high,zone:null,reasons:[`Swept and reclaimed ${swept.label} ${round(base)}`,`Structure close beyond ${round(breakLevel)}`]});
      }
      // Every gap is known only when its third minute closes. Require adjacent bars.
      const a=bs[i-2],middle=bs[i-1],gap=up?b.low-a.high:a.low-b.high;
      const a14=atr(bs.slice(Math.max(0,i-25),i+1))??0;
      const structure=one.events.filter(e=>e.direction===direction&&e.index>=i-6&&e.index<=i).at(-1);
      if(a.time+120===b.time&&gap>Math.max(.01,a14*.1)&&structure&&s*(middle.close-middle.open)>0&&Math.abs(middle.close-middle.open)>=a14*.65){
        const zone:[number,number]=up?[a.high,b.low]:[b.high,a.low];
        seeds.push({side,pattern:'Structure + FVG',at:i,readyAt:i,entry:up?zone[1]:zone[0],stop:up?Math.min(a.low,zone[0]):Math.max(a.high,zone[1]),zone,reasons:[structure.type+' at '+round(structure.level),'Three-bar displacement gap formed; waiting for retest']});
      }
      const box=bs.slice(i-9,i+1),h=Math.max(...box.map(x=>x.high)),l=Math.min(...box.map(x=>x.low)),baseline=median(bs.slice(Math.max(0,i-29),i-9).map(x=>x.volume));
      if(a14>0&&baseline>0&&box[9].time-box[0].time===540&&h-l<=a14*2.5&&box.reduce((n,x)=>n+x.volume,0)/10>=baseline*1.15&&s*(b.close-(h+l)/2)>0){
        seeds.push({side,pattern:'Volume compression',at:i,readyAt:i,entry:up?h:l,stop:up?l:h,zone:[l,h],breakout:true,reasons:['Tight 10-minute range with volume building; participant identity unknown','Directional close beyond range required']});
      }
      for(const [minute,pattern] of [[480,'8 AM ORB'],[570,'Regular ORB']] as const){
        const date=etWallClock(new Date(b.time*1000)).ymd;
        const m=etWallClock(new Date(b.time*1000)).minutes;
        if(m<minute+15||m>minute+90)continue;
        const range=bs.slice(0,i).filter(x=>{const t=etWallClock(new Date(x.time*1000));return t.ymd===date&&t.minutes>=minute&&t.minutes<minute+15;});
        if(range.length!==15)continue;
        const level=up?Math.max(...range.map(x=>x.high)):Math.min(...range.map(x=>x.low));
        if(s*(b.close-level)>0&&s*(prev.close-level)<=0){
          seeds.push({side,pattern,at:i,readyAt:i,entry:level,stop:up?Math.min(b.low,prev.low):Math.max(b.high,prev.high),zone:null,reasons:['Completed 15-minute opening range; close beyond range','Retest before confirmation']});
        } else if(m===minute+15&&s*(b.close-(Math.max(...range.map(x=>x.high))+Math.min(...range.map(x=>x.low)))/2)>0){
          const br=bs.findIndex((x,j)=>j>i&&j<=i+15&&s*(x.close-level)>0);
          seeds.push({side,pattern,at:i,readyAt:br>=0?br:null,entry:level,stop:up?Math.min(...range.map(x=>x.low)):Math.max(...range.map(x=>x.high)),zone:null,reasons:['Completed opening range; breakout developing']});
        }
      }
    }
  }
  // Keep one current state per strategy/side; do not let one pattern mask another.
  const rank={CONFIRMED:0,READY:1,DEVELOPING:2,MISSED:3,INVALIDATED:4};
  const by=new Map<string,GRSignal>();
  for(const seed of seeds){const sig=stageSeed(seed,bs,short.trend,long.trend,now);if(!sig)continue;
    const key=sig.side+sig.pattern, old=by.get(key);
    if(!old||rank[sig.stage]<rank[old.stage]||rank[sig.stage]===rank[old.stage]&&sig.stageAt>old.stageAt)by.set(key,sig);}
  result.signals=Array.from(by.values()).sort((a,b)=>rank[a.stage]-rank[b.stage]||b.stageAt.localeCompare(a.stageAt));
  return result;
}
