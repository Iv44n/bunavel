// A reference gRPC microservice for the interop tests: node grpc-server.cjs <port> <proto file>
require('reflect-metadata');
const { Controller, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { GrpcMethod, GrpcStreamMethod, RpcException, Transport } = require('@nestjs/microservices');
// The grpc-js the reference transport loads (Metadata is checked with instanceof).
const { Metadata } = require('node:module').createRequire(require.resolve('@nestjs/microservices'))(
  '@grpc/grpc-js',
);
const { from, map, reduce } = require('rxjs');

const [, , port, protoPath] = process.argv;

class HeroController {
  findOne(data, metadata, call) {
    const out = new Metadata();

    out.set('x-served-by', 'heroes');
    call.sendMetadata(out);

    return { id: data.id, name: `hero-${data.id}` };
  }
  list(data) {
    return from(Array.from({ length: data.id }, (_, i) => ({ id: i, name: 'n' })));
  }
  sum(requests) {
    return requests.pipe(reduce((acc, r) => ({ id: acc.id + r.id, name: 'sum' }), { id: 0 }));
  }
  chat(requests) {
    return requests.pipe(map((r) => ({ id: r.id * 2, name: 'echo' })));
  }
  fail() {
    throw new RpcException({ code: 5, message: 'no such hero' });
  }
  crash() {
    throw new Error('secret');
  }
  failString() {
    throw new RpcException('plain');
  }
  unicode(hero) {
    return { id: hero.id, name: `${hero.name} ✓ 日本語 🚀` };
  }
  meta(data, metadata) {
    return { id: data.id, name: String(metadata.get('x-tenant')[0] ?? '') };
  }
}

// GrpcStreamMethod replaces the method on the descriptor: put it back on the prototype.
const d = (dec, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(HeroController.prototype, key);

  dec(HeroController.prototype, key, descriptor);
  Object.defineProperty(HeroController.prototype, key, descriptor);
};

for (const key of ['findOne', 'list', 'fail', 'crash', 'failString', 'unicode', 'meta'])
  d(GrpcMethod('HeroService'), key);

d(GrpcStreamMethod('HeroService', 'Sum'), 'sum');
d(GrpcStreamMethod('HeroService', 'Chat'), 'chat');
Controller()(HeroController);

class AppModule {}
Module({ controllers: [HeroController] })(AppModule);

(async () => {
  const app = await NestFactory.createMicroservice(AppModule, {
    transport: Transport.GRPC,
    options: { url: `127.0.0.1:${port}`, package: 'hero', protoPath },
    logger: false,
  });

  await app.listen();
  console.log('READY');
  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
})();
