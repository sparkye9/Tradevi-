import {fetchYahooCandles} from '../lib/yahooChart';
import {etWallClock} from '../lib/marketData/session';
import {SYMBOLS,type Bar} from '../lib/middayForecast';
import {researchReplay,type Symbol} from '../lib/directionResearch';
import {readFileSync} from 'node:fs';
async function main(){
 const today=process.env.REPLAY_BEFORE??etWallClock(new Date()).ymd;
 // Optional private local data file: {SPY:Bar[],QQQ:Bar[],IWM:Bar[]}; no upload.
 const data=process.argv[2]?JSON.parse(readFileSync(process.argv[2],'utf8')) as Record<Symbol,Bar[]>:Object.fromEntries(await Promise.all(SYMBOLS.map(async s=>[s,(await fetchYahooCandles(s,'59d','5m',false,AbortSignal.timeout(20000))).candles]))) as Record<Symbol,Bar[]>;
 const r=researchReplay(data,today);
 if(r.report.some(s=>s.sessions===0))throw Error('Incomplete historical coverage');
 console.log('DIRECTION_RESEARCH_META '+JSON.stringify({from:r.from,to:r.to,distinctDays:r.distinctDays,reusedRecentFrom:r.reusedRecentFrom,variants:r.variants}));
 for(const s of r.report)console.log('DIRECTION_RESEARCH_RESULT '+JSON.stringify(s));
}
void main().catch(e=>{console.error('Research replay unavailable: '+(e instanceof Error?e.message:'unknown'));process.exitCode=1});
