'use client';
import { useEffect,useState } from 'react';
import { marketSchedule } from '@/lib/overnightSession';

export default function MarketStatusBanner(){
 const [now,setNow]=useState<Date|null>(null);
 useEffect(()=>{setNow(new Date());const timer=setInterval(()=>setNow(new Date()),15000);return()=>clearInterval(timer)},[]);
 if(!now)return null;
 const s=marketSchedule(now);
 return <div className="bg-tv-blue/10 border-b border-tv-blue/20 px-4 py-2 space-y-1">
 <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
 <b>US market · 23/5</b>
 {[
 ['Nasdaq / Arca equities',s.equity],['Robinhood stocks',s.robinhoodStock],['XSP / SPX / VIX / RUT options',s.indexOptions],['Eligible equity options',s.equityOptions]
 ].map(([label,status])=><span key={label} className="text-gray-300">{label}: <b className={status==='CLOSED'||status==='DAILY PAUSE'||status.startsWith('CHECK')?'text-amber-300':'text-emerald-400'}>{status}</b></span>)}
 </div>
 <p className="text-[11px] text-gray-400">Scheduled hours ET, not live venue or broker status. Overnight equities 9 PM–4 AM; premarket 4–9:30 AM; regular 9:30 AM–4 PM. Quote coverage and instrument eligibility must be verified separately.</p>
 </div>
}
