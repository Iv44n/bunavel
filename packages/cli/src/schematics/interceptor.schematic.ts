import type { Schematic } from '../interfaces/schematic.interface';
import { definedSpec, writeWithSpec } from './schematic.utils';

export const interceptorSchematic: Schematic = {
  name: 'interceptor',
  aliases: ['itc'],
  description: 'An onion-style async interceptor (no RxJS), for @UseInterceptors()',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Interceptor`;

    writeWithSpec(
      ctx,
      'interceptor',
      `import type { Context, Interceptor, InterceptorNext } from 'bunavel';

export class ${className} implements Interceptor {
  async intercept(ctx: Context, next: InterceptorNext) {
    const start = performance.now();
    const result = await next();
    ctx.header('x-response-time', \`\${(performance.now() - start).toFixed(2)}ms\`);
    return result;
  }
}
`,
      definedSpec(className, `${kebab}.interceptor`),
    );

    return {
      notes: [
        `Use it with @UseInterceptors(${className}), or app.useGlobalInterceptors(${className}).`,
      ],
    };
  },
};
