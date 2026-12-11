// Fastify plugins for the Nest feature server, as Nest's docs use them: @fastify/compress,
// @fastify/helmet, @fastify/cookie, @fastify/csrf-protection, @fastify/session, @fastify/multipart.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SECRET, needs } from '../shared';
import { platform } from './controllers';

type Reply = {
  setCookie(name: string, value: string, options: Record<string, unknown>): void;
  generateCsrf(): string;
};
type Request = {
  method: string;
  cookies: Record<string, string | undefined>;
  unsignCookie(value: string): { valid: boolean; value: string | null };
  session: { get(key: string): unknown; set(key: string, value: unknown): void };
};
const cookieOptions = { signed: true, httpOnly: true, sameSite: 'lax', path: '/' };

export async function setupFastify(app: NestFastifyApplication) {
  // Nest's typings pin plugin types to its own Fastify copy; the plugins are the same at runtime.
  const register = (plugin: unknown, options?: object) =>
    app.register(plugin as never, options as never);

  if (needs('compress', 'all')) await register((await import('@fastify/compress')).default);

  if (needs('helmet', 'all')) await register((await import('@fastify/helmet')).default);

  if (needs('csrf', 'signed', 'session')) {
    await register(
      (await import('@fastify/cookie')).default,
      needs('signed') ? { secret: SECRET } : {},
    );
  }

  if (needs('csrf')) {
    await register((await import('@fastify/csrf-protection')).default, {
      cookieOpts: { path: '/', sameSite: 'lax', httpOnly: true },
    });
    const fastify = app.getHttpAdapter().getInstance() as unknown as {
      addHook(name: string, hook: (req: Request, reply: Reply, done: () => void) => void): void;
      csrfProtection(req: Request, reply: Reply, done: () => void): void;
    };

    // The plugin's documented hook, on unsafe methods only.
    fastify.addHook('onRequest', (req, reply, done) =>
      req.method === 'POST' ? fastify.csrfProtection(req, reply, done) : done(),
    );
    platform.csrfToken = (_req, res) => (res as unknown as Reply).generateCsrf();
  }

  if (needs('signed')) {
    platform.readSigned = (req, name) => {
      const raw = (req as unknown as Request).cookies[name];
      const r = raw === undefined ? undefined : (req as unknown as Request).unsignCookie(raw);

      return r?.valid ? r.value : null;
    };

    platform.setSigned = (res, name, value) =>
      (res as unknown as Reply).setCookie(name, value, cookieOptions);
  }

  if (needs('session')) {
    await register((await import('@fastify/session')).default, {
      secret: SECRET,
      cookie: { secure: false },
      saveUninitialized: false,
    });
    platform.sessionGet = (req, key) => (req as unknown as Request).session.get(key);
    platform.sessionSet = (req, key, value) => (req as unknown as Request).session.set(key, value);
  }

  if (needs('upload')) await register((await import('@fastify/multipart')).default);
}
