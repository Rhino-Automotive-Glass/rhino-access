import type { ConnectedApp, Permission } from '@/app/lib/rbac/types';

/** Rhino Access itself: the user is already here, so it gets no launcher card. */
const SELF_APP_KEY = 'access';

const ACTION_ORDER = ['view', 'create', 'edit', 'delete', 'approve'];

/** Broadest first (view, create, edit, …), then anything else alphabetically. */
export function sortActions(a: string, b: string) {
  const ia = ACTION_ORDER.indexOf(a);
  const ib = ACTION_ORDER.indexOf(b);
  if (ia !== -1 && ib !== -1) return ia - ib;
  if (ia !== -1) return -1;
  if (ib !== -1) return 1;
  return a.localeCompare(b);
}

export interface LauncherApp {
  app: ConnectedApp;
  /** Distinct actions the user holds in this app, in read order. */
  actions: string[];
}

/**
 * The apps a user sees on the home page: every active app (connected_apps.
 * is_active) they hold at least one permission in, except Rhino Access itself.
 * Keeps the order of `apps` (connected_apps.sort_order, as /api/me/permissions
 * returns it). Inactive apps and fallback entries for permission apps missing
 * from connected_apps never appear: activation is the installation's choice,
 * and holding a permission does not re-enable an app.
 */
export function getLauncherApps(
  apps: ConnectedApp[],
  permissions: Permission[]
): LauncherApp[] {
  const actionsByApp = new Map<string, Set<string>>();
  for (const p of permissions) {
    if (p.app === SELF_APP_KEY) continue;
    let actions = actionsByApp.get(p.app);
    if (!actions) actionsByApp.set(p.app, (actions = new Set()));
    actions.add(p.action);
  }

  return apps
    .filter((app) => app.is_active && actionsByApp.has(app.key))
    .map((app) => ({
      app,
      actions: [...(actionsByApp.get(app.key) ?? [])].sort(sortActions),
    }));
}

/**
 * connected_apps.color is a Tailwind background class (bg-emerald-500). The
 * launcher card needs the colour itself for its glow, so map the palette name
 * to its 500 shade. Unknown values fall back to slate.
 */
const PALETTE: Record<string, string> = {
  slate: '#94a3b8',
  gray: '#9ca3af',
  red: '#ef4444',
  orange: '#f97316',
  amber: '#f59e0b',
  yellow: '#eab308',
  lime: '#84cc16',
  green: '#22c55e',
  emerald: '#10b981',
  teal: '#14b8a6',
  cyan: '#06b6d4',
  sky: '#0ea5e9',
  blue: '#3b82f6',
  indigo: '#6366f1',
  violet: '#8b5cf6',
  purple: '#a855f7',
  fuchsia: '#d946ef',
  pink: '#ec4899',
  rose: '#f43f5e',
};

export function accentFromColorClass(colorClass: string | null | undefined) {
  const name = colorClass?.match(/\bbg-([a-z]+)-\d{2,3}\b/)?.[1];
  return (name && PALETTE[name]) || PALETTE.slate;
}
