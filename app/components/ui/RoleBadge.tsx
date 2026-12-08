'use client';

import { ROLE_COLORS } from '@/app/lib/rbac/permissions';

interface RoleBadgeProps {
  /** null: the user has no role yet (no user_roles row). */
  roleName: string | null;
  displayName: string | null;
}

export default function RoleBadge({ roleName, displayName }: RoleBadgeProps) {
  if (!roleName) {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 text-xs font-semibold rounded-full border border-dashed border-amber-300 bg-amber-50 text-amber-800">
        No role
      </span>
    );
  }

  const colorClass = ROLE_COLORS[roleName] ?? 'bg-gray-100 text-gray-800';

  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 text-xs font-semibold rounded-full ${colorClass}`}
    >
      {displayName}
    </span>
  );
}
