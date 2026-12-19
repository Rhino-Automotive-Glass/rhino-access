import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/app/lib/rbac/apiMiddleware';
import { overrideSnapshotSchema, updateUserPermissionsSchema } from '@/app/lib/validations/schemas';

/** GET — list user-specific permission overrides */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const authResult = await requirePermission(
    request,
    'access',
    'manage_permissions'
  );
  if (authResult instanceof NextResponse) return authResult;

  const { userId } = await params;
  const { supabase } = authResult;

  const { data, error } = await supabase.rpc('get_user_override_snapshot', {
    p_user_id: userId,
  });
  if (error) return overrideError(error);
  const snapshot = overrideSnapshotSchema.safeParse(data);
  if (!snapshot.success || snapshot.data.user_id !== userId) {
    return NextResponse.json({ error: 'Incomplete permission data' }, { status: 500 });
  }
  return NextResponse.json(snapshot.data, { headers: { 'Cache-Control': 'no-store' } });
}

function overrideError({ code }: { code: string }) {
  const errors: Record<string, [number, string]> = {
    '42501': [403, 'Cannot manage permissions for this user'],
    P0002: [404, 'User not found'],
    '40001': [409, 'Permissions changed. Reload before saving.'],
    '22000': [400, 'Invalid permission IDs'],
    '22023': [400, 'Invalid permission replacement'],
  };
  const [status, error] = errors[code]
    ?? [500, 'Could not process permission overrides'];
  return NextResponse.json({ error }, { status });
}

/** PUT — replace all user-specific permission overrides */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const authResult = await requirePermission(
    request,
    'access',
    'manage_permissions'
  );
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { userId } = await params;
    const parsed = updateUserPermissionsSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid override request' },
        { status: 400 }
      );
    }

    const { grants, revokes, revision, clear } = parsed.data;
    const { error } = await authResult.supabase.rpc('replace_user_permission_overrides', {
      p_user_id: userId,
      p_grants: grants,
      p_revokes: revokes,
      p_revision: revision,
      p_clear: clear,
    });
    if (error) return overrideError(error);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
