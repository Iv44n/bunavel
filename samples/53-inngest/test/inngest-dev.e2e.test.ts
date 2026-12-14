import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { InngestModule } from 'bunavel/inngest';
import { Test } from 'bunavel/testing';
import { AppInngestModule, AppModule } from '../src/app.module';
import { MailerService, type SentMail } from '../src/mail/mailer.service';
import { events } from '../src/onboarding/onboarding.events';

// The whole loop against a real Inngest dev server, e.g.
//   docker run --rm -p 8288:8288 inngest/inngest inngest dev --no-discovery
//   TEST_INNGEST_DEV_URL=http://localhost:8288 TEST_INNGEST_APP_HOST=host.docker.internal bun test
// TEST_INNGEST_APP_HOST is the host the dev server reaches this app on (default localhost).
const DEV_URL = process.env.TEST_INNGEST_DEV_URL;

if (!DEV_URL) console.warn('Skipping the Inngest dev server test: TEST_INNGEST_DEV_URL is not set');

async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 20_000;

  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);

    await Bun.sleep(100);
  }
}

describe.skipIf(!DEV_URL)('onboarding through an Inngest dev server', () => {
  const mailer = new MailerService();
  let app: Application;
  let base: URL;

  beforeAll(async () => {
    // A free port first: the dev server needs the app's URL when the app syncs.
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port;

    await probe.stop(true);

    const host = process.env.TEST_INNGEST_APP_HOST ?? 'localhost';

    app = await Test.createTestingModule(AppModule)
      .overrideModule(AppInngestModule)
      .useModule(
        InngestModule.forRoot({
          id: 'sample-53-inngest-test',
          events,
          isDev: true,
          baseUrl: DEV_URL,
          serve: { serveOrigin: `http://${host}:${port}` },
        }),
      )
      .overrideProvider(MailerService)
      .useValue(mailer)
      .compile();

    const server = await app.listen({ port, reusePort: false });

    base = server.url;
    // PUT asks the SDK to register its functions with the dev server.
    expect((await fetch(new URL('/api/inngest', base), { method: 'PUT' })).status).toBe(200);
  });

  afterAll(() => app?.close());

  test('a sign-up is welcomed, and activating sends the tips', async () => {
    // A per-run address: runs left waiting on the dev server by earlier test runs can't match it.
    const email = `ada+${process.pid}@example.com`;
    const res = await fetch(new URL('/users', base), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const user = (await res.json()) as { id: string };
    const got = (template: SentMail['template']) =>
      mailer.sent.some((m) => m.to === email && m.template === template);

    await until(() => got('welcome'), 'the welcome mail');
    // Give the dev server a moment to register the wait, then resume it.
    await Bun.sleep(500);
    await fetch(new URL(`/users/${user.id}/activate`, base), { method: 'POST' });
    await until(() => got('tips'), 'the tips mail');

    expect(mailer.sent).toContainEqual({ to: email, template: 'welcome' });
    expect(mailer.sent).toContainEqual({ to: email, template: 'tips' });
    expect(mailer.sent).not.toContainEqual({ to: email, template: 'nudge' });
  }, 60_000);
});
