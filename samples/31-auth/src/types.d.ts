import type { Auth } from './auth/auth';
import type { CatPolicy } from './cats/cat.policy';

// Types ctx.user, @Roles() names and policy abilities app-wide.
declare module 'bunavel' {
  interface Register {
    user: Auth['$Infer']['Session']['user'];
    session: Auth['$Infer']['Session']['session'];
    roles: 'admin' | 'user';
    policies: { cat: CatPolicy };
  }
}
