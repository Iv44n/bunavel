# @bunavel/core

The dependency-injection container for bunavel: modules, providers, `inject()`, injection scopes, metadata and `DiscoveryService`. No dependencies.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it from its root import. To install it on its own: `bun add @bunavel/core`.

## Example

```ts
import { Injectable, Module, inject } from 'bunavel';

@Injectable()
export class CatsService {
  findAll() {
    return ['Tom'];
  }
}

@Injectable()
export class CatsReport {
  private readonly cats = inject(CatsService);

  summary() {
    return this.cats.findAll().join(', ');
  }
}

@Module({ providers: [CatsService, CatsReport] })
export class CatsModule {}
```

## Documentation

- [/docs/overview/providers](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/overview/providers.mdx)
- [/docs/overview/modules](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/overview/modules.mdx)
- [/docs/fundamentals/custom-providers](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/fundamentals/custom-providers.mdx)

## License

MIT
