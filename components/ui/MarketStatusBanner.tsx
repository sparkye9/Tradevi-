'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { extendedHours, HOURS_LABEL } from '@/lib/extendedHours';

export default function MarketStatusBanner({full=false}:{full?:boolean}) {
  const [now,setNow]=useState<Date|null>(null);
  useEffect(()=>{setNow(new Date());const id=setInterval(()=>setNow(new Date()),15000);return()=>clearInterval(id)},[]);
  const rows=now?extendedHours(now):[];
  return <section className={full?'card space-y-3':'border-b border-tv-border bg-[#080A10] px-3 py-2 space-y-2'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs font-bold text-white">US Market Hours · 23/5</span>
      <span className="text-[11px] text-tv-muted">{now?now.toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'Loading clock'}</span>
      {!full&&<Link href="/market-hours" className="text-xs text-tv-purple">View all hours</Link>}
    </div>
    <div className={full?'grid gap-3 md:grid-cols-2':'grid gap-2 grid-cols-2 xl:grid-cols-4'}>
      {rows.map(r=><div key={r.id} className="rounded-lg border border-tv-border px-2 py-2 min-w-0">
        <p className="text-[11px] font-semibold text-gray-300">{r.name}</p>
        <p className={r.state==='CLOSED'||r.state==='PAUSE'||r.state==='CHECK_CALENDAR'?'text-xs text-tv-amber':'text-xs text-tv-green'}>{HOURS_LABEL[r.state]}</p>
        {full&&<><p className="text-sm mt-2">{r.hours}</p><p className="text-xs text-gray-400 mt-2">{r.note}</p><p className="text-xs text-gray-400 mt-1">Trading date: {r.tradingDate??'—'}</p></>}
      </div>)}
    </div>
    <p className="text-[10px] text-tv-muted">Scheduled hours only. Quotes may be delayed or lack overnight coverage; verify symbol, venue, holidays and broker access. Futures follow their own clock.</p>
  </section>
}
