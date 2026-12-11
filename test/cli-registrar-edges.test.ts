// Module registration edge cases found by review and fuzzing: how the class name is already
// bound in the module, keys that only look absent, and byte-level details (CRLF, BOM, shebang).
import { describe, expect, test } from 'bun:test';
import { addToModule, type RegisterRequest } from '../packages/cli/src/utils/module-registrar';
import { bindingOf } from '../packages/cli/src/utils/imports';

const svc: RegisterRequest = {
  className: 'CatsService',
  importPath: './cats/cats.service',
  array: 'providers',
};
const H = "import { Module } from 'bunavel';\nimport { AppService } from './app.service';\n";
const M = '\n@Module({ providers: [AppService] })\nexport class AppModule {}\n';

const edit = (src: string) => addToModule(src, svc);

const refused = (src: string) => {
  const r = edit(src);

  expect(r.ok).toBe(false);

  return r.ok ? '' : r.reason;
};

const added = (src: string) => {
  const r = edit(src);

  if (!r.ok) throw new Error(r.reason);

  expect(r.content).toContain('providers: [AppService, CatsService]');
  new Bun.Transpiler({ loader: 'ts' }).transformSync(r.content);

  return r.content;
};

describe('how the class name is already bound', () => {
  test('imported under an alias: the class itself is still free, and gets imported', () => {
    const out = added(`${H}import { CatsService as CS } from './cats/cats.service';\n${M}`);

    expect(out).toContain("import { CatsService as CS, CatsService } from './cats/cats.service';");
  });

  test('the name is an alias of something else: refused, not registered', () => {
    expect(refused(`${H}import { Foo as CatsService } from './foo';\n${M}`)).toContain(
      "CatsService is already imported (Foo) from './foo'",
    );
  });

  test('type-only imports bind no value: refused', () => {
    expect(refused(`${H}import type { CatsService } from './cats/cats.service';\n${M}`)).toContain(
      'imported type-only',
    );
    expect(refused(`${H}import { type CatsService } from './cats/cats.service';\n${M}`)).toContain(
      'imported type-only',
    );
    // A type-only import of another name from the same file doesn't count.
    added(`${H}import { type CatsDto } from './cats/cats.service';\n${M}`);
    added(`${H}import type { CatsDto } from './cats/cats.service';\n${M}`);
  });

  test('declared in the file, or a default/namespace import of that name: refused', () => {
    expect(refused(`${H}\nclass CatsService {}\n${M}`)).toContain('already declared');
    expect(refused(`${H}${M}\nexport class CatsService {}\n`)).toContain('already declared');
    expect(refused(`${H}import CatsService from './cats/cats.service';\n${M}`)).toContain(
      '(default)',
    );
    expect(refused(`${H}import * as CatsService from './cats/cats.service';\n${M}`)).toContain(
      '(* as)',
    );
  });

  test('already listed: nothing to do, whatever the name is bound to', () => {
    const src = `${H}\nclass CatsService {}\n@Module({ providers: [AppService, CatsService] })\nexport class AppModule {}\n`;

    expect(edit(src)).toEqual({ ok: true, content: src, changed: false });
  });

  test('imports that are not import declarations are left alone', () => {
    added(`${H}import fs = require('fs');\n${M}`);
    added(`${H}const s = "import { CatsService } from 'x'";\n${M}`);
    added(`${H}const o = { import: 1 };\nconsole.log(o.import);\n${M}`);
    added(`${H}type T = import('./cats/cats.service').CatsService;\n${M}`);
    const attr = added(`${H}import data from './data.json' with { type: 'json' };\n${M}`);

    expect(attr).toContain(
      "import data from './data.json' with { type: 'json' };\nimport { CatsService } from './cats/cats.service';",
    );
  });

  test('bindingOf, directly', () => {
    expect(
      bindingOf(
        `import { CatsService } from './cats/cats.service.ts';`,
        'CatsService',
        './cats/cats.service',
      ),
    ).toBe('imported');
    expect(bindingOf(`import { A } from './a';`, 'CatsService', './cats/cats.service')).toBe(
      'free',
    );
  });
});

describe('keys that only look absent', () => {
  test('a getter, setter or computed key could be the array: refused', () => {
    expect(
      refused(`${H}@Module({ get providers() { return [AppService]; } })\nexport class M {}\n`),
    ).toContain('plain array');
    expect(refused(`${H}@Module({ ['providers']: [AppService] })\nexport class M {}\n`)).toContain(
      'plain array',
    );
    expect(refused(`${H}@Module({ [key]: [AppService] })\nexport class M {}\n`)).toContain(
      'plain array',
    );
    expect(refused(`${H}@Module({ providers() { return []; } })\nexport class M {}\n`)).toContain(
      'plain array',
    );
  });
});

describe('bytes around the edit', () => {
  test('CRLF line endings are kept everywhere', () => {
    const src = `${H}${M}`.replaceAll('\n', '\r\n');
    const r = edit(src);

    if (!r.ok) throw new Error(r.reason);

    expect(r.content).toContain('providers: [AppService, CatsService]');
    expect(r.content.replaceAll('\r\n', '')).not.toContain('\n');
  });

  test('a BOM stays first, a shebang stays on line one', () => {
    const r = edit(`﻿${H}${M}`);

    expect(r.ok && r.content.startsWith("﻿import { Module } from 'bunavel';")).toBe(true);
    const s = edit(`#!/usr/bin/env bun\n${M}`);

    if (!s.ok) throw new Error(s.reason);

    expect(
      s.content.startsWith(
        "#!/usr/bin/env bun\nimport { CatsService } from './cats/cats.service';",
      ),
    ).toBe(true);
  });
});
