import type { User } from './auth/interfaces/user.interface';

// Types ctx.user app-wide: the authenticator returns this shape.
declare module 'bunavel' {
  interface Register {
    user: User;
  }
}
