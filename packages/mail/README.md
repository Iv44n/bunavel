# @bunavel/mail

Email for bunavel: `MailModule` and `Mailer` with Resend, Postmark, test and log transports over `fetch`, React Email templates, retries, fallback and queued sending.

## Install

```sh
bun add bunavel
# only for React Email templates
bun add react react-dom react-email
# only for queued sending (mailer.queue())
bun add bullmq ioredis
```

`bunavel` re-exports it as `bunavel/mail`. To install it on its own: `bun add @bunavel/mail @bunavel/core` (plus `react`, `react-dom` and `react-email` for templates, and `@bunavel/queue` with `bullmq` and `ioredis` for queued sending).

## Example

```ts
import { Injectable, Module, inject } from 'bunavel';
import { MailModule, Mailer, resend } from 'bunavel/mail';

@Injectable()
export class SignupService {
  private readonly mailer = inject(Mailer);

  async welcome(user: { name: string; email: string }) {
    await this.mailer.send({
      to: { name: user.name, address: user.email },
      subject: 'Welcome',
      text: `Welcome, ${user.name}!`,
    });
  }
}

@Module({
  imports: [
    MailModule.forRoot({
      from: 'Cats <hello@cats.dev>',
      transport: resend({ apiKey: process.env.RESEND_API_KEY! }),
    }),
  ],
  providers: [SignupService],
})
export class AppModule {}
```

## Documentation

- [/docs/application/mail](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/mail.mdx)
- [/docs/tutorials/emails-and-jobs](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/tutorials/emails-and-jobs.mdx)

## License

MIT
