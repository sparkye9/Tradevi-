import { readFileSync } from 'node:fs';
import { replayOptions,type ReplayQuote,type ReplayIntent } from '../../lib/optionReplay';
const [quotesFile,intentsFile]=process.argv.slice(2);
if(!quotesFile||!intentsFile)throw Error('Usage: npx tsx scripts/backtest/options-replay.ts quotes.json intents.json');
const quotes=JSON.parse(readFileSync(quotesFile,'utf8')) as ReplayQuote[],intents=JSON.parse(readFileSync(intentsFile,'utf8')) as ReplayIntent[];
if(!Array.isArray(quotes)||!Array.isArray(intents))throw Error('Expected JSON arrays');
const results=replayOptions(quotes,intents),filled=results.filter(r=>r.status==='FILLED'),unresolved=results.filter(r=>r.status==='NO_EXIT');
console.log(JSON.stringify({label:'Historical snapshot replay; displayed size is not a fill guarantee',intents:results.length,filled:filled.length,noEntry:results.filter(r=>r.status==='NO_ENTRY').length,unresolved:unresolved.length,invalid:results.filter(r=>r.status==='INVALID').length,closedPnlUsd:filled.reduce((a,r)=>a+r.pnlUsd!,0),closedWinRate:filled.length?filled.filter(r=>r.pnlUsd!>0).length/filled.length:null,unresolvedCostUsd:unresolved.reduce((a,r)=>a+r.entry!*100+.05,0),results},null,2));
