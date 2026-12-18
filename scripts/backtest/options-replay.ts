import { readFileSync } from 'node:fs';
import { replayOptions,summarizeReplay,type ReplayQuote,type ReplayIntent } from '../../lib/optionReplay';
const [quotesFile,intentsFile]=process.argv.slice(2);
if(!quotesFile||!intentsFile)throw Error('Usage: npx tsx scripts/backtest/options-replay.ts quotes.json intents.json');
const quotes=JSON.parse(readFileSync(quotesFile,'utf8')) as ReplayQuote[],intents=JSON.parse(readFileSync(intentsFile,'utf8')) as (ReplayIntent&{detectedAt?:string})[];
if(!Array.isArray(quotes)||!Array.isArray(intents))throw Error('Expected JSON arrays');
const results=replayOptions(quotes,intents);
console.log(JSON.stringify({label:'Historical quote replay; displayed size is not a guaranteed fill. Drawdown is closed trades only; unresolved costs separately stressed.',...summarizeReplay(results,intents),results},null,2));
