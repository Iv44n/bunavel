import type { Schematic } from '../interfaces/schematic.interface';
import { definedSpec, writeWithSpec } from './schematic.utils';

export const middlewareSchematic: Schematic = {
  name: 'middleware',
  aliases: ['mi'],
  description: 'A middleware class, applied with MiddlewareConsumer',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Middleware`;

    writeWithSpec(
      ctx,
      'middleware',
      `import { Injectable, type Context, type Middleware, type Next } from 'bunavel';

@Injectable()
export class ${className} implements Middleware {
  async use(ctx: Context, next: Next) {
    // Return a Response to answer early; otherwise call next() and adjust what it returns.
    const res = await next();
    res.headers.set('x-handled-by', '${kebab}');
    return res;
  }
}
`,
      definedSpec(className, `${kebab}.middleware`),
    );

    return {
      notes: [
        `Apply it in a module that implements ConfiguresMiddleware:\n` +
          `  configure(consumer: MiddlewareConsumer) {\n    consumer.apply(${className}).forRoutes('*');\n  }\n` +
          `or globally with app.use(...).`,
      ],
    };
  },
};
