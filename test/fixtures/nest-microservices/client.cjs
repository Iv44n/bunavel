// A Nest client calling a bunavel server: node client.js <tcp|redis> <port|url>; prints JSON results.
require('reflect-metadata');
const { ClientProxyFactory, Transport } = require('@nestjs/microservices');
const { firstValueFrom, lastValueFrom, toArray, timeout } = require('rxjs');

const [, , kind, target] = process.argv;

(async () => {
  const client = ClientProxyFactory.create(
    kind === 'tcp'
      ? { transport: Transport.TCP, options: { host: '127.0.0.1', port: Number(target) } }
      : {
          transport: Transport.REDIS,
          options: { host: new URL(target).hostname, port: Number(new URL(target).port) },
        },
  );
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
