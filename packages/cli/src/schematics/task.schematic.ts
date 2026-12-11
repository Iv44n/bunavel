import type { Schematic } from '../interfaces/schematic.interface';
import { providerSpec, register, writeWithSpec } from './schematic.utils';

export const taskSchematic: Schematic = {
  name: 'task',
  aliases: ['cron', 'scheduled'],
  description: 'A @Cron scheduled task on Bun.cron (bunavel/schedule)',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Task`;
    const path = writeWithSpec(
      ctx,
      'task',
      `import { Injectable } from 'bunavel';
import { Cron } from 'bunavel/schedule';

@Injectable()
export class ${className} {
  /** Every hour, in every instance. Add @OnOneInstance() (bunavel/locks) to run it once per tick. */
  @Cron('0 * * * *')
  run() {
    console.log('${kebab} ran at', new Date().toISOString());
  }
}
`,
      providerSpec(className, `${kebab}.task`),
    );

    return {
      register: [register(className, path, 'providers')],
      notes: [
        `Scheduled tasks need ScheduleModule.forRoot() (from 'bunavel/schedule') imported once.`,
      ],
    };
  },
};
