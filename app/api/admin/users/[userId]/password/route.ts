import { NextRequest, NextResponse } from 'next/server';
import {
  requireMinLevel,
  requireTargetUserBelowRequester,
} from '@/app/lib/rbac/apiMiddleware';
import { createAdminClient } from '@/app/lib/supabase/admin';
import { setUserPasswordSchema } from '@/app/lib/validations/schemas';

/**
 * Sets a new password for a user who forgot theirs. The admin hands it over
 * directly; the user can change it later at /account/password. Not forced.
 *
 * Gated on level 80, not on access.manage_users: setting someone's password
 * lets you sign in as them. manage_users can be granted to a sub-80 user
 * through an override, and RLS hides other users' roles from such a user, so
 * the hierarchy check would read every target as level 0 and let them take
 * over any account, admins included.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const authResult = await requireMinLevel(request, 80);
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { userId } = await params;
    const { user, supabase } = authResult;

    if (userId === user.id) {
      return NextResponse.json(
        { error: 'Use Account → Password to change your own password' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = setUserPasswordSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid password' },
        { status: 400 }
      );
    }

    const hierarchyResult = await requireTargetUserBelowRequester(
      supabase,
      user.id,
      userId,
      'set the password of'
    );
    if (hierarchyResult instanceof NextResponse) return hierarchyResult;

    const adminClient = createAdminClient();

    const { data: target, error: targetError } =
      await adminClient.auth.admin.getUserById(userId);

    if (targetError || !target.user || target.user.deleted_at) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const emailWasConfirmed = !!target.user.email_confirmed_at;

    // email_confirm: an invited user who never accepted the invite has an
    // unconfirmed email, and Supabase refuses their sign-in ("Email not
    // confirmed") even with the right password. The admin is vouching for them.
    const { error: updateError } = await adminClient.auth.admin.updateUserById(
      userId,
      { password: parsed.data.password, email_confirm: true }
    );

    if (updateError) {
      // Supabase's message, e.g. the project's password strength policy. It
      // never contains the password.
      console.error('Set password failed', {
        userId,
        code: updateError.code,
        error: updateError.message,
      });
      return NextResponse.json(
        { error: updateError.message },
        { status: 400 }
      );
    }

    // Best effort, as in the invite route: the password has already changed,
    // so a failed audit write is logged rather than reported as a failure.
    // Never record the password itself.
    const { error: auditError } = await supabase.rpc('log_audit_event', {
      p_action: 'password_set',
      p_resource_type: 'user',
      p_resource_id: userId,
      p_new_data: {
        set_by: user.id,
        email_was_confirmed: emailWasConfirmed,
      },
    });

    if (auditError) {
      console.error('Password set but audit logging failed', {
        userId,
        error: auditError.message,
      });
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
