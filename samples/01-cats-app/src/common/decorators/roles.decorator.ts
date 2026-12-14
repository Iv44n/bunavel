import { SetMetadata } from 'bunavel';

export const ROLES_KEY = Symbol('roles');

/** `@Roles('admin')`: only users with one of these roles may call the route. */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
