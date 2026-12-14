import { ConflictException, Injectable, UnauthorizedException, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { users } from '../database/schema';
import { SessionsService } from '../sessions/sessions.service';

const publicColumns = { id: users.id, email: users.email, name: users.name };

@Injectable()
export class AccountsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly passwords = inject(Passwords);
  private readonly sessions = inject(SessionsService);
  // Verified when the email is unknown, so both failures take as long.
  private readonly dummyHash = this.passwords.hash('not a real password');

  async signup(input: { email: string; name: string; password: string }) {
    const passwordHash = await this.passwords.hash(input.password);
    // A taken email inserts nothing (no failed statement), and the empty result says so.
    const [user] = await this.db
      .insert(users)
      .values({ email: input.email, name: input.name, passwordHash })
      .onConflictDoNothing({ target: users.email })
      .returning(publicColumns);

    if (!user) throw new ConflictException('An account with this email already exists');

    return { user, token: await this.sessions.create(user.id) };
  }

  async login(input: { email: string; password: string }) {
    const [row] = await this.db
      .select({ ...publicColumns, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, input.email));
    const valid = await this.passwords.verify(
      input.password,
      row?.passwordHash ?? (await this.dummyHash),
    );

    if (!row || !valid) throw new UnauthorizedException('Wrong email or password');

    const { passwordHash: _, ...user } = row;

    return { user, token: await this.sessions.create(user.id) };
  }
}
