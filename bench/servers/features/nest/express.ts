// Express middleware for the Nest feature server, as Nest's docs use them: compression, helmet,
// cookie-parser, csrf-csrf and express-session. The Node adapter runs the same Connect-style
// middleware (it gives requests and responses Express's cookie API).
import type { INestApplication } from '@nestjs/common';
import { SECRET, needs } from '../shared';
import { platform } from './controllers';

type Req = { signedCookies?: Record<string, string | false>; session?: Record<string, unknown> };
type Res = { cookie(name: string, value: string, options: Record<string, unknown>): void };
const cookieOptions = { signed: true, httpOnly: true, sameSite: 'lax', path: '/' };

export async function setupExpress(app: INestApplication) {
  if (needs('compress', 'all')) {
    const compression = (await import('compression')).default;

    app.use(compression());
  }

  if (needs('helmet', 'all')) {
    const helmet = (await import('helmet')).default;

    app.use(helmet());
  }

  if (needs('csrf')) {
    const cookieParser = (await import('cookie-parser')).default;
    const { doubleCsrf } = await import('csrf-csrf');
    const { doubleCsrfProtection, generateCsrfToken } = doubleCsrf({
      getSecret: () => SECRET,
      // No session in this scenario: tokens aren't bound to one, as in the other servers.
      getSessionIdentifier: () => '',
      cookieName: 'csrf',
      cookieOptions: { secure: false, sameSite: 'lax', path: '/' },
    });

    app.use(cookieParser());
    app.use(doubleCsrfProtection);
    platform.csrfToken = (req, res) => generateCsrfToken(req as never, res as never);
  }

  if (needs('signed')) {
    const cookieParser = (await import('cookie-parser')).default;

    app.use(cookieParser(SECRET));
    platform.readSigned = (req, name) => (req as Req).signedCookies?.[name] || null;
    platform.setSigned = (res, name, value) =>
      (res as unknown as Res).cookie(name, value, cookieOptions);
  }

  if (needs('session')) {
    const session = (await import('express-session')).default;

    app.use(session({ secret: SECRET, resave: false, saveUninitialized: false }));
    platform.sessionGet = (req, key) => (req as Req).session![key];

    platform.sessionSet = (req, key, value) => {
      (req as Req).session![key] = value;
    };
  }
}
