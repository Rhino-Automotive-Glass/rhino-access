import Image from 'next/image';
import { branding } from '@/app/lib/branding';

/**
 * The installation's logo, or a neutral mark when it has none
 * (NEXT_PUBLIC_BRAND_LOGO / NEXT_PUBLIC_BRAND_PROFILE, see lib/branding.ts).
 */
export default function BrandMark({ size, className, priority }: { size: number; className?: string; priority?: boolean }) {
  if (branding.logo) {
    return <Image src={branding.logo} alt="" width={size} height={size} className={className} priority={priority} />;
  }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#1e40af" />
      <path d="M16 7.5l7 3v5.2c0 4.3-2.9 7.8-7 8.8-4.1-1-7-4.5-7-8.8v-5.2l7-3z" fill="none" stroke="#bfdbfe" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="16" cy="15" r="2.2" fill="#bfdbfe" />
      <path d="M16 17.2v3.3" stroke="#bfdbfe" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
