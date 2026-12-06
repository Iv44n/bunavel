export { AuthModule } from './auth.module';
export { AUTH_OPTIONS } from './auth.constants';
export type { AuthModuleOptions } from './interfaces';
export { Authenticator } from './authenticator';
export { resolveUser } from './user.resolver';
export { Gate } from './gate.service';
export { Policy } from './decorators/policy.decorator';
export { Public } from './decorators/public.decorator';
export { Can } from './decorators/can.decorator';
export { Roles } from './decorators/roles.decorator';
export { AuthGuard } from './guards/auth.guard';
export type { Ability, AbilityArgs, AbilityMap, BeforeCheck, Role } from './auth.types';
export { Passwords } from './passwords.service';
export { PasswordsModule } from './passwords.module';
export { hashPassword, needsRehash, verifyPassword } from './passwords.helpers';
export { passwordHashAlgorithm } from './utils/password-hash-algorithm.util';
export type {
  LegacyPasswordVerifier,
  PasswordAlgorithm,
  PasswordHashOptions,
  PasswordsOptions,
} from './interfaces';
