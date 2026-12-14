import type { StoredUser, User } from './interfaces/user.interface';

/** A stand-in for a users table, with one account: ada@example.com / correct horse battery. */
export class UsersService {
  private readonly users: StoredUser[] = [
    {
      id: 'u1',
      email: 'ada@example.com',
      name: 'Ada',
      passwordHash: Bun.password.hashSync('correct horse battery'),
    },
  ];

  /** Verified against when the email is unknown, so both cases take as long. */
  private readonly dummyHash = Bun.password.hashSync('not-a-real-password');

  find(id: string): User | null {
    const user = this.users.find((u) => u.id === id);

    return user ? this.public(user) : null;
  }

  /** The user, if the password matches; null otherwise. */
  async verify(email: string, password: string): Promise<User | null> {
    const user = this.users.find((u) => u.email === email);
    const valid = await Bun.password.verify(password, user?.passwordHash ?? this.dummyHash);

    return user && valid ? this.public(user) : null;
  }

  private public(user: StoredUser): User {
    return { id: user.id, email: user.email, name: user.name };
  }
}
