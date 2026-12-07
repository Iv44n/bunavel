// A Nest client calling a bunavel server: node client.cjs <tcp|redis|nats|rmq> <port|url> [queue]; prints JSON results.
require('reflect-metadata');
const { ClientProxyFactory, NatsRecordBuilder } = require('@nestjs/microservices');
const transportOptions = require('./transport.cjs');
const { firstValueFrom, lastValueFrom, toArray, timeout } = require('rxjs');

const [, , kind, target, queue] = process.argv;

(async () => {
  const client = ClientProxyFactory.create(transportOptions(kind, target, queue));
  await client.connect();
  const out = {};
  const settle = async (name, fn) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof Error ? { message: e.message, name: e.name } : e };
    }
  };
  await settle('sum', () => firstValueFrom(client.send({ cmd: 'sum' }, [1, 2, 3, 4])));
  await settle('obj', () => firstValueFrom(client.send('obj', { a: [1, { b: null }] })));
  await settle('stream', () => lastValueFrom(client.send('stream', 4).pipe(toArray())));
  await settle('fail', () => firstValueFrom(client.send('fail', {})));
  await settle('failString', () => firstValueFrom(client.send('failString', {})));
  await settle('crash', () => firstValueFrom(client.send('crash', {})));
  await settle('unicode', () => firstValueFrom(client.send('unicode', 'héllo')));
  if (kind === 'nats') {
    const record = new NatsRecordBuilder({}).setHeaders({ 'x-version': '7' }).build();
    await settle('headers', () => firstValueFrom(client.send('headers', record)));
  }
  // Over Redis nobody answers a pattern no server subscribes to: bound the wait.
  await settle('missing', () => firstValueFrom(client.send('missing', {}).pipe(timeout(1500))));
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => firstValueFrom(client.send({ cmd: 'sum' }, [i, 1]))),
  );
  out.many = many.every((v, i) => v === i + 1);
  await firstValueFrom(client.emit('ev', { hello: 'world' }));
  await new Promise((r) => setTimeout(r, 100));
  console.log('RESULT ' + JSON.stringify(out));
  await client.close();
  process.exit(0);
})().catch((e) => {
  console.error('CLIENT FAILED', e);
  process.exit(1);
});
