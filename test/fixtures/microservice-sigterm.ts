// Run by test/microservices-app.test.ts in a child process: SIGTERM with enableShutdownHooks()
// drains a handler in flight (its reply still goes out) before the process exits.
import { Bunavel, Controller, Module } from 'bunavel';
import { MessagePattern, Transport } from 'bunavel/microservices';

@Controller()
class Slow {
  @MessagePattern('slow')
  async slow(ms: number) {
    await Bun.sleep(ms);

    return `slept ${ms}`;
  }
}

@Module({ controllers: [Slow] })
class AppModule {}

const app = await Bunavel.createMicroservice(AppModule, {
  transport: Transport.TCP,
  options: { host: '127.0.0.1', port: 0 },
  drainTimeout: Number(process.env.DRAIN_TIMEOUT ?? 10_000),
});

app.enableShutdownHooks();
await app.listen();
console.log(`READY ${app.port}`);
