import { UseGuards } from '@bunavel/http';
import type { Role } from '../auth.types';
import { RolesGuard } from '../guards/roles.guard';

/**
 * Require one of these roles: 401 without a user, 403 otherwise. Roles come from the user your
 * auth resolved (Better Auth's admin plugin: `user.role`); stack two @Roles() to require both.
 * On a class and a method both apply: the method's roles don't replace the class's. For
 * organization roles use @HasPermission, and for checks on a specific resource, @Can with a
 * policy.
 *
 *   @Roles('admin')
 *   @Roles('admin', 'moderator')   // either
 */
export function Roles(...roles: [Role, ...Role[]]) {
  if (roles.length === 0) throw new Error('@Roles() needs at least one role');

  const guard = class extends RolesGuard {
    readonly roles = roles;
  };

  Object.defineProperty(guard, 'name', { value: `Roles(${roles.join(', ')})` });

  return UseGuards(guard);
}
