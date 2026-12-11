// Regressions: tags Intl rejects, matching, per-app hooks and runtimes, GraphQL keying,
// prototype safety, and the robustness of formatting, loading and type generation.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  inject,
  type Application,
  type Ctx,
} from 'bunavel';
import {
  AcceptLanguageResolver,
  FileLoader,
  I18nModule,
  I18nService,
  QueryResolver,
  i18n,
  parseAcceptLanguage,
  t,
} from 'bunavel/i18n';
import { z } from 'zod';
import { closeI18n, i18nContext, warnings } from './fixtures/i18n';

const apps: Application[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await closeI18n();

  while (apps.length) await apps.pop()!.close();

  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bunavel-i18n-review-'));

  dirs.push(dir);

  return dir;
}

const until = async (fn: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(20);
  }
};

describe('language tags', () => {
  test('catalogs named en_US / pt_BR load as canonical tags and format through Intl', async () => {
    const at = new Date(Date.UTC(2026, 0, 2));
    const { i18n: s } = await i18nContext({
      fallbackLanguage: 'en_US',
      translations: {
        en_US: { n: '{v, number} {c, plural, one {# item} other {# items}} {d, date, short}' },
        pt_BR: { n: '{v, number} {c, plural, one {# item} other {# itens}}' },
      },
    });

    expect(s.languages).toEqual(['en-US', 'pt-BR']);
    expect(s.t('n', { args: { v: 1.5, c: 2, d: at } })).toBe(
      `1.5 2 items ${new Intl.DateTimeFormat('en-US', { dateStyle: 'short' }).format(at)}`,
    );
    expect(s.t('n', { lang: 'pt_br', args: { v: 1.5, c: 1 } })).toBe('1,5 1 item');
  });

  test('an invalid tag, or two spellings of one language, fails boot', async () => {
    await expect(i18nContext({ translations: { en: {}, 'not a tag!': {} } })).rejects.toThrow(
      /"not a tag!" is not a valid language tag/,
    );
    await expect(i18nContext({ translations: { en: {}, en_US: {}, 'en-us': {} } })).rejects.toThrow(
      /both the language "en-US"/,
    );
    await expect(i18nContext({ fallbackLanguage: '??' })).rejects.toThrow(
      /not a valid language tag/,
    );
  });

  test('matching: progressive truncation and likely scripts', async () => {
    const { i18n: s } = await i18nContext({
      translations: {
        en: { k: 'en' },
        'en-GB': { k: 'en-GB' },
        zh: { k: 'zh' },
        'zh-Hant': { k: 'zh-Hant' },
        'sr-Latn': { k: 'sr-Latn' },
      },
    });
    const k = (lang: string) => s.t('k', { lang });

    expect(k('zh-Hant-TW')).toBe('zh-Hant');
    expect(k('zh-TW')).toBe('zh-Hant');
    expect(k('zh-HK')).toBe('zh-Hant');
    expect(k('zh-CN')).toBe('zh');
    expect(k('en-GB-oxendict')).toBe('en-GB');
    expect(k('en-AU')).toBe('en');
    expect(k('sr-Latn-RS')).toBe('sr-Latn');
  });

  test('fallback chains walk truncations; fallbacks keys match like languages, unknown ones warn', async () => {
    const log = warnings();
    const { i18n: s } = await i18nContext({
      logger: log.logger,
      fallbacks: { pt_br: 'pt-PT', xx: 'en', 'pt-BR-x-a': 'nope' },
      translations: {
        en: { a: 'en a', b: 'en b' },
        'pt-PT': { b: 'pt b' },
        'pt-BR': {},
        'zh-Hant': { a: 'hant a' },
        'zh-Hant-TW': {},
      },
    });

    expect(s.t('b', { lang: 'pt-BR' })).toBe('pt b');
    expect(s.t('a', { lang: 'zh-Hant-TW' })).toBe('hant a');
    expect(log.seen.some((m) => m.includes('fallbacks["xx"] names no loaded language'))).toBe(true);
    expect(log.seen.some((m) => m.includes('step "nope"'))).toBe(true);
  });

  test('numbers and dates use the requested locale even when the base catalog answers', async () => {
    const at = new Date(Date.UTC(2026, 2, 14, 12));
    const { i18n: s } = await i18nContext({
      translations: { en: { d: '{d, date, short}' } },
    });

    expect(s.t('d', { lang: 'en-GB', args: { d: at } })).toBe(
      new Intl.DateTimeFormat('en-GB', { dateStyle: 'short' }).format(at),
    );
    expect(s.translator('en-GB').locale).toBe('en-GB');
    expect(s.translator('en-GB').lang).toBe('en');
  });

  test('Accept-Language: q above 1 is clamped', () => {
    expect(parseAcceptLanguage('de;q=5, fr')).toEqual(['de', 'fr']);
    expect(parseAcceptLanguage('fr, de;q=5')).toEqual(['fr', 'de']);
  });

  test('a long Accept-Language header is not cached and does not flush the cache', () => {
    const resolver = new AcceptLanguageResolver();
    const ctx = (h: string) => ({ headers: new Headers({ 'accept-language': h }) });

    resolver.resolve(ctx('fr'));
    resolver.resolve(ctx('de'));
    expect(resolver.resolve(ctx(`en,${'x;q=0.1,'.repeat(100)}`))).toEqual(
      ['en', ...Array(100).fill('x')].slice(0, 32),
    );
    const parsed = Reflect.get(resolver, 'parsed') as Map<string, unknown>;

    expect([...parsed.keys()]).toEqual(['fr', 'de']);
  });
});

