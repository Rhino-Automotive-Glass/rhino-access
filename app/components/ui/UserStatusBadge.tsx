import type { UserStatus } from '@/app/lib/users/status';

const STATUS_STYLES: Record<UserStatus, { label: string; className: string }> = {
  deactivated: { label: 'Deactivated', className: 'bg-red-100 text-red-700' },
  invited: { label: 'Invited', className: 'bg-amber-100 text-amber-800' },
  unconfirmed: {
    label: 'Email not confirmed',
    className: 'bg-slate-100 text-slate-700',
  },
  active: { label: 'Active', className: 'bg-green-100 text-green-700' },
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
