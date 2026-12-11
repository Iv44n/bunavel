import type { Schematic } from '../interfaces/schematic.interface';
import { providerSpec, register, writeWithSpec } from './schematic.utils';

export const listenerSchematic: Schematic = {
  name: 'listener',
  aliases: ['event', 'li'],
  description: 'An @OnEvent listener for in-process events (bunavel/events)',
  run(ctx) {
    const { kebab, pascal, dotted } = ctx.names;
    const className = `${pascal}Listener`;
    const path = writeWithSpec(
      ctx,
      'listener',
      `import { Injectable } from 'bunavel';
import { OnEvent } from 'bunavel/events';

@Injectable()
export class ${className} {
  /** Type the payload app-wide with \`declare module 'bunavel' { interface Register { events: {...} } }\`. */
  @OnEvent('${dotted}')
  handle(payload: unknown) {
    console.log('${dotted}', payload);
  }
}
`,
      providerSpec(className, `${kebab}.listener`),
    );

    return {
      register: [register(className, path, 'providers')],
      notes: [
        `Events need EventsModule.forRoot() (from 'bunavel/events') imported once, in the root module.`,
      ],
    };
  },
};
