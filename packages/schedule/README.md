# @bunavel/schedule

`@Cron`, `@Interval` and `@Timeout` for scheduled tasks, on Bun's native cron.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/schedule`. To install it on its own: `bun add @bunavel/schedule @bunavel/core`.

## Example

```ts
import { Injectable, Module } from 'bunavel';
import { Cron, ScheduleModule } from 'bunavel/schedule';

@Injectable()
export class CatsCleanupService {
  @Cron('0 3 * * *')
  async removeStaleCats() {
    // runs every day at 03:00
  }
}

@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [CatsCleanupService],
})
export class AppModule {}
```

## Documentation

- [/docs/application/task-scheduling](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/task-scheduling.mdx)

## License

MIT
