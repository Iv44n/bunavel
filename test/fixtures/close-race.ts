/**
 * close() at 0, 1, 3 and 10 ms into listen(), over the transport named in argv[2] (with the
 * TEST_* URLs of microservices-edge): prints one JSON line per delay saying whether anything
 * still answered afterwards. The test checks the process then exits by itself.
 */
import { Bunavel, Controller, Module } from 'bunavel';
import { createClient, MessagePattern } from 'bunavel/microservices';
import { clientOptions, freePort, newTarget, p, type TransportName } from './microservices-edge';

const name = process.argv[2] as TransportName;

@Controller()
class Ping {
  @MessagePattern(p('race.ping'))
  ping() {
    return 'pong';
  }
}
@Module({ controllers: [Ping] })
class PingModule {}

for (const delay of [0, 1, 3, 10]) {
  const target = { ...newTarget(), port: freePort() };
  const options = clientOptions(name, target) as Parameters<typeof createClient>[0];
  const app = await Bunavel.createMicroservice(
    PingModule,
    options as Parameters<typeof Bunavel.createMicroservice>[1],
  );

  app.logger = { error() {}, warn() {} };
  const listening = app.listen().then(
    () => 'resolved',
    (error: Error) => `rejected: ${error.message}`,
  );

  if (delay) await Bun.sleep(delay);
  else await Promise.resolve();

  await app.close();
  const listen = await listening;
  const client = createClient({ ...options, timeout: 700 } as Parameters<typeof createClient>[0]);
  const answered = await client
    .send(p('race.ping'), {})
    .toPromise()
    .then(
      () => true,
      () => false,
    );

  await client.close();
  console.log(JSON.stringify({ delay, listen, answered }));
}
