import type { Provider, Token } from '@bunavel/core';
import type { Awaitable } from './auth.types';
import type { JwtOptions } from './interfaces/jwt-options.interface';
import { JwksMount } from './jwt.mount';
import { JwtService } from './jwt.service';

/**
 * JwtService built from the options, its keys imported before the app starts (a bad key fails
 * the boot, not the first request), and the JWKS mount. The options (secrets, private keys)
 * aren't a provider of their own, so nothing else can look them up.
 */
export function jwtProviders(
  useFactory: (...deps: never[]) => Awaitable<JwtOptions>,
  inject: Token[] = [],
): Provider[] {
  return [
    {
      provide: JwtService,
      useFactory: async (...deps: never[]) => {
        const jwt = new JwtService(await useFactory(...deps));

        await jwt.ready();

        return jwt;
      },
      inject,
    },
    JwksMount,
  ];
}
