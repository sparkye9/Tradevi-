import {timingSafeEqual} from 'node:crypto';
/** Opt-in only after Vercel Authentication protects ALL deployment URLs. Never trust a client-supplied header as proof of protection. */
export function privateVercelDeployment(env:Readonly<Record<string,string|undefined>>=process.env):boolean{
 return env.VERCEL==='1'&&env.VERCEL_ENV==='production'&&env.TRADEVI_PRIVATE_DEPLOYMENT==='vercel-authenticated';
}
export type FinnhubAccessState='active'|'locked'|'setup'|'invalid';
/** Server-only, separate from the data-provider key. Private responses may never use public caching. */
export function finnhubAccess(key:string|null|undefined,secret:string|null|undefined,supplied:string,protectedDeployment=false):FinnhubAccessState{
 if(!key)return 'setup';
 if(protectedDeployment)return 'active';
 if(!secret||secret.length<20||secret.length>512)return 'setup';
 if(!supplied)return 'locked';
 if(supplied.length>512||Buffer.byteLength(supplied)!==Buffer.byteLength(secret))return 'invalid';
 return timingSafeEqual(Buffer.from(supplied),Buffer.from(secret))?'active':'invalid';
}

/** Explain missing deployment configuration without exposing credential values. */
export function finnhubSetupMessage(key:string|null|undefined,secret:string|null|undefined,protectedDeployment=false):string|null{
 if(!key)return 'FINNHUB_API_KEY is not configured in this deployment.';
 if(protectedDeployment)return null;
 if(!secret||secret.length<20||secret.length>512)return 'MOONSHOT_PRIVATE_ACCESS_KEY must contain 20–512 characters in this deployment.';
 return null;
}
