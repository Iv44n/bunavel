import { Injectable, NotFoundException, inject } from 'bunavel';
import { Inngest } from 'bunavel/inngest';
import { userActivated } from '../onboarding/onboarding.events';
import type { User } from './interfaces/user.interface';

@Injectable()
export class UsersService {
  private readonly inngest = inject(Inngest);
  private readonly users = new Map<string, User>();

  findOne(id: string): User | undefined {
    return this.users.get(id);
  }

  inactive(): User[] {
    return [...this.users.values()].filter((user) => !user.activated);
  }

  get(id: string): User {
    const user = this.findOne(id);

    if (!user) throw new NotFoundException(`User ${id} not found`);

    return user;
  }

  /** Saves the user, then hands the onboarding to Inngest with an event. */
  async signUp(email: string): Promise<User> {
    const user = { id: `u_${this.users.size + 1}`, email, activated: false };

    this.users.set(user.id, user);
    // `send()` is typed by the registered events and validates the data against their schema.
    await this.inngest.send({ name: 'sample-53/user.signed-up', data: { userId: user.id, email } });

    return user;
  }

  /** The event resumes the onboarding run that waits for it (matched on `data.userId`). */
  async activate(id: string): Promise<User> {
    const user = this.get(id);

    user.activated = true;
    await this.inngest.send(userActivated.create({ userId: id }));

    return user;
  }
}
