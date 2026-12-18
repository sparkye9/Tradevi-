/** Descriptive non-overlapping historical frequencies; not a calibrated forecast. @param {{date:string,close:number}[]} bars @param {string} asOf */
export function empiricalDeclines(bars,asOf){
 const xs=bars.filter(b=>b.date<=asOf&&Number.isFinite(b.close)&&b.close>0).sort((a,b)=>a.date.localeCompare(b.date));
 const unique=xs.filter((b,i)=>i===0||b.date!==xs[i-1].date);
 const cut=Math.floor(unique.length*.7);
 const volAt=i=>{if(i<20)return null;const r=[];for(let j=i-19;j<=i;j++)r.push(Math.log(unique[j].close/unique[j-1].close));const m=r.reduce((a,b)=>a+b,0)/20;return Math.sqrt(r.reduce((a,b)=>a+(b-m)**2,0)/19*252);};
 const currentVol=volAt(unique.length-1),bucket=v=>v==null?null:v<.15?'low':v<.25?'medium':'high',currentBucket=bucket(currentVol);
 const interval=(k,n)=>{const p=k/n,z=1.96,d=1+z*z/n,mid=(p+z*z/(2*n))/d,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return [Math.max(0,mid-half),Math.min(1,mid+half)];};
 const cells=[];
 for(const days of [7,30,90]){
  const windows=[];
  for(let i=20;i<unique.length-1;){
   const end=Date.parse(unique[i].date)+days*86400000;let j=i+1;while(j<unique.length&&Date.parse(unique[j].date)<=end)j++;
   if(j>=unique.length)break;
   if(j>i+1&&Date.parse(unique[j-1].date)-Date.parse(unique[i].date)>=(days-4)*86400000){const low=Math.min(...unique.slice(i+1,j).map(b=>b.close));windows.push({i,j,drop:1-low/unique[i].close,bucket:bucket(volAt(i))});}
   i=j;
  }
  for(const threshold of [.03,.05,.10,.20]){
   const train=windows.filter(w=>w.j<cut),test=windows.filter(w=>w.i>=cut);
   const matched=train.filter(w=>w.bucket===currentBucket&&currentBucket!==null);
   const count=arr=>arr.filter(w=>w.drop>=threshold).length;
   const n=train.length,k=count(train),p=n>=30?k/n:null;
   const conditional=matched.length>=30?count(matched)/matched.length:null;
   const brier=p!==null&&test.length>=10?test.reduce((a,w)=>a+(p-Number(w.drop>=threshold))**2,0)/test.length:null;
   cells.push({days,threshold,n,k,base:p,interval:p!==null?interval(k,n):null,matchedN:matched.length,matched:conditional,matchedInterval:conditional!==null?interval(count(matched),matched.length):null,testN:test.length,testRate:test.length>=10?count(test)/test.length:null,brier});
  }
 }
 return {asOf:unique.at(-1)?.date??null,first:unique[0]?.date??null,observations:unique.length,currentVol,currentBucket,split:unique[cut]?.date??null,cells};
}
