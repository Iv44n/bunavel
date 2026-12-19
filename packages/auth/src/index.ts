export { AuthModule } from './auth.module';
export { AUTH_OPTIONS } from './auth.constants';
export type { AuthModuleOptions } from './interfaces';
export { Authenticator } from './authenticator';
export { resolveUser } from './user.resolver';
export { readHeader } from './utils/read-header.util';
export { readCookie } from './utils/read-cookie.util';
export { Gate } from './gate.service';
export { Policy } from './decorators/policy.decorator';
export { Public } from './decorators/public.decorator';
export { Can } from './decorators/can.decorator';
export { Roles } from './decorators/roles.decorator';
export { AuthGuard } from './guards/auth.guard';
export type {
  Ability,
  AbilityArgs,
  AbilityMap,
  AuthContext,
  BeforeCheck,
  Role,
} from './auth.types';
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
export { Encryption } from './encryption.service';
export { EncryptionModule } from './encryption.module';
export { EncryptionError, type EncryptionErrorCode } from './encryption.error';
export {
  blindIndex,
  decrypt,
  decryptBytes,
  decryptJson,
  encrypt,
  encryptJson,
  keysFromEnv,
  needsReencrypt,
} from './encryption.helpers';
export {
  deriveKey,
  deriveKeyFromPassphrase,
  generateKey,
  safeEqual,
} from './utils/encryption-key.util';
export type {
  DecryptJsonOptions,
  DeriveKeyOptions,
  EncryptionKey,
  EncryptionOptions,
  EncryptOptions,
  HashOptions,
  KeyEncoding,
  KeyMaterial,
  Keys,
} from './interfaces';
export { JwtService } from './jwt.service';
export { JwtModule } from './jwt.module';
export { JwksMount } from './jwt.mount';
export { jwtAuthenticator } from './jwt.authenticator';
export { JwtError, JwksError, type JwtErrorCode } from './jwt.error';
export type {
  Jwk,
  Jwks,
  JwtAlgorithm,
  JwtAuthenticatorOptions,
  JwtDuration,
  JwtHeader,
  JwtKey,
  JwtKeyMaterial,
  JwtOptions,
  JwtPayload,
  JwtSignOptions,
  JwtVerifyOptions,
  RemoteJwksOptions,
  VerifiedJwt,
} from './interfaces';
