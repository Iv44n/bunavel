// Run by test/lifecycle.test.ts in a child process: with enableShutdownHooks(), a second
// SIGINT during a slow onApplicationShutdown must wait for the same shutdown, not kill it.
import { Bunavel, Injectable, Module } from 'bunavel';

@Injectable()
class Slow {
  async onApplicationShutdown(signal?: string) {
    // HANG=1: a hook that never returns, for the forced-exit test.
    await (process.env.HANG ? new Promise(() => {}) : Bun.sleep(600));
    console.log(`SHUTDOWN DONE ${signal}`);
  }
}

@Module({ providers: [Slow] })
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();
app.enableShutdownHooks();
console.log('READY');
setInterval(() => {}, 1000);
