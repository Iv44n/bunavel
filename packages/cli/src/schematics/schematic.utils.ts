import { join } from 'node:path';
import type {
  ModuleArray,
  Registration,
  SchematicContext,
} from '../interfaces/schematic.interface';

/** `<dir>/<kebab>.<suffix>.ts` for the schematic's name. */
export const fileFor = (ctx: SchematicContext, suffix: string, ext = 'ts') =>
  join(ctx.dir, `${ctx.names.kebab}.${suffix}.${ext}`);

/** Writes a class file and, unless `--no-spec`, its spec. */
export function writeWithSpec(
  ctx: SchematicContext,
  suffix: string,
  content: string,
  spec?: string,
): string {
  const path = fileFor(ctx, suffix);
  ctx.tree.create(path, content);
  if (ctx.spec && spec) ctx.tree.create(fileFor(ctx, `${suffix}.spec`), spec);
  return path;
}

export const register = (className: string, file: string, array: ModuleArray): Registration => ({
  className,
  file,
  array,
});

/** A spec that only checks the class can be built, like Nest's generated `toBeDefined()` specs. */
export const definedSpec = (
  className: string,
  fileBase: string,
) => `import { describe, expect, test } from 'bun:test';
import { ${className} } from './${fileBase}';

describe('${className}', () => {
  test('is defined', () => {
    expect(new ${className}()).toBeDefined();
  });
});
`;

/** A spec that builds the class through DI, so its `inject()` calls resolve. */
export const providerSpec = (
  className: string,
  fileBase: string,
) => `import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { ${className} } from './${fileBase}';

describe('${className}', () => {
  test('is defined', async () => {
    await using app = await Test.createTestingModule({ providers: [${className}] }).compile();
    expect(app.get(${className})).toBeInstanceOf(${className});
  });
});
`;
