import type { Schematic } from '../interfaces/schematic.interface';
import { fileFor, register } from './schematic.utils';

export const moduleSchematic: Schematic = {
  name: 'module',
  aliases: ['mo'],
  description: 'A module, imported by the nearest parent module',
  run(ctx) {
    const className = `${ctx.names.pascal}Module`;
    const path = fileFor(ctx, 'module');

    ctx.tree.create(
      path,
      `import { Module } from 'bunavel';

@Module({})
export class ${className} {}
`,
    );

    return { register: [register(className, path, 'imports')] };
  },
};
