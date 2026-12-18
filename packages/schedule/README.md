# @bunavel/schedule

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`@Cron`, `@Interval` and `@Timeout` for scheduled tasks, on Bun's native cron, and `CronExpression` names for common schedules.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/schedule`.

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
