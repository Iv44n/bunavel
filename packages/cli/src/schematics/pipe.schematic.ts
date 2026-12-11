import type { Schematic } from '../interfaces/schematic.interface';
import { writeWithSpec } from './schematic.utils';

/**
 * bunavel has no pipe classes: a route's Standard Schema validates and transforms its input. So a
 * "pipe" is a reusable schema (zod here, valibot or arktype work too) passed in the route options.
 */
export const pipeSchematic: Schematic = {
  name: 'pipe',
  aliases: ['pi'],
  description: 'A reusable Standard Schema (zod) that validates and transforms route input',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const name = `${pascal}Pipe`;

    writeWithSpec(
      ctx,
      'pipe',
      `import { z } from 'zod';

/**
 * Validates and transforms route input; failures answer 400 with the issues.
 * Use it as a route schema: \`@Get('/:id', { params: ${name} })\` with \`Ctx<'/:id', { params: typeof ${name} }>\`.
 */
export const ${name} = z.object({
  id: z.coerce.number().int().positive(),
});

export type ${name} = z.output<typeof ${name}>;
`,
      `import { describe, expect, test } from 'bun:test';
import { ${name} } from './${kebab}.pipe';

describe('${name}', () => {
  test('transforms valid input', () => {
    expect(${name}.parse({ id: '7' })).toEqual({ id: 7 });
  });

  test('rejects invalid input', () => {
    expect(${name}.safeParse({ id: 'abc' }).success).toBe(false);
  });
});
`,
    );

    return {};
  },
};
