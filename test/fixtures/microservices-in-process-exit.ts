// Run by test/microservices-in-process.test.ts in a child process: an in-process server and
// client, left open on purpose, must not keep the process alive (no sockets, no timers).
import { Bunavel, Controller, Module } from 'bunavel';
import { createClient, MessagePattern, Transport } from 'bunavel/microservices';

@Controller()
class Math {
  @MessagePattern({ cmd: 'sum' })
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
}

@Module({ controllers: [Math] })
class AppModule {}

const app = await Bunavel.createMicroservice(AppModule, { transport: Transport.IN_PROCESS });

await app.listen();
const client = createClient({ transport: Transport.IN_PROCESS });

// A payload JSON can't hold rejects at once, and leaves no 30s timeout armed behind it.
await client.send('sum', 1n).then(
  () => console.log('UNEXPECTED'),
  () => {},
);
console.log(`REPLY ${await client.send({ cmd: 'sum' }, [1, 2])}`);
