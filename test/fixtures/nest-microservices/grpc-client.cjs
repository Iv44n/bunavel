// A reference gRPC client calling a bunavel server: node grpc-client.cjs <port> <proto file>; prints JSON results.
require('reflect-metadata');
const { ClientProxyFactory, Transport } = require('@nestjs/microservices');
// The grpc-js the reference transport loads (Metadata is checked with instanceof).
const { Metadata } = require('node:module').createRequire(require.resolve('@nestjs/microservices'))(
  '@grpc/grpc-js',
);
const { firstValueFrom, lastValueFrom, toArray, from } = require('rxjs');

const [, , port, protoPath] = process.argv;

(async () => {
  const client = ClientProxyFactory.create({
    transport: Transport.GRPC,
    options: { url: `127.0.0.1:${port}`, package: 'hero', protoPath },
  });
  const heroes = client.getService('HeroService');
  const out = {};

  const settle = async (name, fn) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: { code: e.code, message: e.details } };
    }
  };

  await settle('findOne', () => firstValueFrom(heroes.findOne({ id: 7 })));
  await settle('list', async () =>
    (await lastValueFrom(heroes.list({ id: 3 }).pipe(toArray()))).map((h) => h.id),
  );
  await settle('sum', () => firstValueFrom(heroes.sum(from([{ id: 1 }, { id: 2 }, { id: 3 }]))));
  await settle('chat', async () =>
    (await lastValueFrom(heroes.chat(from([{ id: 1 }, { id: 5 }])).pipe(toArray()))).map(
      (h) => h.id,
    ),
  );
  await settle('fail', () => firstValueFrom(heroes.fail({ id: 1 })));
  await settle('failString', () => firstValueFrom(heroes.failString({ id: 1 })));
  await settle('crash', () => firstValueFrom(heroes.crash({ id: 1 })));
  await settle('unicode', () => firstValueFrom(heroes.unicode({ id: 1, name: 'héllo' })));
  const md = new Metadata();

  md.set('x-tenant', 'acme');
  await settle('meta', () => firstValueFrom(heroes.meta({ id: 2 }, md)));
  await settle('missing', () => firstValueFrom(heroes.missing({ id: 1 })));
  // Response metadata, through grpc-js' own client.
  const raw = client.getClientByServiceName('HeroService');

  out.headers = await new Promise((resolve) => {
    const call = raw.FindOne({ id: 1 }, () => {});

    call.on('metadata', (m) => resolve(m.get('x-served-by')));
  });
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => firstValueFrom(heroes.findOne({ id: i }))),
  );

  out.many = many.every((h, i) => h.id === i);
  console.log('RESULT ' + JSON.stringify(out));
  client.close();
  process.exit(0);
})().catch((e) => {
  console.error('CLIENT FAILED', e);
  process.exit(1);
});
