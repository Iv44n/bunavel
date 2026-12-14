import { SetMetadata } from 'bunavel';
import type { OrgRole } from '../interfaces/membership.interface';

export const MIN_ROLE = Symbol('minRole');

/** `@MinRole('admin')`: the route needs that role or a higher one in the organization. */
export const MinRole = (role: OrgRole) => SetMetadata(MIN_ROLE, role);
