import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/app/lib/rbac/apiMiddleware';
import { createAdminClient } from '@/app/lib/supabase/admin';
import { getUserStatus } from '@/app/lib/users/status';

export async function GET(request: NextRequest) {
  const authResult = await requirePermission(request, 'access', 'manage_users');
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { supabase } = authResult;
    const adminClient = createAdminClient();

    // List all auth users
    const { data: userData, error: userError } =
      await adminClient.auth.admin.listUsers();

    if (userError) {
      return NextResponse.json({ error: userError.message }, { status: 400 });
    }

    const activeUsers = (userData.users ?? []).filter((user) => !user.deleted_at);

    const [{ data: rolesData, error: rolesError }, pending] = await Promise.all([
      supabase.from('user_roles')
        .select('user_id, role_id, assigned_at, roles(id, name, display_name, hierarchy_level)'),
      adminClient.rpc('pending_access_removals', { p_user_ids: activeUsers.map((user) => user.id) }),
    ]);
    if (pending.error || !Array.isArray(pending.data)) {
      return NextResponse.json({ error: 'Could not check pending removals' }, { status: 500 });
    }
    const pendingIds = new Set(pending.data);

    if (rolesError) {
      return NextResponse.json({ error: rolesError.message }, { status: 400 });
    }

    const usersWithRoles = activeUsers.map((user) => {
      const userRoleRow = rolesData?.find(
        (r: { user_id: string }) => r.user_id === user.id
      );
      // No user_roles row means no role. Production removed the default-role
      // trigger (migration 018), so self-signed-up and directly created users have
      // none until an admin assigns one. Report null; never present them as Viewer.
      const role = (userRoleRow?.roles as unknown as {
        name: string;
        display_name: string;
        hierarchy_level: number;
      } | null) ?? null;

      return {
        id: user.id,
        email: user.email || '',
        role_id: userRoleRow?.role_id ?? '',
        role_name: role?.name ?? null,
        role_display_name: role?.display_name ?? null,
        hierarchy_level: role?.hierarchy_level ?? 0,
        assigned_at: userRoleRow?.assigned_at || user.created_at,
        created_at: user.created_at,
        // An invitee has a role from invite time, so is_banned alone made
        // them look Active before they ever opened the invite link.
        status: pendingIds.has(user.id) ? 'removing' : getUserStatus(user),
        invited_at: user.invited_at ?? null,
        last_sign_in_at: user.last_sign_in_at ?? null,
        is_banned: !!user.banned_until,
      };
    });

    return NextResponse.json({ data: usersWithRoles });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
