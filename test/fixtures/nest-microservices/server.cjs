// A reference microservice for interop tests: node server.cjs <tcp|redis|nats|rmq|kafka|mqtt> <port|url|brokers> [queue|namespace]
require('reflect-metadata');
const { Controller, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  MessagePattern,
  EventPattern,
  RpcException,
  Payload,
  Ctx,
} = require('@nestjs/microservices');
const transportOptions = require('./transport.cjs');
const { from, delay, concatMap, of } = require('rxjs');

const [, , kind, target, queue] = process.argv;
// Kafka patterns are topics: namespaced per run, and `sum` a plain name (an object isn't a topic name).
// MQTT topics are namespaced per run too (one broker serves parallel runs).
const P = (name) =>
  kind === 'kafka' ? `${queue}.${name}` : kind === 'mqtt' ? `${queue}/${name}` : name;
const SUM = kind === 'kafka' ? P('sum') : { cmd: P('sum') };

class MathController {
  sum(data) {
    return data.reduce((a, b) => a + Number(b), 0);
  }
  obj(data) {
    return { echoed: data };
  }
  stream(n) {
    return from(Array.from({ length: n }, (_, i) => i)).pipe(
      concatMap((x) => of(x).pipe(delay(1))),
    );
  }
  fail() {
    throw new RpcException({ code: 42, message: 'nope' });
  }
  failString() {
    throw new RpcException('plain');
  }
  crash() {
    throw new Error('secret');
  }
  unicode(s) {
    return s + ' ✓ 日本語 🚀';
  }
  headers(data, ctx) {
    return ctx.getHeaders()?.get('x-version') ?? null;
  }
  props(data, ctx) {
    const packet = ctx.getPacket();

    return { version: packet.properties?.userProperties?.['x-version'] ?? null, qos: packet.qos };
  }
  ev(data) {
    console.log('EVENT ' + JSON.stringify(data));
  }
  // The trace context as this server sees it: Kafka record headers, the packet's `headers`
  // field where the context exposes the raw message (RabbitMQ, MQTT); null when absent,
  // 'n/a' where the context gives handlers no way to read it (TCP, Redis, NATS bodies).
  trace(data, ctx) {
    if (kind === 'kafka') {
      const h = ctx.getMessage().headers?.traceparent;

      return h === undefined ? null : String(h);
    }

    const raw =
      kind === 'rmq' ? ctx.getMessage().content : kind === 'mqtt' ? ctx.getPacket().payload : null;

    if (raw === null) return 'n/a';

    return JSON.parse(raw.toString()).headers?.traceparent ?? null;
  }
}
const d = (dec, key) =>
  dec(
    MathController.prototype,
    key,
    Object.getOwnPropertyDescriptor(MathController.prototype, key),
  );

d(MessagePattern(SUM), 'sum');
d(MessagePattern(P('obj')), 'obj');
d(MessagePattern(P('stream')), 'stream');
d(MessagePattern(P('fail')), 'fail');
d(MessagePattern(P('failString')), 'failString');
d(MessagePattern(P('crash')), 'crash');
d(MessagePattern(P('unicode')), 'unicode');
d(MessagePattern(P('headers')), 'headers');
// Without parameter decorators Nest passes the payload only.
Payload()(MathController.prototype, 'headers', 0);
Ctx()(MathController.prototype, 'headers', 1);
d(MessagePattern(P('props')), 'props');
Payload()(MathController.prototype, 'props', 0);
Ctx()(MathController.prototype, 'props', 1);
d(MessagePattern(P('trace')), 'trace');
Payload()(MathController.prototype, 'trace', 0);
Ctx()(MathController.prototype, 'trace', 1);
d(EventPattern(P('ev')), 'ev');
Controller()(MathController);

class AppModule {}
Module({ controllers: [MathController] })(AppModule);

(async () => {
  const options = transportOptions(kind, target, queue);
  const app = await NestFactory.createMicroservice(AppModule, { ...options, logger: ['error'] });

  await app.listen();
  console.log('READY');
  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
})();
