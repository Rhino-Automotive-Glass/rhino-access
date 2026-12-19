import type { UserStatus } from '@/app/lib/users/status';

const STATUS_STYLES: Record<UserStatus, { label: string; className: string }> = {
  removing: {
    label: 'Removal pending',
    className: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/30',
  },
  deactivated: {
    label: 'Deactivated',
    className: 'bg-red-500/15 text-red-300 ring-1 ring-inset ring-red-500/30',
  },
  invited: {
    label: 'Invited',
    className: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/30',
  },
  unconfirmed: {
    label: 'Email not confirmed',
    className: 'bg-slate-500/15 text-slate-300 ring-1 ring-inset ring-slate-500/30',
  },
  active: {
    label: 'Active',
    className: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30',
  },
};

export default function UserStatusBadge({ status }: { status: UserStatus }) {
  const { label, className } = STATUS_STYLES[status];

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full whitespace-nowrap ${className}`}
    >
      {label}
    </span>
  );
}
