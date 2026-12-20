'use client';

import { useState, useEffect, use } from 'react';
import { useRouter } from 'next/navigation';
import { useRole } from '@/app/contexts/RoleContext';
import RoleBadge from '@/app/components/ui/RoleBadge';
import Modal from '@/app/components/ui/Modal';
import SetPasswordModal from '@/app/components/SetPasswordModal';
import { toast } from '@/app/components/ui/Toast';
import UserStatusBadge from '@/app/components/ui/UserStatusBadge';
import type { OverrideSnapshot } from '@/app/lib/validations/schemas';
import type { UserStatus } from '@/app/lib/users/status';
import { getAppMetadata } from '@/app/lib/rbac/permissions';

interface PermissionDef {
  id: string;
  app: string;
  action: string;
  resource: string | null;
  display_name: string;
  description: string | null;
}

interface RoleDef {
  id: string;
  name: string;
  display_name: string;
  hierarchy_level: number;
}

interface UserDetail {
  id: string;
  email: string;
  role_id: string;
  /** null when the user has no role yet. */
  role: RoleDef | null;
  role_permission_ids: string[];
  assigned_at: string;
  created_at: string;
  status: UserStatus;
  invited_at: string | null;
  last_sign_in_at: string | null;
  is_banned: boolean;
}

export default function UserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <UserEditor key={id} userId={id} />;
}

async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to load user information');
  return res.json();
}

