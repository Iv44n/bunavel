// Started with `bunavel start` by test/cli-signals.test.ts: Ctrl-C must let this slow
// onApplicationShutdown finish, in a terminal and without one.
import { Bunavel, Injectable, Module } from 'bunavel';

@Injectable()
class Slow {
  async onApplicationShutdown(signal?: string) {
    await Bun.sleep(1200);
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
