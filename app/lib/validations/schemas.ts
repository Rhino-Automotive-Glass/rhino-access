import { z } from 'zod';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '@/app/lib/auth/passwordLimits';

export const roleNameSchema = z.enum([
  'super_admin', 'admin', 'editor', 'quality_assurance', 'approver', 'viewer',
]);

export const updateUserRoleSchema = z.object({
  role_id: z.string().uuid('Invalid role ID'),
});

const permissionIdArraySchema = z.array(z.string().uuid());

const revisionSchema = z.string().regex(/^[a-f0-9]{32}$/);

export const overrideSnapshotSchema = z.object({
  user_id: z.string().uuid(),
  role_id: z.string().uuid().nullable(),
  role_permission_ids: permissionIdArraySchema,
  revision: revisionSchema,
  data: z.array(z.object({ permission_id: z.string().uuid(), granted: z.boolean() })),
});

export type OverrideSnapshot = z.infer<typeof overrideSnapshotSchema>;

function findDuplicate(values: string[]) {
  const seen = new Set<string>();
  return values.find((value) => {
    if (seen.has(value)) return true;
    seen.add(value);
    return false;
  });
}

export const updateUserPermissionsSchema = z
  .strictObject({
    grants: permissionIdArraySchema,
    revokes: permissionIdArraySchema,
    revision: revisionSchema,
    clear: z.boolean().default(false),
  })
  .superRefine(({ grants, revokes, clear }, ctx) => {
    if ((grants.length + revokes.length === 0) !== clear) {
      ctx.addIssue({ code: 'custom', message: 'Confirm clearing all overrides explicitly' });
    }
    const duplicateGrant = findDuplicate(grants);
    if (duplicateGrant) {
      ctx.addIssue({
        code: 'custom',
        path: ['grants'],
        message: 'Duplicate grant permission IDs are not allowed',
      });
    }

    const duplicateRevoke = findDuplicate(revokes);
    if (duplicateRevoke) {
      ctx.addIssue({
        code: 'custom',
        path: ['revokes'],
        message: 'Duplicate revoke permission IDs are not allowed',
      });
    }

    const revokeSet = new Set(revokes);
    if (grants.some((permissionId) => revokeSet.has(permissionId))) {
      ctx.addIssue({
        code: 'custom',
        message: 'A permission cannot be both granted and revoked',
      });
    }
  });

export const inviteUserSchema = z.object({
  email: z.string().email('Invalid email address'),
  role_id: z.string().uuid('Invalid role ID'),
});

export const setUserPasswordSchema = z.object({
  password: z
    .string()
    .min(
      MIN_PASSWORD_LENGTH,
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
    )
    .max(
      MAX_PASSWORD_LENGTH,
      `Password must be at most ${MAX_PASSWORD_LENGTH} characters`
    ),
});
