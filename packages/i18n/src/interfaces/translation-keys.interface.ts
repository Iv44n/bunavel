/**
 * Augment it once to type `t()`'s keys, with the generated .d.ts (`typesOutputPath`) or by
 * hand from an in-memory catalog:
 *
 *   declare module 'bunavel/i18n' {
 *     interface I18nRegister { translations: typeof en }   // or { keys: 'a.b' | 'c' }
 *   }
 */
// biome-ignore lint: augmented by apps
export interface I18nRegister {}

type Leaf = string | number | boolean | null;
type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Every key path of a catalog object: `{ a: { b: 'x' }, c: 'y' }` gives `'a.b' | 'c'`. */
export type KeyPaths<T, P extends string = '', D extends number = 10> = [D] extends [never]
  ? never
  : T extends Leaf
    ? never
    : {
        [K in keyof T & (string | number)]: T[K] extends Leaf
          ? `${P}${K}`
          : T[K] extends readonly unknown[]
            ? `${P}${K}.${number}`
            : KeyPaths<T[K], `${P}${K}.`, Depth[D]>;
      }[keyof T & (string | number)];

/** The keys `t()` accepts: the registered ones, else any string. */
export type TranslationKey = I18nRegister extends { keys: infer K extends string }
  ? K
  : I18nRegister extends { translations: infer T }
    ? KeyPaths<T>
    : string;

export interface TranslateOptions {
  /** The language to translate to, instead of the call's. */
  lang?: string;
  /** Values for the message's placeholders. */
  args?: Readonly<Record<string, unknown>>;
  /** Returned when no language in the chain has the key (instead of `missingKey`). */
  defaultValue?: string;
}

/** `t()` bound to one language: what templates and jobs get. */
export interface Translator {
  /** The language it translates to (the catalog that answers). */
  readonly lang: string;
  /** The locale it formats numbers and dates in (the one asked for: `en-GB` when `en` answers). */
  readonly locale: string;
  t(key: TranslationKey, options?: Omit<TranslateOptions, 'lang'>): string;
  /** Whether a language in the chain has `key`. */
  has(key: string): boolean;
}
