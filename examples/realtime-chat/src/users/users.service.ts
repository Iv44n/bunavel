import { ConflictException, Injectable, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { Redis } from 'bunavel/redis';
import { RedisKeys } from '../redis/redis-keys';
import type { ChatUser } from './interfaces/chat-user.interface';

/**
 * Claims the email and writes the user in one step, or does nothing when the email is taken:
 * Redis runs a script atomically, so no half-created user is ever left behind.
 */
const CREATE_USER = `
  if redis.call('SET', KEYS[1], ARGV[1], 'NX') then
    redis.call('HSET', KEYS[2], 'id', ARGV[1], 'name', ARGV[2], 'passwordHash', ARGV[3])
    return 1
  end
  return 0`;

/** Users in Redis: a hash per user, and an email → id key that keeps emails unique. */
@Injectable()
export class UsersService {
  private readonly redis = inject(Redis);
  private readonly keys = inject(RedisKeys);
  private readonly passwords = inject(Passwords);
  // Checked when the email is unknown, so a miss takes as long as a wrong password.
  private dummyHash?: Promise<string>;

  async register(email: string, name: string, password: string): Promise<ChatUser> {
    const id = crypto.randomUUID();
    const passwordHash = await this.passwords.hash(password);
    const created = await this.redis.send('EVAL', [
      CREATE_USER,
      '2',
      this.keys.email(email),
      this.keys.user(id),
      id,
      name,
      passwordHash,
    ]);

    if (created !== 1) throw new ConflictException('That email is already registered');

    return { id, name };
  }

  /** The user with this email and password, or undefined. */
  async verify(email: string, password: string): Promise<ChatUser | undefined> {
    const id = await this.redis.get(this.keys.email(email));
    const user = id ? await this.redis.hgetall(this.keys.user(id)) : undefined;

    if (!user?.passwordHash) {
      await this.passwords.verify(password, await this.dummy());

      return undefined;
    }

    if (!(await this.passwords.verify(password, user.passwordHash))) return undefined;

    return { id: user.id!, name: user.name! };
  }

  async findById(id: string): Promise<ChatUser | undefined> {
    const name = await this.redis.hget(this.keys.user(id), 'name');

    return name ? { id, name } : undefined;
  }

  private dummy(): Promise<string> {
    return (this.dummyHash ??= this.passwords.hash(crypto.randomUUID()));
  }
}
