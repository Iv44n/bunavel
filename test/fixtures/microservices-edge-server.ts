// Run by test/microservices-edge-lifecycle.test.ts in a child process: a TCP microservice on
// PORT (0 for any), with shutdown hooks, to kill -9 mid-request, restart on the same port, or
// send SIGTERM twice while a handler is in flight. Prints `READY <port>`, and `STARTED` when
// the slow handler begins.
import { Bunavel, Controller, Module } from 'bunavel';
import { MessagePattern, Transport } from 'bunavel/microservices';

@Controller()
class Handlers {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern('slow')
  async slow(ms: number) {
    console.log('STARTED');
    await Bun.sleep(ms);

    return `slept ${ms}`;
  }
}
@Module({ controllers: [Handlers] })
class AppModule {}

const app = await Bunavel.createMicroservice(AppModule, {
  transport: Transport.TCP,
  options: { host: '127.0.0.1', port: Number(process.env.PORT ?? 0) },
});

app.enableShutdownHooks();
await app.listen();
console.log(`READY ${app.port}`);
