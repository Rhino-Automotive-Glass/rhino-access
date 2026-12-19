import { NextRequest, NextResponse } from 'next/server';
import {
  requirePermission,
  requireMinLevel,
  requireTargetUserBelowRequester,
} from '@/app/lib/rbac/apiMiddleware';
import { createAdminClient } from '@/app/lib/supabase/admin';
import { getUserStatus } from '@/app/lib/users/status';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const authResult = await requirePermission(request, 'access', 'manage_users');
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { userId } = await params;
    const { supabase } = authResult;
    const adminClient = createAdminClient();

    // Get auth user info
    const { data: authUser, error: authError } =
      await adminClient.auth.admin.getUserById(userId);

    if (authError || !authUser.user || authUser.user.deleted_at) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const pending = await adminClient.rpc('pending_access_removals', { p_user_ids: [userId] });
    if (pending.error || !Array.isArray(pending.data)) {
      return NextResponse.json({ error: 'Could not check pending removal' }, { status: 500 });
    }

    // Get user's role
    const { data: roleData, error: roleError } = await supabase
      .from('user_roles')
      .select('role_id, assigned_at, roles(id, name, display_name, hierarchy_level)')
      .eq('user_id', userId)
      .maybeSingle();

    if (roleError || (roleData && !roleData.roles)) {
      return NextResponse.json({ error: 'Could not read user role' }, { status: 500 });
    }

    // Get the role's default permission IDs
    const roleId = roleData?.role_id;
    let rolePermissionIds: string[] = [];

    if (roleId) {
      const { data: rolePerms, error: permsError } = await supabase
        .from('role_permissions')
        .select('permission_id')
        .eq('role_id', roleId);

      if (permsError) {
        return NextResponse.json({ error: 'Could not read role permissions' }, { status: 500 });
      }
      rolePermissionIds = (rolePerms ?? []).map(
        (rp: { permission_id: string }) => rp.permission_id
      );
    }

    // No user_roles row means no role. Production removed the default-role
    // trigger (migration 018), so self-signed-up and directly created users have
    // none until an admin assigns one. Report null; never present them as Viewer.
    return NextResponse.json({
      id: authUser.user.id,
      email: authUser.user.email ?? '',
      role_id: roleData?.role_id ?? '',
      role:
        (roleData?.roles as unknown as {
          id: string;
          name: string;
          display_name: string;
          hierarchy_level: number;
        } | null) ?? null,
      role_permission_ids: rolePermissionIds,
      assigned_at: roleData?.assigned_at ?? authUser.user.created_at,
      created_at: authUser.user.created_at,
      status: pending.data.includes(userId) ? 'removing' : getUserStatus(authUser.user),
      invited_at: authUser.user.invited_at ?? null,
      last_sign_in_at: authUser.user.last_sign_in_at ?? null,
      is_banned: !!authUser.user.banned_until,
    });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const authResult = await requireMinLevel(request, 80);
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { userId } = await params;
    const { user, supabase } = authResult;

    // Prevent self-deletion
    if (userId === user.id) {
      return NextResponse.json(
        { error: 'Cannot delete your own account' },
        { status: 403 }
      );
    }

    const hierarchyResult = await requireTargetUserBelowRequester(
      supabase,
      userId,
      'delete'
    );
    if (hierarchyResult instanceof NextResponse) return hierarchyResult;

    const adminClient = createAdminClient();

    const { data: prepared, error: revokeError } = await supabase.rpc('prepare_user_removal', {
      p_user_id: userId,
    });
    if (revokeError || prepared !== true) {
      console.error('Could not revoke user access', { userId, code: revokeError?.code });
      return NextResponse.json(
        { error: 'Could not revoke user access' },
        { status: revokeError?.code === '42501' ? 403 : 500 }
      );
    }

    // A lost Auth response can still mean the soft delete committed.
    const { error: authError } = await adminClient.auth.admin.deleteUser(userId, true);
    const { data: complete, error: checkError } = await adminClient.rpc('access_removal_complete', {
      p_user_id: userId,
    });
    if (checkError || complete !== true) {
      console.error('User removal pending', { userId, code: checkError?.code ?? authError?.code });
      return NextResponse.json(
        { error: 'Access revoked. Could not confirm sign-in deactivation. Refresh and retry removal if still listed.' },
        { status: 503 }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
