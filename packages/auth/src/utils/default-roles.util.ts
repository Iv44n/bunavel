import type { User } from '@bunavel/http';

/** Default role lookup: `user.roles` (array), else `user.role` split on commas (Better Auth). */
export function defaultRoles(user: User): readonly string[] {
  if (typeof user !== 'object' || user === null) return [];

  const { roles, role } = user as { roles?: unknown; role?: unknown };

  if (Array.isArray(roles) && roles.length > 0) {
    return roles.filter((r): r is string => typeof r === 'string');
  }

  if (typeof role === 'string') return role.split(',').map((r) => r.trim());

  if (Array.isArray(role)) return role.filter((r): r is string => typeof r === 'string');

  return [];
}
