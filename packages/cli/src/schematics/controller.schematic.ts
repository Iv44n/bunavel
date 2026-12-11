import type { Schematic } from '../interfaces/schematic.interface';
import { register, writeWithSpec } from './schematic.utils';

export const controllerSchematic: Schematic = {
  name: 'controller',
  aliases: ['co'],
  description: 'A controller, added to the nearest module',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Controller`;
    const path = writeWithSpec(
      ctx,
      'controller',
      `import { Controller, Get } from 'bunavel';

@Controller('/${kebab}')
export class ${className} {
  @Get('/')
  findAll() {
    return [];
  }
}
`,
      `import { describe, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { ${className} } from './${kebab}.controller';

describe('${className}', () => {
  test('GET /${kebab}', async () => {
    await using app = await Test.createTestingModule({ controllers: [${className}] }).compile();
    await request(app).get('/${kebab}').expect(200, []);
  });
});
`,
    );

    return { register: [register(className, path, 'controllers')] };
  },
};
