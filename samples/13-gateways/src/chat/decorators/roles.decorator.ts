import { SetMetadata } from 'bunavel';
import type { Role } from '../../auth/interfaces/chat-user.interface';

export const ROLES = Symbol('roles');

/** The roles allowed to send a message; read by `RolesGuard`. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
