import {
  Injectable,
  Module,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';

/** The algorithms Bun.password produces and verifies. */
export type PasswordAlgorithm = 'argon2id' | 'argon2i' | 'argon2d' | 'bcrypt';

/**
 * How new hashes are made, in Bun.password's own shape. Default: argon2id with
 * Bun's defaults (memoryCost 65536 KiB, timeCost 2). bcrypt: `{ algorithm: 'bcrypt', cost: 12 }`.
 */
export type PasswordHashOptions =
  | { algorithm?: 'argon2id' | 'argon2i' | 'argon2d'; memoryCost?: number; timeCost?: number }
  | { algorithm: 'bcrypt'; cost?: number };

/**
 * Verifies hashes Bun.password can't (a previous scheme's, such as scrypt).
 * Hashes it accepts report `needsRehash`, so they're replaced on the next login.
 */
export type LegacyPasswordVerifier = (password: string, hash: string) => boolean | Promise<boolean>;

export type PasswordsOptions = PasswordHashOptions & {
  /** Without one, verifying a hash that isn't argon2 or bcrypt throws. */
  fallback?: LegacyPasswordVerifier;
};

// Bun.password's defaults (it doesn't export them): argon2 m=65536,t=2,p=1; bcrypt cost 10.
const ARGON2_MEMORY_COST = 65536;
const ARGON2_TIME_COST = 2;
const BCRYPT_COST = 10;

const ARGON2_PREFIX = /^\$(argon2id|argon2i|argon2d)\$/;
const ARGON2 = /^\$(argon2id|argon2i|argon2d)\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$/;
// $2x$ is deliberately absent: it marks crypt_blowfish's sign-extension bug, which
// Bun would verify as $2a$ and get wrong for non-ASCII passwords.
const BCRYPT_PREFIX = /^\$2[aby]\$/;
const BCRYPT = /^\$2[aby]\$(\d\d)\$/;
/** Classic bcrypt reads at most this many bytes; Bun pre-hashes longer input with SHA-512 instead. */
const BCRYPT_MAX_BYTES = 72;
const UINT32_MAX = 4294967295;
const ARGON2_ALGORITHMS: readonly string[] = ['argon2id', 'argon2i', 'argon2d'];

/** The algorithm a stored hash names in its prefix, or null if it isn't one Bun.password verifies (e.g. scrypt). */
export function passwordHashAlgorithm(hash: string): PasswordAlgorithm | null {
  const argon2 = ARGON2_PREFIX.exec(hash);
  if (argon2) return argon2[1] as PasswordAlgorithm;
  return BCRYPT_PREFIX.test(hash) ? 'bcrypt' : null;
}

type Resolved =
  | { algorithm: 'argon2id' | 'argon2i' | 'argon2d'; memoryCost: number; timeCost: number }
  | { algorithm: 'bcrypt'; cost: number };

function resolve(options: PasswordHashOptions): Resolved {
  if (options.algorithm === 'bcrypt') {
    const cost = options.cost ?? BCRYPT_COST;
    if (!Number.isInteger(cost) || cost < 4 || cost > 31)
      throw new RangeError(`Passwords: bcrypt cost must be an integer from 4 to 31 (got ${cost})`);
    return { algorithm: 'bcrypt', cost };
  }
  const algorithm = options.algorithm === undefined ? 'argon2id' : options.algorithm;
  if (!ARGON2_ALGORITHMS.includes(algorithm))
    throw new RangeError(
      `Passwords: unknown algorithm '${String(algorithm)}' (use argon2id, argon2i, argon2d or bcrypt)`,
    );
  const memoryCost = options.memoryCost ?? ARGON2_MEMORY_COST;
  const timeCost = options.timeCost ?? ARGON2_TIME_COST;
  if (!Number.isInteger(memoryCost) || memoryCost < 8 || memoryCost > UINT32_MAX)
    throw new RangeError(
      `Passwords: argon2 memoryCost must be an integer from 8 to ${UINT32_MAX} (got ${memoryCost})`,
    );
  if (!Number.isInteger(timeCost) || timeCost < 1 || timeCost > UINT32_MAX)
    throw new RangeError(
      `Passwords: argon2 timeCost must be an integer from 1 to ${UINT32_MAX} (got ${timeCost})`,
    );
  return { algorithm, memoryCost, timeCost };
}

/**
 * Password hashing on Bun.password: argon2id by default, bcrypt on request.
 * Hashing and verifying run on Bun's worker threads, off the event loop.
 * Inject it (see PasswordsModule) or construct one: `new Passwords({ algorithm: 'bcrypt' })`.
 *
 *   const ok = await passwords.verify(input, user.passwordHash);
 *   if (ok && passwords.needsRehash(user.passwordHash)) await save(await passwords.hash(input));
 *
 * Passwords are hashed exactly as given (no Unicode normalization).
 */
@Injectable()
export class Passwords {
  private readonly params: Resolved;
  private readonly fallback: LegacyPasswordVerifier | undefined;

  constructor(options: PasswordsOptions = {}) {
    const { fallback, ...hashOptions } = options;
    this.params = resolve(hashOptions);
    this.fallback = fallback;
  }

  /** Hash with the configured algorithm. Rejects an empty password (almost always a bug). */
  async hash(password: string): Promise<string> {
    return Bun.password.hash(password, this.params);
  }

  /**
   * Does the password match the stored hash? Accepts any argon2 or bcrypt hash
   * (whatever its cost), and others through `fallback`. False for an empty
   * password, and for an empty or missing hash (e.g. a user who only signs in
   * with OAuth). Throws on a malformed argon2/bcrypt hash, and on any other
   * format when there is no `fallback`: a corrupt row should surface, not read as a wrong password.
   *
   * bcrypt hashes from other libraries only read a password's first 72 bytes,
   * while Bun pre-hashes longer input; for a longer password that fails the full
   * check, the first 72 bytes are tried too, so imported hashes keep working.
   */
  async verify(password: string, hash: string | null | undefined): Promise<boolean> {
    if (typeof password !== 'string' || password === '') return false;
    if (typeof hash !== 'string' || hash === '') return false;
    const algorithm = passwordHashAlgorithm(hash);
    if (algorithm === 'bcrypt') return verifyBcrypt(password, hash);
    if (algorithm !== null) return Bun.password.verify(password, hash);
    if (this.fallback) return (await this.fallback(password, hash)) === true;
    throw new Error(
      'Passwords: the stored hash is not argon2 or bcrypt. Pass a `fallback` verifier for legacy hashes.',
    );
  }

  /**
   * Was this hash made with other settings than the configured ones (another
   * algorithm, cost, or a non-Bun scheme)? Check after a successful verify, and
   * store a fresh hash if so. Synchronous: it only parses the hash.
   */
  needsRehash(hash: string): boolean {
    const p = this.params;
    if (p.algorithm === 'bcrypt') {
      const match = BCRYPT.exec(hash);
      return !match || Number(match[1]) !== p.cost;
    }
    const match = ARGON2.exec(hash);
    if (!match) return true;
    const [, algorithm, version, m, t, parallelism] = match;
    return (
      algorithm !== p.algorithm ||
      version !== '19' ||
      Number(m) !== p.memoryCost ||
      Number(t) !== p.timeCost ||
      parallelism !== '1'
    );
  }

  /**
   * verify() and needsRehash() in one step, for a login: `rehash` is a new hash
   * to store when the password matched but the stored hash is outdated, else null.
   */
  async verifyAndRehash(
    password: string,
    hash: string | null | undefined,
  ): Promise<{ valid: boolean; rehash: string | null }> {
    if (!(await this.verify(password, hash))) return { valid: false, rehash: null };
    return {
      valid: true,
      rehash: typeof hash === 'string' && this.needsRehash(hash) ? await this.hash(password) : null,
    };
  }
}

async function verifyBcrypt(password: string, hash: string): Promise<boolean> {
  if (await Bun.password.verify(password, hash)) return true;
  // Cheap pre-check: a string of at most 24 chars is at most 72 UTF-8 bytes.
  if (password.length <= BCRYPT_MAX_BYTES / 3) return false;
  const bytes = new TextEncoder().encode(password);
  if (bytes.byteLength <= BCRYPT_MAX_BYTES) return false;
  return Bun.password.verify(bytes.subarray(0, BCRYPT_MAX_BYTES), hash);
}

const defaults = new Passwords();

/** Hash with Bun.password (argon2id by default). */
export function hashPassword(password: string, options?: PasswordHashOptions): Promise<string> {
  return (options ? new Passwords(options) : defaults).hash(password);
}

/** Verify an argon2 or bcrypt hash. See Passwords.verify. */
export function verifyPassword(
  password: string,
  hash: string | null | undefined,
): Promise<boolean> {
  return defaults.verify(password, hash);
}

/** Was this hash made with other settings than `options` (default: argon2id with Bun's defaults)? */
export function needsRehash(hash: string, options?: PasswordHashOptions): boolean {
  return (options ? new Passwords(options) : defaults).needsRehash(hash);
}

/**
 * Provides Passwords everywhere (global), configured once:
 *
 *   imports: [PasswordsModule.forRoot({ algorithm: 'bcrypt', cost: 12 })]
 */
@Module({})
export class PasswordsModule {
  static forRoot(options: PasswordsOptions = {}): DynamicModule {
    return {
      module: PasswordsModule,
      global: true,
      providers: [{ provide: Passwords, useValue: new Passwords(options) }],
      exports: [Passwords],
    };
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => PasswordsOptions | Promise<PasswordsOptions>;
  }): DynamicModule {
    return {
      module: PasswordsModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: Passwords,
          useFactory: async (...deps: never[]) => new Passwords(await options.useFactory(...deps)),
          inject: options.inject ?? [],
        },
      ],
      exports: [Passwords],
    };
  }
}
