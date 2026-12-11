// Run by test/microservices-edge-timeouts.test.ts in a child process, once per transport
// (argv[2]): every way a request can end (a reply, a timeout, an abort, a broken stream, a
// serialization failure) must leave no timer or socket behind, so the process exits as soon
// as the app and client are closed, not when a 30s request timeout would have fired.
import { Bunavel, Controller, Module } from 'bunavel';
import { createClient, MessagePattern, Transport } from 'bunavel/microservices';
import 'bunavel/microservices/redis';

const transport = process.argv[2] as 'TCP' | 'REDIS' | 'IN_PROCESS';
const url = process.env.TEST_REDIS_URL;
const ns = `exit${crypto.randomUUID().slice(0, 8)}`;

@Controller()
class Handlers {
  @MessagePattern(`${ns}.echo`)
  echo(data: unknown) {
    return data;
  }
  @MessagePattern(`${ns}.hang`)
  hang() {
    // No timer of its own: only a leak of ours could keep the process up.
    return new Promise(() => {});
  }
  @MessagePattern(`${ns}.stream`)
  async *stream() {
    for (let i = 0; i < 1000; i++) yield i;
  }
}
@Module({ controllers: [Handlers] })
class AppModule {}

const server =
  transport === 'TCP'
    ? { transport: Transport.TCP, options: { host: '127.0.0.1', port: 0 } }
    : transport === 'REDIS'
      ? { transport: Transport.REDIS, options: { url } }
      : { transport: Transport.IN_PROCESS, options: { name: ns } };
const app = await Bunavel.createMicroservice(AppModule, { ...server, drainTimeout: 50 });

app.logger = { error() {}, warn() {} };
await app.listen();
const client = createClient(
  transport === 'TCP'
    ? { transport: Transport.TCP, options: { host: '127.0.0.1', port: app.port } }
    : transport === 'REDIS'
      ? { transport: Transport.REDIS, options: { url } }
      : { transport: Transport.IN_PROCESS, options: { name: ns } },
);
const settle = (p: PromiseLike<unknown>) =>
  Promise.resolve(p).then(
    () => 'ok',
    (e: Error) => e.name,
  );
const results = [
  await settle(client.send(`${ns}.echo`, 1)), // default 30s timeout, cleared by the reply
  await settle(client.send(`${ns}.hang`, 1, { timeout: 20 })),
  await settle(client.send(`${ns}.hang`, 1, { signal: AbortSignal.timeout(20) })),
  await settle(client.send(`${ns}.echo`, 1, { signal: AbortSignal.abort() })),
  await settle(client.send(`${ns}.echo`, 1n)),
];

for await (const n of client.send<number>(`${ns}.stream`, null)) if (n === 3) break;

// One left in flight, with the default 30s timeout: close() must fail it and clear its timer.
const pending = settle(client.send(`${ns}.hang`, 1).toPromise());

await client.close();
results.push(await pending);
await app.close();
console.log(`DONE ${JSON.stringify(results)}`);
