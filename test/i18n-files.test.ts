import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileLoader, renderKeyTypes } from 'bunavel/i18n';
import { closeI18n, i18nContext, warnings } from './fixtures/i18n';

const dirs: string[] = [];

afterEach(async () => {
  await closeI18n();

  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function locales(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'bunavel-i18n-'));

  dirs.push(root);

  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(root, 'locales', name, '..'), { recursive: true });
    await writeFile(join(root, 'locales', name), content);
  }

  return root;
}

const until = async (fn: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(20);
  }
};

const files = {
  'en.json': JSON.stringify({ title: 'Shop', common: { ok: 'root ok', keep: 'kept' } }),
  'en/common.json': JSON.stringify({ ok: 'OK', cancel: 'Cancel' }),
  'en/admin/users.yaml':
    'list:\n  title: Users\n  count: "{n, plural, one {# user} other {# users}}"\n',
  'fr.yaml': 'title: Boutique\n',
  'fr/common.yml': "ok: D'accord\n",
  'fr/empty.yaml': '',
  'de/notes.txt': 'ignored',
};

describe('i18n file catalogs', () => {
  test('JSON and YAML, root files and namespaces (nested directories), merged', async () => {
    const root = await locales(files);
    const { i18n } = await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
    });

    expect(i18n.languages.toSorted()).toEqual(['en', 'fr']);
    expect(i18n.t('title')).toBe('Shop');
    expect(i18n.t('common.ok')).toBe('OK'); // the namespace file wins over the root file
    expect(i18n.t('common.keep')).toBe('kept');
    expect(i18n.t('common.cancel', { lang: 'fr' })).toBe('Cancel');
    expect(i18n.t('common.ok', { lang: 'fr' })).toBe("D'accord");
    expect(i18n.t('title', { lang: 'fr' })).toBe('Boutique');
    expect(i18n.t('admin.users.list.count', { args: { n: 2 } })).toBe('2 users');
  });

  test('a file that does not parse, or holds no object, fails boot naming it', async () => {
    const bad = await locales({ 'en.json': '{ nope' });

    await expect(
      i18nContext({
        translations: undefined,
        loader: new FileLoader({ path: join(bad, 'locales') }),
      }),
    ).rejects.toThrow(/cannot parse en\.json/);
    const list = await locales({ 'en.yaml': '- a\n- b\n' });

    await expect(
      i18nContext({
        translations: undefined,
        loader: new FileLoader({ path: join(list, 'locales') }),
      }),
    ).rejects.toThrow(/en\.yaml must hold an object/);
  });

  test('watch: a change reloads; a broken file keeps the previous catalogs and warns', async () => {
    const root = await locales({ 'en.json': JSON.stringify({ hi: 'Hello' }) });
    const log = warnings();
    const { i18n } = await i18nContext({
      translations: undefined,
      logger: log.logger,
      loader: new FileLoader({ path: join(root, 'locales'), watch: true, debounceMs: 10 }),
    });

    expect(i18n.t('hi')).toBe('Hello');
    // FSEvents starts asynchronously on macOS: keep writing until the watch reports.
    const deadline = Date.now() + 5000;

    while (i18n.t('hi') !== 'Hi there' && Date.now() < deadline) {
      await writeFile(join(root, 'locales', 'en.json'), JSON.stringify({ hi: 'Hi there' }));
      await Bun.sleep(100);
    }

    expect(i18n.t('hi')).toBe('Hi there');
    await writeFile(join(root, 'locales', 'en.json'), '{ broken');
    await until(() => log.seen.some((m) => m.includes('reload failed')));
    expect(i18n.t('hi')).toBe('Hi there');
    await writeFile(join(root, 'locales', 'fr.json'), JSON.stringify({ hi: 'Salut' }));
    await writeFile(join(root, 'locales', 'en.json'), JSON.stringify({ hi: 'Hey' }));
    await until(() => i18n.t('hi') === 'Hey');
    expect(i18n.t('hi', { lang: 'fr' })).toBe('Salut');
  });

  test('typesOutputPath: a .d.ts of every key, rewritten only when keys change', async () => {
    const root = await locales({
      'en.json': JSON.stringify({ a: 'A', nested: { b: 'B' } }),
      'fr/common.json': JSON.stringify({ c: 'C' }),
    });
    const out = join(root, 'types', 'i18n.d.ts');
    const { i18n } = await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
      typesOutputPath: out,
    });
    const text = await Bun.file(out).text();

    expect(text).toBe(renderKeyTypes(['a', 'common.c', 'nested.b'], 'bunavel/i18n'));
    expect(text).toContain("declare module 'bunavel/i18n' {");
    expect(text).toContain("keys: 'a' | 'common.c' | 'nested.b';");
    const before = (await stat(out)).mtimeMs;

    await Bun.sleep(20);
    await i18n.reload();
    expect((await stat(out)).mtimeMs).toBe(before);
    await writeFile(join(root, 'locales', 'en.json'), JSON.stringify({ a: 'A', d: 'D' }));
    await i18n.reload();
    expect(await Bun.file(out).text()).toBe(renderKeyTypes(['a', 'common.c', 'd'], 'bunavel/i18n'));
    expect(i18n.t('d')).toBe('D');
  });

  test('typesModule, an in-memory catalog, and a path inside the locales directory refused with a warning', async () => {
    const root = await locales({ 'en.json': '{"x":"X"}' });
    const out = join(root, 'gen.d.ts');

    await i18nContext({
      typesOutputPath: out,
      typesModule: '@acme/i18n',
      translations: { en: { k: 'v' } },
    });
    expect(await Bun.file(out).text()).toBe(renderKeyTypes(['k'], '@acme/i18n'));
    // Refused, with a warning: the catalogs still load.
    const log = warnings();
    const { i18n } = await i18nContext({
      logger: log.logger,
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
      typesOutputPath: join(root, 'locales', 'keys.d.ts'),
    });

    expect(i18n.t('x')).toBe('X');
    expect(log.seen.some((m) => m.includes('outside the locales directory'))).toBe(true);
    expect(renderKeyTypes([], 'm')).toContain('keys: never;');
  });

  test('reload(): a failed reload throws and keeps the catalogs', async () => {
    const root = await locales({ 'en.json': '{"x":"X"}' });
    const { i18n } = await i18nContext({
      translations: undefined,
      loader: new FileLoader({ path: join(root, 'locales') }),
    });

    await writeFile(join(root, 'locales', 'en.json'), '{"x":"{oops"}');
    await expect(i18n.reload()).rejects.toThrow(/bad message "x"/);
    expect(i18n.t('x')).toBe('X');
  });
});
