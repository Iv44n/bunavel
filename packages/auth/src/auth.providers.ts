import type { RequestContext } from '@bunavel/http';
import { AUTH_OPTIONS } from './auth.constants';
import { AuthMount } from './auth.mount';
import { Authenticator } from './authenticator';
import { Gate } from './gate.service';
import { AuthGuard } from './guards/auth.guard';
import type { AuthModuleOptions } from './interfaces/auth-module-options.interface';

export const providers = [
  {
    provide: Authenticator,
    useFactory: (o: AuthModuleOptions) => ({
      authenticate: (ctx: RequestContext) => o.authenticate(ctx),
      challenge: (ctx: RequestContext) => o.challenge?.(ctx),
    }),
    inject: [AUTH_OPTIONS],
  },
  Gate,
  AuthGuard,
  AuthMount,
];