describe('messages', () => {
  test('placeholders read own arguments only', async () => {
    const { i18n: s } = await i18nContext({
      translations: { en: { m: '{toString} {constructor} {n, select, toString {x} other {o}}' } },
    });

    expect(s.t('m', { args: { n: 'toString' } })).toBe('{toString} {constructor} x');
    expect(s.t('m', { args: { n: 'hasOwnProperty' } })).toBe('{toString} {constructor} o');
  });

  test('an invalid date or number argument renders as text and warns, never throws', async () => {
    const log = warnings();
    const { i18n: s } = await i18nContext({
      logger: log.logger,
      warnMissing: true,
      translations: { en: { d: 'on {d, date, long}' } },
    });

    expect(s.t('d', { args: { d: 'not a date' } })).toBe('on not a date');
    expect(log.seen.some((m) => m.includes('argument "d"'))).toBe(true);
  });

  test('the parser rejects duplicate branches, non-decimal =n, offset glued to a branch, bad styles', async () => {
    const bad = async (m: string, why: RegExp) =>
      expect(i18nContext({ translations: { en: { m } } })).rejects.toThrow(why);

    await bad('{n, plural, one {a} one {b} other {c}}', /Duplicate plural selector "one"/);
    await bad('{n, plural, =1 {a} =1 {b} other {c}}', /Duplicate plural selector "=1"/);
    await bad('{n, select, a {a} a {b} other {c}}', /Duplicate select selector "a"/);
    await bad('{n, plural, =0x1 {a} other {c}}', /Bad plural selector "=0x1"/);
    await bad('{n, plural, =1e2 {a} other {c}}', /Bad plural selector/);
    await bad('{n, plural, offset:1other {c}}', /space after the offset/);
    await bad('{n, number, toString}', /Unknown number style "toString"/);
    await bad('{n, date, constructor}', /Unknown date style "constructor"/);
    await bad('{n, number, currency/ZZZ}', /Unknown currency "ZZZ"/);
  });

  test('a key defined twice (dotted and nested) warns', async () => {
    const log = warnings();

    await i18nContext({
      logger: log.logger,
      translations: { en: { 'a.b': 'x', a: { b: 'y' } } },
    });
    expect(log.seen.some((m) => m.includes('"a.b" is defined twice'))).toBe(true);
  });
});

