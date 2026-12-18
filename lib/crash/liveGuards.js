/** @param {string|null|undefined} value @param {number} nowMs @param {number} maxAgeMs */
export function freshStamp(value,nowMs,maxAgeMs){const age=nowMs-Date.parse(value??'');return Number.isFinite(age)&&age>=-5000&&age<=maxAgeMs;}
/** @param {import('./contracts').PutContract} c @param {string|null} underlyingAt @param {number} nowMs @param {boolean} regular */
export function qualityGate(c,underlyingAt,nowMs,regular){
 if(!regular)return 'Outside regular session; snapshot only';
 if(!freshStamp(underlyingAt,nowMs,60000))return 'Underlying quote stale or missing';
 if(!freshStamp(c.bidTime,nowMs,60000)||!freshStamp(c.askTime,nowMs,60000))return 'Option quote stale or missing';
 if(!freshStamp(c.greeksUpdatedAt,nowMs,5400000))return 'Greeks timestamp stale or missing';
 if(!(c.bid>0&&c.ask>=c.bid&&c.ask>0))return 'Invalid bid/ask';
 if((c.ask-c.bid)/c.ask>.25+1e-9||(c.volume??0)<10||(c.openInterest??0)<50)return 'Thin liquidity; research only';
 return null;
}
/** @param {number} S @param {number} K @param {number} premium @param {number} T @param {number} sigma @param {number} r @param {number} q */
export function putTerminalOdds(S,K,premium,T,sigma,r,q){
 if(![S,K,premium,T,sigma,r,q].every(Number.isFinite)||S<=0||K<=0||premium<0||T<=0||sigma<=0)return null;
 const cdf=x=>{const a=Math.abs(x),t=1/(1+.2316419*a),v=1-Math.exp(-a*a/2)/Math.sqrt(2*Math.PI)*t*(.31938153+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x>=0?v:1-v;};
 const below=k=>k<=0?0:cdf((Math.log(k/S)-(r-q-.5*sigma*sigma)*T)/(sigma*Math.sqrt(T)));
 return {worthless:1-below(K),profit:below(K-premium)};
}
