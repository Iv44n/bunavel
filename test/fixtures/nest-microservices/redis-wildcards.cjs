// Redis wildcards with the reference implementation: node redis-wildcards.cjs <server|client> <url> <namespace>.
// The server subscribes its patterns as globs; the client prints what a wildcard server answers.
require('reflect-metadata');
const { Controller, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  ClientProxyFactory,
  Ctx,
  EventPattern,
  MessagePattern,
  Payload,
  Transport,
} = require('@nestjs/microservices');
const { firstValueFrom, lastValueFrom, from, timeout, toArray } = require('rxjs');

const [, , role, url, ns] = process.argv;
const P = (name) => `${ns}.${name}`;
const options = { host: new URL(url).hostname, port: Number(new URL(url).port) };

async function server() {
  class Wild {
    users(data, ctx) {
      return { data, channel: ctx.getChannel() };
    }
    admin() {
      return 'exact';
    }
    count(n) {
      return from(Array.from({ length: n }, (_, i) => i));
    }
    audit(data, ctx) {
      console.log('EVENT ' + JSON.stringify({ data, channel: ctx.getChannel() }));
    }
  }

  const d = (dec, key, args) => {
    dec(Wild.prototype, key, Object.getOwnPropertyDescriptor(Wild.prototype, key));

    if (args) {
      Payload()(Wild.prototype, key, 0);
      Ctx()(Wild.prototype, key, 1);
    }
  };

  d(MessagePattern(P('users.*')), 'users', true);
  d(MessagePattern(P('users.admin')), 'admin');
  d(MessagePattern(P('count.*')), 'count');
  d(EventPattern(P('audit.*')), 'audit', true);
  Controller()(Wild);
  class AppModule {}
  Module({ controllers: [Wild] })(AppModule);
  const app = await NestFactory.createMicroservice(AppModule, {
    transport: Transport.REDIS,
    options: { ...options, wildcards: true },
    logger: ['error'],
  });

  await app.listen();
  console.log('READY');
  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
}

async function client() {
  const c = ClientProxyFactory.create({ transport: Transport.REDIS, options });

  await c.connect();
  const out = {};

  const settle = async (name, fn) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof Error ? { message: e.message, name: e.name } : e };
    }
  };

  const ask = (pattern, data) => firstValueFrom(c.send(pattern, data).pipe(timeout(3000)));

  await settle('created', () => ask(P('users.created'), { id: 1 }));
  await settle('deep', () => ask(P('users.a.b'), 2));
  await settle('admin', () => ask(P('users.admin'), {}));
  await settle('count', () =>
    lastValueFrom(c.send(P('count.three'), 3).pipe(toArray(), timeout(3000))),
  );
  await firstValueFrom(c.emit(P('audit.login'), { who: 'ada' }));
  await new Promise((r) => setTimeout(r, 100));
  console.log('RESULT ' + JSON.stringify(out));
  await c.close();
  process.exit(0);
}

(role === 'server' ? server() : client()).catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});
