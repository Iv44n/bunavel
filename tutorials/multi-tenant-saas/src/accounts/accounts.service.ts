import { ConflictException, Injectable, UnauthorizedException, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { Sql } from 'bunavel/sql';
import type { AuthUser } from '../sessions/interfaces/auth-user.interface';
import { SessionsService } from '../sessions/sessions.service';

type UserRow = AuthUser & { password_hash: string };

@Injectable()
export class AccountsService {
  private readonly sql = inject(Sql);
  private readonly passwords = inject(Passwords);
  private readonly sessions = inject(SessionsService);
  // Verified when the email is unknown, so both failures take as long.
  private readonly dummyHash = this.passwords.hash('not a real password');

  async signup(input: { email: string; name: string; password: string }) {
    const passwordHash = await this.passwords.hash(input.password);
    const [user] = await this.sql<AuthUser[]>`
      insert into users (email, name, password_hash)
      values (${input.email}, ${input.name}, ${passwordHash})
      on conflict (email) do nothing
      returning id, email, name`;

    if (!user) throw new ConflictException('An account with this email already exists');

    return { user, token: await this.sessions.create(user.id) };
  }

  async login(input: { email: string; password: string }) {
    const [row] = await this.sql<UserRow[]>`
      select id, email, name, password_hash from users where email = ${input.email}`;
    const valid = await this.passwords.verify(
      input.password,
      row?.password_hash ?? (await this.dummyHash),
    );

    if (!row || !valid) throw new UnauthorizedException('Wrong email or password');

    const { password_hash: _, ...user } = row;

    return { user, token: await this.sessions.create(user.id) };
  }
}
