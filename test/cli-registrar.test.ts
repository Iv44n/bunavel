// Module auto-registration (`bunavel generate`): the text edit of `@Module({...})` arrays.
import { describe, expect, test } from 'bun:test';
import { addToModule, type RegisterRequest } from '../packages/cli/src/utils/module-registrar';
import { addImport } from '../packages/cli/src/utils/imports';

const ctrl: RegisterRequest = {
  className: 'CatsController',
  importPath: './cats/cats.controller',
  array: 'controllers',
};
const svc: RegisterRequest = {
  className: 'CatsService',
  importPath: './cats/cats.service',
  array: 'providers',
};
const mod: RegisterRequest = {
  className: 'CatsModule',
  importPath: './cats/cats.module',
  array: 'imports',
};

function edit(src: string, req: RegisterRequest = ctrl): string {
  const result = addToModule(src, req);

  if (!result.ok) throw new Error(result.reason);

  return result.content;
}

const header = "import { Module } from 'bunavel';\n";

describe('addToModule', () => {
  test('appends to a single-line array', () => {
    const out = edit(
      `${header}\n@Module({ controllers: [AppController] })\nexport class AppModule {}\n`,
    );

    expect(out).toContain('@Module({ controllers: [AppController, CatsController] })');
    expect(out).toContain("import { CatsController } from './cats/cats.controller';");
  });

  test('fills an empty array', () => {
    expect(edit(`${header}@Module({ controllers: [] })\nclass A {}\n`)).toContain(
      'controllers: [CatsController]',
    );
  });

  test('keeps a trailing comma on a single line', () => {
    expect(edit(`${header}@Module({ controllers: [A, B,] })\nclass M {}\n`)).toContain(
      'controllers: [A, B, CatsController,]',
    );
  });

  test('multi-line array with trailing comma: new line, same indentation', () => {
    const src = `${header}
@Module({
  controllers: [
    AppController,
    OtherController,
  ],
})
export class AppModule {}
`;

    expect(edit(src)).toContain(`  controllers: [
    AppController,
    OtherController,
    CatsController,
  ],`);
  });

  test('multi-line array without trailing comma adds the comma to the last element', () => {
    const src = `${header}@Module({
  providers: [
    A,
    B
  ],
})
class M {}
`;

    expect(edit(src, svc)).toContain(`  providers: [
    A,
    B,
    CatsService
  ],`);
  });

  test('a list closed on the line of its last element', () => {
    const src = `${header}@Module({ providers: [\n  A, B] })\nclass M {}\n`;

    expect(edit(src, svc)).toContain('providers: [\n  A, B, CatsService] })');
  });

  test('comments after the last element stay with it', () => {
    const src = `${header}@Module({
  imports: [
    UsersModule, // users
    /* billing */ BillingModule, // keep me
  ],
})
class M {}
`;
    const out = edit(src, mod);

    expect(out).toContain('    /* billing */ BillingModule, // keep me\n    CatsModule,\n  ],');
    expect(out).toContain('UsersModule, // users');
  });

  test('a line comment after an element without a trailing comma', () => {
    const src = `${header}@Module({
  imports: [
    UsersModule // the last one
  ],
})
class M {}
`;

    expect(edit(src, mod)).toContain('    UsersModule, // the last one\n    CatsModule\n  ],');
  });

  test('forRoot() calls, nested objects and commas inside them are one element each', () => {
    const src = `${header}@Module({
  imports: [
    ConfigModule.forRoot({ load: () => ({ a: 1, b: [2, 3] }), isGlobal: true }),
    QueueModule.registerQueue({ name: 'x,y' }),
  ],
})
class M {}
`;
    const out = edit(src, mod);

    expect(out).toContain("    QueueModule.registerQueue({ name: 'x,y' }),\n    CatsModule,\n  ],");
  });

  test('brackets inside strings, templates and regexes do not confuse it', () => {
    const src = `${header}const re = /[\\])}]/;
const t = \`\${'['}\`;
@Module({ providers: [Foo /* ] */, Bar], controllers: ['[' as never] })
class M {}
`;
    const out = edit(src, svc);

    expect(out).toContain('providers: [Foo /* ] */, Bar, CatsService]');
  });

  test('adds a missing array to a single-line object', () => {
    expect(edit(`${header}@Module({ imports: [X] })\nclass M {}\n`)).toContain(
      '@Module({ imports: [X], controllers: [CatsController] })',
    );
  });

  test('adds a missing array to a multi-line object, keeping its trailing comma style', () => {
    const src = `${header}@Module({
  imports: [ConfigModule.forRoot()],
  providers: [AppService],
})
export class AppModule {}
`;

    expect(edit(src)).toContain(`  providers: [AppService],
  controllers: [CatsController],
})`);
  });

  test('empty object and no arguments', () => {
    expect(edit(`${header}@Module({})\nclass M {}\n`)).toContain(
      '@Module({ controllers: [CatsController] })',
    );
    expect(edit(`${header}@Module()\nclass M {}\n`)).toContain(
      '@Module({ controllers: [CatsController] })',
    );
  });

  test('is idempotent: already registered and imported means no change', () => {
    const once = edit(`${header}@Module({ controllers: [AppController] })\nclass M {}\n`);
    const result = addToModule(once, ctrl);

    expect(result).toEqual({ ok: true, content: once, changed: false });
  });

  test('other decorators and classes in the file are left alone', () => {
    const src = `${header}import { Injectable } from 'bunavel';
@Injectable()
class Helper {}

@Module({ providers: [Helper] })
export class AppModule {}
`;

    expect(edit(src, svc)).toContain('@Module({ providers: [Helper, CatsService] })');
  });

  describe('refuses what it cannot edit safely', () => {
    const refuse = (src: string, req = ctrl) => {
      const result = addToModule(src, req);

      expect(result.ok).toBe(false);

      return result.ok ? '' : result.reason;
    };

    test('array held in a variable', () => {
      expect(
        refuse(`${header}const controllers = [A];\n@Module({ controllers })\nclass M {}\n`),
      ).toContain('plain array');
      expect(refuse(`${header}@Module({ controllers: CONTROLLERS })\nclass M {}\n`)).toContain(
        'plain array',
      );
    });
    test('a spread in the object, or a computed array', () => {
      expect(refuse(`${header}@Module({ ...base, imports: [] })\nclass M {}\n`)).toContain(
        'plain array',
      );
      expect(refuse(`${header}@Module({ controllers: [A].concat(B) })\nclass M {}\n`)).toContain(
        'plain array',
      );
    });
    test('module options built elsewhere', () => {
      expect(refuse(`${header}@Module(options)\nclass M {}\n`)).toContain('not an object literal');
    });
    test('no @Module, or several', () => {
      expect(refuse('export class NotAModule {}\n')).toContain('no @Module()');
      expect(refuse(`${header}@Module({})\nclass A {}\n@Module({})\nclass B {}\n`)).toContain(
        'more than one',
      );
    });
    test('unbalanced or unterminated source', () => {
      expect(refuse(`${header}@Module({ controllers: [A }\nclass M {}\n`)).toBeTruthy();
      expect(refuse(`${header}@Module({ controllers: ['oops] })\nclass M {}\n`)).toBeTruthy();
    });
  });
});

