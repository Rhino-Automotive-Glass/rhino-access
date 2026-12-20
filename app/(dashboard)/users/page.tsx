'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useRole } from '@/app/contexts/RoleContext';
import RoleBadge from '@/app/components/ui/RoleBadge';
import Modal from '@/app/components/ui/Modal';
import { toast } from '@/app/components/ui/Toast';
import UserStatusBadge from '@/app/components/ui/UserStatusBadge';
import { directoryPage } from '@/app/lib/users/directory';
import type { UserStatus } from '@/app/lib/users/status';

interface UserRow {
  id: string;
  email: string;
  role_id: string;
  roleHidden: boolean;
  role_name: string | null;
  role_display_name: string | null;
  hierarchy_level: number;
  assigned_at: string;
  created_at: string;
  status: UserStatus;
  invited_at: string | null;
  last_sign_in_at: string | null;
  is_banned: boolean;
}

interface RoleDef {
  id: string;
  name: string;
  display_name: string;
  hierarchy_level: number;
}

export default function UsersPage() {
  const { user, hasPermission, role: myRole, isLoading: authLoading } = useRole();
  const router = useRouter();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [search, setSearch] = useState('');
  const [requestedPage, setRequestedPage] = useState(1);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [inviting, setInviting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const myLevel = myRole?.hierarchy_level ?? null;

  useEffect(() => {
    if (!authLoading && !hasPermission('access', 'manage_users')) {
      router.push('/');
    }
  }, [authLoading, hasPermission, router]);

  const loadData = useCallback(() => {
    return Promise.all([
      fetch('/api/admin/users'),
      fetch('/api/admin/roles'),
    ]).then(async ([usersRes, rolesRes]) => {
      if (!usersRes.ok || !rolesRes.ok) throw new Error();
      const [usersData, rolesData] = await Promise.all([usersRes.json(), rolesRes.json()]);
      if (!Array.isArray(usersData.data) || !Array.isArray(rolesData.data)) throw new Error();
      setLoadFailed(false);
      // RLS hides other users’ assignments from delegated managers.
      setUsers(usersData.data.map((row: Omit<UserRow, 'roleHidden'>) => ({
        ...row, roleHidden: (myLevel ?? 0) < 80 && row.id !== user?.id,
      })));
      setRoles(rolesData.data);
      const assignable = rolesData.data.filter(
        (r: RoleDef) => r.hierarchy_level < (myLevel ?? 0)
      );
      setInviteRoleId((id) => assignable.some((role: RoleDef) => role.id === id)
        ? id : assignable.at(-1)?.id ?? '');
    }).catch(() => {
      setLoadFailed(true);
    }).finally(() => setIsLoading(false));
  }, [myLevel, user?.id]);

  useEffect(() => {
    if (authLoading || !hasPermission('access', 'manage_users')) return;
    void loadData();
  }, [authLoading, hasPermission, loadData]);

  const handleInvite = async () => {
    if (inviting || !inviteEmail || !inviteRoleId || (myLevel ?? 0) < 80) return;
    setInviting(true);
    try {
      const res = await fetch('/api/admin/users/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail, role_id: inviteRoleId }),
      });
      const result = await res.json();
      if (!res.ok) {
        toast('error', typeof result.error === 'string' ? result.error : 'Failed to invite user');
        if (!result.invitationSent) return;
        setSearch(inviteEmail);
        setRequestedPage(1);
      } else {
        toast('success', `Invitation sent to ${inviteEmail}`);
        if (result.auditRecorded === false) {
          toast('error', 'Invitation sent, but audit logging failed. Contact an administrator.');
        }
      }
      setInviteOpen(false);
      setInviteEmail('');
      await loadData();
    } catch {
      toast('error', 'Could not confirm delivery. Check the directory before resending.');
      setInviteOpen(false);
      setSearch(inviteEmail);
      setRequestedPage(1);
      await loadData();
    } finally {
      setInviting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);

    try {
      const res = await fetch(`/api/admin/users/${deleteTarget.id}`, { method: 'DELETE' });
      if (res.ok) {
        toast('success', `${deleteTarget.email} access has been removed`);
      } else {
        const err = await res.json();
        toast('error', typeof err.error === 'string' ? err.error : 'Failed to remove user');
      }
    } catch {
      toast('error', 'Could not confirm removal. Check the account status before retrying.');
    } finally {
      setDeleteTarget(null);
      setDeleting(false);
      await loadData();
    }
  };

  const { rows, page, pages, total } = directoryPage(users, search, requestedPage);

  const assignableRoles = roles.filter(
    (r) => r.hierarchy_level < (myRole?.hierarchy_level ?? 0)
  );

  // Pending invites aren't registered users yet: count them separately.
  const invitedCount = users.filter((u) => u.status === 'invited').length;
  const userCount = users.length - invitedCount;

  if (authLoading || !hasPermission('access', 'manage_users')) return null;

  return (
    <main>
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-10">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-white">Users</h1>
            {!isLoading && !loadFailed && (
              <p className="text-slate-300 mt-1">
                {userCount} {userCount === 1 ? 'user' : 'users'}
                {invitedCount > 0 && ` · ${invitedCount} invited`}
              </p>
            )}
          </div>
          {(myLevel ?? 0) >= 80 && (
            <button
              disabled={isLoading || loadFailed || !assignableRoles.length}
              onClick={() => setInviteOpen(true)}
              className="btn btn-primary btn-md"
            >
              + Invite User
            </button>
          )}
        </div>

        <div className="card p-6">
          <div className="mb-4">
            <input
              type="text"
              placeholder="Search by email or role..."
              value={search}
              aria-label="Search users by email or role"
              onChange={(e) => {
                setSearch(e.target.value);
                setRequestedPage(1);
              }}
              className="input-base max-w-sm"
            />
          </div>

          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-2 border-white/10 border-t-blue-500" />
            </div>
          ) : loadFailed ? (
            <div role="alert" className="py-8 text-center text-slate-300">
              Could not load the complete directory.
              <button className="btn btn-secondary btn-sm ml-3" onClick={() => {
                setIsLoading(true);
                void loadData();
              }}>Retry</button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-white/5">
                <thead className="bg-white/[0.03]">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase tracking-wider">
                      Email
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase tracking-wider">
                      Role
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase tracking-wider">
                      Status
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase tracking-wider">
                      Since
                    </th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-slate-400 uppercase tracking-wider">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-8 text-center text-slate-400">
                        No users found
                      </td>
                    </tr>
                  ) : (
                    rows.map((u) => (
                      <tr key={u.id} className="hover:bg-white/[0.03] transition-colors">
                        <td className="px-6 py-4 text-sm font-medium text-white">
                          {u.email}
                        </td>
                        <td className="px-6 py-4">
                          {u.roleHidden ? 'Restricted' : (
                            <RoleBadge roleName={u.role_name} displayName={u.role_display_name} />
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <UserStatusBadge status={u.status} />
                        </td>
                        <td className="px-6 py-4 text-sm text-slate-400">
                          {new Date(u.assigned_at).toLocaleDateString()}
                        </td>
                        <td className="px-6 py-4 text-right space-x-2">
                          <button
                            onClick={() => router.push(`/users/${u.id}`)}
                            className="btn btn-ghost btn-sm text-sky-400"
                          >
                            Details
                          </button>
                          {(myLevel ?? 0) >= 80 && u.hierarchy_level < (myLevel ?? 0) && (
                            <button
                              onClick={() => setDeleteTarget(u)}
                              className="btn btn-ghost btn-sm text-red-400"
                            >
                              {u.status === 'removing' ? 'Retry removal' : 'Remove'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              {pages > 1 && (
                <nav aria-label="Directory pages" className="mt-4 flex items-center justify-between gap-3">
                  <button className="btn btn-secondary btn-sm" disabled={page === 1}
                    onClick={() => setRequestedPage(page - 1)}>Previous</button>
                  <span className="text-sm text-slate-300" aria-live="polite">
                    Page {page} of {pages} · {total} results
                  </span>
                  <button className="btn btn-secondary btn-sm" disabled={page === pages}
                    onClick={() => setRequestedPage(page + 1)}>Next</button>
                </nav>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Invite User Modal */}
      <Modal open={inviteOpen} onClose={() => { if (!inviting) setInviteOpen(false); }} title="Invite User">
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-200 mb-1">
              Email address
            </label>
            <input
              type="email"
              disabled={inviting}
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="user@example.com"
              className="input-base"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-200 mb-1">
              Assign role
            </label>
            <select
              disabled={inviting}
              value={inviteRoleId}
              onChange={(e) => setInviteRoleId(e.target.value)}
              className="input-base"
            >
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button disabled={inviting} onClick={() => setInviteOpen(false)} className="btn btn-secondary btn-md">
              Cancel
            </button>
            <button
              onClick={handleInvite}
              disabled={inviting || !inviteEmail || !inviteRoleId}
              className="btn btn-primary btn-md"
            >
              {inviting ? 'Sending...' : 'Send Invite'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Remove User"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-300">
            Are you sure you want to remove{' '}
            <span className="font-semibold text-white">{deleteTarget?.email}</span>?
            This will revoke their role and permission overrides, and deactivate their sign-in
            while preserving audit history. This action cannot be undone from the app.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <button
              onClick={() => setDeleteTarget(null)}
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
