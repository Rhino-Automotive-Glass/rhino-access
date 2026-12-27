'use client';

import Link from 'next/link';
import { useRole } from '@/app/contexts/RoleContext';
import RoleBadge from '@/app/components/ui/RoleBadge';
import AppCard from '@/app/components/launcher/AppCard';
import { getLauncherApps, sortActions } from '@/app/lib/launcher/apps';
import { branding } from '@/app/lib/branding';
import { getInstallation, trustedAppUrl } from '@/app/lib/installation';
import {
  formatAppName,
  getAppMetadata,
} from '@/app/lib/rbac/permissions';

const ADMIN_TILES = [
  {
    href: '/users',
    label: 'Users',
    description: 'Invite people, set roles, reset passwords and manage permissions.',
    permission: { app: 'access', action: 'manage_users' },
  },
  {
    href: '/apps',
    label: 'Connected Apps',
    description: 'Apps sharing this account system, with permission and user counts.',
    permission: { app: 'access', action: 'manage_users' },
  },
  {
    href: '/audit',
    label: 'Audit Log',
    description: 'Every role, permission and account change, searchable.',
    permission: { app: 'access', action: 'view_audit_logs' },
  },
];

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-4 text-xs font-semibold uppercase tracking-widest text-slate-500">
      {children}
    </h2>
  );
}

/**
 * Home: the launcher. Everyone lands here after signing in to Access
 * (admin invites land wherever INVITE_APP_URL says; see getInviteAppUrl).
 * First the apps the user can open, then the admin tools (only with their
 * permissions), then their own account and permissions.
 */
