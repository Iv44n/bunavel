import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

/** The `mail` namespace, written with defineConfig() options instead of registerAs(). */
export class MailConfig extends defineConfig(
  z.object({
    from: z.string().min(1),
    // Only "true" and "false": z.coerce.boolean() would read "false" as true.
    sandbox: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  }),
  {
    namespace: 'mail',
    select: (env) => ({ from: env.MAIL_FROM, sandbox: env.MAIL_SANDBOX }),
  },
) {}
