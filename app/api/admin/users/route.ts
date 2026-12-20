import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { requirePermission } from '@/app/lib/rbac/apiMiddleware';
import { createAdminClient } from '@/app/lib/supabase/admin';
import { getUserStatus } from '@/app/lib/users/status';

// Also bounds the UUID filter in each PostgREST request.
const PAGE_SIZE = 100;

async function loadAssignments(supabase: SupabaseClient, admin: SupabaseClient, users: User[]) {
  const ids = users.map((user) => user.id);
  const [roles, pending] = await Promise.all([
    supabase.from('user_roles')
      .select('user_id, role_id, assigned_at, roles(name, display_name, hierarchy_level)', { count: 'exact' })
      .in('user_id', ids),
    admin.rpc('pending_access_removals', { p_user_ids: ids }),
  ]);
  if (roles.error || !roles.data || (roles.count !== null && roles.count !== roles.data.length)) {
    throw new Error('Incomplete role assignments');
  }
  if (pending.error || !Array.isArray(pending.data)) {
    throw new Error('Could not check pending removals');
  }

  const pendingIds = new Set(pending.data);
  const byUser = new Map(roles.data.map((row) => [row.user_id, row]));
  return users.map((user) => {
    const assignment = byUser.get(user.id);
    const role = assignment?.roles as unknown as {
      name: string;
      display_name: string;
      hierarchy_level: number;
    } | null;
    if (assignment && !role) throw new Error('Missing assigned role');

    return {
      id: user.id,
      email: user.email ?? '',
      role_id: assignment?.role_id ?? '',
      role_name: role?.name ?? null,
      role_display_name: role?.display_name ?? null,
      hierarchy_level: role?.hierarchy_level ?? 0,
      assigned_at: assignment?.assigned_at ?? user.created_at,
      created_at: user.created_at,
      status: pendingIds.has(user.id) ? 'removing' : getUserStatus(user),
      invited_at: user.invited_at ?? null,
      last_sign_in_at: user.last_sign_in_at ?? null,
      is_banned: !!user.banned_until,
    };
  });
}

export async function GET(request: NextRequest) {
  const authResult = await requirePermission(request, 'access', 'manage_users');
  if (authResult instanceof NextResponse) return authResult;

  try {
    const admin = createAdminClient();
    const seen = new Set<string>();
    const directory = [];
    // Keep the complete-directory contract for local search and counts. Advance
    // on raw Auth rows, since a whole page may consist of soft-deleted users.
    for (let page = 1; ; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
      if (error || !Array.isArray(data.users)) throw new Error('Auth directory read failed');
      const previousSize = seen.size;
      const active = data.users.filter((user) => {
        if (seen.has(user.id)) return false;
        seen.add(user.id);
        return !user.deleted_at;
      });
      if (active.length) {
        directory.push(...await loadAssignments(authResult.supabase, admin, active));
      }
      if (data.total > 0 ? seen.size >= data.total : !data.nextPage && data.users.length < PAGE_SIZE) {
        break;
      }
      if (seen.size === previousSize) throw new Error('Auth pagination did not advance');
    }
    return NextResponse.json({ data: directory }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Directory read failed', error);
    return NextResponse.json({ error: 'Could not load the complete user directory' }, { status: 502 });
  }
}
