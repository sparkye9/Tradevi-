import {timingSafeEqual} from 'node:crypto';
export type FinnhubAccessState='active'|'locked'|'setup'|'invalid';
/** Server-only, separate from the data-provider key. Private responses may never use public caching. */
export function finnhubAccess(key:string|null|undefined,secret:string|null|undefined,supplied:string):FinnhubAccessState{
 if(!key||!secret||secret.length<20||secret.length>512)return 'setup';
 if(!supplied)return 'locked';
 if(supplied.length>512||Buffer.byteLength(supplied)!==Buffer.byteLength(secret))return 'invalid';
 return timingSafeEqual(Buffer.from(supplied),Buffer.from(secret))?'active':'invalid';
}
