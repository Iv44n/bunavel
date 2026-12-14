import { BadRequestException, ConflictException, Injectable, inject } from 'bunavel';
import { Mailer, MailValidationError } from 'bunavel/mail';
import { APP_URL } from '../app.constants';
import { welcomeEmail } from '../emails/emails';
import type { SignUp } from './dto/user.dto';
import { UnsubscribeLinks } from './unsubscribe-links';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  private readonly users = inject(UsersRepository);
  private readonly mailer = inject(Mailer);
  private readonly links = inject(UnsubscribeLinks);
  private readonly appUrl = inject(APP_URL);

  async signUp(input: SignUp) {
    const user = this.users.create(input);

    if (!user) throw new ConflictException('That email is already signed up');

    const message = welcomeEmail(user, this.appUrl, this.links.url(user.id));
    let jobId: string | undefined;

    try {
      // Rendered and validated now, sent by the `mail` queue's worker. The key is tied to the
      // user, so the queue's retries send the same key and the welcome isn't delivered twice.
      ({ jobId } = await this.mailer.queue(message, { idempotencyKey: `welcome-${user.id}` }));
    } catch (error) {
      // No welcome could be queued (an address the mailer refuses, Redis down): undo the
      // sign-up, so no account is left that its email never reaches. (If Redis took the job but
      // the reply was lost, the welcome may still go out.)
      this.users.delete(user.id);

      if (error instanceof MailValidationError) throw new BadRequestException(error.message);

      throw error;
    }

    return {
      user: { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt },
      welcomeJobId: jobId,
    };
  }

  /** Turns the digest off for the token's user; false for a token that isn't valid. */
  unsubscribe(token: string): boolean {
    const userId = this.links.verify(token);

    return userId !== null && this.users.unsubscribe(userId);
  }
}
