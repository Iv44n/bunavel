import { Injectable, inject } from 'bunavel';
import { Mailer, template, type SendResult } from 'bunavel/mail';
import { Welcome } from '../emails/welcome';
import type { Signup } from './dto/signup.dto';

const START_URL = 'https://example.com/cats';

@Injectable()
export class SignupService {
  private readonly mailer = inject(Mailer);

  /** Sends the welcome email now. template() type-checks the props against the component's. */
  welcome(user: Signup): Promise<SendResult> {
    return this.mailer.send({
      // An address object, not `${name} <${email}>`: a name can't change the recipients.
      to: { name: user.name, address: user.email },
      subject: `Welcome, ${user.name}`,
      react: template(Welcome, { name: user.name, url: START_URL }),
      tags: { kind: 'welcome' },
    });
  }

  /** Validates and renders the welcome email without sending it. */
  async preview(name: string): Promise<string> {
    const prepared = await this.mailer.prepare({
      to: 'preview@example.com',
      subject: `Welcome, ${name}`,
      react: template(Welcome, { name, url: START_URL }),
    });

    return prepared.html ?? '';
  }
}
