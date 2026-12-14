import { InjectionToken, Module } from 'bunavel';
import { createAuth, type Auth } from './auth';
import { authConfig } from './auth.config';

/** The Better Auth instance, with its inferred type (BETTER_AUTH holds it untyped). */
export const AUTH = new InjectionToken<Auth>('AUTH');

@Module({
  providers: [{ provide: AUTH, useFactory: () => createAuth(authConfig()) }],
  exports: [AUTH],
})
export class AuthInstanceModule {}
