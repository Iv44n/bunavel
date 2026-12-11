// A reference client calling a bunavel server: node client.cjs <tcp|redis|nats|rmq|kafka|mqtt> <port|url|brokers> [queue|namespace]; prints JSON results.
require('reflect-metadata');
const {
  ClientProxyFactory,
  MqttRecordBuilder,
  NatsRecordBuilder,
} = require('@nestjs/microservices');
const transportOptions = require('./transport.cjs');
const { firstValueFrom, lastValueFrom, toArray, timeout } = require('rxjs');

const [, , kind, target, queue] = process.argv;
// Kafka patterns are topics: namespaced per run, and `sum` a plain name (an object isn't a topic name).
// MQTT topics are namespaced per run too (one broker serves parallel runs).
const P = (name) =>
  kind === 'kafka' ? `${queue}.${name}` : kind === 'mqtt' ? `${queue}/${name}` : name;
const SUM = kind === 'kafka' ? P('sum') : { cmd: P('sum') };

(async () => {
  const client = ClientProxyFactory.create(transportOptions(kind, target, queue));

  if (kind === 'kafka')
    for (const name of [
      'sum',
      'obj',
      'stream',
      'fail',
      'failString',
      'crash',
      'unicode',
      'missing',
    ])
      client.subscribeToResponseOf(P(name));

  await client.connect();
  const out = {};

  const settle = async (name, fn) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof Error ? { message: e.message, name: e.name } : e };
    }
  };

  await settle('sum', () => firstValueFrom(client.send(SUM, [1, 2, 3, 4])));
  await settle('obj', () => firstValueFrom(client.send(P('obj'), { a: [1, { b: null }] })));
  await settle('stream', () => lastValueFrom(client.send(P('stream'), 4).pipe(toArray())));
  await settle('fail', () => firstValueFrom(client.send(P('fail'), {})));
  await settle('failString', () => firstValueFrom(client.send(P('failString'), {})));
  await settle('crash', () => firstValueFrom(client.send(P('crash'), {})));
  await settle('unicode', () => firstValueFrom(client.send(P('unicode'), 'héllo')));

  if (kind === 'nats') {
    const record = new NatsRecordBuilder({}).setHeaders({ 'x-version': '7' }).build();

    await settle('headers', () => firstValueFrom(client.send('headers', record)));
  }

  if (kind === 'mqtt') {
    const record = new MqttRecordBuilder({})
      .setQoS(1)
      .setProperties({ userProperties: { 'x-version': '7' } })
      .build();

    await settle('props', () => firstValueFrom(client.send(P('props'), record)));
  }

  // Over Redis and MQTT nobody answers a pattern no server subscribes to: bound the wait.
  await settle('missing', () => firstValueFrom(client.send(P('missing'), {}).pipe(timeout(1500))));
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => firstValueFrom(client.send(SUM, [i, 1]))),
  );

  // Over Kafka numbers arrive as text.
  out.many = many.every((v, i) => Number(v) === i + 1);
  await firstValueFrom(client.emit(P('ev'), { hello: 'world' }));
  await new Promise((r) => setTimeout(r, 100));
  console.log('RESULT ' + JSON.stringify(out));
  await client.close();
  process.exit(0);
})().catch((e) => {
  console.error('CLIENT FAILED', e);
  process.exit(1);
});
