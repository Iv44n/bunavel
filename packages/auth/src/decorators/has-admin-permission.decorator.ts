import { UseGuards, type Context } from '@bunavel/http';
import type { AdminPermissions } from '../auth.types';
import { PermissionGuard } from '../guards/permission.guard';

/** Require app-wide permissions from the admin plugin's roles. 401 without a user, 403 otherwise. */
export function HasAdminPermission(permissions: AdminPermissions) {
  const guard = class extends PermissionGuard {
    protected check(ctx: Context) {
      return this.permissions.hasAdmin(ctx, permissions);
    }
  };

  Object.defineProperty(guard, 'name', {
    value: `HasAdminPermission(${JSON.stringify(permissions)})`,
  });

  return UseGuards(guard);
}
