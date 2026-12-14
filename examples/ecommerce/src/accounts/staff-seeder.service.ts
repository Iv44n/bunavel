import { Injectable, inject, type OnApplicationBootstrap } from 'bunavel';
import { InjectLogger, type Logger } from 'bunavel/logger';
import { AccountsService } from './accounts.service';
import { RegisterDto } from './dto/accounts.dto';
import { UsersRepository } from './users.repository';

/**
 * Staff accounts can't sign up through the API. The first one comes from STAFF_EMAIL and
 * STAFF_PASSWORD at boot; an existing account with that email is left as it is.
 */
@Injectable()
export class StaffSeeder implements OnApplicationBootstrap {
  @InjectLogger() private readonly log!: Logger;
  private readonly accounts = inject(AccountsService);
  private readonly users = inject(UsersRepository);

  async onApplicationBootstrap() {
    const { STAFF_EMAIL: email, STAFF_PASSWORD: password } = process.env;

    if (!email || !password) return;

    // The same rules as sign-up: a weak staff password fails the boot.
    const input = RegisterDto.parse({ email, password });

    if (await this.accounts.createStaff(input)) return;

    const existing = await this.users.findByEmail(input.email);

    // Never promoted silently: someone may have signed up with that email first.
    if (existing?.role !== 'staff') {
      this.log.warn('STAFF_EMAIL belongs to a customer account; no staff account was created', {
        email: input.email,
      });
    }
  }
}
