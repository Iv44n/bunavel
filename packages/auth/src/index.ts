export { AuthModule, AUTH_OPTIONS } from './auth.module';
export type { AuthModuleOptions } from './auth.module';
export { Authenticator, resolveUser } from './authenticator';
export { Gate, Policy } from './gate';
export { AuthGuard, Public, Can, Roles } from './guards';
export type { Ability, AbilityArgs, AbilityMap, BeforeCheck, Role } from './types';
export {
  Passwords,
  PasswordsModule,
  hashPassword,
  needsRehash,
  passwordHashAlgorithm,
  verifyPassword,
} from './passwords';
export type {
  LegacyPasswordVerifier,
  PasswordAlgorithm,
  PasswordHashOptions,
  PasswordsOptions,
} from './passwords';
