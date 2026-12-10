'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Crosshair, TrendingUp, TrendingDown, Timer, Moon, ShieldAlert, Terminal } from 'lucide-react';

const items = [
  { href:'/premarket-sniper', label:'Pre-Market Sniper', short:'Sniper', icon:Crosshair, paths:['/premarket','/premarket-callouts'] },
  { href:'/calls', label:'Calls', short:'Calls', icon:TrendingUp, paths:[] },
  { href:'/puts', label:'Puts', short:'Puts', icon:TrendingDown, paths:[] },
  { href:'/power-hour', label:'Power Hour', short:'Power', icon:Timer, paths:[] },
  { href:'/overnight-swing', label:'Overnight Swing', short:'Night', icon:Moon, paths:[] },
  { href:'/crash-intelligence', label:'Crash', short:'Crash', icon:ShieldAlert, paths:['/put-hunter','/crash-setups','/crash-guide','/crash-simulator','/small-account'] },
  { href:'/command-center', label:'Command', short:'Command', icon:Terminal, paths:['/','/settings','/journal','/risk','/calendar','/prop-firms'] },
];
export default function Sidebar({mobile=false}:{mobile?:boolean}) {
  const path=usePathname();
  const active=(item:typeof items[number])=>path===item.href||item.paths.includes(path);
  if(mobile)return <nav aria-label="Primary navigation" className="fixed bottom-0 inset-x-0 z-40 md:hidden grid grid-cols-7 bg-[#080A10] border-t border-tv-border">
    {items.map(item=><Link key={item.href} href={item.href} aria-current={active(item)?'page':undefined} className={'flex flex-col items-center justify-center gap-1 py-3 text-[10px] '+(active(item)?'text-tv-purple':'text-gray-400')}><item.icon size={19}/>{item.short}</Link>)}
  </nav>;
  return <aside className="sticky top-0 h-screen w-52 shrink-0 bg-[#080A10] border-r border-tv-border flex flex-col p-4">
    <Link href="/command-center" className="mb-9 px-2"><span className="text-xl font-black tracking-tight">TRADE<span className="text-tv-purple">VI</span></span><span className="block text-[10px] text-gray-400 tracking-widest uppercase mt-1">Signal desk</span></Link>
    <nav aria-label="Main navigation" className="space-y-1.5">{items.map(item=><Link key={item.href} href={item.href} aria-current={active(item)?'page':undefined} className={'flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold '+(active(item)?'bg-tv-purple/15 text-tv-purple border border-tv-purple/20':'text-gray-400 hover:bg-white/5 hover:text-white border border-transparent')}><item.icon size={18}/>{item.label}</Link>)}</nav>
    <p className="mt-auto text-[11px] text-gray-500 leading-relaxed">Manual research desk. Verify quotes, contract eligibility and execution at your broker.</p>
  </aside>;
}
