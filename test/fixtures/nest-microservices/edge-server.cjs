// A Nest TCP microservice for test/microservices-edge-interop.test.ts: node edge-server.cjs <port>
// The same handlers as that test's bunavel server, so hostile packets can be compared reply by reply.
require('reflect-metadata');
const { Controller, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { MessagePattern, Transport, RpcException } = require('@nestjs/microservices');
const { EMPTY, throwError, concat, of } = require('rxjs');

const port = Number(process.argv[2]);

class Edge {
  echo(d) {
    return d;
  }
  e3() {
    return 'e3';
  }
  unsorted() {
    return 'unsorted';
  }
  keyed(d) {
    return { keyed: d };
  }
  nested() {
    return 'nested';
  }
  uni() {
    return 'uni';
  }
  tNull() {
    throw null;
  }
  tNum() {
    throw 42;
  }
  tSym() {
    throw Symbol('s');
  }
  tCyclic() {
    const e = new Error('c');

    e.self = e;
    throw e;
  }
  rpcCyclic() {
    const o = { a: 1 };

    o.self = o;
    throw new RpcException(o);
  }
  rpcEmpty() {
    throw new RpcException('');
  }
  empty() {
    return EMPTY;
  }
  errFirst() {
    return throwError(() => new RpcException('first'));
  }
  errMid() {
    return concat(
      of(1, 2),
      throwError(() => new RpcException('mid')),
    );
  }
  undef() {
    return undefined;
  }
  bigint() {
    return 1n;
  }
}
const d = (dec, key) =>
  dec(Edge.prototype, key, Object.getOwnPropertyDescriptor(Edge.prototype, key));

d(MessagePattern('echo'), 'echo');
d(MessagePattern('1e3'), 'e3');
d(MessagePattern('{"q":1,"p":2}'), 'unsorted');
d(MessagePattern({ cmd: 'k', b: 1, a: 2 }), 'keyed');
d(MessagePattern({ z: { y: 1, x: [2, { b: 1, a: 0 }] }, a: 'n' }), 'nested');
d(MessagePattern({ é: 1, b: 2, Z: 3, a: 4, 日: 5 }), 'uni');

for (const key of ['tNull', 'tNum', 'tSym', 'tCyclic', 'rpcCyclic', 'rpcEmpty', 'empty'])
  d(MessagePattern(key), key);

for (const key of ['errFirst', 'errMid', 'undef', 'bigint']) d(MessagePattern(key), key);

Controller()(Edge);
class AppModule {}
Module({ controllers: [Edge] })(AppModule);

(async () => {
  const app = await NestFactory.createMicroservice(AppModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port },
    logger: false,
  });

  await app.listen();
  console.log('READY');
  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
})();
