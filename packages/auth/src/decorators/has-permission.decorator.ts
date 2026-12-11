import { UseGuards, type Context } from '@bunavel/http';
import type { OrgPermissions } from '../auth.types';
import { PermissionGuard } from '../guards/permission.guard';

/**
 * Require organization permissions (static or dynamic roles), in the active
 * organization or one taken from the request. 401 without a user, 403 otherwise.
 *
 *   @HasPermission({ project: ['delete'] })
 *   @HasPermission({ project: ['create'] }, { organizationId: (ctx) => ctx.params.orgId })
 */
export function HasPermission(
  permissions: OrgPermissions,
  options: {
    organizationId?: (ctx: Context) => string | undefined | Promise<string | undefined>;
  } = {},
) {
  const guard = class extends PermissionGuard {
    protected async check(ctx: Context) {
      if (!options.organizationId) return this.permissions.has(ctx, permissions);

      // A resolver that finds no org (undefined, '', anything but a non-empty string)
      // denies; it must never fall back to the session's active organization.
      const organizationId = await options.organizationId(ctx);

      if (typeof organizationId !== 'string' || organizationId === '') return false;

      return this.permissions.has(ctx, permissions, { organizationId });
    }
  };

  Object.defineProperty(guard, 'name', { value: `HasPermission(${JSON.stringify(permissions)})` });

  return UseGuards(guard);
}
