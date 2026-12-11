// Run by the application-context tests in a child process:
// - `signal` waits for SIGTERM with shutdown hooks on;
// - `abort` fails to boot with abortOnError;
// - `abort-silent` does the same with `logger: false` (the error must still reach stderr);
// - `hang` fails to boot with a shutdown hook that never settles (exit 1 must still come).
import { Bunavel, Injectable, Module } from 'bunavel';

const mode = process.argv[2] ?? '';
const failing = mode.startsWith('abort') || mode === 'hang';

@Injectable()
class Worker {
  beforeApplicationShutdown(signal?: string) {
    console.log(`beforeApplicationShutdown:${signal}`);
  }
  onApplicationShutdown(signal?: string) {
    console.log(`onApplicationShutdown:${signal}`);

    if (mode === 'hang') return new Promise(() => {});
  }
  onApplicationBootstrap() {
    if (failing) throw new Error('boot failed');
  }
}

@Module({ providers: [Worker] })
class AppModule {}

const ctx = await Bunavel.createApplicationContext(AppModule, {
  abortOnError: failing,
  logger: mode === 'abort-silent' ? false : undefined,
});

if (failing) console.log('unreachable');

ctx.enableShutdownHooks();
console.log('ready');
// Keep the process alive until the signal.
setInterval(() => {}, 1000);
