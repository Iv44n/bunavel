import type { CurrentUser } from './identity/dto/tokens.dto';

// Types ctx.user app-wide: what TokensService.authenticate() returns.
declare module 'bunavel' {
  interface Register {
    user: CurrentUser;
  }
}
