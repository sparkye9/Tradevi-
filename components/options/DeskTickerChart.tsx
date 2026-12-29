'use client';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {createPortal} from 'react-dom';
import {BarChart3,X} from 'lucide-react';
import type {PlanBar} from '@/lib/tradePlan';
import type {ExitLevels} from '@/lib/optionExitTargets';
import TradingViewButton from '@/components/ui/TradingViewButton';
const money=(n:number)=>'$'+n.toFixed(2);
const et=(n:number)=>new Date(n*1000).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit'});
export default function DeskTickerChart({symbol,bars,levels,source,current=false,children}:{symbol:string;bars?:readonly PlanBar[];levels?:ExitLevels|null;source?:string;current?:boolean;children?:React.ReactNode}){
 const [open,setOpen]=useState(false),button=useRef<HTMLButtonElement>(null),close=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLElement>(null);
 useEffect(()=>{if(!open)return;close.current?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);button.current?.focus()}else if(e.key==='Tab'){const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]')??[]);if(!controls.length)return;const first=controls[0],last=controls.at(-1)!;if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key)},[open]);
 const dismiss=()=>{setOpen(false);button.current?.focus()};
 const data=(bars??[]).filter(b=>[b.time,b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)&&b.low>0&&b.high>=b.low&&b.open>=b.low&&b.open<=b.high&&b.close>=b.low&&b.close<=b.high).slice(-90);
 const overlay=levels?([['Entry',levels.entry,'#7dd3fc'],['Stop',levels.stop,'#fb7185'],['T1',levels.target1,'#6ee7b7'],['T2',levels.target2,'#86efac']] as const).filter(x=>Number.isFinite(x[1])&&x[1]>0):[];
 const values=data.flatMap(b=>[b.high,b.low]).concat(overlay.map(x=>x[1]));const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1,pad=Math.max((max-min)*.08,.01),lo=min-pad,hi=max+pad;
 const y=(n:number)=>20+(hi-n)/(hi-lo)*252,step=608/Math.max(data.length,1),x=(i:number)=>14+step*(i+.5);
 const volume=Math.max(1,...data.map(b=>b.volume));
 return <><button ref={button} type="button" className="inline-flex items-center gap-1.5 text-sky-300 hover:text-white text-left font-bold min-h-[44px]" aria-label={'Open '+symbol+' chart'} onClick={()=>setOpen(true)}>{children??symbol}<BarChart3 aria-hidden size={16}/></button>
 {open&&createPortal(<div className="fixed inset-0 z-[80] bg-black/75 flex items-center justify-center p-2 sm:p-5" onClick={dismiss}>
 <section ref={dialog} role="dialog" aria-modal="true" aria-label={symbol+' chart'} className="max-w-3xl w-full max-h-[90dvh] overflow-auto rounded-2xl bg-tv-surface border border-tv-border shadow-2xl p-3 sm:p-5 space-y-3" onClick={e=>e.stopPropagation()}>
 <header className="flex items-center justify-between gap-2"><div><h2 className="font-black text-2xl">{symbol} · 1-minute chart</h2><p className="text-xs text-gray-400">{source??'Provider scan'} · completed candles · {current?'current scan':'reference only; not actionable'}</p></div><button ref={close} onClick={dismiss} aria-label="Close chart" className="btn min-h-[44px] min-w-[44px]"><X size={20}/></button></header>
 {data.length>1?<div className="rounded-xl bg-black/30 overflow-hidden border border-tv-border"><svg role="img" aria-label={symbol+' completed one-minute candlesticks with volume and model levels'} viewBox="0 0 720 350" className="w-full h-auto">
 {[0,1,2,3,4].map(i=>{const value=lo+(hi-lo)*i/4,yy=y(value);return <g key={i}><line x1="12" x2="628" y1={yy} y2={yy} stroke="#293340"/><text x="636" y={yy+3} fontSize="13" fill="#cbd5e1">{value.toFixed(2)}</text></g>})}
 {data.map((b,i)=>{const color=b.close>=b.open?'#34d399':'#fb7185',top=Math.min(y(b.open),y(b.close)),height=Math.max(1,y(Math.min(b.open,b.close))-top);return <g key={b.time}><line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeWidth="1.2"/><rect x={x(i)-Math.max(1,step*.28)} y={top} width={Math.max(2,step*.56)} height={height} fill={color}/><rect x={x(i)-Math.max(1,step*.28)} y={310-b.volume/volume*31} width={Math.max(2,step*.56)} height={b.volume/volume*31} fill={color} opacity=".45"/></g>})}
 {overlay.map(([name,v,c])=><g key={name}><line x1="12" x2="627" y1={y(v)} y2={y(v)} stroke={c} strokeWidth="1.5" strokeDasharray="5 4"/><text x="16" y={Math.max(14,y(v)-4)} fontSize="13" fill={c} fontWeight="bold">{name} {money(v)}</text></g>)}
 {[0,Math.floor((data.length-1)/2),data.length-1].map((i,j)=><text key={j} x={Math.min(580,Math.max(12,x(i)-20))} y="337" fontSize="13" fill="#cbd5e1">{et(data[i].time)}</text>)}</svg></div>:<p className="text-sm rounded-xl border border-tv-border p-4 text-amber-200">No verified completed candles in the scanner. Use the exchange-qualified chart below; no substitute candles are fabricated.</p>}
 {data.length>0&&<p className="text-xs text-gray-400">Last candle closed {et(data.at(-1)!.time+60)} ET · volume shown below candles. Chart reflects the latest scan, not a streaming exchange feed. Model levels are underlying prices.</p>}
 {overlay.length>0&&<div className="grid grid-cols-2 sm:grid-cols-4 gap-1">{overlay.map(([name,v,c])=><div key={name} className="border border-tv-border rounded-lg p-2"><p className="text-xs text-gray-400">{name}</p><b className="font-mono" style={{color:c}}>{money(v)}</b></div>)}</div>}
 <div className="flex flex-wrap gap-2"><TradingViewButton symbol={symbol} label="Open TradingView chart"/><Link className="btn min-h-[44px]" href={'/options?symbol='+encodeURIComponent(symbol)}>Option chain</Link></div>
 </section></div>,document.body)}</>;
}