export default function HomePage() {
  const {
    user,
    role,
    permissions,
    apps,
    authError,
    isLoading,
    hasPermission,
    refreshRole,
    clearSession,
  } = useRole();

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/10 border-t-blue-500" />
          <p className="text-sm text-slate-400">Loading your apps…</p>
        </div>
      </div>
    );
  }

  if (!user || authError) {
    return (
      <main className="flex min-h-[60vh] items-center justify-center px-4">
        <div className="card w-full max-w-md p-8">
          <h1 className="text-xl font-semibold text-white">Session needs attention</h1>
          <p className="mt-2 text-sm text-slate-400">
            We could not load your account permissions. Try again, or sign out
            and return to the login page.
          </p>
          {authError && (
            <p className="mt-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
              {authError}
            </p>
          )}
          <div className="mt-6 flex gap-3">
            <button type="button" onClick={refreshRole} className="btn btn-secondary btn-md">
              Retry
            </button>
            <button type="button" onClick={clearSession} className="btn btn-primary btn-md">
              Sign Out
            </button>
          </div>
        </div>
      </main>
    );
  }

  const installation = getInstallation();
  const launcherApps = getLauncherApps(apps, permissions, installation);
  const adminTiles = ADMIN_TILES.filter((tile) =>
    hasPermission(tile.permission.app, tile.permission.action)
  );

  // Group permissions by app, then by resource. Grouping by app alone rendered
  // resource-scoped permissions as repeated chips — Plan showed "view" and
  // "edit" twice because it has both on `tasks` and on `origin_links` — which
  // reads as a bug rather than as two distinct grants.
  const permsByApp = permissions.reduce(
    (acc, p) => {
      const byResource = (acc[p.app] ??= {});
      // '' keys the app-level permissions that have no resource (Rhino Access).
      (byResource[p.resource ?? ''] ??= []).push(p);
      return acc;
    },
    {} as Record<string, Record<string, typeof permissions>>
  );

  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
      {/* ── Apps ── */}
      <section aria-labelledby="apps-heading">
        <p className="mb-2 text-sm text-slate-500">Welcome back</p>
        <h1 id="apps-heading" className="gradient-heading mb-2 text-4xl font-bold">
          Your apps
        </h1>
        <p className="mb-10 text-slate-400">
          Every {branding.name ? `${branding.name} app` : 'app'} you have access to, in one place.
        </p>

        {launcherApps.length > 0 ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {launcherApps.map((entry, i) => (
              <AppCard key={entry.app.key} entry={entry} index={i} />
            ))}
          </div>
        ) : (
          <div className="card flex flex-col items-center px-6 py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-blue-500/10 text-blue-300">
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </div>
            {role ? (
              <>
                <h2 className="text-lg font-semibold text-white">No apps assigned yet</h2>
                <p className="mt-1 max-w-md text-sm text-slate-400">
                  Your role doesn&apos;t include any apps yet. Ask an
                  administrator if you need access to one.
                </p>
              </>
            ) : (
              <>
                <h2 className="text-lg font-semibold text-white">Your account is ready</h2>
                <p className="mt-1 max-w-md text-sm text-slate-400">
                  An administrator will give you access to your apps soon.
                  They&apos;ll appear here as soon as they do.
                </p>
              </>
            )}
          </div>
        )}
      </section>

      {/* ── Administration (admins only) ── */}
      {adminTiles.length > 0 && (
        <section className="mt-16" aria-labelledby="admin-heading">
          <SectionHeading>
            <span id="admin-heading">Administration</span>
          </SectionHeading>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {adminTiles.map((tile) => (
              <Link key={tile.href} href={tile.href} className="card card-hover group block p-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-white">{tile.label}</h3>
                  <svg
                    className="h-4 w-4 text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-300"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </div>
                <p className="mt-1 text-sm text-slate-400">{tile.description}</p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* ── Your access ── */}
      <section className="mt-16" aria-labelledby="access-heading">
        <SectionHeading>
          <span id="access-heading">Your access</span>
        </SectionHeading>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="card p-6">
            <h3 className="mb-4 font-semibold text-white">Account</h3>
            <dl className="space-y-4">
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">Email</dt>
                <dd className="mt-0.5 break-all text-sm text-slate-200">{user.email}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">Role</dt>
                <dd className="mt-1">
                  <RoleBadge roleName={role?.name ?? null} displayName={role?.display_name ?? null} />
                </dd>
              </div>
            </dl>
            <Link href="/account/password" className="btn btn-secondary btn-sm mt-6">
              Change Password
            </Link>
          </div>

          <div className="card p-6 lg:col-span-2">
            <h3 className="mb-4 font-semibold text-white">Permissions</h3>
            {Object.keys(permsByApp).length === 0 ? (
              <p className="text-sm text-slate-400">No permissions assigned</p>
            ) : (
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                {Object.entries(permsByApp).map(([app, byResource]) => {
                  const appInfo = getAppMetadata(apps, app);
                  const showResourceLabels = Object.keys(byResource).length > 1;
                  // Same rule as the launcher: active, and only to this
                  // installation's own origin for the app.
                  const href = appInfo.is_active ? trustedAppUrl(installation, app, appInfo.url) : null;
                  return (
                    <div key={app}>
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${appInfo.color}`} aria-hidden="true" />
                        {href && app !== 'access' ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-medium uppercase tracking-wide text-slate-300 hover:text-white hover:underline"
                          >
                            {appInfo.display_name}
                            <span className="sr-only"> (opens in a new tab)</span>
                          </a>
                        ) : (
                          <span className="text-xs font-medium uppercase tracking-wide text-slate-300">
                            {appInfo.display_name}
                          </span>
                        )}
                      </div>
                      {Object.entries(byResource)
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([resource, resourcePerms]) => (
                          <div key={resource} className="mt-1.5">
                            {/* Only label the resource when the app has more
                                than one — a lone "Product Codes" heading under
                                Rhino Code would be noise. */}
                            {showResourceLabels && resource && (
                              <span className="mb-0.5 block text-[11px] text-slate-500">
                                {formatAppName(resource)}
                              </span>
                            )}
                            <div className="flex flex-wrap gap-1">
                              {resourcePerms
                                .map((p) => p.action)
                                .sort(sortActions)
                                .map((action) => (
                                  <span
                                    key={`${resource}-${action}`}
                                    className="inline-block rounded bg-white/5 px-2 py-0.5 text-xs text-slate-300 ring-1 ring-inset ring-white/10"
                                  >
                                    {action}
                                  </span>
                                ))}
                            </div>
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
