# @bunavel/logger

Structured logging for bunavel: `LoggerModule` and an injectable `Logger` with levels, child loggers and per-call context, JSON and pretty output through a buffered Bun `FileSink`, redaction, request ids and access logs. No dependencies.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/logger` and `bunavel/logger/testing`. To install it on its own: `bun add @bunavel/logger @bunavel/core`.

## Example

```ts
import { Injectable, Module } from 'bunavel';
import { InjectLogger, Logger, LoggerModule } from 'bunavel/logger';

@Injectable()
export class CatsService {
  @InjectLogger() private readonly log!: Logger; // context: 'CatsService'

  create(name: string) {
    this.log.info('creating cat', { name });
  }
}

@Module({
  imports: [LoggerModule.forRoot()],
  providers: [CatsService],
})
export class AppModule {}
```

## Documentation

- [/docs/application/logging](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/logging.mdx)
- [/docs/observability/overview](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/observability/overview.mdx)

## License

MIT
