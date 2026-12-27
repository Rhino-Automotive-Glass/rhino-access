import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/app/lib/rbac/apiMiddleware';
import { getFallbackAppMetadata, sortApps } from '@/app/lib/rbac/permissions';
import { getInstallation, trustedAppUrl } from '@/app/lib/installation';
import type { ConnectedApp, Permission } from '@/app/lib/rbac/types';

export async function GET(request: NextRequest) {
  const authResult = await requireAuth(request);
  if (authResult instanceof NextResponse) return authResult;

  const { user, supabase } = authResult;

  // Get user's role (joined with roles table)
  const { data: roleData } = await supabase
    .from('user_roles')
    .select('roles(id, name, display_name, hierarchy_level)')
    .eq('user_id', user.id)
    .maybeSingle();

  // Get resolved permissions via safe current-user RPC
  const { data: perms, error } = await supabase.rpc('get_my_permissions');

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Every registered app, active or not: inactive ones still name the user's
  // permissions. Only connected_apps.is_active puts an app in the launcher.
  const { data: appRows, error: appsError } = await supabase
    .from('connected_apps')
    .select('key, display_name, description, url, color, sort_order, is_active')
    .order('sort_order')
    .order('display_name');

  if (appsError) {
    // Without the registry no app is known to be enabled: the fallbacks
    // below are all inactive, so the launcher shows no app cards.
    console.error('connected_apps read failed:', appsError.message);
  }

  // A URL leaves this route only when it is this installation's own origin
  // for that app (Installation.apps): a stored URL that is wrong, foreign or
  // belongs to an app outside the installation is dropped here, and the
  // launcher checks again.
  const installation = getInstallation();
  const appMap = new Map<string, ConnectedApp>();
  for (const app of (appsError ? [] : appRows ?? []) as ConnectedApp[]) {
    const url = trustedAppUrl(installation, app.key, app.url);
    appMap.set(app.key, { ...app, url, ...(app.url && !url ? { link_refused: true } : {}) });
  }

  // Apps with permissions but no registry row get display metadata only.
  for (const permission of (perms ?? []) as Permission[]) {
    if (!appMap.has(permission.app)) {
      appMap.set(permission.app, getFallbackAppMetadata(permission.app));
    }
  }

  const rolesJoin = roleData?.roles as unknown as {
    id: string;
    name: string;
    display_name: string;
    hierarchy_level: number;
  } | null;

  // No user_roles row means no role. Production removed the default-role
  // trigger (migration 018), so self-signed-up and directly created users have
  // none until an admin assigns one. Report null; never present them as Viewer.
  const role = rolesJoin ?? null;

  return NextResponse.json({
    user: { id: user.id, email: user.email },
    role,
    permissions: perms ?? [],
    apps: sortApps(Array.from(appMap.values())),
  });
}
