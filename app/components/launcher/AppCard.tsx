import type { CSSProperties } from 'react';
import AppIcon from './AppIcon';
import { accentFromColorClass, type LauncherApp } from '@/app/lib/launcher/apps';
import { formatAppName } from '@/app/lib/rbac/permissions';

/**
 * A launcher card (rhino-launcher's design) for one app the user can use.
 * Opens the app in a new tab, at the URL getLauncherApps trusted for this
 * installation. Without one it renders as a plain, non-clickable card instead
 * of a dead or foreign link.
 */
export default function AppCard({
  entry: { app, actions, href, unavailable },
  index,
}: {
  entry: LauncherApp;
  index: number;
}) {
  const accent = accentFromColorClass(app.color);
  const style = {
    animationDelay: `${index * 0.09}s`,
    '--card-accent': accent,
  } as CSSProperties;

  const body = (
    <>
      <div className="flex items-start justify-between">
        <div
          className="relative z-10 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10"
          style={{
            backgroundColor: `color-mix(in srgb, ${accent} 12%, transparent)`,
            color: accent,
          }}
        >
          <AppIcon appKey={app.key} className="h-5 w-5" />
        </div>

        {href && (
          <svg
            className="card-arrow h-5 w-5 text-slate-600"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M17 7H7M17 7v10" />
          </svg>
        )}
      </div>

      <div className="relative z-10">
        <h3 className="card-title text-base font-semibold text-white">{app.display_name}</h3>
        {app.description && (
          <p className="mt-0.5 text-sm text-slate-400">{app.description}</p>
        )}
        <p className="mt-3 text-xs text-slate-500">
          {href ? (
            actions.map(formatAppName).join(' · ')
          ) : (
            <span className="text-amber-300/80">
              {unavailable === 'untrusted-url'
                ? 'Its address is not part of this installation. Ask an administrator.'
                : 'Link not set up yet. Ask an administrator.'}
            </span>
          )}
        </p>
      </div>
    </>
  );

  if (!href) {
    return (
      <div className="app-card card-rise opacity-80" style={style}>
        {body}
      </div>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="app-card card-rise"
      style={style}
    >
      {body}
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
