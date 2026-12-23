import Link from 'next/link';
import OvernightSwing from '@/components/options/OvernightSwing';
export const metadata = { title: 'Overnight Swing · Tradevi' };
export default function OvernightSwingPage() {
  return <><div className="mb-3"><Link href="/robinhood-overnight" className="btn inline-block">Robinhood overnight outlook →</Link></div><OvernightSwing /></>;
}
