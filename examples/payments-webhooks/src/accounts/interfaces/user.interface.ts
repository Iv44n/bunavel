export type Role = 'customer' | 'staff';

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
