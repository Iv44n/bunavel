import { ConflictException, Injectable, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { users } from '../database/schema';
import type { AuthUser } from './interfaces/auth-user.interface';

const publicColumns = { id: users.id, name: users.name, email: users.email };

@Injectable()
export class UsersService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly passwords = inject(Passwords);
  // Checked when the email is unknown, so a miss takes as long as a wrong password.
  private dummyHash?: Promise<string>;

  async register(email: string, name: string, password: string): Promise<AuthUser> {
    const passwordHash = await this.passwords.hash(password);
    // `on conflict do nothing` reports a taken email as no row, without a failed statement.
    const [user] = await this.db
      .insert(users)
      .values({ email, name, passwordHash })
      .onConflictDoNothing({ target: users.email })
      .returning(publicColumns);

    if (!user) throw new ConflictException('That email is already registered');

    return user;
  }

  /** The user with this email and password, or undefined. */
  async verify(email: string, password: string): Promise<AuthUser | undefined> {
    const [row] = await this.db
      .select({ ...publicColumns, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, email));

    if (!row) {
      await this.passwords.verify(password, await this.dummy());

      return undefined;
    }

    if (!(await this.passwords.verify(password, row.passwordHash))) return undefined;

    return { id: row.id, name: row.name, email: row.email };
  }

  async findByEmail(email: string): Promise<AuthUser | undefined> {
    const [user] = await this.db.select(publicColumns).from(users).where(eq(users.email, email));

    return user;
  }

  private dummy(): Promise<string> {
    return (this.dummyHash ??= this.passwords.hash(crypto.randomUUID()));
  }
}
