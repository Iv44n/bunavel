// Typechecked by tsconfig.types.json, with the I18nRegister augmentation that
// renderKeyTypes() wrote to i18n-keys.generated.d.ts (test/i18n-types.test.ts checks it is
// current): t() only takes the generated keys.
import { I18nService, i18n, t, type KeyPaths, type TranslationKey } from 'bunavel/i18n';

declare const service: I18nService;

service.t('greeting', { args: { name: 'Ada' } });
service.t('nested.deep.key');
t('items', { lang: 'fr', args: { count: 2 } });
i18n({}).t('greeting');
service.translator('fr').t('items');
// @ts-expect-error: not a generated key
service.t('nope');
// @ts-expect-error: not a generated key
t('nested.deep');
// @ts-expect-error: not a generated key
i18n({}).t('nested');

const key: TranslationKey = 'items';

void key;

// Key paths inferred from an in-memory catalog (what `interface I18nRegister { translations: typeof en }` uses).
const en = {
  a: 'A',
  nested: { b: 'B', deeper: { c: 'C' } },
  n: 1,
  list: ['x', 'y'],
} as const;

type Keys = KeyPaths<typeof en>;
const ok: Keys[] = ['a', 'nested.b', 'nested.deeper.c', 'n', 'list.0'];

void ok;
// @ts-expect-error: a branch, not a message
const branch: Keys = 'nested';

void branch;
// @ts-expect-error: no such key
const missing: Keys = 'nested.x';

void missing;
