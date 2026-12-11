import type { Schematic } from '../interfaces/schematic.interface';
import { definedSpec, writeWithSpec } from './schematic.utils';

export const filterSchematic: Schematic = {
  name: 'filter',
  aliases: ['f'],
  description: 'An exception filter, for @UseFilters()',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Filter`;

    writeWithSpec(
      ctx,
      'filter',
      `import { Catch, HttpException, type Context, type ExceptionFilter } from 'bunavel';

@Catch(HttpException)
export class ${className} implements ExceptionFilter<HttpException> {
  catch(error: HttpException, ctx: Context) {
    ctx.status(error.status);
    return { statusCode: error.status, message: error.message, path: new URL(ctx.req.url).pathname };
  }
}
`,
      definedSpec(className, `${kebab}.filter`),
    );

    return {
      notes: [`Use it with @UseFilters(${className}), or app.useGlobalFilters(${className}).`],
    };
  },
};
