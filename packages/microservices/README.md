# @bunavel/microservices

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Message and event handlers (`@MessagePattern`, `@EventPattern`), `ClientProxy` and `ClientsModule` over TCP, Redis, NATS, RabbitMQ, Kafka, MQTT and gRPC, plus an in-process transport. TCP and in-process work out of the box; every other transport has its own entry.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/microservices`; the Redis, NATS, RabbitMQ, Kafka, MQTT and gRPC transports live in `bunavel/microservices/redis`, `/nats`, `/rmq`, `/kafka`, `/mqtt` and `/grpc` (or `/all`), each needing its own peer (for example `bun add @nats-io/transport-node` for NATS).

## Example

```ts
import { Bunavel, Controller, Module } from 'bunavel';
import { EventPattern, MessagePattern, Transport } from 'bunavel/microservices';

@Controller()
export class CatsController {
  private readonly cats: string[] = [];

  @MessagePattern({ cmd: 'cats.count' })
  count() {
    return this.cats.length;
  }

  @EventPattern('cat.adopted')
  async onAdopted(name: string) {
    this.cats.push(name);
  }
}

@Module({ controllers: [CatsController] })
export class CatsModule {}

const app = await Bunavel.createMicroservice(CatsModule, {
  transport: Transport.TCP,
  options: { host: '0.0.0.0', port: 3001 },
});
await app.listen();
```

## Documentation

- [/docs/microservices/overview](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/microservices/overview.mdx)
- [/docs/microservices/tcp](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/microservices/tcp.mdx)

## License

MIT
