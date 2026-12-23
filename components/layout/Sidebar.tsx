'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Crosshair, TrendingUp, TrendingDown, Timer, Moon, ShieldAlert, Terminal, Rocket } from 'lucide-react';

const items = [
  { href:'/premarket-sniper', label:'Pre-Market Sniper', short:'Sniper', icon:Crosshair, paths:['/premarket','/premarket-callouts'] },
  { href:'/calls', label:'Calls', short:'Calls', icon:TrendingUp, paths:[] },
  { href:'/puts', label:'Puts', short:'Puts', icon:TrendingDown, paths:[] },
  { href:'/moonshot', label:'Moonshot Radar', short:'Moonshot', icon:Rocket, paths:[] },
  { href:'/midday', label:'11:30 Forecast', short:'11:30', icon:Timer, paths:[] },
  { href:'/power-hour', label:'Power Hour', short:'Power', icon:Timer, paths:[] },
  { href:'/overnight-swing', label:'Overnight Swing', short:'Night', icon:Moon, paths:[] },
  { href:'/crash-intelligence', label:'Crash', short:'Crash', icon:ShieldAlert, paths:['/put-hunter','/crash-setups','/crash-guide','/crash-simulator','/small-account'] },
  { href:'/command-center', label:'Command', short:'Command', icon:Terminal, paths:['/','/settings','/journal','/risk','/calendar','/prop-firms'] },
];
export default function Sidebar({mobile=false}:{mobile?:boolean}) {
  const path=usePathname();
  const active=(item:typeof items[number])=>path===item.href||item.paths.includes(path);
  if(mobile)return <nav aria-label="Primary navigation" className="fixed bottom-0 inset-x-0 z-40 md:hidden grid grid-cols-9 bg-[#080A10]/95 backdrop-blur-lg border-t border-tv-border pb-[env(safe-area-inset-bottom)]">
    {items.map(item=><Link key={item.href} href={item.href} aria-current={active(item)?'page':undefined} className={'flex min-w-0 min-h-[60px] flex-col items-center justify-center gap-1.5 px-0.5 py-2 text-[9px] sm:text-[10px] font-medium '+(active(item)?'text-tv-purple bg-tv-purple/10 border-t-2 border-tv-purple':'text-gray-400 border-t-2 border-transparent')}><item.icon size={19} aria-hidden="true"/><span className="truncate max-w-full">{item.short}</span></Link>)}
  </nav>;
  return <aside className="sticky top-0 h-screen overflow-y-auto w-52 shrink-0 bg-[#080A10] border-r border-tv-border flex flex-col p-4">
    <Link href="/command-center" className="mb-9 px-2"><span className="text-xl font-black tracking-tight">TRADE<span className="text-tv-purple">VI</span></span><span className="block text-[10px] text-gray-400 tracking-widest uppercase mt-1">Signal desk</span></Link>
    <nav aria-label="Main navigation" className="space-y-1.5">{items.map(item=><Link key={item.href} href={item.href} aria-current={active(item)?'page':undefined} className={'flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold '+(active(item)?'bg-tv-purple/15 text-tv-purple border border-tv-purple/20':'text-gray-400 hover:bg-white/5 hover:text-white border border-transparent')}><item.icon size={18}/>{item.label}</Link>)}</nav>
    <p className="mt-auto text-[11px] text-gray-500 leading-relaxed">Manual research desk. Verify quotes, contract eligibility and execution at your broker.</p>
  </aside>;
}

