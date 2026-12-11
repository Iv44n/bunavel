// Run by test/inngest-connect.test.ts in a child process: once app.close() returns, the
// process must exit by itself, whether Inngest Connect was still retrying an unreachable
// gateway or had failed for good, in both of the SDK's thread modes. With
// CONNECT_EXIT_FAIL_ON_ERROR=1, bootstrap is still waiting for the connection when the app
// closes (by app.close(), or by SIGTERM with CONNECT_EXIT_SIGTERM=1).
import { Bunavel, Module } from 'bunavel';
import { InngestFunction, InngestModule, InngestRegistry, eventType } from 'bunavel/inngest';
import { serveLocal } from './listen';

const fatal = process.env.CONNECT_EXIT_FATAL === '1';
const api = serveLocal({
  fetch(req) {
    if (new URL(req.url).pathname === '/v0/connect/start')
      return fatal
        ? new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff]))
        : new Response('unavailable', { status: 503 });

    return Response.json({});
  },
});

const ping = eventType('exit/ping');

class Jobs {
  @InngestFunction({ id: 'job', triggers: [ping] })
  run() {
    return 'ok';
  }
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };

@Module({
  imports: [
    InngestModule.forRoot({
      id: 'connect-exit',
      isDev: true,
      baseUrl: api.url.href,
      logger: silent,
      mode: 'connect',
      connect: {
        isolateExecution: process.env.CONNECT_EXIT_ISOLATE === '1',
        failOnError: process.env.CONNECT_EXIT_FAIL_ON_ERROR === '1',
      },
    }),
  ],
  providers: [Jobs],
})
class App {}

const app = await Bunavel.create(App);

if (process.env.CONNECT_EXIT_FAIL_ON_ERROR === '1') {
  // init() waits for a connection that never comes.
  const init = app.init().then(
    () => console.log('init resolved'),
    (error: Error) => console.log(`init rejected: ${error.message}`),
  );

  await Bun.sleep(Number(process.env.CONNECT_EXIT_WAIT ?? 300));

  if (process.env.CONNECT_EXIT_SIGTERM === '1') {
    app.enableShutdownHooks(); // exits the process once closed
    api.unref();
    process.kill(process.pid, 'SIGTERM');
    await init;
  } else {
    await app.close();
    await init;
    await api.stop(true);
    console.log(`closed ${app.get(InngestRegistry).connectionState}`);
  }
} else {
  await app.init();
  await Bun.sleep(Number(process.env.CONNECT_EXIT_WAIT ?? 300));
  const state = app.get(InngestRegistry).connectionState;

  await app.close();
  await api.stop(true);
  console.log(`closed ${state}`);
}
