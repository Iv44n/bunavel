import type { AuthUser } from './sessions/interfaces/auth-user.interface';

// Types ctx.user app-wide: the user SessionsService.authenticate() resolves.
declare module 'bunavel' {
  interface Register {
    user: AuthUser;
  }
}