function UserEditor({ userId }: { userId: string }) {
  const { user: currentUser, hasPermission, role: myRole, apps, isLoading: authLoading } = useRole();
  const router = useRouter();

  const [userDetail, setUserDetail] = useState<UserDetail | null>(null);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [allPermissions, setAllPermissions] = useState<PermissionDef[]>([]);
  const [rolePermIds, setRolePermIds] = useState<Set<string>>(new Set());
  const [userOverrides, setUserOverrides] = useState<Map<string, boolean>>(new Map());
  const [revision, setRevision] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [setPasswordOpen, setSetPasswordOpen] = useState(false);

  const canManageUsers = hasPermission('access', 'manage_users');
  const canManagePermissions = hasPermission('access', 'manage_permissions');

  useEffect(() => {
    if (!authLoading && !canManageUsers) {
      router.push('/');
    }
  }, [authLoading, canManageUsers, router]);

  useEffect(() => {
    if (authLoading || !canManageUsers) return;

    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      setIsLoading(true);
      setRevision(null);
      setLoadError(false);
      try {
        const [user, rolesResult] = await Promise.all([
          getJson<UserDetail>(`/api/admin/users/${userId}`, signal),
          getJson<{ data: RoleDef[] }>('/api/admin/roles', signal),
        ]);
        if (user.id !== userId || !Array.isArray(rolesResult.data)) throw new Error();
        const editable = canManagePermissions && user.status !== 'removing' &&
          (user.role?.hierarchy_level ?? 0) < (myRole?.hierarchy_level ?? 0);
        if (editable) {
          const [definitions, snapshot] = await Promise.all([
            getJson<{ data: PermissionDef[] }>('/api/admin/permissions', signal),
            getJson<OverrideSnapshot>(`/api/admin/users/${userId}/permissions`, signal),
          ]);
          if (signal.aborted) return;
          const ids = new Set(definitions.data.map((p) => p.id));
          if (snapshot.user_id !== userId || !snapshot.revision ||
              snapshot.data.some((o) => !ids.has(o.permission_id) || typeof o.granted !== 'boolean') ||
              snapshot.role_permission_ids.some((id) => !ids.has(id))) {
            throw new Error('Incomplete permission snapshot');
          }
          // Delegated managers may not see user_roles through ordinary RLS.
          user.role_id = snapshot.role_id ?? '';
          user.role = rolesResult.data.find((r) => r.id === snapshot.role_id) ?? null;
          if (snapshot.role_id && !user.role) throw new Error('Missing role');
          setRolePermIds(new Set(snapshot.role_permission_ids));
          setAllPermissions(definitions.data);
          setUserOverrides(new Map(snapshot.data.map((o) => [o.permission_id, o.granted])));
          setRevision(snapshot.revision);
        }
        if (signal.aborted) return;
        setUserDetail(user);
        setRoles(rolesResult.data);
        setDirty(false);
      } catch {
        if (!signal.aborted) setLoadError(true);
      } finally {
        if (!signal.aborted) setIsLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [userId, authLoading, canManageUsers, canManagePermissions, myRole?.hierarchy_level, reload]);

  const refreshEditor = () => {
    setRevision(null);
    setIsLoading(true);
    setReload((value) => value + 1);
  };

  const getErrorMessage = async (res: Response, fallback: string) => {
    try {
      const data = await res.json();
      return typeof data.error === 'string' ? data.error : fallback;
    } catch {
      return fallback;
    }
  };

  const handleRoleChange = async (roleId: string) => {
    if (dirty && !window.confirm('Discard unsaved overrides and change the role?')) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role_id: roleId }),
      });
      if (!res.ok) {
        toast('error', await getErrorMessage(res, 'Failed to update role'));
        return;
      }
      toast('success', 'Role updated');
      refreshEditor();
    } catch {
      toast('error', 'Could not confirm role change. Reloading user.');
      refreshEditor();
    } finally {
      setSaving(false);
    }
  };

  const toggleOverride = (permId: string) => {
    if (!canManagePermissions || !revision || saving) return;
    setDirty(true);
    const newOverrides = new Map(userOverrides);
    const fromRole = rolePermIds.has(permId);
    const current = newOverrides.get(permId);

    if (current === undefined) {
      newOverrides.set(permId, !fromRole);
    } else {
      newOverrides.delete(permId);
    }
    setUserOverrides(newOverrides);
  };

  const saveOverrides = async () => {
    if (!canManagePermissions || !revision || !dirty || saving) return;
    const clear = userOverrides.size === 0;
    if (clear && !window.confirm('Clear all overrides? This restores all role permissions, including those previously denied.')) return;

    setSaving(true);
    try {
      const grants: string[] = [];
      const revokes: string[] = [];
      userOverrides.forEach((granted, permId) => {
        if (granted) grants.push(permId);
        else revokes.push(permId);
      });

      const res = await fetch(`/api/admin/users/${userId}/permissions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grants, revokes, revision, clear }),
      });

      if (res.ok) {
        toast('success', 'Permission overrides saved');
        refreshEditor();
      } else if (res.status === 409) {
        toast('error', 'Permissions changed. Review the refreshed values before editing again.');
        refreshEditor();
      } else {
        toast(
          'error',
          await getErrorMessage(res, 'Failed to save permission overrides')
        );
      }
    } catch (err) {
      console.error('Error saving permission overrides:', err);
      toast('error', 'Failed to save permission overrides');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, { method: 'DELETE' });
      if (res.ok) {
        toast('success', `${userDetail?.email} access has been removed`);
        router.push('/users');
        return;
      }
      toast('error', await getErrorMessage(res, 'Failed to remove user'));
    } catch {
      toast('error', 'Could not confirm removal. Reloading account status.');
    }
    setDeleting(false);
    setConfirmDelete(false);
    refreshEditor();
  };

  const canDelete =
    (myRole?.hierarchy_level ?? 0) >= 80 && userDetail &&
    (userDetail.role?.hierarchy_level ?? 0) < (myRole?.hierarchy_level ?? 0);

  const pendingRemoval = userDetail?.status === 'removing';
  const canSetPassword = canDelete && !pendingRemoval;

  const permsByApp = allPermissions.reduce(
    (acc, p) => {
      (acc[p.app] ??= []).push(p);
      return acc;
    },
    {} as Record<string, PermissionDef[]>
  );

  const myLevel = myRole?.hierarchy_level ?? 0;
  const assignableRoles = roles.filter((r) => r.hierarchy_level < myLevel);
  const currentRoleIsAboveMe =
    userDetail?.role && userDetail.role.hierarchy_level >= myLevel;

  if (!authLoading && !canManageUsers) return null;
  if (authLoading || isLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="animate-spin rounded-full h-12 w-12 border-2 border-white/10 border-t-blue-500" />
          <p className="text-slate-200 font-medium">Loading user...</p>
        </div>
      </div>
    );
  }

  if (loadError || !userDetail) {
    return (
      <main>
        <div className="container mx-auto px-4 py-8">
          <p className="text-slate-300">Could not load complete user information. Editing is disabled.</p>
          <button className="btn btn-secondary btn-sm mt-4" onClick={refreshEditor}>Retry</button>
        </div>
      </main>
    );
  }

  return (
    <main>
      <div className="mx-auto max-w-4xl px-4 sm:px-6 py-10">
        <button onClick={() => router.push('/users')} className="btn btn-ghost btn-sm mb-4">
          &larr; Back to Users
        </button>

        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="text-2xl font-bold text-white">{userDetail.email}</h1>
              <p className="text-sm text-slate-400">
                {/* For an invitee, created_at is when the invite was sent. */}
                {userDetail.status === 'invited' && userDetail.invited_at
                  ? `Invited ${new Date(userDetail.invited_at).toLocaleDateString()}`
                  : `Joined ${new Date(userDetail.created_at).toLocaleDateString()}`}
              </p>
            </div>
            <UserStatusBadge status={userDetail.status} />
          </div>
          <div className="flex items-center gap-2">
            {canSetPassword && (
              <button
                onClick={() => setSetPasswordOpen(true)}
                className="btn btn-secondary btn-sm"
              >
                Set Password
              </button>
            )}
            {canDelete && (
              <button
                onClick={() => setConfirmDelete(true)}
                className="btn btn-sm bg-red-600 text-white hover:bg-red-700"
              >
                {pendingRemoval ? 'Retry removal' : 'Remove User'}
              </button>
            )}
          </div>
        </div>

        {/* Role Selector */}
        <div className="card p-6 mb-6">
          <h2 className="text-lg font-semibold text-slate-100 mb-3">Role</h2>
          <div className="flex items-center gap-4">
            {myLevel < 80 && currentUser?.id !== userId && !revision ? (
              <span className="text-sm text-slate-400">Role information is restricted.</span>
            ) : pendingRemoval || currentRoleIsAboveMe || myLevel < 80 ? (
              <div className="flex items-center gap-3">
                <RoleBadge
                  roleName={userDetail.role?.name ?? null}
                  displayName={userDetail.role?.display_name ?? null}
                />
                <span className="text-xs text-slate-400">
                  You cannot change this role
                </span>
              </div>
            ) : (
              <>
                <select
                  value={userDetail.role_id}
                  onChange={(e) => handleRoleChange(e.target.value)}
                  disabled={saving}
                  className="input-base max-w-xs"
                >
                  {/* Without this, a user with no role shows the first
                      assignable role as selected, and picking that role
                      fires no change. */}
                  {userDetail.role_id === '' && (
                    <option value="" disabled>
                      Choose a role…
                    </option>
                  )}
                  {assignableRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.display_name}
                    </option>
                  ))}
                </select>
                <RoleBadge
                  roleName={userDetail.role?.name ?? null}
                  displayName={userDetail.role?.display_name ?? null}
                />
              </>
            )}
          </div>
        </div>

        {canManagePermissions && revision ? (
          /* Permission Matrix */
          <div className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100">Permissions</h2>
                <p className="text-sm text-slate-400 mt-1">
                  Blue = from role. Green/Red = user-specific override.
                </p>
              </div>
              <button onClick={saveOverrides} disabled={saving || !dirty} className="btn btn-primary btn-sm">
                {saving ? 'Saving...' : 'Save Overrides'}
              </button>
            </div>

            {Object.entries(permsByApp).map(([app, perms]) => {
              const appInfo = getAppMetadata(apps, app);
              return (
                <div key={app} className="mb-6">
                  <div className="flex items-center gap-2 mb-2">
                    <div className={`w-3 h-3 rounded-full ${appInfo.color}`} />
                    <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wide">
                      {appInfo.display_name}
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {perms.map((p) => {
                      const fromRole = rolePermIds.has(p.id);
                      const override = userOverrides.get(p.id);
                      const effective = override !== undefined ? override : fromRole;

                      let borderClass = 'border-white/10';
                      let bgClass = '';
                      if (override !== undefined) {
                        borderClass = override ? 'border-emerald-500/40' : 'border-red-500/40';
                        bgClass = override ? 'bg-emerald-500/10' : 'bg-red-500/10';
                      } else if (fromRole) {
                        borderClass = 'border-blue-500/30';
                        bgClass = 'bg-blue-500/10';
                      }

                      return (
                        <label
                          key={p.id}
                          className={`flex items-center gap-3 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${borderClass} ${bgClass}`}
                        >
                          <input
                            type="checkbox"
                            checked={effective}
                            disabled={saving}
                            onChange={() => toggleOverride(p.id)}
                            className="h-4 w-4 rounded"
                          />
                          <div className="min-w-0">
                            <span className="text-sm font-medium text-slate-200">
                              {p.display_name}
                            </span>
                            {override !== undefined && (
                              <span
                                className={`ml-2 text-xs ${override ? 'text-emerald-400' : 'text-red-400'}`}
                              >
                                (override)
                              </span>
                            )}
                            {p.description && (
                              <p className="text-xs text-slate-500 truncate">{p.description}</p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card p-6">
            <h2 className="text-lg font-semibold text-slate-100">
              Permission Overrides
            </h2>
            <p className="text-sm text-slate-400 mt-1">
              {pendingRemoval
                ? 'Access revoked. Retry removal to deactivate sign-in.'
                : 'Overrides require Manage Permissions access and a user below your level.'}
            </p>
          </div>
        )}
      </div>

      {canSetPassword && (
        <SetPasswordModal
          open={setPasswordOpen}
          onClose={() => setSetPasswordOpen(false)}
          userId={userDetail.id}
          email={userDetail.email}
          isBanned={userDetail.is_banned}
        />
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Remove User"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-300">
            Are you sure you want to remove{' '}
            <span className="font-semibold text-white">{userDetail.email}</span>?
            This will revoke their role and permission overrides, and deactivate their sign-in
            while preserving audit history. This action cannot be undone from the app.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <button
              onClick={() => setConfirmDelete(false)}
              className="btn btn-secondary btn-md"
            >
              Cancel
            </button>
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="btn btn-md bg-red-600 text-white hover:bg-red-700"
            >
              {deleting ? 'Removing...' : 'Remove User'}
            </button>
          </div>
        </div>
      </Modal>
    </main>
  );
}
