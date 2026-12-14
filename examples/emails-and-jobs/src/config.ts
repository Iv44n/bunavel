import { logTransport, resend, type MailTransport } from 'bunavel/mail';

type Env = Record<string, string | undefined>;

/** A value from the environment; the development default is used only outside production. */
function fromEnv(env: Env, name: string, devDefault: string): string {
  const value = env[name];

  if (value) return value;

  if (env.NODE_ENV === 'production') throw new Error(`${name} must be set in production`);

  return devDefault;
}

/** The app's settings, read once at startup. */
export function appConfig(env: Env = process.env) {
  const unsubscribeSecret = fromEnv(
    env,
    'UNSUBSCRIBE_SECRET',
    'dev-only-unsubscribe-secret-change-me-dev-only',
  );

  if (unsubscribeSecret.length < 32) throw new Error('UNSUBSCRIBE_SECRET needs 32+ characters');

  return {
    port: Number(env.PORT ?? 3000),
    appUrl: fromEnv(env, 'APP_URL', 'http://localhost:3000'),
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    // Prefix of every Redis key, so apps sharing a Redis stay apart.
    queuePrefix: env.QUEUE_PREFIX ?? 'emails-and-jobs',
    databasePath: env.DATABASE_PATH ?? 'app.sqlite',
    from: env.MAIL_FROM ?? 'Acme <hello@example.com>',
    unsubscribeSecret,
    // Proxies in front of the app, so rate limits count the client's IP, not the proxy's.
    trustProxy: Number(env.TRUST_PROXY ?? 0),
    // Unset outside production: mail is printed, not sent.
    resendApiKey: fromEnv(env, 'RESEND_API_KEY', ''),
  };
}

export type AppConfig = ReturnType<typeof appConfig>;

/** Resend when there is an API key, otherwise a transport that prints each message. */
export function mailTransport(config: AppConfig): MailTransport {
  return config.resendApiKey ? resend({ apiKey: config.resendApiKey }) : logTransport();
}
