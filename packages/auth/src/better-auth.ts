// Entry point for `@bunavel/auth/better-auth`.
export type { BetterAuthLike, BetterAuthPasswordHooks } from './interfaces';
export type { OrgPermissions, AdminPermissions, BetterAuthSession } from './auth.types';
export { betterAuth } from './better-auth.adapter';
export { currentSession } from './better-auth.session';
export { BETTER_AUTH } from './auth.constants';
export { BetterAuthModule } from './better-auth.module';
export { BetterAuthPermissions } from './better-auth-permissions.service';
export { HasPermission, HasAdminPermission } from './decorators';
export { bunPassword } from './better-auth-password.hooks';
