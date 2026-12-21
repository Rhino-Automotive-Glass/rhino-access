'use client';

import { useState, useRef, useEffect, useTransition } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRole } from '../contexts/RoleContext';
import RoleBadge from './ui/RoleBadge';
import BrandMark from './BrandMark';
import { branding } from '../lib/branding';

/**
 * Admin pages. Each shows only with its permission, so a regular user never
 * sees the Admin menu at all; the pages also guard themselves, and the APIs
 * behind them check again.
 */
const ADMIN_ITEMS = [
  {
    href: '/users',
    label: 'Users',
    description: 'Invite people, set roles and permissions',
    permission: { app: 'access', action: 'manage_users' },
  },
  {
    href: '/apps',
    label: 'Connected Apps',
    description: 'Apps sharing this account system',
    permission: { app: 'access', action: 'manage_users' },
  },
  {
    href: '/audit',
    label: 'Audit Log',
    description: 'Who changed what, and when',
    permission: { app: 'access', action: 'view_audit_logs' },
  },
];

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') close();
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  return ref;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
        clipRule="evenodd"
      />
    </svg>
  );
}

const navLinkClass = (active: boolean) =>
  `px-3 py-2 text-sm font-medium rounded-lg transition-colors ${
    active
      ? 'bg-white/10 text-white'
      : 'text-slate-400 hover:text-white hover:bg-white/5'
  }`;

const menuPanelClass =
  'absolute mt-2 rounded-xl border border-white/10 bg-slate-900/95 backdrop-blur-xl shadow-2xl shadow-black/40 py-1.5 z-50';

const menuItemClass =
  'block w-full text-left px-4 py-2 text-sm text-slate-300 hover:bg-white/5 hover:text-white transition-colors';

export default function Header({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const { user, role, hasPermission } = useRole();
  const pathname = usePathname();
  const [adminOpen, setAdminOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isSigningOut, startSignOutTransition] = useTransition();

  const adminRef = useDismiss(adminOpen, () => setAdminOpen(false));
  const userRef = useDismiss(userOpen, () => setUserOpen(false));

  // Close every menu after navigating (state adjusted during render, as React
  // recommends, rather than in an effect).
  const [menusPath, setMenusPath] = useState(pathname);
  if (pathname !== menusPath) {
    setMenusPath(pathname);
    setAdminOpen(false);
    setUserOpen(false);
    setMobileOpen(false);
  }

  const adminItems = ADMIN_ITEMS.filter((item) =>
    hasPermission(item.permission.app, item.permission.action)
  );
  const onAdminPage = adminItems.some((item) => pathname.startsWith(item.href));

  const signOut = () => {
    setUserOpen(false);
    setMobileOpen(false);
    startSignOutTransition(() => {
      void onSignOut();
    });
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/5 bg-slate-950/60 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-8">
          <Link href="/" className="flex items-center gap-3" aria-label={`${branding.productName} home`}>
            <span className="relative shrink-0">
              <span
                className="absolute rounded-full bg-blue-600 opacity-30"
                style={{ inset: '-4px', filter: 'blur(10px)' }}
                aria-hidden="true"
              />
              <BrandMark size={34} className="relative" priority />
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-bold uppercase tracking-widest text-white">{branding.name ?? 'Access'}</span>
              {branding.name && (
                <span className="block text-[10px] uppercase tracking-widest text-slate-500">Access</span>
              )}
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-1" aria-label="Main">
            <Link href="/" className={navLinkClass(pathname === '/')}>
              My Apps
            </Link>

            {adminItems.length > 0 && (
              <div className="relative" ref={adminRef}>
                <button
                  type="button"
                  onClick={() => setAdminOpen((v) => !v)}
                  className={`${navLinkClass(onAdminPage)} inline-flex items-center gap-1`}
                  aria-expanded={adminOpen}
                  aria-haspopup="menu"
                >
                  Admin
                  <Chevron open={adminOpen} />
                </button>

                {adminOpen && (
                  <div className={`${menuPanelClass} left-0 w-72`} role="menu">
                    {adminItems.map((item) => (
                      <Link
                        key={item.href}
                        href={item.href}
                        role="menuitem"
                        className={`block px-4 py-2.5 transition-colors hover:bg-white/5 ${
                          pathname.startsWith(item.href) ? 'bg-white/5' : ''
                        }`}
                      >
                        <span className="block text-sm font-medium text-slate-100">{item.label}</span>
                        <span className="block text-xs text-slate-500">{item.description}</span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <div className="relative hidden md:block" ref={userRef}>
              <button
                type="button"
                onClick={() => setUserOpen((v) => !v)}
                className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/5"
                aria-label="Account menu"
                aria-expanded={userOpen}
                aria-haspopup="menu"
              >
                <span className="hidden lg:block text-sm text-slate-300">{user.email}</span>
                <RoleBadge roleName={role?.name ?? null} displayName={role?.display_name ?? null} />
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-violet-500 text-sm font-semibold uppercase text-white">
                  {user.email?.charAt(0) ?? '?'}
                </span>
              </button>

              {userOpen && (
                <div className={`${menuPanelClass} right-0 w-64`} role="menu">
                  <div className="px-4 py-2.5 border-b border-white/5 mb-1">
                    <p className="truncate text-sm font-medium text-white">{user.email}</p>
                    <p className="text-xs text-slate-500">{role?.display_name ?? 'No role yet'}</p>
                  </div>
                  <Link href="/" role="menuitem" className={menuItemClass}>
                    My Apps &amp; Access
                  </Link>
                  <Link href="/account/password" role="menuitem" className={menuItemClass}>
                    Change Password
                  </Link>
                  <hr className="my-1 border-white/5" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={signOut}
                    disabled={isSigningOut}
                    className={menuItemClass}
                  >
                    {isSigningOut ? 'Signing Out...' : 'Sign Out'}
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="md:hidden rounded-lg p-2 text-slate-300 hover:bg-white/5 hover:text-white"
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              {mobileOpen ? (
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-white/5 bg-slate-950/90 backdrop-blur-xl px-4 pb-4 pt-2">
          {user && (
            <div className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="truncate text-sm text-slate-300">{user.email}</span>
              <RoleBadge roleName={role?.name ?? null} displayName={role?.display_name ?? null} />
            </div>
          )}
          <nav className="flex flex-col gap-1" aria-label="Main">
            <Link href="/" className={navLinkClass(pathname === '/')}>
              My Apps
            </Link>
            {adminItems.length > 0 && (
              <>
                <p className="px-3 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-widest text-slate-500">
                  Admin
                </p>
                {adminItems.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={navLinkClass(pathname.startsWith(item.href))}
                  >
                    {item.label}
                  </Link>
                ))}
              </>
            )}
            <hr className="my-2 border-white/5" />
            <Link href="/account/password" className={navLinkClass(pathname === '/account/password')}>
              Change Password
            </Link>
            <button
              type="button"
              onClick={signOut}
              disabled={isSigningOut}
              className={`${navLinkClass(false)} text-left`}
            >
              {isSigningOut ? 'Signing Out...' : 'Sign Out'}
            </button>
          </nav>
        </div>
      )}
    </header>
  );
}
