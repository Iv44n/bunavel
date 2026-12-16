import { describe, expect, test } from 'bun:test';
import { dirname, resolve } from 'node:path';
import { json, jsonb } from 'bunavel/drizzle/pg';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api-postgres';
import { json as drizzleJson, jsonb as drizzleJsonb, integer, pgTable } from 'drizzle-orm/pg-core';
import { VALUES } from './fixtures/drizzle-json';

/*
 * bunavel/drizzle/pg's `json()` and `jsonb()` without a database: what they bind, the DDL
 * drizzle-kit generates for them, and that the root entry doesn't load drizzle-orm/pg-core.
 * The Postgres tests are test/drizzle-json.test.ts.
 */
const ours = pgTable('t', { b: jsonb('b'), j: json('j') });

// --experimental-strip-types needs Node 22.6 or later.
function nodeStripsTypes(): boolean {
  const node = Bun.which('node');

  if (!node) return false;

  const [major = 0, minor = 0] = Bun.spawnSync([node, '--version'])
    .stdout.toString()
    .replace('v', '')
    .split('.')
    .map(Number);

  return major > 22 || (major === 22 && minor >= 6);
}

describe('bunavel/drizzle/pg json columns', () => {
  test('bind a marker that JSON.stringify()s to the value', () => {
    for (const [name, value] of VALUES)
      for (const column of [ours.b, ours.j]) {
        const bound = column.mapToDriverValue(value);

        expect(bound).not.toBe(value);
        expect([name, JSON.stringify(bound)]).toEqual([name, JSON.stringify(value)]);
      }
  });

  test('read values as the driver gives them', () => {
    for (const [, value] of VALUES) expect(ours.b.mapFromDriverValue(value)).toBe(value);
  });

  test("drizzle-kit generates the same DDL as for drizzle-orm's columns, defaults included", async () => {
    const a = { x: 1, list: [true] };
    const b = [1, 'two'];
    const mineTable = pgTable('t', {
      id: integer('id'),
      a: jsonb('a').default(a).notNull(),
      b: json('b').default(b),
      c: jsonb('c').$type<{ n: number }>(),
    });
    const theirsTable = pgTable('t', {
      id: integer('id'),
      a: drizzleJsonb('a').default(a).notNull(),
      b: drizzleJson('b').default(b),
      c: drizzleJsonb('c').$type<{ n: number }>(),
    });
    const ddl = async (table: unknown) =>
      (
        await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ table }))
      ).join('\n');
    const mine = await ddl(mineTable);

    expect(mine).toBe(await ddl(theirsTable));
    // drizzle-kit 0.31 casts the defaults (`'...'::jsonb`); v1 doesn't.
    expect(mine).toMatch(/"a" jsonb DEFAULT '\{"x":1,"list":\[true\]\}'(::jsonb)? NOT NULL/);
    expect(mine).toMatch(/"b" json DEFAULT '\[1,"two"\]'(::json)?/);
  });

  test("the root entry (bunavel/drizzle) doesn't import drizzle-orm statically", async () => {
    const root = resolve(import.meta.dir, '../packages/drizzle/src/index.ts');
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const seen = new Set<string>();
    const statics: string[] = [];

    const visit = async (file: string) => {
      if (seen.has(file)) return;

      seen.add(file);

      for (const { path, kind } of transpiler.scanImports(await Bun.file(file).text())) {
        if (kind !== 'import-statement') continue;

        if (path.startsWith('.')) await visit(Bun.resolveSync(path, dirname(file)));
        else if (path.startsWith('drizzle-orm')) statics.push(`${file}: ${path}`);
      }
    };

    await visit(root);
    expect(seen.size).toBeGreaterThan(5);
    expect(statics).toEqual([]);
  });

  // drizzle-kit loads schema files under Node, where there is no 'bun' module.
  test.skipIf(!nodeStripsTypes())('the columns load under Node', async () => {
    const file = resolve(import.meta.dir, '../packages/drizzle/src/columns/json-columns.ts');
    const proc = Bun.spawn(
      [
        'node',
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        [
          'const { pgTable } = await import("drizzle-orm/pg-core");',
          `const m = await import(${JSON.stringify(file)});`,
          'const t = pgTable("t", { c: m.jsonb("c") });',
          'let e = ""; try { t.c.mapToDriverValue({}); } catch (x) { e = x.message; }',
          'console.log(typeof m.jsonb, typeof m.json, e.includes("need the Bun runtime"));',
        ].join(' '),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(err).not.toContain('Cannot find');
    expect(code).toBe(0);
    // Loading works; a write explains that it needs Bun.
    expect(out.trim()).toBe('function function true');
  });
});
