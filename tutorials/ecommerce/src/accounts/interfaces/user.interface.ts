import type { roles } from '../../database/schema';

export type Role = (typeof roles)[number];

export interface User {
  id: number;
  email: string;
  role: Role;
}

// Types `ctx.user` and the names `@Roles()` accepts, app-wide.
declare module 'bunavel' {
  interface Register {
    user: User;
    roles: Role;
  }
}