describe('files', () => {
  test('a __proto__, constructor or prototype path segment never reaches Object.prototype', async () => {
    const root = await tmp();
    const files: Record<string, string> = {
      'en.json': '{"ok":"OK","__proto__":{"polluted":"yes"}}',
      'en/__proto__.json': '{"polluted":"yes"}',
      '__proto__/x.json': '{"polluted":"yes"}',
      'en/constructor/prototype.json': '{"polluted":"yes"}',
    };

    for (const [name, content] of Object.entries(files)) {
      await mkdir(join(root, 'locales', name, '..'), { recursive: true });
      await writeFile(join(root, 'locales', name), content);
    }

    const { i18n: s } = await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
    });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(s.t('ok')).toBe('OK');
    expect(s.languages).toEqual(['en']);
    expect(s.keys()).toEqual(['ok']);
  });

  test('a cyclic YAML alias fails with the file named', async () => {
    const root = await tmp();

    await mkdir(join(root, 'locales'));
    await writeFile(join(root, 'locales', 'en.yaml'), 'a: &x\n  b: *x\n');
    await expect(
      i18nContext({
        translations: undefined,
        loader: new FileLoader({ path: join(root, 'locales') }),
      }),
    ).rejects.toThrow(/cannot parse en\.yaml: .*cyclic/);
  });

  test('watch: a directory renamed into place is picked up', async () => {
    const root = await tmp();

    await mkdir(join(root, 'locales'));
    await writeFile(join(root, 'locales', 'en.json'), '{"hi":"Hello"}');
    const { i18n: s } = await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales'), watch: true, debounceMs: 10 }),
    });

    // FSEvents starts asynchronously: rename back and forth until the watch reports.
    await mkdir(join(root, 'staging'));
    await writeFile(join(root, 'staging', 'common.json'), '{"x":"Salut"}');
    await mkdir(join(root, 'locales', 'fr-tmp'));
    await rename(
      join(root, 'staging', 'common.json'),
      join(root, 'locales', 'fr-tmp', 'common.json'),
    );
    let name = 'fr-tmp';
    const deadline = Date.now() + 5000;

    while (!s.languages.includes('fr') && Date.now() < deadline) {
      const next = name === 'fr-tmp' ? 'fr' : 'fr-tmp';

      await rename(join(root, 'locales', name), join(root, 'locales', next));
      name = next;
      await Bun.sleep(150);
    }

    if (name !== 'fr') await rename(join(root, 'locales', name), join(root, 'locales', 'fr'));

    await until(() => s.t('common.x', { lang: 'fr' }) === 'Salut');
  });
});

describe('key types', () => {
  test('a failed write warns and keeps the catalogs; reload never discards a valid catalog', async () => {
    const root = await tmp();
    const out = join(root, 'is-a-dir');

    await mkdir(out);
    const log = warnings();
    const { i18n: s } = await i18nContext({
      logger: log.logger,
      typesOutputPath: out,
      translations: { en: { k: 'v' } },
    });

    expect(s.t('k')).toBe('v');
    expect(log.seen.some((m) => m.includes('cannot write the key types'))).toBe(true);
    await s.reload();
    expect(s.t('k')).toBe('v');
  });

  test('paths inside the locales directory are refused: a `..x` directory, and through a symlink', async () => {
    const root = await tmp();

    await mkdir(join(root, 'locales'));
    await writeFile(join(root, 'locales', 'en.json'), '{"k":"v"}');
    await symlink(join(root, 'locales'), join(root, 'link'));

    for (const path of [join(root, 'locales', '..x', 't.d.ts'), join(root, 'link', 't.d.ts')]) {
      const log = warnings();
      const { i18n: s } = await i18nContext({
        logger: log.logger,
        translations: undefined,
        loader: new FileLoader({ path: join(root, 'locales') }),
        typesOutputPath: path,
      });

      expect(s.t('k')).toBe('v');
      expect(log.seen.some((m) => m.includes('outside the locales directory'))).toBe(true);
      expect(await Bun.file(path).exists()).toBe(false);
    }

    // A sibling whose name starts with '..' outside is fine.
    const sibling = join(root, '..types', 'k.d.ts');

    dirs.push(join(root, '..types'));
    await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
      typesOutputPath: sibling,
    });
    expect(await Bun.file(sibling).exists()).toBe(true);
  });

  test('skipped under NODE_ENV=production', async () => {
    const root = await tmp();
    const out = join(root, 'k.d.ts');
    const before = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      await i18nContext({ typesOutputPath: out, translations: { en: { k: 'v' } } });
    } finally {
      process.env.NODE_ENV = before;
    }

    expect(await Bun.file(out).exists()).toBe(false);
  });
});