describe('addImport', () => {
  test('an empty named import keeps its comment', () => {
    expect(addImport("import { /* later */ } from './x';\n", 'B', './x')).toBe(
      "import { B /* later */ } from './x';\n",
    );
    expect(addImport("import {} from './x';\n", 'B', './x')).toBe("import { B } from './x';\n");
  });

  test('adds after the last import, matching quotes and semicolons', () => {
    const src = 'import { a } from "a"\nimport b from "b"\n\nconst x = 1;\n';

    expect(addImport(src, 'C', './c')).toBe(
      'import { a } from "a"\nimport b from "b"\nimport { C } from "./c"\n\nconst x = 1;\n',
    );
  });
  test('joins a single-line named import of the same module', () => {
    expect(addImport("import { A } from './x';\n", 'B', './x')).toBe(
      "import { A, B } from './x';\n",
    );
  });
  test('handles multi-line imports and files without imports', () => {
    const src = "import {\n  A,\n  B,\n} from './ab';\n\nfoo();\n";

    expect(addImport(src, 'C', './c')).toBe(
      "import {\n  A,\n  B,\n} from './ab';\nimport { C } from './c';\n\nfoo();\n",
    );
    expect(addImport('foo();\n', 'C', './c')).toBe("import { C } from './c';\n\nfoo();\n");
  });
  test('skips names already imported; ignores dynamic import()', () => {
    const src = "import { C } from './elsewhere';\nconst m = import('./lazy');\n";

    expect(addImport(src, 'C', './c')).toBe(src);
  });
});
