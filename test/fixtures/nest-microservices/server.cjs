// A Nest microservice for interop tests: node server.js <tcp|redis> <port|url>
require('reflect-metadata');
const { Controller, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { MessagePattern, EventPattern, Transport, RpcException } = require('@nestjs/microservices');
const { from, delay, concatMap, of } = require('rxjs');

const [, , kind, target] = process.argv;

class MathController {
  sum(data) {
    return data.reduce((a, b) => a + b, 0);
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
  ev(data) {
    console.log('EVENT ' + JSON.stringify(data));
  }
}
const d = (dec, key) =>
  dec(
    MathController.prototype,
    key,
    Object.getOwnPropertyDescriptor(MathController.prototype, key),
  );
d(MessagePattern({ cmd: 'sum' }), 'sum');
d(MessagePattern('obj'), 'obj');
d(MessagePattern('stream'), 'stream');
d(MessagePattern('fail'), 'fail');
d(MessagePattern('failString'), 'failString');
d(MessagePattern('crash'), 'crash');
d(MessagePattern('unicode'), 'unicode');
d(EventPattern('ev'), 'ev');
Controller()(MathController);

class AppModule {}
Module({ controllers: [MathController] })(AppModule);

(async () => {
  const options =
    kind === 'tcp'
      ? { transport: Transport.TCP, options: { host: '127.0.0.1', port: Number(target) } }
      : {
          transport: Transport.REDIS,
          options: { host: new URL(target).hostname, port: Number(new URL(target).port) },
        };
  const app = await NestFactory.createMicroservice(AppModule, { ...options, logger: ['error'] });
  await app.listen();
  console.log('READY');
  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
})();
