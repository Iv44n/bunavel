import type { Application } from 'bunavel';

export interface SecurityConfig {
  /**
   * The single-page app that calls the API with its session cookie. It must be on the same site
   * (app.example.com calling api.example.com): browsers don't send SameSite=Lax cookies on
   * cross-site requests.
   */
  spaOrigin: string;
  /**
   * Signs CSRF tokens: the same on every instance, at least 16 characters. Left undefined, the
   * framework uses a random per-process secret in development and refuses to boot in production.
   */
  csrfSecret: string | undefined;
}

export const securityConfig = (): SecurityConfig => ({
  spaOrigin: process.env.SPA_ORIGIN ?? 'http://localhost:5173',
  csrfSecret: process.env.CSRF_SECRET,
});

/**
 * The three protections, app-wide. Each one's headers also reach responses another one refused
 * (a CSRF 403 carries CORS and security headers), whatever the order; CORS comes first so that
 * preflights are answered before anything else runs.
 */
export function configureSecurity(app: Application, config = securityConfig()): Application {
  app.enableCors({
    origin: [config.spaOrigin],
    credentials: true, // the SPA sends its session cookie
    maxAge: 600,
  });

  app.useSecurityHeaders({
    strictTransportSecurity: { maxAge: 63072000, includeSubDomains: true },
    xFrameOptions: 'DENY',
  });

  app.useCsrf({
    // The origin check, plus a signed double-submit token for older browsers.
    token: true,
    secret: config.csrfSecret,
    trustedOrigins: [config.spaOrigin],
  });

  return app;
}
