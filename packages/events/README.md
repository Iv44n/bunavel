# @bunavel/events

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

In-process events for bunavel: `EventsModule`, `EventEmitter` and `@OnEvent`, with wildcards and typed payloads. Events live in memory; nothing is persisted or retried.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/events`.

## Example

```ts
import { Injectable, inject } from 'bunavel';
import { EventEmitter, OnEvent } from 'bunavel/events';

@Injectable()
export class CatsService {
  private readonly events = inject(EventEmitter);

  create(name: string) {
    const cat = { name };
    this.events.emit('cat.created', cat);
    return cat;
  }
}

@Injectable()
export class CatNotifications {
  @OnEvent('cat.created')
  welcome(cat: { name: string }) {
    // send a welcome message
  }
}
```

## Documentation

- [/docs/application/events](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/events.mdx)

## License

MIT
