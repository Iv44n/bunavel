import { Bunavel, type Application } from 'bunavel';
import { AppModule } from './app.module';
import { hotState } from './common/hot-state';
import { VERSION } from './version';

// Under `bun --hot` this whole file runs again on every save, in the same process.
const boots = hotState('boots', () => ({ count: 0 }));
const current = hotState('app', () => ({ app: undefined as Application | undefined }));

boots.count++;

const app = await Bunavel.create(AppModule);

current.app = app;

// Signal handlers are registered once (another per reload would stack up). They close whichever
// app is current, so the latest reload's shutdown hooks run. Earlier reloads' apps are never
// closed: --hot replaces them without a shutdown, which is why TickerService cleans up by hand.
if (boots.count === 1) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await current.app?.close();
      process.exit(0);
    });
  }
}

// Same port each time (with PORT=0 too): Bun keeps the socket and swaps in the new handlers.
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`boot #${boots.count} (${VERSION}) on ${server.url}`);
