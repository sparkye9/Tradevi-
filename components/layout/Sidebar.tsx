'use client';
import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {useEffect,useState} from 'react';
import {Crosshair,TrendingUp,TrendingDown,Timer,Moon,ShieldAlert,Terminal,Rocket,Menu,X} from 'lucide-react';
const items=[
 {href:'/command-center',label:'Signal Desk',short:'Desk',icon:Terminal,paths:['/','/settings','/journal','/risk','/calendar','/prop-firms']},
 {href:'/moonshot',label:'Moonshot Radar',short:'Radar',icon:Rocket,paths:[]},
 {href:'/calls',label:'Calls',short:'Calls',icon:TrendingUp,paths:[]},
 {href:'/puts',label:'Puts',short:'Puts',icon:TrendingDown,paths:[]},
 {href:'/premarket-sniper',label:'Pre-Market Sniper',short:'Sniper',icon:Crosshair,paths:['/premarket','/premarket-callouts']},
 {href:'/10am',label:'10 AM Setup',short:'10 AM',icon:Timer,paths:[]},
 {href:'/2pm',label:'2 PM Setup',short:'2 PM',icon:Timer,paths:[]},
 {href:'/power-hour',label:'Power Hour',short:'Power',icon:Timer,paths:[]},
 {href:'/robinhood-overnight',label:'Robinhood Overnight',short:'Robinhood',icon:Moon,paths:[]},
 {href:'/overnight-swing',label:'Overnight Swing',short:'Swing',icon:Moon,paths:[]},
 {href:'/crash-intelligence',label:'Crash & Risk',short:'Risk',icon:ShieldAlert,paths:['/put-hunter','/crash-setups','/crash-guide','/crash-simulator','/small-account']},
];
export default function Sidebar({mobile=false}:{mobile?:boolean}){
 const path=usePathname(),[open,setOpen]=useState(false);
 useEffect(()=>{setOpen(false)},[path]);
 useEffect(()=>{if(!open)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false)};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)},[open]);
 const active=(item:typeof items[number])=>path===item.href||item.paths.includes(path);
 const link=(item:typeof items[number])=><Link key={item.href} href={item.href} onClick={()=>setOpen(false)} aria-current={active(item)?'page':undefined} className={'flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold '+(active(item)?'bg-tv-purple/15 text-tv-purple border border-tv-purple/20':'text-gray-400 hover:bg-white/5 hover:text-white border border-transparent')}><item.icon size={18} aria-hidden="true"/>{item.label}</Link>;
 if(mobile)return <>
  {open&&<><button aria-label="Close navigation menu" onClick={()=>setOpen(false)} className="fixed inset-0 z-40 bg-black/60 md:hidden"/><nav id="mobile-session-tools" aria-label="Session tools" className="fixed bottom-[calc(64px+env(safe-area-inset-bottom))] left-2 right-2 z-50 rounded-2xl border border-tv-border bg-[#10131c] shadow-2xl p-3 md:hidden max-h-[70vh] overflow-auto"><div className="flex justify-between items-center mb-1"><h2 className="font-bold px-2">Session tools</h2><button className="btn min-h-[44px] min-w-[44px]" aria-label="Close menu" onClick={()=>setOpen(false)}><X size={18}/></button></div><div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-1">{items.slice(4).map(link)}</div></nav></>}
  <nav aria-label="Primary navigation" className="fixed bottom-0 inset-x-0 z-50 md:hidden grid grid-cols-5 bg-[#080A10]/95 backdrop-blur-lg border-t border-tv-border pb-[env(safe-area-inset-bottom)]">
   {items.slice(0,4).map(item=><Link key={item.href} href={item.href} onClick={()=>setOpen(false)} aria-current={active(item)?'page':undefined} className={'flex min-w-0 min-h-[64px] flex-col items-center justify-center gap-1.5 px-1 py-2 text-[11px] font-semibold '+(active(item)?'text-tv-purple bg-tv-purple/10 border-t-2 border-tv-purple':'text-gray-400 border-t-2 border-transparent')}><item.icon size={20} aria-hidden="true"/><span>{item.short}</span></Link>)}
   <button aria-expanded={open} aria-label="More session tools" aria-controls="mobile-session-tools" onClick={()=>setOpen(x=>!x)} className={'flex min-h-[64px] flex-col items-center justify-center gap-1.5 px-1 py-2 text-[11px] font-semibold '+(open||items.slice(4).some(active)?'text-tv-purple bg-tv-purple/10 border-t-2 border-tv-purple':'text-gray-400 border-t-2 border-transparent')}>{open?<X size={20}/>:<Menu size={20}/>}More</button>
  </nav>
 </>;
 return <aside className="sticky top-0 h-screen overflow-y-auto w-52 shrink-0 bg-[#080A10] border-r border-tv-border flex flex-col p-4">
  <Link href="/command-center" className="mb-7 px-2"><span className="text-xl font-black tracking-tight">TRADE<span className="text-tv-purple">VI</span></span><span className="block text-[10px] text-gray-400 tracking-widest uppercase mt-1">Signal desk</span></Link>
  <nav aria-label="Main navigation" className="space-y-1">{items.slice(0,4).map(link)}<p className="px-3 pt-4 pb-1 text-[10px] font-semibold uppercase tracking-widest text-gray-500">Session tools</p>{items.slice(4).map(link)}</nav>
  <p className="mt-auto pt-6 text-[11px] text-gray-500 leading-relaxed">Manual research desk. Verify quotes, contract eligibility and execution at your broker.</p>
 </aside>;
}
