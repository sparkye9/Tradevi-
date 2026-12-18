'use client';
import { useEffect,useState } from 'react';
import { marketSchedule } from '@/lib/overnightSession';

export default function MarketStatusBanner(){
 const [now,setNow]=useState<Date|null>(null);
 useEffect(()=>{setNow(new Date());const timer=setInterval(()=>setNow(new Date()),15000);return()=>clearInterval(timer)},[]);
 if(!now)return null;
 const s=marketSchedule(now);
 return <div className="bg-tv-blue/10 border-b border-tv-blue/20 px-3 sm:px-4 py-2 space-y-1">
 <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-start gap-x-3 sm:gap-x-5 gap-y-1.5 text-xs">
 <b className="col-span-2">US market · 23/5</b>
 {[
 ['Nasdaq / Arca equities',s.equity],['Robinhood stocks',s.robinhoodStock],['XSP / SPX / VIX / RUT options',s.indexOptions],['Eligible equity options',s.equityOptions]
 ].map(([label,status])=><span key={label} className="text-gray-300 min-w-0 leading-snug">{label}: <b className={status==='CLOSED'||status==='DAILY PAUSE'||status.startsWith('CHECK')?'text-amber-300':'text-emerald-400'}>{status}</b></span>)}
 </div>
 <details className="text-[11px] text-gray-400"><summary className="cursor-pointer py-1">Scheduled hours · verify broker eligibility</summary><p className="mt-1">Not live venue or broker status. Overnight equities 9 PM–4 AM; premarket 4–9:30 AM; regular 9:30 AM–4 PM ET. Quote coverage and instrument eligibility must be verified separately.</p></details>
 </div>
}

