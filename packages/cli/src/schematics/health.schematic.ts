import type { Schematic } from '../interfaces/schematic.interface';
import { writeWithSpec } from './schematic.utils';

export const healthSchematic: Schematic = {
  name: 'health',
  aliases: ['indicator', 'hi'],
  description: 'A custom health indicator for HealthModule (bunavel/health)',
  folder: false,
  defaultPath: 'health',
  run(ctx) {
    const { kebab, camel } = ctx.names;
    const name = `${camel}Check`;

    writeWithSpec(
      ctx,
      'health',
      `import { HealthCheckError, custom } from 'bunavel/health';

/** Up when the function returns true, nothing or data to report; down when it returns false or throws. */
export const ${name} = custom(
  '${kebab}',
  async (signal) => {
    if (signal.aborted) throw new HealthCheckError('timed out');
    return { checkedAt: new Date().toISOString() };
  },
  { timeout: 1000 },
);
`,
      `import { describe, expect, test } from 'bun:test';
import { ${name} } from './${kebab}.health';

describe('${name}', () => {
  test('is named', () => {
    expect(${name}.name).toBe('${kebab}');
  });
});
`,
    );

    return {
      notes: [
        `Add it to the readiness checks: HealthModule.forRoot({ checks: [${name}] }) (from 'bunavel/health').`,
      ],
    };
  },
};
