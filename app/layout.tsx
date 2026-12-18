import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import Sidebar from '@/components/layout/Sidebar';
import BibleVerse from '@/components/ui/BibleVerse';
import { DisclaimerBanner } from '@/components/ui/DisclaimerBanner';
import MarketStatusBanner from '@/components/ui/MarketStatusBanner';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
});

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export const metadata: Metadata = {
  title: 'TradeVi — signal desk',
  description:
    'Six focused research workspaces: pre-market, calls, puts, power hour, crash and command.',
  openGraph: {
    title: 'TradeVi — signal desk',
    description: 'Learn how futures, stocks and options setups are judged. Education only.',
    type: 'website',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable}`}>
      <body className="bg-tv-bg text-white min-h-screen flex font-sans">
        <div className="hidden md:block">
          <Sidebar />
        </div>
        <div className="flex-1 flex flex-col min-w-0 w-full">
          <DisclaimerBanner />
          <MarketStatusBanner />
          <main className="flex-1 min-w-0 w-full px-3 pt-3 sm:px-4 sm:pt-4 md:p-6 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6">{children}</main>
          <div className="hidden md:block">
            <BibleVerse />
          </div>
        </div>
        <Sidebar mobile />
      </body>
    </html>
  );
}

