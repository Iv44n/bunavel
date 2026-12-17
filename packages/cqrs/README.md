# @bunavel/cqrs

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Commands, queries and events for bunavel: `CqrsModule`, `CommandBus`, `QueryBus` and `EventBus`, handlers that are ordinary providers, sagas on async iterables, `AggregateRoot` and typed results. In-process, no dependencies.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/cqrs`.

## Example

```ts
import { NotFoundException, inject } from 'bunavel';
import { Command, CommandHandler, type ICommandHandler } from 'bunavel/cqrs';
import { CatsRepository, type Cat } from '../cats.repository';

export class AdoptCat extends Command<Cat> {
  constructor(
    readonly catId: number,
    readonly owner: string,
  ) {
    super();
  }
}

@CommandHandler(AdoptCat)
export class AdoptCatHandler implements ICommandHandler<AdoptCat> {
  private readonly repository = inject(CatsRepository);

  async execute({ catId, owner }: AdoptCat) {
    const cat = this.repository.findOne(catId);
    if (!cat) throw new NotFoundException(`Cat ${catId} not found`);

    cat.owner = owner;
    await this.repository.save(cat);
    return cat;
  }
}
```

## Documentation

- [/docs/recipes/cqrs](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/recipes/cqrs.mdx)
- [/docs/recipes/cqrs-aggregates-and-sagas](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/recipes/cqrs-aggregates-and-sagas.mdx)

## License

MIT
