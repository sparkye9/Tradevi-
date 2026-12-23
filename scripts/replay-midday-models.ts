import {fetchYahooCandles} from '../lib/yahooChart';
import {etWallClock} from '../lib/marketData/session';
import {compareModels} from '../lib/middayModels';
import {SYMBOLS} from '../lib/middayForecast';
async function main(){
 const today=etWallClock(new Date()).ymd;
 let completed=0;
 for(const symbol of SYMBOLS){
  try{
   const {candles}=await fetchYahooCandles(symbol,'59d','5m',false,AbortSignal.timeout(15000));
   const result=compareModels(candles,today);
   if(!result.sessions)throw Error('No complete historical sessions');
   console.log('MIDDAY_MODEL_RESULT '+JSON.stringify({symbol,source:'Yahoo 5m OHLCV',...result}));completed++;
  }catch(e){console.log('MIDDAY_MODEL_UNAVAILABLE '+symbol+' '+(e instanceof Error?e.message:'Provider unavailable'));}
 }
 if(completed!==SYMBOLS.length)process.exitCode=1;
}
void main();
