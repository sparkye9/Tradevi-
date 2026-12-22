import {readFileSync} from 'node:fs';
import {replayMoonshotReports} from '../lib/moonshotBacktest';
import type {MoonReport} from '../app/api/moonshot/route';
const path=process.argv[2];if(!path)throw Error('Usage: npx tsx scripts/replay-moonshot.ts snapshots.json [budget]');
const data:unknown=JSON.parse(readFileSync(path,'utf8'));if(!Array.isArray(data)||data.some(x=>!x||typeof x.asOf!=='string'||!Array.isArray(x.rows)))throw Error('Expected array of point-in-time /api/moonshot reports');
console.log(JSON.stringify(replayMoonshotReports(data as MoonReport[],Number(process.argv[3]??50)),null,2));
