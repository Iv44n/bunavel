import { describe, expect, test } from 'bun:test';
import { renderKeyTypes } from 'bunavel/i18n';
import { closeI18n, i18nContext } from './fixtures/i18n';

describe('i18n key types', () => {
  test('test/types/i18n-keys.generated.d.ts is what renderKeyTypes() writes (typechecked in test/types/i18n.ts)', async () => {
    const committed = await Bun.file(
      new URL('./types/i18n-keys.generated.d.ts', import.meta.url),
    ).text();

    expect(committed).toBe(
      renderKeyTypes(['greeting', 'items', 'nested.deep.key'], 'bunavel/i18n'),
    );
  });

  test('the generator writes the keys of every language, sorted and deduplicated', async () => {
    const path = `${process.env.TMPDIR ?? '/tmp'}/bunavel-i18n-keys-${crypto.randomUUID()}.d.ts`;

    try {
      await i18nContext({
        translations: { en: { b: 'B', a: { x: 'X' } }, fr: { b: 'B', c: "it's" } },
        typesOutputPath: path,
      });
      expect(await Bun.file(path).text()).toBe(renderKeyTypes(['a.x', 'b', 'c'], 'bunavel/i18n'));
    } finally {
      await closeI18n();
      await Bun.file(path).delete();
    }
  });
});