// ---------------------------------------------------------------- several apps

const Body = z.object({ nick: z.string().min(2) });

function appModule(
  name: string,
  translations: Record<string, Record<string, unknown>>,
  validation: boolean,
) {
  @Controller('/')
  class Pages {
    private readonly i18n = inject(I18nService);
    @Get('/free')
    free(ctx: Ctx<'/free'>) {
      return { free: t('who'), ctx: i18n(ctx).t('who'), service: this.i18n.t('who') };
    }
    @Get('/set')
    set() {
      this.i18n.setLanguage('fr');

      return { free: t('who') };
    }
    @Post('/v', { body: Body })
    v() {
      return 'ok';
    }
  }
  @Module({
    imports: [
      I18nModule.forRoot({
        fallbackLanguage: 'en',
        translations: translations as never,
        resolvers: [new QueryResolver()],
        validation,
        warnMissing: false,
      }),
    ],
    controllers: [Pages],
  })
  class Root {}
  Object.defineProperty(Root, 'name', { value: name });

  return Root;
}

async function boot(root: Function): Promise<Application> {
  const app = await Bunavel.create(root as never);

  await app.init();
  apps.push(app);

  return app;
}

const nick = async (app: Application) => {
  const res = await app.handle('/v', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nick: 'x' }),
  });

  return ((await res.json()) as { issues: Array<{ message: string }> }).issues[0]!.message;
};

describe('several apps in one process', () => {
  test("validation messages are per app: no leak into apps that didn't opt in, none lost on another's close", async () => {
    const a = await boot(
      appModule('A', { en: { who: 'A', validation: { too_small: 'A: too small' } } }, true),
    );
    const b = await boot(
      appModule('B', { en: { who: 'B', validation: { too_small: 'B: too small' } } }, false),
    );
    const c = await boot(
      appModule('C', { en: { who: 'C', validation: { too_small: 'C: too small' } } }, true),
    );

    expect(await nick(a)).toBe('A: too small');
    expect(await nick(b)).toBe('Too small: expected string to have >=2 characters');
    expect(await nick(c)).toBe('C: too small');
    await apps.splice(apps.indexOf(c), 1)[0]!.close();
    expect(await nick(a)).toBe('A: too small');
    expect(await nick(b)).toBe('Too small: expected string to have >=2 characters');
  });

  test("free t() and i18n(ctx) use the request's app, not the newest; setLanguage is shared with them", async () => {
    const a = await boot(appModule('A', { en: { who: 'A en' }, fr: { who: 'A fr' } }, false));

    await boot(appModule('B', { en: { who: 'B en' }, fr: { who: 'B fr' } }, false));
    expect(await (await a.handle('/free?lang=fr')).json()).toEqual({
      free: 'A fr',
      ctx: 'A fr',
      service: 'A fr',
    });
    expect(await (await a.handle('/set')).json()).toEqual({ free: 'A fr' });
    // Outside any call: the newest app's.
    expect(t('who')).toBe('B en');
  });
});
