import { ConflictException, Injectable, UnauthorizedException, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import type { Credentials } from './dto/accounts.dto';
import type { User } from './interfaces/user.interface';
import { SessionsRepository } from './sessions.repository';
import { UsersRepository } from './users.repository';

const SESSION_DAYS = 30;

@Injectable()
export class AccountsService {
  private readonly passwords = inject(Passwords);
  private readonly users = inject(UsersRepository);
  private readonly sessions = inject(SessionsRepository);
  // Verified when the email is unknown, so a login takes as long either way.
  private readonly dummyHash = this.passwords.hash('not-a-real-password');

  /** Sign-up always creates a customer: the role is never taken from the request. */
  async register(input: Credentials): Promise<User> {
    const hash = await this.passwords.hash(input.password);
    const user = await this.users.create(input.email, hash, 'customer');

    if (!user) throw new ConflictException('This email is already registered');

    return user;
  }

  /** Creates a staff account at boot (see StaffSeeder); resolves whether it was new. */
  async createStaff(input: Credentials): Promise<boolean> {
    const hash = await this.passwords.hash(input.password);

    return (await this.users.create(input.email, hash, 'staff')) !== undefined;
  }

  async login(input: Credentials): Promise<{ token: string; user: User }> {
    const record = await this.users.findByEmail(input.email);
    const { valid, rehash } = await this.passwords.verifyAndRehash(
      input.password,
      record?.passwordHash ?? (await this.dummyHash),
    );

    if (!record || !valid) throw new UnauthorizedException('Invalid email or password');

    if (rehash) await this.users.updatePasswordHash(record.id, rehash);

    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);

    await this.sessions.create(hashToken(token), record.id, expiresAt);

    return { token, user: { id: record.id, email: record.email, role: record.role } };
  }

  logout(token: string): Promise<void> {
    return this.sessions.delete(hashToken(token));
  }

  /** The authenticator behind `ctx.user`: a valid bearer token's user, or null. */
  async authenticate(authorization: string | null): Promise<User | null> {
    const token = bearerToken(authorization);

    return token ? ((await this.sessions.findUser(hashToken(token))) ?? null) : null;
  }
}

export function bearerToken(authorization: string | null): string | undefined {
  return authorization?.match(/^Bearer ([\w-]{20,100})$/)?.[1];
}

function hashToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}
