import type { Schematic } from '../interfaces/schematic.interface';
import { fileFor } from './schematic.utils';

export const decoratorSchematic: Schematic = {
  name: 'decorator',
  aliases: ['d'],
  description: 'A metadata decorator (SetMetadata), read by guards via ctx.route.metadata',
  run(ctx) {
    const { pascal, kebab } = ctx.names;
    const key = `${kebab.toUpperCase().replaceAll('-', '_')}_KEY`;

    ctx.tree.create(
      fileFor(ctx, 'decorator'),
      `import { SetMetadata } from 'bunavel';

export const ${key} = Symbol('${kebab}');

/** \`@${pascal}('a', 'b')\`; a guard reads it with \`ctx.route.metadata.get(${key})\`. */
export const ${pascal} = (...args: string[]) => SetMetadata(${key}, args);
`,
    );

    return {};
  },
};
