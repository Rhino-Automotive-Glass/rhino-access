import { NextRequest, NextResponse } from 'next/server';
import {
  requirePermission,
  requireTargetUserBelowRequester,
} from '@/app/lib/rbac/apiMiddleware';
import { createAdminClient } from '@/app/lib/supabase/admin';
import { getInviteRedirectUrl } from '@/app/lib/auth/siteUrl';
import { inviteUserSchema } from '@/app/lib/validations/schemas';

// Auth delivers the email before the separate role write. The client should
// look up the invited account instead of sending another invitation.
function partialInvite(userId: string) {
  return NextResponse.json({
    invitationSent: true,
    user_id: userId,
    error: 'Invitation sent. Check the user’s role in the directory before assigning it again.',
  }, { status: 502 });
}

export async function POST(request: NextRequest) {
  const authResult = await requirePermission(request, 'access', 'manage_users');
  if (authResult instanceof NextResponse) return authResult;

  let invitedUserId: string | undefined;
  try {
    const body = await request.json().catch(() => null);

    const parsed = inviteUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { email, role_id } = parsed.data;
    const { user: adminUser, supabase } = authResult;

    // Verify the role exists
    const { data: roleCheck, error: roleError } = await supabase
      .from('roles')
      .select('id, hierarchy_level')
      .eq('id', role_id)
      .single();

    if (roleError || !roleCheck || !Number.isInteger(roleCheck.hierarchy_level)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
    }

    // Check hierarchy: can't assign role at or above own level
    const { data: myLevel, error: levelError } = await supabase.rpc('current_user_hierarchy_level');
    if (levelError || !Number.isInteger(myLevel)) {
      return NextResponse.json({ error: 'Could not verify user hierarchy' }, { status: 500 });
    }
    if (myLevel < 80) {
      return NextResponse.json({ error: 'Admin access required to assign roles' }, { status: 403 });
    }
    if (roleCheck.hierarchy_level >= myLevel) {
      return NextResponse.json(
        { error: 'Cannot assign a role at or above your own level' },
        { status: 403 }
      );
    }

    // The Invite template builds its link as
    // {{ .RedirectTo }}?token_hash=...&type=invite, so this must be an app's
    // callback with no query string of its own: this app's, unless
    // INVITE_APP_URL names another (Rhino sends invitees to Rhino Code). The
    // URL must be in the project's Auth "Redirect URLs" allowlist; an unlisted
    // one is replaced by the Site URL. See getInviteAppUrl().
    let redirectTo: string;
    try {
      redirectTo = getInviteRedirectUrl();
    } catch (configError) {
      console.error('Invitation redirect is misconfigured', (configError as Error).message);
      return NextResponse.json(
        { error: 'Invitations are not configured for this installation' },
        { status: 500 }
      );
    }
    const adminClient = createAdminClient();
    const { data, error } = await adminClient.auth.admin.inviteUserByEmail(email, { redirectTo });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (!data.user) {
      return NextResponse.json({ error: 'Could not confirm invitation' }, { status: 502 });
    }
    invitedUserId = data.user.id;
    // Record the invitation even if the independent role assignment fails.
    const { error: auditError } = await adminClient.rpc('record_access_auth_event', {
      p_actor_id: adminUser.id,
      p_target_id: data.user.id,
      p_event: 'invite',
      p_requested_role: role_id,
    });
    if (auditError) {
      console.error('Invitation audit failed', { userId: data.user.id, code: auditError.code });
    }

    const hierarchyResult = await requireTargetUserBelowRequester(
      supabase,
      data.user.id,
      'change the role of'
    );
    if (hierarchyResult instanceof NextResponse) return partialInvite(invitedUserId);

    const { error: roleAssignError } = await supabase
      .from('user_roles')
      .upsert(
        {
          user_id: data.user.id,
          role_id,
          assigned_by: adminUser.id,
        },
        { onConflict: 'user_id' }
      );

    if (roleAssignError) {
      console.error('Invite succeeded but role assignment failed', {
        userId: data.user.id,
        roleId: role_id,
        error: roleAssignError.message,
      });
      return partialInvite(invitedUserId);
    }

    return NextResponse.json({
      success: true,
      user_id: data.user.id,
      auditRecorded: !auditError,
    });
  } catch (error) {
    console.error('Invite error:', error);
    if (invitedUserId) return partialInvite(invitedUserId);
    return NextResponse.json(
      { error: 'Failed to invite user' },
      { status: 500 }
    );
  }
}
