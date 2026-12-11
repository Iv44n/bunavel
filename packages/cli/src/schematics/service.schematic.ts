import type { Schematic } from '../interfaces/schematic.interface';
import { providerSpec, register, writeWithSpec } from './schematic.utils';

export const serviceSchematic: Schematic = {
  name: 'service',
  aliases: ['s', 'provider', 'pr'],
  description: 'An @Injectable() provider, added to the nearest module',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Service`;
    const path = writeWithSpec(
      ctx,
      'service',
      `import { Injectable } from 'bunavel';

@Injectable()
export class ${className} {}
`,
      providerSpec(className, `${kebab}.service`),
    );

    return { register: [register(className, path, 'providers')] };
  },
};
