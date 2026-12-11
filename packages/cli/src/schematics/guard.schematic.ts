import type { Schematic } from '../interfaces/schematic.interface';
import { definedSpec, writeWithSpec } from './schematic.utils';

export const guardSchematic: Schematic = {
  name: 'guard',
  aliases: ['gu'],
  description: 'A CanActivate guard, for @UseGuards() or app.useGlobalGuards()',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Guard`;

    writeWithSpec(
      ctx,
      'guard',
      `import type { CanActivate, Context } from 'bunavel';

export class ${className} implements CanActivate {
  canActivate(ctx: Context): boolean | Promise<boolean> {
    // Return false (403) or throw an HttpException (e.g. UnauthorizedException) to refuse.
    return ctx.req.method !== 'TRACE';
  }
}
`,
      definedSpec(className, `${kebab}.guard`),
    );

    return {
      notes: [
        `Use it with @UseGuards(${className}) on a controller or route, or app.useGlobalGuards(${className}).`,
      ],
    };
  },
};
